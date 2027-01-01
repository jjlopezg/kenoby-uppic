"""Install and start a pinned go2rtc build as a Raspberry Pi desktop user."""

import hashlib
import http.client
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
from tarfile import TarError, open as tar_open
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic, sleep
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener


REVISION = "cd16dc20d377da1545c57cd7cb87b56242bc8779"
VERSION = "1.11.0+ptz." + REVISION[:7]
SOURCE_URL = f"https://codeload.github.com/AlexxIT/go2rtc/tar.gz/{REVISION}"
SOURCE_SHA256 = "570f8c23bc75cfea7cd179d7cc18ffb53d116db5bf06599807f84bd8d8ed859f"
HOST = "http://127.0.0.1:1984"
SERVICE = "upic-go2rtc.service"
GO_TOOLCHAINS = {
    "arm64": ("go1.27.5.linux-arm64.tar.gz", "6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb"),
    "arm": ("go1.27.5.linux-armv6l.tar.gz", "405cb7f96e3be002c3751cff0ee4ac18a64358e3bb7c4a33321e91efbaca8b66"),
}
DOWNLOAD_HOSTS = {"go.dev", "dl.google.com", "codeload.github.com"}
CONFIG = b"""api:
  listen: "127.0.0.1:1984"
rtsp:
  listen: ""
webrtc:
  listen: "127.0.0.1:8555"
"""
UNIT = """[Unit]
Description=go2rtc para Upic

[Service]
WorkingDirectory=%h/.local/share/upic/go2rtc
ExecStart=%h/.local/share/upic/go2rtc/go2rtc
UMask=0077
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
"""


class ReleaseRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        if (target.scheme != "https" or target.hostname not in DOWNLOAD_HOSTS or target.port not in (None, 443)
                or target.username is not None or target.password is not None):
            raise OSError("Redirección de descarga no admitida.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def raspberry_target():
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        return None
    try:
        model = Path("/proc/device-tree/model").read_text(encoding="utf-8")
    except OSError:
        return None
    if "Raspberry Pi" not in model:
        return None
    machine = platform.machine()
    if machine.startswith("armv6"):
        return "arm", "6"
    if machine == "aarch64" and sys.maxsize > 2**32:
        return "arm64", ""
    if machine.startswith(("armv7", "armv8")) or machine == "aarch64":
        return "arm", "7"
    return None


def build_environment(work, target):
    arch, arm = target
    environment = {
        "PATH": os.defpath, "GOOS": "linux", "GOARCH": arch, "CGO_ENABLED": "0",
        "GOTOOLCHAIN": "local", "GOENV": "off", "GOPATH": str(work / "gopath"),
        "GOCACHE": str(work / "gocache"), "GOTMPDIR": str(work),
        "GOPROXY": "https://proxy.golang.org", "GOSUMDB": "sum.golang.org",
        "GOVCS": "*:off",
    }
    if arm:
        environment["GOARM"] = arm
    return environment


def download_archive(url, expected, limit, destination):
    opener = build_opener(ProxyHandler({}), ReleaseRedirect)
    digest = hashlib.sha256()
    size = 0
    with opener.open(url, timeout=30) as response, destination.open("wb") as file:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise ValueError("La descarga excede el tamaño esperado.")
            digest.update(chunk)
            file.write(chunk)
    if digest.hexdigest() != expected:
        raise ValueError("La descarga de go2rtc o Go no coincide con la versión verificada.")


def unpack(archive, directory):
    root = directory.resolve()
    with tar_open(archive, "r:gz") as bundle:
        entries = bundle.getmembers()
        for item in entries:
            target = root / item.name
            if (not target.resolve().is_relative_to(root) or not (item.isfile() or item.isdir())
                    or item.mode & 0o7000):
                raise ValueError("El archivo descargado tiene un contenido inesperado.")
        bundle.extractall(root, members=entries)


def build_go2rtc(target, work):
    arch, _ = target
    toolchain, checksum = GO_TOOLCHAINS[arch]
    archive = work / "toolchain.tar.gz"
    download_archive("https://go.dev/dl/" + toolchain, checksum, 100 * 1024**2, archive)
    unpack(archive, work)
    archive.unlink()
    archive = work / "source.tar.gz"
    download_archive(SOURCE_URL, SOURCE_SHA256, 8 * 1024**2, archive)
    unpack(archive, work)
    archive.unlink()
    output = work / "go2rtc-patched"
    result = subprocess.run(
        [str(work / "go/bin/go"), "build", "-mod=readonly", "-buildvcs=false", "-trimpath",
         "-p", "2" if arch == "arm64" else "1", "-o", str(output), "."],
        cwd=work / f"go2rtc-{REVISION}", env=build_environment(work, target),
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=1200,
    )
    if result.returncode or not output.is_file():
        raise ValueError("No se pudo compilar el go2rtc con movimiento. Comprueba el espacio libre y la conexión a Internet.")
    output.chmod(0o700)
    return output


class Go2RTCInstall:
    def __init__(self, simulate=False):
        self.simulate = simulate
        self.simulated_ready = False
        self.directory = Path.home() / ".local/share/upic/go2rtc"
        self.binary = self.directory / "go2rtc"
        config_home = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        self.unit = config_home / "systemd/user" / SERVICE
        self.lock = Lock()

    @staticmethod
    def systemctl(*args):
        return subprocess.run(
            ["systemctl", "--user", *args], stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8,
        ).returncode == 0

    @staticmethod
    def port_in_use():
        try:
            with socket.create_connection(("127.0.0.1", 1984), timeout=0.25):
                return True
        except OSError:
            return False

    @staticmethod
    def responds():
        connection = http.client.HTTPConnection("127.0.0.1", 1984, timeout=0.5)
        try:
            connection.request("GET", "/")
            return connection.getresponse().status == 200
        except (OSError, http.client.HTTPException):
            return False
        finally:
            connection.close()

    @staticmethod
    def supports_ptz():
        connection = http.client.HTTPConnection("127.0.0.1", 1984, timeout=0.5)
        try:
            connection.request("GET", "/api/xiaomi/motor")
            response = connection.getresponse()
            return response.status == 405 and response.read(64).strip() == b"POST only"
        except (OSError, http.client.HTTPException):
            return False
        finally:
            connection.close()

    def verified_binary(self):
        try:
            expected = (self.directory / "go2rtc.build").read_text(encoding="ascii").strip()
            return expected == f"{REVISION} {hashlib.sha256(self.binary.read_bytes()).hexdigest()}"
        except (OSError, UnicodeError):
            return False

    def status(self, demo):
        result = {"version": VERSION, "simulated": self.simulate}
        if demo:
            return {**result, "state": "demo"}
        if not self.lock.acquire(blocking=False):
            return {**result, "state": "installing"}
        try:
            if self.simulate:
                state = "ready" if self.simulated_ready else "available"
            elif not raspberry_target() or not shutil.which("systemctl"):
                state = "unsupported"
            elif self.unit.is_file() and self.systemctl("is-active", SERVICE):
                state = "ready" if self.responds() and self.systemctl("is-enabled", SERVICE) else "stopped"
            elif self.port_in_use():
                state = "occupied"
            else:
                state = "stopped" if self.binary.is_file() else "available"
            update = state == "ready" and not self.simulate and not self.supports_ptz()
            return {**result, "state": state, "needsUpdate": update}
        except (OSError, subprocess.SubprocessError):
            return {**result, "state": "unavailable"}
        finally:
            self.lock.release()

    def configure(self):
        config = self.directory / "go2rtc.yaml"
        try:
            with config.open("xb") as file:
                config.chmod(0o600)
                file.write(CONFIG)
        except FileExistsError:
            pass
        self.unit.parent.mkdir(parents=True, exist_ok=True)
        try:
            with self.unit.open("x", encoding="utf-8") as file:
                file.write(UNIT)
        except FileExistsError:
            pass

    def start_patched(self, active):
        if not self.systemctl("daemon-reload") or not self.systemctl("restart" if active else "start", SERVICE):
            raise ValueError("El servicio de go2rtc no pudo arrancar.")
        deadline = monotonic() + 8
        while not (self.responds() and self.supports_ptz()):
            if monotonic() >= deadline:
                raise ValueError("El servidor no respondió con la API de movimiento en el puerto 1984.")
            sleep(0.25)
        if not self.systemctl("enable", SERVICE):
            raise ValueError("No se pudo activar el arranque de go2rtc con el usuario.")

    def install_patched(self, target, active):
        with TemporaryDirectory(prefix="build-", dir=self.directory) as temporary:
            work = Path(temporary)
            patched = build_go2rtc(target, work)
            stamp = work / "go2rtc.build"
            stamp.write_text(f"{REVISION} {hashlib.sha256(patched.read_bytes()).hexdigest()}\n", encoding="ascii")
            previous = work / "go2rtc.previous"
            if self.binary.is_file():
                shutil.copy2(self.binary, previous)
            patched.replace(self.binary)
            try:
                self.start_patched(active)
                if previous.is_file():
                    # Preserve the last working executable beside the service.
                    shutil.copy2(previous, self.directory / "go2rtc.previous")
                stamp.replace(self.directory / "go2rtc.build")
            except (OSError, ValueError, subprocess.SubprocessError):
                if previous.is_file():
                    previous.replace(self.binary)
                else:
                    self.binary.unlink(missing_ok=True)
                recovered = self.systemctl("restart" if active else "stop", SERVICE)
                if active and not recovered:
                    raise ValueError("Se restauró el ejecutable anterior, pero su servicio no pudo reiniciarse.") from None
                raise

    def install(self):
        if not self.lock.acquire(blocking=False):
            raise BlockingIOError("Ya hay una instalación de go2rtc en curso.")
        try:
            if self.simulate:
                self.simulated_ready = True
                return
            target = raspberry_target()
            if target is None or not shutil.which("systemctl"):
                raise ValueError("Instala go2rtc desde Upic en la Raspberry Pi con el usuario del escritorio.")
            if not self.systemctl("show-environment"):
                raise ValueError("El servicio de usuario no está disponible. Abre Upic desde el escritorio de la Pi.")
            active = self.unit.is_file() and self.systemctl("is-active", SERVICE)
            if not active and self.port_in_use():
                raise ValueError("El puerto 1984 ya está ocupado. Si go2rtc está funcionando, añade su URL como conexión.")
            if active and self.responds() and self.supports_ptz():
                if not self.systemctl("enable", SERVICE):
                    raise ValueError("go2rtc está activo, pero no se pudo activar su arranque con el usuario.")
                return
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.directory.chmod(0o700)
            self.configure()
            if self.verified_binary():
                try:
                    self.start_patched(active)
                except (OSError, ValueError, subprocess.SubprocessError):
                    if not active:
                        self.systemctl("stop", SERVICE)
                    raise
            else:
                self.install_patched(target, active)
        except (OSError, subprocess.SubprocessError, TarError):
            raise ValueError("No se pudo instalar go2rtc. Comprueba Internet y los permisos del usuario de la Pi.") from None
        finally:
            self.lock.release()
