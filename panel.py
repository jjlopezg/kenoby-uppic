"""Local touchscreen dashboard. Run with Python 3.10+."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from threading import Lock
from urllib.parse import urlsplit
import webbrowser


ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/panel.css": ("panel.css", "text/css"),
    "/panel.js": ("panel.js", "text/javascript"),
}
LINKS = {"youtube": "https://www.youtube.com/", "spotify": "https://open.spotify.com/"}


def miot_request(config, on=None):
    from miio.miot_device import MiotDevice

    client = MiotDevice(config["host"], os.environ[config["token_env"]], timeout=2)
    siid, piid = config["siid"], config["piid"]
    response = (client.get_property_by(siid, piid) if on is None
                else client.set_property_by(siid, piid, on))
    result = response[0]
    if result["code"] != 0:
        raise ValueError(f"MIoT respondió con código {result['code']}")
    return result["value"] if on is None else on


class Panel:
    def __init__(self, config, config_dir, demo, allow_shutdown=False):
        self.config = config
        self.config_dir = config_dir
        self.demo = demo
        self.allow_shutdown = allow_shutdown
        self.devices = {device["id"]: device for device in config["devices"]}
        self.sensors = config["sensors"]
        self.demo_power = {key: bool(device.get("demo_on"))
                           for key, device in self.devices.items()}
        self.device_locks = {key: Lock() for key in self.devices}
        self.pool = ThreadPoolExecutor(max_workers=8)

    def power(self, key, on=None):
        with self.device_locks[key]:
            device = self.devices[key]
            if self.demo:
                if on is not None:
                    self.demo_power[key] = on
                return self.demo_power[key]
            if device.get("driver") == "yeelight":
                from yeelight import Bulb

                bulb = Bulb(device["host"], effect="sudden")
                try:
                    if on is not None:
                        (bulb.turn_on if on else bulb.turn_off)()
                    return bulb.get_properties(["power"])["power"] == "on"
                finally:
                    bulb.close()
            return bool(miot_request(device, on)) if device.get("driver") == "miot" else None

    def describe_device(self, key):
        config = self.devices[key]
        result = {field: config[field] for field in ("id", "label", "kind")}
        try:
            result["on"] = self.power(key)
            result["status"] = "Sin configurar" if result["on"] is None else ""
        except Exception as error:
            print(f"{key}: {type(error).__name__}", flush=True)
            result.update(on=None, status="Sin conexión")
        return result

    def describe_sensor(self, sensor):
        result = {field: sensor[field] for field in ("label", "unit", "icon")}
        value = None
        try:
            if self.demo:
                value = sensor.get("demo_value")
            elif sensor.get("driver") == "miot":
                value = miot_request(sensor)
            elif sensor.get("driver") == "cpu":
                value = int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000
            elif sensor.get("driver") == "json":
                source = self.config_dir / sensor["file"]
                value = json.loads(source.read_text(encoding="utf-8"))[sensor["key"]]
            result["value"] = None if value is None else round(float(value), 1)
        except Exception:
            result["value"] = None
        return result

    def snapshot(self):
        sensors = [self.pool.submit(self.describe_sensor, sensor) for sensor in self.sensors]
        devices = list(self.pool.map(self.describe_device, self.devices))
        return {"demo": self.demo, "sensors": [sensor.result() for sensor in sensors],
                "devices": devices, "spaces": self.config.get("spaces"),
                "cameras": [self.describe_camera(camera) for camera in self.config.get("cameras", [])]}

    @staticmethod
    def describe_camera(camera):
        source = urlsplit(camera.get("viewer", ""))
        usable = (source.scheme in ("http", "https") and bool(source.hostname)
                  and source.username is None and source.password is None)
        return {"id": camera["id"], "label": camera["label"],
                "viewer": source.geturl() if usable else None}

    def shutdown(self):
        if self.demo:
            return {"demo": True}
        if not self.allow_shutdown or not sys.platform.startswith("linux"):
            raise PermissionError("El apagado debe habilitarse al iniciar el panel en Linux.")
        systemctl = shutil.which("systemctl")
        if not systemctl:
            raise FileNotFoundError("systemctl no está disponible.")
        subprocess.run([systemctl, "--no-ask-password", "poweroff"],
                       stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=5)
        return {"demo": False}

    def wifi(self, scan=False):
        if self.demo:
            return {"networks": [{"name": "Casa (demo)", "signal": 84, "active": True},
                                 {"name": "Taller (demo)", "signal": 61, "active": False}]}
        nmcli = shutil.which("nmcli")
        if not nmcli:
            raise FileNotFoundError("NetworkManager no está disponible.")
        command = [nmcli, "-t", "-e", "yes", "-f", "IN-USE,SSID,SIGNAL", "device",
                   "wifi", "list", "--rescan", "yes" if scan else "no"]
        result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8",
                                errors="replace", timeout=12, check=True)
        networks = {}
        for line in result.stdout.splitlines():
            active, _, rest = line.partition(":")
            name, _, signal = rest.rpartition(":")
            name = re.sub(r"\\([:\\])", r"\1", name)
            if name and signal.isdecimal():
                candidate = {"name": name, "signal": int(signal), "active": active == "*"}
                previous = networks.get(name)
                if not previous or (candidate["active"], candidate["signal"]) > (previous["active"], previous["signal"]):
                    networks[name] = candidate
        return {"networks": sorted(networks.values(), key=lambda net: (not net["active"], -net["signal"]))}

    def launch(self, app):
        commands = self.config.get("apps", {})
        if app == "wifi":
            if self.demo:
                return
            command = commands.get("wifi") or ["nm-connection-editor"]
        elif app == "ictest":
            command = commands.get("ictest") or ["t48-programmer"]
        else:
            browser = commands.get("browser") or [
                next((name for name in ("chromium", "chromium-browser", "google-chrome",
                                        "msedge") if shutil.which(name)), "")
            ]
            command = list(browser)
            if app in LINKS:
                command.append(LINKS[app])
        executable = shutil.which(command[0]) if command and command[0] else None
        if not executable:
            raise FileNotFoundError("Configura el ejecutable en config.json.")
        subprocess.Popen([executable, *command[1:]], cwd=self.config_dir,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)


class Handler(BaseHTTPRequestHandler):
    def __init__(self, *args, panel, **kwargs):
        self.panel = panel
        super().__init__(*args, **kwargs)

    def respond(self, status, data, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def reply(self, status, data):
        self.respond(status, json.dumps(data, ensure_ascii=False).encode(), "application/json")

    def local_request(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return self.headers.get("Host") in (host, f"localhost:{self.server.server_port}")

    def do_GET(self):
        if not self.local_request():
            return self.reply(403, {"error": "Acceso local únicamente"})
        path = urlsplit(self.path).path
        if path == "/api/panel":
            return self.reply(200, self.panel.snapshot())
        if path == "/api/wifi":
            try:
                return self.reply(200, self.panel.wifi())
            except (OSError, subprocess.SubprocessError):
                return self.reply(503, {"error": "No se pudo consultar NetworkManager."})
        if path not in ASSETS:
            return self.reply(404, {"error": "Página no encontrada"})
        filename, mime = ASSETS[path]
        self.respond(200, (ROOT / filename).read_bytes(), mime)

    def do_POST(self):
        if (not self.local_request()
                or self.headers.get("Origin") != f"http://{self.headers.get('Host')}"):
            return self.reply(403, {"error": "Solo se admiten órdenes desde este panel"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, UnicodeError):
            return self.reply(400, {"error": "Solicitud no válida"})
        path = urlsplit(self.path).path
        try:
            if path == "/api/power":
                key = data.get("id")
                if not isinstance(key, str) or type(data.get("on")) is not bool:
                    return self.reply(400, {"error": "Dispositivo o estado no válido"})
                if key not in self.panel.devices:
                    return self.reply(404, {"error": "Dispositivo no disponible"})
                on = self.panel.power(key, data["on"])
                if on is None:
                    return self.reply(409, {"error": "Dispositivo sin configurar"})
                return self.reply(200, {"on": on})
            if path == "/api/launch" and data.get("app") in ("ictest", "browser", "wifi", *LINKS):
                self.panel.launch(data["app"])
                return self.reply(200, {"ok": True})
            if path == "/api/shutdown" and data.get("confirm") is True:
                return self.reply(200, self.panel.shutdown())
            if path == "/api/wifi/scan":
                return self.reply(200, self.panel.wifi(scan=True))
        except PermissionError as error:
            return self.reply(403, {"error": str(error)})
        except FileNotFoundError as error:
            return self.reply(503, {"error": str(error)})
        except Exception as error:
            print(f"{path}: {type(error).__name__}", flush=True)
            return self.reply(502, {"error": "No se pudo completar la operación"})
        self.reply(404, {"error": "Acción no disponible"})

    def log_message(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    parser.add_argument("--demo", action="store_true", help="Simular sensores y dispositivos")
    parser.add_argument("--allow-shutdown", action="store_true", help="Permitir apagar el equipo desde el panel")
    parser.add_argument("--open-browser", action="store_true", help="Abrir el panel en el navegador")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    has_config = args.config.is_file()
    config_path = (args.config if has_config else ROOT / "config.example.json").resolve()
    config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    panel = Panel(config, config_path.parent, args.demo or not has_config, args.allow_shutdown)
    with ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, panel=panel)) as server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"kenoby&uppic: {url}", flush=True)
        if args.open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            panel.pool.shutdown()


if __name__ == "__main__":
    main()
