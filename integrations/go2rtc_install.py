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
from tempfile import NamedTemporaryFile
from threading import Lock
from time import monotonic, sleep
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener


VERSION = "1.11.0"
HOST = "http://127.0.0.1:1984"
SERVICE = "upic-go2rtc.service"
ASSETS = {
    "arm64": ("go2rtc_linux_arm64", "876cb62cd9140e8bb21db02b4539d44aed5b565bc24996cb94f8b9e87ea035f0"),
    "armhf": ("go2rtc_linux_arm", "f201654cb8ef20fbad5b7ab9b2c92255e985a91d1b9fc43ce49cd00cbfc180cc"),
    "armv6": ("go2rtc_linux_armv6", "e13bdc5f477b3c11f1d3168094ce6a6005f17438934e8d74dbf3c90d4eebdb9f"),
}
DOWNLOAD_HOSTS = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"}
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


def raspberry_asset():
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
        return ASSETS["armv6"]
    if machine == "aarch64" and sys.maxsize > 2**32:
        return ASSETS["arm64"]
    return ASSETS["armhf"] if machine.startswith(("armv7", "armv8")) or machine == "aarch64" else None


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

    def status(self, demo):
        result = {"version": VERSION, "simulated": self.simulate}
        if demo:
            return {**result, "state": "demo"}
        if not self.lock.acquire(blocking=False):
            return {**result, "state": "installing"}
        try:
            if self.simulate:
                state = "ready" if self.simulated_ready else "available"
            elif not raspberry_asset() or not shutil.which("systemctl"):
                state = "unsupported"
            elif self.unit.is_file() and self.systemctl("is-active", SERVICE):
                state = "ready" if self.responds() and self.systemctl("is-enabled", SERVICE) else "stopped"
            elif self.port_in_use():
                state = "occupied"
            else:
                state = "stopped" if self.binary.is_file() else "available"
            return {**result, "state": state}
        except (OSError, subprocess.SubprocessError):
            return {**result, "state": "unavailable"}
        finally:
            self.lock.release()

    def download(self, asset):
        filename, expected = asset
        url = f"https://github.com/AlexxIT/go2rtc/releases/download/v{VERSION}/{filename}"
        opener = build_opener(ProxyHandler({}), ReleaseRedirect)
        temporary = None
        try:
            with opener.open(url, timeout=15) as response:
                data = response.read(12 * 1024 * 1024 + 1)
            if len(data) > 12 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != expected:
                raise ValueError("La descarga de go2rtc no coincide con la versión verificada.")
            with NamedTemporaryFile(dir=self.directory, delete=False) as file:
                temporary = Path(file.name)
                file.write(data)
            temporary.chmod(0o700)
            temporary.replace(self.binary)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    def install(self):
        if not self.lock.acquire(blocking=False):
            raise BlockingIOError("Ya hay una instalación de go2rtc en curso.")
        try:
            if self.simulate:
                self.simulated_ready = True
                return
            asset = raspberry_asset()
            if asset is None or not shutil.which("systemctl"):
                raise ValueError("Instala go2rtc desde Upic en la Raspberry Pi con el usuario del escritorio.")
            if not self.systemctl("show-environment"):
                raise ValueError("El servicio de usuario no está disponible. Abre Upic desde el escritorio de la Pi.")
            active = self.unit.is_file() and self.systemctl("is-active", SERVICE)
            if not active and self.port_in_use():
                raise ValueError("El puerto 1984 ya está ocupado. Si go2rtc está funcionando, añade su URL como conexión.")
            if active and self.responds():
                if not self.systemctl("enable", SERVICE):
                    raise ValueError("go2rtc está activo, pero no se pudo activar su arranque con el usuario.")
                return
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.directory.chmod(0o700)
            if not self.binary.is_file() or hashlib.sha256(self.binary.read_bytes()).hexdigest() != asset[1]:
                self.download(asset)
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
            if not self.systemctl("daemon-reload") or not self.systemctl("start", SERVICE):
                raise ValueError("El servicio de go2rtc no pudo arrancar.")
            deadline = monotonic() + 8
            while not self.responds():
                if monotonic() >= deadline:
                    if not active:
                        self.systemctl("stop", SERVICE)
                    raise ValueError("go2rtc arrancó pero su visor no respondió en el puerto 1984.")
                sleep(0.25)
            if not self.systemctl("enable", SERVICE):
                raise ValueError("go2rtc está activo, pero no se pudo activar su arranque con el usuario.")
        except (OSError, subprocess.SubprocessError):
            raise ValueError("No se pudo instalar go2rtc. Comprueba Internet y los permisos del usuario de la Pi.") from None
        finally:
            self.lock.release()
