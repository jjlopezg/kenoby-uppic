"""Local touchscreen dashboard. Run with Python 3.10+."""

import argparse
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import contextmanager
from dataclasses import dataclass
import csv
from datetime import datetime, timezone
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_interface
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
from threading import Condition, Event, Lock, Thread
from time import monotonic
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
import webbrowser
from copy import deepcopy

from integrations import (
    CONNECTION_PROVIDERS, DRIVERS, card_type, connection_provider_id, device_kinds, device_types,
    bluetooth, miot, plugin_connection_id, programs, shelly, tuya, xiaomi_ble,
)
from integrations.lighting import choice, color, setting_value, slider
from integrations.outlet import plug_setting_value
from integrations import go2rtc_install
import voice
import weather
from power import DisplayPower
from voice_local import LocalVoice
from sensor_history import ENERGY_UNITS, PERIODS, SAMPLE_SECONDS, SensorHistory, energy_key, source_id
from system_resources import SystemResources


ROOT = Path(__file__).resolve().parent
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
ASSETS = {
    "/": ("index.html", "text/html"),
    "/panel.css": ("panel.css", "text/css"),
    "/panel.js": ("panel.js", "text/javascript"),
    "/weather.js": ("weather.js", "text/javascript"),
    "/power.js": ("power.js", "text/javascript"),
    "/cameras": ("camera-monitor.html", "text/html"),
    "/camera-monitor.js": ("camera-monitor.js", "text/javascript"),
    "/appearance.js": ("appearance.js", "text/javascript"),
    "/scenes.js": ("scenes.js", "text/javascript"),
    "/voice.js": ("voice.js", "text/javascript"),
    "/upic.js": ("upic.js", "text/javascript"),
    "/voice-worklet.js": ("voice-worklet.js", "text/javascript"),
    "/touch-keyboard.js": ("touch-keyboard.js", "text/javascript"),
    "/sensor-history.js": ("sensor-history.js", "text/javascript"),
    "/multimedia.css": ("multimedia.css", "text/css"),
    "/multimedia.js": ("multimedia.js", "text/javascript"),
    "/spotify": ("spotify.html", "text/html"),
    "/spotify/callback": ("spotify.html", "text/html"),
    "/spotify.js": ("spotify.js", "text/javascript"),
    "/spotify.css": ("spotify.css", "text/css"),
}
LINKS = {"youtube": "https://www.youtube.com/", "spotify": "https://open.spotify.com/"}
PANEL_READ_BUDGET = 0.350
PANEL_READ_MAX_AGE = 7
OFFLINE_RETRY_SECONDS = (15, 30, 60, 120)
DIAGNOSTIC_OPERATIONS = {
    "/api/panel": "Estado del panel",
    "/api/sensors/history": "Historial de sensores",
    "/api/energy/history": "Historial de consumo",
    "/api/voice": "Configuración de voz",
    "/api/voice/key": "Guardar la clave de voz",
    "/api/voice/command": "Procesar una orden de voz",
    "/api/voice/prepare": "Preparar voz local",
    "/api/voice/speech": "Leer una respuesta de voz",
    "/api/network": "Estado de la red",
    "/api/wifi": "Consultar Wi-Fi",
    "/api/wifi/scan": "Buscar redes Wi-Fi",
    "/api/bluetooth": "Estado de Bluetooth",
    "/api/volume": "Volumen",
    "/api/launch": "Abrir un programa",
    "/api/shortcuts/program/choose": "Seleccionar un programa",
    "/api/shortcuts/program/run": "Ejecutar un programa",
    "/api/integrations": "Configurar o consultar integraciones",
    "/api/integrations/test": "Probar un dispositivo guardado",
    "/api/integrations/discover": "Buscar dispositivos",
    "/api/integrations/identify": "Consultar el modelo de un dispositivo",
    "/api/integrations/browse": "Consultar los dispositivos de una conexión",
    "/api/connections": "Guardar una conexión",
    "/api/go2rtc": "Instalar o consultar go2rtc",
    "/api/cameras/ptz": "Mover la cámara",
    "/api/devices/preview": "Probar la conexión del dispositivo",
    "/api/devices/card": "Consultar o controlar una tarjeta",
    "/api/power": "Cambiar el encendido de un dispositivo",
    "/api/light": "Consultar o ajustar una luz",
    "/api/plug": "Consultar o ajustar un enchufe",
    "/api/system": "Información de la Pi",
    "/api/shutdown": "Apagar el equipo",
}
DIAGNOSTIC_HINTS = {
    "/api/integrations/identify": "Comprueba la IP y el token del dispositivo.",
    "/api/devices/preview": "Comprueba los datos de conexión y que el equipo esté disponible.",
    "/api/integrations/discover": "Comprueba la red local o el adaptador Bluetooth, según el método elegido.",
    "/api/voice/command": "Revisa el estado del motor de voz y del asistente seleccionado en Ajustes → Voz.",
    "/api/wifi": "Comprueba que NetworkManager esté disponible.",
    "/api/wifi/scan": "Comprueba el adaptador Wi-Fi y NetworkManager.",
}
BROWSER_DIAGNOSTICS = {
    "microphone-denied": ("Voz", "El navegador rechazó el acceso al micrófono. Revisa el permiso del sitio."),
    "microphone-unavailable": ("Voz", "No se pudo usar el micrófono. Revisa la conexión y el dispositivo seleccionado."),
    "scene-incomplete": ("Escenas", "Una escena quedó incompleta. Revisa el estado de los dispositivos incluidos."),
}


def secret_field(field):
    return field.get("secret") or field.get("type") == "password"


def replacement_driver(device):
    return miot.ID if device.get("driver") == "xiaomi_home" else None


def check_device_mode(data, existing, new_kind):
    previous = existing.get("driver")
    target = data["plugin"]
    explicit = "previous_driver" in data
    if explicit and (not existing or data["previous_driver"] != previous):
        raise ValueError("La conexión cambió. Vuelve a abrir la ficha del dispositivo.")
    if not existing or previous == target:
        return False
    if not explicit and replacement_driver(existing) != target:
        raise ValueError("El dispositivo pertenece a otra integración.")
    old_kind = existing["kind"]
    if old_kind != new_kind and (old_kind != "device" or new_kind == "camera"):
        raise ValueError("El nuevo modo debe admitir el tipo de dispositivo guardado.")
    return True


def default_browser():
    for name in ("chromium", "chromium-browser", "google-chrome", "msedge", "chrome"):
        path = shutil.which(name)
        if path:
            return path
    if sys.platform == "win32":
        for root in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            if not os.environ.get(root):
                continue
            for name in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
                path = Path(os.environ[root]) / name
                if path.is_file():
                    return str(path)
    return ""


def chromium_kiosk_command(browser, url, setup):
    data_home = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    profile = data_home / "upic" / "chromium"
    command = [browser, f"--user-data-dir={profile}", "--no-first-run",
               "--autoplay-policy=no-user-gesture-required"]
    if not setup:
        command.extend(("--kiosk", "--noerrdialogs", "--hide-crash-restore-bubble"))
    return [*command, url]


class ReadingDeferred(Exception):
    """A background read yielded the device to an interactive request."""


class DeviceLock:
    def __init__(self):
        self.ready = Condition()
        self.busy = False
        self.waiting = 0

    @contextmanager
    def hold(self, background=False):
        with self.ready:
            if background:
                if self.busy or self.waiting:
                    raise ReadingDeferred
            else:
                self.waiting += 1
                try:
                    self.ready.wait_for(lambda: not self.busy)
                finally:
                    self.waiting -= 1
            self.busy = True
        try:
            yield
        finally:
            with self.ready:
                self.busy = False
                self.ready.notify_all()


@dataclass
class CachedReading:
    value: dict
    retry_at: float
    failures: int


class PanelReadings:
    def __init__(self, executor):
        self.executor = executor
        self.lock = Lock()
        self.cache = {}
        self.running = {}
        self.last_seen = {}

    def invalidate(self, device=None, *, keep_last_seen=False):
        with self.lock:
            for key in self.cache.keys() | self.running.keys() | self.last_seen.keys():
                if device is None or key[0] == device:
                    self.cache.pop(key, None)
                    if not keep_last_seen:
                        self.last_seen.pop(key, None)
                    future = self.running.pop(key, None)
                    if future is not None:
                        future.cancel()

    def backing_off(self, key):
        with self.lock:
            cached = self.cache.get(key)
            return bool(cached and cached.failures and cached.retry_at > monotonic())

    def collect(self, items, run):
        with self.lock:
            now = monotonic()
            outstanding = []
            for key, fallback, read in items:
                self.finish(key)
                cached = self.cache.get(key)
                if (cached is None or cached.retry_at <= now) and key not in self.running:
                    self.running[key] = self.executor.submit(run, read, fallback)
                if key in self.running:
                    outstanding.append(self.running[key])
        if outstanding:
            wait(outstanding, timeout=PANEL_READ_BUDGET)
        with self.lock:
            rows = []
            pending = False
            for key, fallback, _ in items:
                deferred = self.finish(key)
                cached = self.cache.get(key)
                loading = deferred or key in self.running or cached is None
                pending |= loading
                if cached is not None:
                    rows.append(cached.value)
                else:
                    rows.append({**fallback, "loading": True})
            return rows, pending

    def finish(self, key):
        future = self.running.get(key)
        if future is not None and future.done():
            del self.running[key]
            finished_at, observed_at, value = future.result()
            if value is None:
                return True
            failures = 0
            delay = PANEL_READ_MAX_AGE
            if value.get("offline"):
                previous = self.cache.get(key)
                failures = min((previous.failures if previous else 0) + 1, len(OFFLINE_RETRY_SECONDS))
                delay = OFFLINE_RETRY_SECONDS[failures - 1]
                if key in self.last_seen:
                    value = {**value, "lastSeen": self.last_seen[key]}
            elif (value.get("on") is not None or value.get("value") is not None
                  or value.get("cardType", {}).get("view") == "actions"
                  and value.get("status") not in (None, "No disponible", "Sin configurar")):
                self.last_seen[key] = observed_at
            self.cache[key] = CachedReading(value, finished_at + delay, failures)
        return False


class Panel:
    def __init__(self, config, config_dir, demo, allow_shutdown=False, config_path=None, *,
                 switchable=False, simulate_go2rtc=False, kiosk=False):
        self.config = config
        self.config_dir = config_dir
        self.demo = demo
        self.allow_shutdown = allow_shutdown
        self.config_path = config_path
        self.switchable = switchable
        self.mode_lock = Lock()
        self.mode_revision = 0
        self.active_requests = 0
        self.config_lock = Lock()
        self.connection_lock = Lock()
        self.discovery_lock = Lock()
        self.program_picker_lock = Lock()
        self.voice_lock = Lock()
        self.local_voice = LocalVoice(config_dir)
        self.diagnostic_lock = Lock()
        self.diagnostics = OrderedDict()
        self.record_event("info", "Sistema", f"Upic {VERSION} iniciado.")
        self.sensor_history = SensorHistory(config_dir / ".sensor-history.sqlite3")
        self.system_resources = SystemResources()
        self.display_power = DisplayPower(kiosk)
        self.history_wake = Event()
        self.ble = xiaomi_ble.Scanner()
        self.go2rtc = go2rtc_install.Go2RTCInstall(simulate_go2rtc)
        self.devices = {device["id"]: device for device in config["devices"]}
        self.cameras = {camera["id"]: camera for camera in config.get("cameras", [])}
        self.connections = {item["id"]: item for item in config.get("integration_connections", [])}
        self.demo_file = config_dir / ".demo-integrations.json" if demo and config_path and not switchable else None
        if self.demo_file and self.demo_file.is_file():
            saved = json.loads(self.demo_file.read_text(encoding="utf-8"))
            self.devices.update((item["id"], item) for item in saved.get("devices", []))
            self.cameras.update((item["id"], item) for item in saved.get("cameras", []))
            removed = set(saved.get("removed_devices", []))
            for key in removed:
                if key.startswith("camera:"):
                    self.cameras.pop(key[len("camera:"):], None)
                else:
                    self.devices.pop(key, None)
            if config.get("spaces") is not None:
                self.config = {**config, "spaces": [
                    {**space, "cards": [card for card in space["cards"] if card not in removed]}
                    for space in config["spaces"]
                ]}
            self.connections.update((item["id"], item) for item in saved.get("integration_connections", []))
        self.demo_power = {key: bool(device.get("demo_on"))
                           for key, device in self.devices.items()}
        self.demo_light_settings = {}
        self.demo_plug_settings = {}
        self.demo_card_settings = {}
        self.device_locks = {key: DeviceLock() for key in self.devices}
        self.pool = ThreadPoolExecutor(max_workers=8)
        self.panel_readings = PanelReadings(self.pool)

    @property
    def sensors(self):
        fixed = [sensor for sensor in self.config["sensors"]
                 if self.demo or (sensor.get("driver") and not sensor.get("demo_only"))]
        with self.config_lock:
            devices = [item for item in self.devices.values() if item.get("driver") == xiaomi_ble.ID]
        return fixed + [
            {"id": f"{device['id']}:{metric}", "label": f"{device['label']} · {caption}", "unit": unit,
             "icon": icon, "driver": xiaomi_ble.ID, "device_id": device["id"], "metric": metric,
             "address": device["address"], "history_key": f"{device['id']}:{device['address']}:{metric}",
             "demo_value": xiaomi_ble.DEMO_VALUES[metric], "show_in_header": False}
            for device in devices for metric, (caption, unit, icon) in xiaomi_ble.METRICS.items()
            if metric != "battery" or metric in device.get("measurements", ())
        ]

    @property
    def mode(self):
        return "demo" if self.demo else "real"

    def record_event(self, level, area, message, status=None):
        # Only pass application-defined messages, never request data or exception text.
        with self.diagnostic_lock:
            key = (self.mode, level, area, message, status)
            entry = self.diagnostics.pop(key, {})
            self.diagnostics[key] = {
                "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "mode": key[0], "level": level, "area": area, "message": message,
                "status": status, "count": entry.get("count", 0) + 1,
            }
            if len(self.diagnostics) > 150:
                self.diagnostics.popitem(last=False)

    def diagnostic_snapshot(self):
        with self.diagnostic_lock:
            return {"events": list(reversed(self.diagnostics.values()))}

    def change_mode(self, mode, previous):
        with self.mode_lock:
            if not self.switchable or mode not in ("demo", "real"):
                raise ValueError("Selecciona Demo o Real.")
            if previous != self.mode:
                raise BlockingIOError("El modo ya ha cambiado. Recarga el panel.")
            if self.mode == mode:
                return
            if self.active_requests:
                raise BlockingIOError("Hay una operación en curso. Espera a que termine y vuelve a intentarlo.")
            self.demo = mode == "demo"
            self.mode_revision += 1
            self.panel_readings.invalidate()
            if self.demo:
                self.ble.keep_until = 0
            self.record_event("info", "Sistema", "Modo del panel cambiado.")
            self.history_wake.set()

    def read_configuration(self):
        if self.switchable and not self.config_path.exists():
            return deepcopy(self.config)
        return json.loads(self.config_path.read_text(encoding="utf-8-sig"))

    def require_real_connection(self):
        if self.switchable and self.demo:
            raise ValueError("Cambia a modo Real para guardar una conexión de tu red.")

    @contextmanager
    def invalidate_device_after(self, key, changing):
        try:
            yield
        finally:
            if changing:
                self.panel_readings.invalidate(key, keep_last_seen=True)

    def power(self, key, on=None, *, background=False):
        lock = self.device_locks.get(key)
        if lock is None:
            return None
        with lock.hold(background), self.invalidate_device_after(key, on is not None):
            device = self.devices.get(key)
            if device is None or self.device_card_type(device).get("view") in ("viewer", "actions", "sensor"):
                return None
            if self.demo:
                if on is not None:
                    self.demo_power[key] = on
                return self.demo_power[key]
            integration = DRIVERS.get(device.get("driver"))
            if integration:
                if callable(getattr(integration, "credentials", None)):
                    return integration.power(device, on, self.device_credentials(device))
                return integration.power(device, on)
            return None

    def light_controls(self, key, change=None):
        return self.device_controls("light", key, change)

    @staticmethod
    def device_card_type(device):
        return card_type(device.get("kind"), DRIVERS.get(device.get("driver"))) or {}

    def card_controls(self, key, action=None, confirmed=False, *, background=False):
        lock = self.device_locks.get(key) if isinstance(key, str) else None
        if lock is None:
            return None
        with lock.hold(background), self.invalidate_device_after(key, action is not None):
            device = self.devices.get(key, {})
            if self.device_card_type(device).get("view") != "actions":
                return None
            plugin = DRIVERS.get(device.get("driver"))
            read = getattr(plugin, "card_controls", None)
            if not callable(read):
                return {"status": "Sin configurar", "actions": [], "demo": self.demo}
            demo_state = self.demo_card_settings.setdefault(key, {}) if self.demo else None
            credentials = self.device_credentials(device) if not self.demo and callable(getattr(plugin, "credentials", None)) else None
            current = read(device, credentials, demo_state)
            if action is not None:
                supported = next((item for item in current["actions"] if item["id"] == action), None)
                command = getattr(plugin, "card_action", None)
                if supported is None or not callable(command):
                    raise ValueError("Esta acción no está disponible en el estado actual.")
                if supported.get("confirm") and confirmed is not True:
                    raise ValueError("Confirma el movimiento antes de enviar la orden.")
                current = command(device, action, credentials, demo_state)
            return {**current, "demo": self.demo}

    def device_controls(self, kind, key, change=None, *, background=False):
        lock = self.device_locks.get(key) if isinstance(key, str) else None
        if lock is None:
            return None
        with lock.hold(background), self.invalidate_device_after(key, change is not None):
            device = self.devices.get(key, {})
            if device.get("kind") != kind:
                return None
            driver = DRIVERS.get(device.get("driver"))
            controls = getattr(driver, f"{kind}_controls", None)
            if self.demo:
                return self.demo_device_controls(device, change, key)
            if driver is None:
                if change:
                    raise ValueError("Configura el dispositivo en Ajustes.")
                return {"on": None, "controls": {}}
            credentials = self.device_credentials(device) if callable(getattr(driver, "credentials", None)) else None
            if callable(controls):
                return controls(device, change=change, secrets=credentials)
            if change:
                raise ValueError("Esta conexión solo ofrece encendido y apagado.")
            on = driver.power(device, secrets=credentials) if credentials is not None else driver.power(device)
            return {"on": on, "controls": {}}

    def demo_device_controls(self, device, change=None, key=None):
        on = self.demo_power.get(key, False)
        driver, kind, profile = device.get("driver"), device["kind"], device.get("demo_profile")
        options, metrics = {}, {}
        if kind == "plug":
            matter_meter = profile == "matter-meter" or (
                driver == "matter" and device.get("entity") == "switch.enchufe_matter_demo"
            )
            # The Mesa demo card was shipped before it had a metering flag.
            tapo_meter = device.get("demo_meter", (
                key == "enchufe-mesa" and not driver and not profile
                or driver == "tapo" and device.get("host") == "192.0.2.61"
            ))
            if tapo_meter:
                options = {"auto_off": {"type": "toggle", "value": False},
                           "auto_off_minutes": {"type": "number", "value": 30, "min": 1, "max": 1440},
                           "child_lock": {"type": "toggle", "value": False}}
            if matter_meter or driver == shelly.ID:
                metrics = {"power": 24.7 if on else 0, "total": 1.284,
                           "voltage": 230.1, "current": 0.107 if on else 0, "frequency": 50}
            elif tapo_meter:
                metrics = {"power": 38.6 if on else 0, "today": 0.184, "month": 3.275}
            elif driver == tuya.ID:
                metrics = {"power": 24.7 if on else 0, "voltage": 230.1, "current": 0.107 if on else 0}
            if key is not None:
                options = self.demo_plug_settings.setdefault(key, options)
            if change:
                options[change[0]]["value"] = plug_setting_value(options, change)
        elif kind == "light":
            tapo_color = profile == "tapo-color" or (driver == "tapo" and device.get("host") == "192.0.2.62")
            if tapo_color or callable(getattr(DRIVERS.get(driver), "light_controls", None)):
                options.update(brightness=slider(70, 1, 100), temperature=slider(3000, 1700, 6500), color=color(0xFFD19A))
            if tapo_color:
                options.update(preset=choice("Lectura", ["Lectura", "Descanso"]),
                               effect=choice("Sin efecto", ["Sin efecto", "Cambio de color"]))
            if key is not None:
                options = self.demo_light_settings.setdefault(key, options)
            if change:
                value = setting_value(options, change)
                options[change[0]]["value"] = f"#{value:06x}" if change[0] == "color" else value
        return {"on": on, "controls": deepcopy(options), "metrics": metrics, "demo": True}

    def device_credentials(self, device):
        if device.get("connection_id"):
            with self.connection_lock:
                return self.device_credentials(self.connections[device["connection_id"]])
        key = device.get("credential_id")
        if key is None:
            return None
        if not re.fullmatch(r"[a-f0-9]{32}", key):
            raise ValueError("Referencia de credencial no válida.")
        return json.loads((self.config_dir / ".integration-credentials" / key).read_text(encoding="utf-8"))

    def device_summary(self, config):
        result = {field: config[field] for field in ("id", "label", "kind")}
        if config["kind"] == "camera":
            return {**result, "viewer": config.get("viewer")}
        metadata = self.device_card_type(config)
        if metadata.get("view") in ("sensor", "actions"):
            result["cardType"] = metadata
        else:
            result["on"] = None
        return result

    def describe_device(self, key, *, background=False):
        config = self.devices.get(key)
        if config is None:
            return None
        result = self.device_summary(config)
        view = result.get("cardType", {}).get("view")
        if config["kind"] == "camera" or view == "sensor":
            return result
        if view == "actions":
            try:
                status = (self.card_controls(key, background=background) or {}).get("status", "No disponible")
            except ReadingDeferred:
                raise
            except Exception:
                self.record_event("warning", "Dispositivos", "No se pudo leer el estado de una tarjeta de control.")
                return {**result, "status": "Sin conexión", "offline": True}
            return {**result, "status": status}
        try:
            result["on"] = self.power(key, background=background)
            result["status"] = "Sin configurar" if result["on"] is None else ""
        except ReadingDeferred:
            raise
        except Exception:
            self.record_event("warning", "Dispositivos", "Un dispositivo no respondió. Comprueba su alimentación y conexión.")
            result.update(on=None, status="Sin conexión", offline=True)
        return result

    def integrations(self):
        with self.config_lock:
            connections = [{"id": item["id"], "driver": connection_provider_id(item["driver"]),
                            "label": item["label"], "host": item.get("host")}
                           for item in self.connections.values()]
            providers = [{"id": provider.ID, "label": getattr(provider, "CONNECTION_LABEL", provider.LABEL),
                          "fields": provider.CONNECTION_FIELDS} for provider in CONNECTION_PROVIDERS.values()]
            unmanaged = [{"id": item["id"], "label": item["label"], "kind": item["kind"],
                          "driver": item.get("driver"),
                          "replacementDriver": replacement_driver(item),
                          **({"viewer": self.describe_camera(item)["viewer"]} if item["kind"] == "camera" else {})}
                         for item in self.devices.values() if item.get("driver") not in DRIVERS]
            return {"demo": self.demo, "connections": connections, "connectionProviders": providers,
                    "deviceTypes": device_types(),
                    "unmanaged": unmanaged,
                    "cameras": [self.describe_camera(camera) for camera in self.cameras.values()],
                    "plugins": [
                {"id": plugin.ID, "label": plugin.LABEL, "fields": plugin.FIELDS,
                 "kind": plugin.KIND, "deviceKinds": device_kinds(plugin),
                 "connectionDriver": plugin_connection_id(plugin),
                 "alternate": getattr(plugin, "ALTERNATE", None),
                 "documentation": getattr(plugin, "DOCUMENTATION", None),
                 "help": getattr(plugin, "HELP", ""),
                 "browse": callable(getattr(plugin, "browse", None)),
                 "view": plugin.KIND == "camera",
                 "identify": callable(getattr(plugin, "identify", None)),
                 "discovery": callable(getattr(plugin, "discover", None)) or plugin.ID == xiaomi_ble.ID,
                 "transport": "bluetooth" if plugin.ID == xiaomi_ble.ID else "network", "devices": [
                    {"id": key, "label": device["label"], "kind": device["kind"],
                     "connection_id": device.get("connection_id"),
                     **{field["id"]: device.get(field["id"]) for field in plugin.FIELDS
                        if not secret_field(field)}}
                    for key, device in self.devices.items() if device.get("driver") == plugin.ID
                ]}
                for plugin in DRIVERS.values()
            ]}

    def save_demo(self, section, item):
        if not self.demo_file:
            return
        saved = (json.loads(self.demo_file.read_text(encoding="utf-8"))
                 if self.demo_file.is_file() else {})
        self.write_item(saved, self.demo_file, section, item)

    def connection_for(self, data, plugin):
        key = data.get("connection_id")
        if not key:
            return None
        with self.connection_lock:
            connection = self.connections.get(key) if isinstance(key, str) else None
            if connection is None or connection_provider_id(connection["driver"]) != plugin_connection_id(plugin):
                raise ValueError("Selecciona una conexión compatible.")
            if self.demo:
                return {**connection, "secrets": {}}
            return {**connection, "secrets": self.device_credentials(connection)}

    def connection_data(self, data, plugin):
        connection = self.connection_for(data, plugin)
        if connection is None:
            return data
        return {**data, **({"host": connection["host"]} if "host" in connection else {}),
                **(connection["secrets"] or {})}

    def save_connection(self, data):
        self.require_real_connection()
        provider_id, label = data.get("provider", data.get("plugin")), data.get("label")
        provider_id = connection_provider_id(provider_id) if isinstance(provider_id, str) else None
        provider = CONNECTION_PROVIDERS.get(provider_id)
        if provider is None:
            raise ValueError("Selecciona un proveedor de conexión instalado.")
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 45:
            raise ValueError("Introduce un nombre de hasta 45 caracteres.")
        key = data.get("id") or uuid4().hex
        if not isinstance(key, str):
            raise ValueError("Conexión no válida.")
        configure = getattr(provider, "connection_config", None)
        properties = configure(data, self.demo) if configure else {}
        with self.config_lock, self.connection_lock:
            existing = self.connections.get(key)
            if data.get("id") and (existing is None or connection_provider_id(existing["driver"]) != provider_id):
                raise ValueError("La conexión ya no está disponible.")
            if existing and existing.get("host") != properties.get("host"):
                raise ValueError("Para cambiar de controlador, crea otra conexión.")
            item = {**(existing or {}), "id": key, "driver": provider_id, "label": label.strip(), **properties}
            if self.demo:
                self.save_demo("integration_connections", item)
            else:
                config = self.read_configuration()
                changed = any(data.get(field["id"]) for field in provider.CONNECTION_FIELDS if secret_field(field))
                parser = getattr(provider, "credentials", None)
                secrets = parser(data) if callable(parser) and (changed or not existing) else None
                self.write_item(config, self.config_path, "integration_connections", item, secrets)
            self.connections[key] = item
            for device in self.devices.values():
                if device.get("connection_id") == key:
                    self.panel_readings.invalidate(device["id"])
        return {key: value for key, value in item.items() if key != "credential_id"}

    def preview_device(self, data):
        plugin_id = data.get("plugin")
        plugin = DRIVERS.get(plugin_id) if isinstance(plugin_id, str) else None
        if plugin is None:
            raise ValueError("Selecciona una integración instalada.")
        connection = self.connection_for(data, plugin)
        settings = {**data, **({"host": connection["host"]} if connection and "host" in connection else {})}
        device = {"driver": plugin.ID, "kind": plugin.KIND, **plugin.device_config(settings, self.demo)}
        key = data.get("id")
        existing = self.devices.get(key, {}) if isinstance(key, str) else {}
        replacing = check_device_mode(data, existing, device["kind"])
        if plugin.KIND == "camera":
            return {"viewer": device["viewer"], "model": device["model"]}
        if plugin.ID == xiaomi_ble.ID:
            secrets = (xiaomi_ble.credentials(data) if data.get("bindkey") or not existing
                       or existing.get("address") != device["address"] else self.device_credentials(existing))
            readings = xiaomi_ble.DEMO_VALUES if self.demo else self.ble.verify(device["address"], secrets)
            return {"readings": readings, "demo": self.demo}
        action_card = self.device_card_type(device).get("view") == "actions"
        if self.demo:
            if action_card:
                return {**plugin.card_controls(device, demo_state={}), "demo": True}
            return self.demo_device_controls(device)
        parser = getattr(plugin, "credentials", None)
        secrets = None
        if callable(parser):
            changed = any(data.get(field["id"]) for field in plugin.FIELDS if secret_field(field))
            if connection:
                secrets = connection["secrets"]
            elif changed or not existing or replacing or any(
                existing.get(field) != device.get(field) for field in ("host", "device_id")
            ):
                secrets = parser(data)
            else:
                secrets = self.device_credentials(existing)
                device = {**existing, **device}
        validate = getattr(plugin, "validate_device", None)
        if callable(validate):
            validate(device, secrets)
        if action_card:
            return {**plugin.card_controls(device, secrets), "demo": False}
        controls = getattr(plugin, f"{device['kind']}_controls", None)
        if callable(controls):
            state = controls(device, secrets=secrets)
        else:
            on = plugin.power(device, secrets=secrets) if callable(parser) else plugin.power(device)
            state = {"on": on, "controls": {}}
        if type(state.get("on")) is not bool:
            raise OSError("El dispositivo no devolvió un estado de encendido válido.")
        return {**state, "demo": False}

    def discover_integrations(self, plugin_id=None):
        if plugin_id is None:
            plugins = DRIVERS.values()
        else:
            plugin = DRIVERS.get(plugin_id) if isinstance(plugin_id, str) else None
            if plugin is xiaomi_ble:
                rows = ([{"address": xiaomi_ble.DEMO_ADDRESS, "label": "Reloj Xiaomi (demo)", "model": "LYWSD02MMC"}]
                        if self.demo else self.ble.discover())
                return {"devices": [{**row, "plugin": plugin.ID, "pluginLabel": plugin.LABEL} for row in rows],
                        "unavailable": []}
            if not callable(getattr(plugin, "discover", None)):
                raise ValueError("El método de conexión seleccionado no ofrece búsqueda en la red.")
            plugins = (plugin,)
        if not self.discovery_lock.acquire(blocking=False):
            raise BlockingIOError("Ya hay una búsqueda de dispositivos en curso.")
        try:
            with self.config_lock:
                configured = list(self.devices.values())
            found, unavailable = [], []
            for plugin in plugins:
                discover = getattr(plugin, "discover", None)
                if not callable(discover):
                    continue
                try:
                    identity = getattr(plugin, "identity", lambda item: item.get("host"))
                    existing = {identity(item) for item in configured if item.get("driver") == plugin.ID}
                    for device in discover(self.demo):
                        if plugin_id is not None or identity(device) not in existing:
                            found.append({**device, "plugin": plugin.ID, "pluginLabel": plugin.LABEL})
                except OSError:
                    unavailable.append(plugin.LABEL)
                    self.record_event("warning", "Integraciones", f"No se pudo completar la búsqueda con {plugin.LABEL}.")
            return {"devices": found, "unavailable": unavailable}
        finally:
            self.discovery_lock.release()

    def add_integration_device(self, data):
        self.require_real_connection()
        plugin_id, label = data.get("plugin"), data.get("label")
        if not isinstance(plugin_id, str) or plugin_id not in DRIVERS:
            raise ValueError("Selecciona una integración instalada.")
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 45:
            raise ValueError("Introduce un nombre de hasta 45 caracteres.")
        plugin = DRIVERS[plugin_id]
        connection = self.connection_for(data, plugin)
        settings = {**data, **({"host": connection["host"]} if connection and "host" in connection else {})}
        existing_id = data.get("id")
        if existing_id is not None and not isinstance(existing_id, str):
            raise ValueError("Dispositivo no válido.")
        key = existing_id or f"{plugin_id}-{uuid4().hex}"
        device = {"id": key, "label": label.strip(),
                  "kind": plugin.KIND, "driver": plugin_id, **plugin.device_config(settings, self.demo)}
        if "connection_id" in data:
            device["connection_id"] = connection["id"] if connection else None
        identity = getattr(plugin, "identity", lambda item: item.get("host"))
        fingerprint = identity(device)
        with self.config_lock:
            existing = self.devices.get(key)
            if existing_id and existing is None:
                raise ValueError("El dispositivo ya no está disponible.")
            replacing = check_device_mode(data, existing or {}, device["kind"])
            if fingerprint and any(
                item["id"] != key and item.get("driver") == plugin_id and identity(item) == fingerprint
                for item in self.devices.values()
            ):
                raise ValueError("Ya hay un dispositivo de esta integración con esa dirección.")
            if not self.demo:
                config = self.read_configuration()
                if any(item["id"] != key and item.get("driver") == plugin_id
                       and fingerprint and identity(item) == fingerprint
                       for item in config["devices"]):
                    raise ValueError("Ya hay un dispositivo de esta integración con esa dirección.")
                stored = next((item for item in config["devices"] if item["id"] == key), None)
                if existing and stored is None:
                    raise ValueError("El dispositivo ya no figura en config.json.")
                if replacing:
                    check_device_mode(data, stored, device["kind"])
                if not replacing:
                    device = {**(stored or {}), **device}
                credential_parser = getattr(plugin, "credentials", None)
                fields = [field["id"] for field in plugin.FIELDS if secret_field(field)]
                changed = any(data.get(field) for field in fields)
                new_host = stored is not None and any(stored.get(field) != device.get(field)
                                                      for field in ("host", "address", "device_id"))
                if connection:
                    secrets = None
                elif credential_parser and (changed or new_host or not (device.get("credential_id") or device.get("token_env"))):
                    secrets = credential_parser(data)
                else:
                    secrets = None
                validate = getattr(plugin, "validate_device", None)
                selected = connection["secrets"] if connection else secrets
                if plugin.ID == xiaomi_ble.ID:
                    readings = self.ble.verify(device["address"], selected if selected is not None else self.device_credentials(device))
                    device["measurements"] = list(readings)
                if callable(validate):
                    validate(device, selected if selected is not None else self.device_credentials(device))
                if replacing and self.device_card_type(device).get("view") not in ("viewer", "actions"):
                    state = plugin.power(device, secrets=selected) if credential_parser else plugin.power(device)
                    if state is None:
                        raise ValueError("No se pudo verificar el nuevo modo de conexión.")
                with self.device_locks.get(key, DeviceLock()).hold():
                    self.write_item(config, self.config_path, "devices", device, secrets)
                    if existing:
                        self.devices[key] = device
            else:
                self.save_demo("devices", device)
            if key not in self.device_locks:
                self.device_locks[key] = DeviceLock()
                self.demo_power[key] = False
            if self.demo or not existing:
                self.devices[key] = device
            self.panel_readings.invalidate(key)
        summary = self.describe_device(key)
        if not self.demo and device["kind"] in getattr(plugin, "METERING_KINDS", ()):
            self.history_wake.set()
        return summary

    def update_saved_device(self, key, label=None, *, remove=False):
        if not isinstance(key, str):
            raise ValueError("Dispositivo no disponible.")
        if not remove and (not isinstance(label, str) or not 1 <= len(label.strip()) <= 45):
            raise ValueError("El nombre debe tener entre 1 y 45 caracteres.")
        section = "cameras" if key.startswith("camera:") else "devices"
        items = self.cameras if section == "cameras" else self.devices
        item_id = key[len("camera:"):] if section == "cameras" else key
        with self.config_lock:
            item = items.get(item_id)
            if item is None:
                raise ValueError("Dispositivo no disponible.")
            if not remove:
                updated = {**item, "label": label.strip()}
                if self.demo and not self.switchable:
                    self.save_demo(section, updated)
                elif self.config_path:
                    config = self.read_configuration()
                    self.write_item(config, self.config_path, section, updated)
                items[item_id] = updated
                self.panel_readings.invalidate(item_id)
                return

            legacy_demo = self.demo and not self.switchable
            path = self.demo_file if legacy_demo else self.config_path
            if path:
                if legacy_demo:
                    config = json.loads(path.read_text(encoding="utf-8-sig")) if path.is_file() else {}
                else:
                    config = self.read_configuration()
                config[section] = [entry for entry in config.get(section, []) if entry["id"] != item_id]
                if legacy_demo:
                    config.setdefault("removed_devices", []).append(key)
                for space in config.get("spaces") or []:
                    space["cards"] = [card for card in space["cards"] if card != key]
                self.write_configuration(config, path)
            if section == "devices":
                with self.device_locks[item_id].hold():
                    items.pop(item_id)
                    self.device_locks.pop(item_id)
                    self.demo_power.pop(item_id)
                    self.demo_card_settings.pop(item_id, None)
                    self.demo_light_settings.pop(item_id, None)
                    self.demo_plug_settings.pop(item_id, None)
            else:
                items.pop(item_id)
            self.panel_readings.invalidate(item_id)
            if self.config.get("spaces") is not None:
                self.config["spaces"] = [{**space, "cards": [card for card in space["cards"] if card != key]}
                                         for space in self.config["spaces"]]

    def remove_camera(self, key):
        if not isinstance(key, str) or self.devices.get(key, {}).get("driver") != "go2rtc":
            raise ValueError("La cámara no está disponible.")
        self.update_saved_device(key, remove=True)

    def write_item(self, config, path, section, device, secrets=None):
        credential_file = None
        old_key = device.get("credential_id")
        if secrets is not None:
            directory = self.config_dir / ".integration-credentials"
            directory.mkdir(mode=0o700, exist_ok=True)
            secret_key = uuid4().hex
            credential_file = directory / secret_key
            device["credential_id"] = secret_key
            device.pop("token_env", None)
        try:
            if credential_file is not None:
                with os.fdopen(os.open(credential_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600),
                               "w", encoding="utf-8") as file:
                    json.dump(secrets, file)
            devices = config.setdefault(section, [])
            if any(item["id"] == device["id"] for item in devices):
                config[section] = [device if item["id"] == device["id"] else item for item in devices]
            else:
                devices.append(device)
            self.write_configuration(config, path)
        except Exception:
            if credential_file is not None:
                credential_file.unlink(missing_ok=True)
            raise
        if credential_file is not None and old_key and re.fullmatch(r"[a-f0-9]{32}", old_key):
            try:
                (credential_file.parent / old_key).unlink(missing_ok=True)
            except OSError:
                self.record_event("warning", "Integraciones", "No se pudo retirar una credencial anterior del equipo local.")

    @staticmethod
    def write_configuration(config, path):
        temporary = path.with_name(f".config-{uuid4().hex}.tmp")
        try:
            temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

    def system_info(self):
        return self.system_resources.snapshot(self.config_dir, self.demo)

    def network_status(self, details=False):
        types = ("wifi", "ethernet")
        status = dict.fromkeys(types)
        interfaces = {kind: [] for kind in types}
        result = {**status, "interfaces": interfaces, "available": False} if details else status
        if self.demo:
            demo = {"wifi": True, "ethernet": True}
            if details:
                demo.update(available=True, interfaces={
                    "wifi": [{"name": "wlan0", "state": "on", "connection": "Casa (demo)",
                              "addresses": ["192.0.2.21", "2001:db8::21"]}],
                    "ethernet": [{"name": "eth0", "state": "on", "connection": "Red cableada (demo)",
                                  "addresses": ["192.0.2.22"]}],
                })
            return demo
        nmcli = shutil.which("nmcli")
        if not nmcli:
            return result

        def read(*args):
            return subprocess.run([nmcli, "-t", *args], env={**os.environ, "LC_ALL": "C"},
                                  capture_output=True, encoding="utf-8", errors="replace",
                                  timeout=3, check=True).stdout

        try:
            devices = read("-e", "yes", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status")
        except (OSError, subprocess.SubprocessError):
            return result
        by_name = {}
        for row in csv.reader(devices.splitlines(), delimiter=":", escapechar="\\", quoting=csv.QUOTE_NONE):
            if len(row) != 4 or row[1] not in interfaces:
                continue
            name, kind, state, connection = row
            state = ("on" if state in ("connected", "connected (externally)") else
                     "busy" if state.startswith("connecting") else "unknown" if state == "unmanaged" else "off")
            interface = {"name": name, "state": state, "connection": connection if connection != "--" else "",
                         "addresses": None}
            interfaces[kind].append(interface)
            by_name[name] = interface
        for kind, items in interfaces.items():
            states = {item["state"] for item in items}
            result[kind] = True if "on" in states else None if states == {"unknown"} else False
        if not details:
            return result
        result["available"] = True
        try:
            addresses = read("-e", "no", "-f", "GENERAL.DEVICE,IP4.ADDRESS,IP6.ADDRESS", "device", "show")
        except (OSError, subprocess.SubprocessError):
            return result
        interface = None
        for item in by_name.values():
            item["addresses"] = []
        for line in addresses.splitlines():
            field, _, value = line.partition(":")
            if field == "GENERAL.DEVICE":
                interface = by_name.get(value)
            elif interface is not None and field.startswith(("IP4.ADDRESS[", "IP6.ADDRESS[")):
                try:
                    address = str(ip_interface(value).ip)
                except ValueError:
                    continue
                if address not in interface["addresses"]:
                    interface["addresses"].append(address)
        return result

    @staticmethod
    def sensor_summary(sensor):
        result = {field: sensor[field] for field in ("label", "unit", "icon")}
        result.update(id=sensor.get("id"), show_in_header=sensor.get("show_in_header", True), value=None)
        if sensor.get("device_id"):
            result["device_id"] = sensor["device_id"]
        return result

    def describe_sensor(self, sensor):
        result = self.sensor_summary(sensor)
        value = None
        try:
            if self.demo:
                value = sensor.get("demo_value")
            elif sensor.get("driver") == "miot":
                value = miot.request(sensor, secrets=self.device_credentials(sensor))
            elif sensor.get("driver") == xiaomi_ble.ID:
                device = self.devices.get(sensor["device_id"])
                if device and device["address"] == sensor["address"]:
                    value = self.ble.read(device["address"], self.device_credentials(device)).get(sensor["metric"])
            elif sensor.get("driver") == "cpu":
                value = int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000
            elif sensor.get("driver") == "json":
                source = self.config_dir / sensor["file"]
                value = json.loads(source.read_text(encoding="utf-8"))[sensor["key"]]
            value = float(value) if value is not None else None
            result["value"] = round(value, 1) if value is not None and math.isfinite(value) else None
        except Exception:
            result["value"] = None
            self.record_event("warning", "Sensores", "No se pudo leer un sensor. Revisa su origen en Ajustes → Sensores.")
        if not self.demo and sensor.get("driver") and result["value"] is None:
            result["offline"] = True
        return result

    def bluetooth_sensors_configured(self):
        if self.demo:
            return False
        return any(device.get("driver") == xiaomi_ble.ID for device in self.devices.copy().values())

    def collect_sensor_history(self, stop):
        while not stop.is_set():
            self.history_wake.clear()
            with self.mode_lock:
                real = not self.demo
                if real:
                    self.active_requests += 1
            if real:
                try:
                    sensors = self.sensors
                    samples = []
                    for index, sensor in enumerate(sensors):
                        identifier = source_id(sensor, index)
                        if stop.is_set():
                            break
                        if self.panel_readings.backing_off((sensor.get("device_id"), "sensor", identifier)):
                            continue
                        reading = self.describe_sensor(sensor)
                        samples.append(("sensor:" + sensor.get("history_key", identifier),
                                        reading["unit"], reading["value"]))
                    with self.config_lock:
                        meters = [(key, device["kind"]) for key, device in self.devices.items()
                                  if device["kind"] in getattr(DRIVERS.get(device.get("driver")), "METERING_KINDS", ())]
                    for key, kind in meters:
                        if stop.is_set():
                            break
                        if not self.panel_readings.backing_off((key, "device")):
                            samples.extend(self.read_meter_history((key, kind), background=True))
                    self.sensor_history.record(samples)
                except (OSError, sqlite3.Error):
                    self.record_event("error", "Sensores", "No se pudo guardar el historial. Revisa el espacio y los permisos de escritura.")
                finally:
                    with self.mode_lock:
                        self.active_requests -= 1
            if not stop.is_set():
                self.history_wake.wait(SAMPLE_SECONDS)

    def sensor_series(self, key, period):
        sensor = next((item for index, item in enumerate(self.sensors) if source_id(item, index) == key), None)
        return (self.sensor_history.get("sensor:" + sensor.get("history_key", key), sensor, period, self.demo)
                if sensor is not None else None)

    def read_meter_history(self, meter, *, background=False):
        key, kind = meter
        try:
            state = self.device_controls(kind, key, background=background) or {}
            return [(energy_key(key, name), ENERGY_UNITS[name], value)
                    for name, value in state.get("metrics", {}).items() if name in ENERGY_UNITS]
        except Exception:
            # A device can be offline without invalidating the other readings.
            self.record_event("warning", "Consumo", "No se pudieron leer las medidas eléctricas de un dispositivo.")
            return []

    def energy_series(self, key, metric, period):
        device = self.devices.get(key, {})
        if device.get("kind") not in ("light", "plug"):
            return None
        sensor = {"unit": ENERGY_UNITS[metric]}
        if self.demo:
            values = dict((identifier, value) for identifier, _, value in self.read_meter_history((key, device["kind"])))
            sensor["demo_value"] = values.get(energy_key(key, metric))
        return self.sensor_history.get(energy_key(key, metric), sensor, period, self.demo,
                                       cumulative=metric in ("total", "since_reboot"))

    def read_snapshot_item(self, revision, read, fallback):
        with self.mode_lock:
            if self.mode_revision != revision:
                return 0, None, fallback
            self.active_requests += 1
        try:
            value = read()
        except ReadingDeferred:
            return monotonic(), None, None
        except Exception:
            self.record_event("warning", "Panel", "No se pudo actualizar una lectura del panel.")
            value = {**fallback, "offline": True}
        finally:
            with self.mode_lock:
                self.active_requests -= 1
        return (monotonic(), datetime.now(timezone.utc).isoformat(timespec="seconds"),
                value if value is not None else fallback)

    def snapshot(self):
        revision = self.mode_revision
        sensors = self.sensors
        with self.config_lock:
            devices = list(self.devices.values())
            cameras = list(self.cameras.values())
            spaces = self.config.get("spaces")
        sensor_items = [
            ((sensor.get("device_id"), "sensor", source_id(sensor, index)), self.sensor_summary(sensor),
             partial(self.describe_sensor, sensor))
            for index, sensor in enumerate(sensors)
        ]
        device_items = [
            ((device["id"], "device"), self.device_summary(device),
             partial(self.describe_device, device["id"], background=True))
            for device in devices
        ]
        rows, pending = self.panel_readings.collect(
            device_items + sensor_items, partial(self.read_snapshot_item, revision))
        return {"demo": self.demo, "version": VERSION, "sensors": rows[len(devices):],
                "devices": rows[:len(devices)], "spaces": spaces, "pendingReadings": pending,
                "cameras": [self.describe_camera(camera) for camera in cameras]}

    def voice_command(self, audio, mime, *, key=None, scenes=None, assistant=None):
        with self.config_lock:
            devices = {key: item["label"] for key, item in self.devices.items()
                       if item["kind"] in ("light", "plug")}
        readings = self.sensors
        sensors = {str(index): sensor["label"] for index, sensor in enumerate(readings)}
        if assistant is None:
            command = voice.interpret(audio, mime, devices, sensors, key=key, scenes=scenes)
        else:
            utterance = self.local_voice.transcribe(audio)
            local_sensors = {
                str(index): f'{sensor["label"]} {sensor.get("metric") or ("temperatura" if sensor["unit"] == "°C" else "")}'
                for index, sensor in enumerate(readings)
            }
            command = voice.local_command(utterance, devices, local_sensors, scenes or {})
            if command is None and key and assistant in ("openai", "claude"):
                command = voice.interpret_text(utterance, devices, sensors, key=key, provider=assistant)
            if command is None:
                command = {"action": "clarify", "question": "Prueba con el nombre de una luz, un enchufe, un sensor, una escena o la hora de una alarma."}
        action, target = command.get("action"), command.get("target")
        if action == "ignore":
            return {"action": "ignore"}
        if action == "scene" and isinstance(target, str) and target in (scenes or {}):
            return {"action": "scene", "id": target}
        browser_action = voice.panel_action(command)
        if browser_action:
            return browser_action
        if action == "power" and isinstance(target, str) and target in devices and type(command.get("on")) is bool:
            return {"action": action, "id": target, "on": command["on"]}
        if action == "alarm" and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", str(command.get("time", ""))):
            label = command.get("label")
            return {"action": action, "time": command["time"], "repeat": command.get("repeat") is True,
                    "label": label[:60].strip() if isinstance(label, str) else ""}
        if action == "sensor" and isinstance(target, str) and target in sensors:
            sensor = self.describe_sensor(readings[int(target)])
            value = sensor["value"]
            reading = f'{value:g} {sensor["unit"]}' if value is not None else "sin lectura disponible"
            return {"action": action, "message": f'{sensor["label"]}: {reading}.'}
        question = command.get("question")
        return {"action": "clarify", "message": question[:200] if isinstance(question, str) and question.strip()
                else "No pude identificar una única acción. Repite la orden completa."}

    @staticmethod
    def describe_camera(camera):
        source = urlsplit(camera.get("viewer") or "")
        usable = (source.scheme in ("http", "https") and bool(source.hostname)
                  and source.username is None and source.password is None)
        return {"id": camera["id"], "label": camera["label"],
                "viewer": source.geturl() if usable else None}

    def camera_catalog(self):
        with self.config_lock:
            cameras = [self.describe_camera(camera) for camera in self.devices.values() if camera["kind"] == "camera"]
            cameras.extend({**self.describe_camera(camera), "id": f"camera:{key}"}
                           for key, camera in self.cameras.items())
            return {"demo": self.demo, "cameras": cameras}

    def camera_ptz(self, key, direction=None):
        camera = self.devices.get(key, {}) if isinstance(key, str) else {}
        driver = DRIVERS.get(camera.get("driver")) if camera.get("kind") == "camera" else None
        if self.demo or driver is None:
            return {"directions": []}
        if direction is None:
            directions = getattr(driver, "ptz_directions", None)
            return {"directions": directions(camera) if directions else []}
        move = getattr(driver, "ptz_move", None)
        lock = self.device_locks.get(key)
        if move is None or lock is None:
            raise ValueError("La cámara no ofrece control de movimiento.")
        with lock.hold():
            if self.devices.get(key) is not camera:
                raise ValueError("La cámara cambió de configuración. Vuelve a abrir el directo.")
            move(camera, direction)
        return {"ok": True}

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

    def volume(self, level=None, muted=None):
        mixer = shutil.which("wpctl") if not self.demo and sys.platform.startswith("linux") else None
        if not mixer:
            return {"system": False}

        def run(action, *args):
            return subprocess.run(
                [mixer, action, "@DEFAULT_AUDIO_SINK@", *args],
                env={**os.environ, "LC_ALL": "C"}, stdin=subprocess.DEVNULL,
                capture_output=True, text=True, timeout=2, check=True,
            ).stdout

        if level is not None:
            run("set-volume", f"{level}%")
        if muted is not None:
            run("set-mute", "1" if muted else "0")
        result = run("get-volume")
        match = re.search(r"Volume:\s*([0-9]+(?:\.[0-9]+)?)", result)
        if not match:
            raise OSError("No se pudo leer el volumen.")
        return {"system": True, "level": min(100, round(float(match[1]) * 100)),
                "muted": "[MUTED]" in result}

    def shortcut_programs(self):
        path = self.config_dir / ".shortcut-programs.json"
        try:
            return path, json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return path, {}

    def choose_shortcut_program(self):
        if self.demo:
            return {"program": programs.DEMO_PROGRAM, "demo": True}
        if not self.program_picker_lock.acquire(blocking=False):
            raise ValueError("Ya hay un selector abierto en el escritorio.")
        try:
            executable = programs.choose()
            if executable is None:
                return {"program": None}
            file, known = self.shortcut_programs()
            path = str(executable)
            key = next((key for key, value in known.items() if path == value), None)
            if key is None:
                key = uuid4().hex
                known[key] = path
                self.write_configuration(known, file)
            return {"program": {"id": key, "path": path}}
        finally:
            self.program_picker_lock.release()

    def run_shortcut_program(self, key):
        if not isinstance(key, str) or not re.fullmatch(r"(?:[a-f0-9]{32}|demo)", key):
            raise ValueError("Elige primero un programa local.")
        if self.demo:
            return {"demo": True}
        _, known = self.shortcut_programs()
        if key not in known:
            raise ValueError("Elige de nuevo el programa en este equipo.")
        executable = programs.executable(known[key])
        subprocess.Popen([str(executable)], cwd=executable.parent, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {"ok": True}

    def launch(self, app, url=None, fullscreen=True):
        commands = self.config.get("apps", {})
        if app in ("wifi", "bluetooth"):
            if self.demo:
                return
            command = commands.get(app) or (["nm-connection-editor"] if app == "wifi" else ["blueman-manager"])
        elif app == "ictest":
            command = commands.get("ictest") or ["t48-programmer"]
        else:
            command = list(commands.get("browser") or [default_browser()])
            if app == "amazon":
                if fullscreen:
                    command.append("--start-fullscreen")
                command.append("--app=" + url)
            elif app in LINKS:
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
        if self.path.startswith("/spotify"):
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(data)

    def reply(self, status, data):
        path = urlsplit(self.path).path
        area = DIAGNOSTIC_OPERATIONS.get(path)
        if (area and (status in (400, 403, 404, 409) or status >= 500)
                and not data.get("modeChanged")
                and (self.local_origin() if self.command == "POST" else self.local_request())):
            message = DIAGNOSTIC_HINTS.get(path) or {
                400: "La operación fue rechazada. Revisa los datos introducidos en el panel.",
                403: "La operación requiere un permiso o una opción que no está habilitada.",
                404: "El recurso solicitado ya no está disponible.",
                409: "La operación no se pudo aplicar en el estado actual. Revisa el aviso del panel.",
            }.get(status, "La operación falló. Revisa que el servicio o el dispositivo esté disponible.")
            self.panel.record_event("error" if status >= 500 else "warning", area, message, status)
        self.respond(status, json.dumps(data, ensure_ascii=False).encode(), "application/json")

    def local_authority(self, authority):
        port = self.server.server_port
        authority = authority.lower()
        for host in ("127.0.0.1", "localhost"):
            if authority == f"{host}:{port}" or (port == 80 and authority == host):
                return host
        return None

    def local_request(self):
        return self.local_authority(self.headers.get("Host", "")) is not None

    def local_origin(self):
        origin = self.headers.get("Origin", "")
        host = self.local_authority(self.headers.get("Host", ""))
        return host is not None and origin.startswith("http://") and self.local_authority(origin[7:]) == host

    def go2rtc_status(self):
        state = self.panel.go2rtc.status(self.panel.demo)
        if state["state"] == "ready":
            port = self.server.server_port
            state["host"] = (f"http://127.0.0.1:{port}/go2rtc-preview" if state["simulated"] else go2rtc_install.HOST)
        return state

    def run_in_current_mode(self, action):
        if not self.panel.switchable or not self.local_request():
            return action()
        with self.panel.mode_lock:
            previous = self.headers.get("X-Upic-Mode")
            stale = previous is not None and previous != self.panel.mode
            if not stale:
                self.panel.active_requests += 1
        if stale:
            return self.reply(409, {"error": "El modo ha cambiado. Recarga el panel.", "modeChanged": True})
        try:
            return action()
        finally:
            with self.panel.mode_lock:
                self.panel.active_requests -= 1

    def do_GET(self):
        if urlsplit(self.path).path.startswith("/api/"):
            try:
                return self.run_in_current_mode(self.get)
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception:
                return self.reply(500, {"error": "No se pudo completar la consulta."})
        return self.get()

    def get(self):
        if not self.local_request():
            return self.reply(403, {"error": "Acceso local únicamente"})
        path = urlsplit(self.path).path
        if path == "/api/panel":
            return self.reply(200, self.panel.snapshot())
        if path == "/api/energy":
            return self.reply(200, self.panel.display_power.status(self.panel.demo))
        if path in ("/api/weather", "/api/weather/places"):
            return self.reply(*weather.response(path, parse_qs(urlsplit(self.path).query), self.panel.demo))
        if path == "/api/cameras":
            return self.reply(200, self.panel.camera_catalog())
        if path == "/api/cameras/ptz":
            key = parse_qs(urlsplit(self.path).query).get("id", [None])[0]
            return self.reply(200, self.panel.camera_ptz(key))
        if path == "/api/diagnostics":
            return self.reply(200, self.panel.diagnostic_snapshot())
        if path in ("/api/sensors/history", "/api/energy/history"):
            params = parse_qs(urlsplit(self.path).query)
            period = params.get("period", ["day"])[0]
            key = params.get("id", [""])[0]
            if period not in PERIODS:
                return self.reply(400, {"error": "Selecciona un periodo de 24 horas o 7 días."})
            try:
                if path == "/api/energy/history":
                    metric = params.get("metric", [""])[0]
                    if metric not in ENERGY_UNITS:
                        return self.reply(400, {"error": "Selecciona una lectura eléctrica."})
                    result = self.panel.energy_series(key, metric, period)
                else:
                    result = self.panel.sensor_series(key, period)
            except (OSError, sqlite3.Error):
                return self.reply(503, {"error": "No se pudo leer el historial del sensor."})
            if result is None:
                return self.reply(404, {"error": "Sensor no disponible."})
            return self.reply(200, result)
        if path == "/api/voice":
            assistant = parse_qs(urlsplit(self.path).query).get("assistant", [None])[0]
            return self.voice_status(assistant)
        if path == "/api/network":
            params = parse_qs(urlsplit(self.path).query)
            return self.reply(200, self.panel.network_status(details=params.get("details") == ["1"]))
        if path == "/api/bluetooth":
            params = parse_qs(urlsplit(self.path).query)
            return self.reply(200, bluetooth.status(self.panel.demo, params.get("details") == ["1"]))
        if path == "/api/volume":
            try:
                return self.reply(200, self.panel.volume())
            except (OSError, subprocess.SubprocessError):
                return self.reply(200, {"system": False})
        if path == "/api/integrations":
            return self.reply(200, self.panel.integrations())
        if path == "/api/go2rtc":
            return self.reply(200, self.go2rtc_status())
        if (path in ("/go2rtc-preview", "/go2rtc-preview/stream.html")
                and not self.panel.demo and self.panel.go2rtc.simulated_ready):
            page = (
                "<!doctype html><html lang='es'><meta charset='utf-8'><title>Visor de prueba</title>"
                "<body style='background:#101b2a;color:#fff;font:1rem system-ui;padding:1rem'>"
                "<h1>Cámara de prueba</h1><p>Visor simulado de go2rtc · Fuente entrada</p></body></html>"
            )
            return self.respond(200, page.encode(), "text/html")
        if path in ("/api/light", "/api/plug"):
            key = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
            return self.reply_device_controls(path[5:], key)
        if path == "/api/devices/card":
            key = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
            return self.reply_card_controls(key)
        if path == "/api/system":
            return self.reply(200, self.panel.system_info())
        if path == "/api/integrations/test":
            key = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
            device = self.panel.devices.get(key, {})
            if not device or (not self.panel.demo and device.get("driver") not in DRIVERS):
                return self.reply(404, {"error": "Dispositivo de integración no disponible"})
            result = self.panel.describe_device(key)
            if result is None:
                return self.reply(404, {"error": "Dispositivo de integración no disponible"})
            if result["kind"] == "camera":
                return self.reply(200, {"viewer": result["viewer"], "demo": self.panel.demo})
            if result.get("cardType", {}).get("view") == "actions":
                return self.reply(200, {"status": result["status"], "demo": self.panel.demo})
            if result.get("cardType", {}).get("view") == "sensor":
                return self.reply(200, {"demo": self.panel.demo})
            if result["on"] is None:
                return self.reply(502, {"error": "No se pudo consultar el dispositivo"})
            return self.reply(200, {"on": result["on"], "demo": self.panel.demo})
        if path == "/api/wifi":
            try:
                return self.reply(200, self.panel.wifi())
            except (OSError, subprocess.SubprocessError):
                return self.reply(503, {"error": "No se pudo consultar NetworkManager."})
        if path not in ASSETS:
            return self.reply(404, {"error": "Página no encontrada"})
        filename, mime = ASSETS[path]
        contents = (ROOT / filename).read_bytes()
        if path == "/" and self.panel.switchable:
            contents = contents.replace(b'data-panel-mode=""',
                                        f'data-panel-mode="{self.panel.mode}"'.encode("ascii"), 1)
        self.respond(200, contents, mime)

    def do_POST(self):
        if urlsplit(self.path).path == "/api/panel-mode":
            return self.post()
        return self.run_in_current_mode(self.post)

    def post(self):
        if not self.local_origin():
            return self.reply(403, {"error": "Solo se admiten órdenes desde este panel"})
        path = urlsplit(self.path).path
        if path == "/api/voice/command":
            return self.receive_voice()
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, UnicodeError):
            return self.reply(400, {"error": "Solicitud no válida"})
        try:
            if path == "/api/energy/display":
                sleep = data.get("sleep")
                if not isinstance(sleep, bool):
                    return self.reply(400, {"error": "Selecciona un estado de pantalla."})
                changed = not (sleep and self.panel.demo) and self.panel.display_power.set(sleep)
                return self.reply(200, {"backlight": changed})
            if path == "/api/cameras/ptz":
                direction = data.get("direction")
                if direction not in ("up", "left", "right", "down"):
                    return self.reply(400, {"error": "Elige una dirección de movimiento."})
                try:
                    result = self.panel.camera_ptz(data.get("id"), direction)
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                except OSError as error:
                    return self.reply(502, {"error": str(error)})
                if not result.get("ok"):
                    return self.reply(400, {"error": "La cámara no ofrece control de movimiento."})
                return self.reply(200, result)
            if path == "/api/diagnostics":
                event = data.get("event")
                if not isinstance(event, str) or event not in BROWSER_DIAGNOSTICS:
                    return self.reply(400, {"error": "Evento de diagnóstico no válido."})
                self.panel.record_event("warning", *BROWSER_DIAGNOSTICS[event])
                return self.reply(200, {"ok": True})
            if path == "/api/panel-mode":
                try:
                    self.panel.change_mode(data.get("mode"), self.headers.get("X-Upic-Mode"))
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                except BlockingIOError as error:
                    return self.reply(409, {"error": str(error),
                                            "modeChanged": self.headers.get("X-Upic-Mode") != self.panel.mode})
                return self.reply(200, {"mode": data["mode"]})
            if path == "/api/voice/key":
                provider = data.get("provider", "openai")
                if provider not in ("openai", "claude"):
                    return self.reply(400, {"error": "Selecciona ChatGPT o Claude."})
                try:
                    voice.save_key(self.panel.config_dir, data.get("key"), provider)
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                return self.reply(200, {"available": True, "source": "settings"})
            if path == "/api/voice/prepare":
                try:
                    self.panel.local_voice.install()
                except BlockingIOError as error:
                    return self.reply(409, {"error": str(error)})
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                except (OSError, subprocess.SubprocessError):
                    return self.reply(502, {"error": "No se pudo preparar Vosk y Piper. Comprueba Internet y el entorno de Python."})
                return self.voice_status("local")
            if path == "/api/voice/speech":
                return self.voice_speech(data.get("text"))
            if path == "/api/power":
                key = data.get("id")
                if not isinstance(key, str) or type(data.get("on")) is not bool:
                    return self.reply(400, {"error": "Dispositivo o estado no válido"})
                device = self.panel.devices.get(key)
                if device is None or self.panel.device_card_type(device).get("view") in ("viewer", "actions", "sensor"):
                    return self.reply(404, {"error": "Dispositivo no disponible"})
                try:
                    on = self.panel.power(key, data["on"])
                except Exception as error:
                    return self.reply_device_error(error)
                if on is None:
                    return self.reply(409, {"error": "Dispositivo sin configurar"})
                return self.reply(200, {"on": on})
            if path == "/api/devices/card":
                action = data.get("action")
                if not isinstance(action, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,40}", action):
                    return self.reply(400, {"error": "Acción no válida."})
                return self.reply_card_controls(data.get("id"), action, data.get("confirmed") is True)
            if path in ("/api/light", "/api/plug"):
                setting = data.get("setting")
                allowed = (("brightness", "temperature", "color", "effect", "mode", "preset", "white", "flash")
                           if path == "/api/light" else ("auto_off", "auto_off_minutes", "led", "child_lock", "power_restore"))
                if setting not in allowed:
                    return self.reply(400, {"error": "Ajuste de dispositivo no válido."})
                return self.reply_device_controls(path[5:], data.get("id"), (setting, data.get("value")))
            if path == "/api/volume":
                level, muted = data.get("level"), data.get("muted")
                if (level is None and muted is None
                        or level is not None and (type(level) is not int or not 0 <= level <= 100)
                        or muted is not None and type(muted) is not bool):
                    return self.reply(400, {"error": "Volumen no válido."})
                return self.reply(200, self.panel.volume(level, muted))
            if path in ("/api/shortcuts/program/choose", "/api/shortcuts/program/run"):
                try:
                    result = (self.panel.choose_shortcut_program() if path.endswith("/choose")
                              else self.panel.run_shortcut_program(data.get("id")))
                    return self.reply(200, result)
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
            if path == "/api/launch" and data.get("app") == "amazon":
                url = data.get("url", "https://music.amazon.es/")
                if not isinstance(url, str) or not re.fullmatch(r"https://music\.amazon\.es/[^\s\\\x00-\x1f]*", url):
                    return self.reply(400, {"error": "Usa un enlace de music.amazon.es."})
                fullscreen = data.get("fullscreen", True)
                if type(fullscreen) is not bool:
                    return self.reply(400, {"error": "Modo de ventana no válido."})
                self.panel.launch("amazon", url, fullscreen)
                return self.reply(200, {"ok": True})
            if path == "/api/launch" and data.get("app") in ("ictest", "browser", "wifi", "bluetooth", *LINKS):
                self.panel.launch(data["app"])
                return self.reply(200, {"ok": True})
            if path == "/api/shutdown" and data.get("confirm") is True:
                return self.reply(200, self.panel.shutdown())
            if path == "/api/wifi/scan":
                return self.reply(200, self.panel.wifi(scan=True))
            if path == "/api/integrations":
                try:
                    return self.reply(201, self.panel.add_integration_device(data))
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
            if path == "/api/devices/remove-camera":
                try:
                    self.panel.remove_camera(data.get("id"))
                except ValueError as error:
                    return self.reply(404, {"error": str(error)})
                return self.reply(200, {"ok": True})
            if path in ("/api/devices/rename", "/api/devices/remove"):
                try:
                    self.panel.update_saved_device(data.get("id"), data.get("label"),
                                                   remove=path.endswith("/remove"))
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                return self.reply(200, {"ok": True})
            if path == "/api/devices/preview":
                try:
                    return self.reply(200, self.panel.preview_device(data))
                except Exception as error:
                    return self.reply_device_error(error)
            if path == "/api/connections":
                try:
                    return self.reply(200, self.panel.save_connection(data))
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
            if path == "/api/go2rtc":
                try:
                    if self.panel.demo:
                        raise ValueError("Cambia a modo Real para instalar go2rtc.")
                    self.panel.go2rtc.install()
                except BlockingIOError as error:
                    return self.reply(409, {"error": str(error)})
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                self.panel.record_event("info", "Integraciones",
                                        "Flujo de instalación de go2rtc simulado." if self.panel.go2rtc.simulate
                                        else "go2rtc instalado o activado en la Raspberry Pi.")
                return self.reply(200, self.go2rtc_status())
            if path == "/api/integrations/discover":
                try:
                    return self.reply(200, self.panel.discover_integrations(data.get("plugin")))
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
                except BlockingIOError as error:
                    return self.reply(409, {"error": str(error)})
            if path == "/api/integrations/identify":
                plugin_id = data.get("plugin")
                plugin = DRIVERS.get(plugin_id) if isinstance(plugin_id, str) else None
                identify = getattr(plugin, "identify", None)
                if not callable(identify):
                    return self.reply(404, {"error": "La integración no permite consultar el modelo."})
                try:
                    if plugin_id == miot.ID and not self.panel.demo and not data.get("token"):
                        key = data.get("id")
                        saved = self.panel.devices.get(key, {}) if isinstance(key, str) else {}
                        if saved.get("driver") == miot.ID and saved.get("host") == data.get("host"):
                            secrets = self.panel.device_credentials(saved) or {}
                            token = secrets.get("token") or os.getenv(saved.get("token_env", ""), "")
                            data = {**data, "token": token}
                    result = identify(data, self.panel.demo)
                    return self.reply(200, result if isinstance(result, dict) else {"model": result})
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
            if path == "/api/integrations/browse":
                plugin_id = data.get("plugin")
                plugin = DRIVERS.get(plugin_id) if isinstance(plugin_id, str) else None
                browse = getattr(plugin, "browse", None)
                if not callable(browse):
                    return self.reply(404, {"error": "La integración no ofrece una lista de dispositivos."})
                try:
                    return self.reply(200, {"devices": browse(self.panel.connection_data(data, plugin), self.panel.demo)})
                except ValueError as error:
                    return self.reply(400, {"error": str(error)})
        except PermissionError as error:
            return self.reply(403, {"error": str(error)})
        except FileNotFoundError as error:
            return self.reply(503, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            return self.reply(502, {"error": "No se pudo completar la operación"})
        self.reply(404, {"error": "Acción no disponible"})

    def log_message(self, *_):
        pass

    def reply_card_controls(self, key, action=None, confirmed=False):
        try:
            result = self.panel.card_controls(key, action, confirmed)
        except ValueError as error:
            return self.reply(400, {"error": str(error)})
        except Exception:
            return self.reply(502, {"error": "No se pudo confirmar el estado del dispositivo."})
        if result is None:
            return self.reply(404, {"error": "Tarjeta no disponible."})
        return self.reply(200, result)

    def reply_device_controls(self, kind, key, change=None):
        try:
            result = self.panel.device_controls(kind, key, change)
        except Exception as error:
            return self.reply_device_error(error)
        if result is None:
            return self.reply(404, {"error": "Dispositivo no disponible."})
        return self.reply(200, result)

    def reply_device_error(self, error):
        if isinstance(error, PermissionError):
            return self.reply(403, {"error": str(error)})
        if isinstance(error, FileNotFoundError):
            return self.reply(503, {"error": "Revisa las dependencias y las credenciales locales en Ajustes."})
        if isinstance(error, ValueError):
            return self.reply(400, {"error": str(error)})
        return self.reply(502, {"error": "Sin conexión. El dispositivo no respondió.", "offline": True})

    def voice_status(self, assistant):
        if assistant not in (None, "local", "openai", "claude"):
            return self.reply(400, {"error": "Asistente de voz desconocido."})
        try:
            key, source = ("", None) if assistant == "local" else voice.stored_key(self.panel.config_dir, assistant or "openai")
        except OSError:
            return self.reply(503, {"error": "No se pudo leer la configuración de voz."})
        if assistant is None:
            return self.reply(200, {"available": bool(key), "source": source})
        local = self.panel.local_voice.ready()
        return self.reply(200, {"available": local, "local": local,
                                "assistantAvailable": bool(key), "source": source})

    def voice_speech(self, text):
        if not isinstance(text, str) or not 1 <= len(text.strip()) <= 200:
            return self.reply(400, {"error": "Introduce un texto breve para leer."})
        if not self.panel.local_voice.ready():
            return self.reply(503, {"error": "Prepara Vosk y Piper en Ajustes → Voz."})
        if not self.panel.voice_lock.acquire(blocking=False):
            return self.reply(409, {"error": "Ya se está procesando la voz."})
        try:
            return self.respond(200, self.panel.local_voice.synthesize(text), "audio/wav")
        except Exception:
            return self.reply(502, {"error": "Piper no pudo leer la respuesta."})
        finally:
            self.panel.voice_lock.release()

    def receive_voice(self):
        assistant = self.headers.get("X-Upic-Voice-Assistant")
        if assistant not in (None, "local", "openai", "claude"):
            return self.reply(400, {"error": "Asistente de voz desconocido."})
        if assistant is not None and not self.panel.local_voice.ready():
            return self.reply(503, {"error": "Prepara Vosk y Piper en Ajustes → Voz."})
        try:
            key = "" if assistant == "local" else voice.stored_key(self.panel.config_dir, assistant or "openai")[0]
        except OSError:
            return self.reply(503, {"error": "No se pudo leer la configuración de voz."})
        if assistant is None and not key:
            return self.reply(503, {"error": "Guarda la clave de OpenAI en Ajustes → Voz."})
        mime = self.headers.get_content_type()
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if mime not in voice.AUDIO_FILES or not 0 < length <= voice.MAX_AUDIO:
            return self.reply(400, {"error": "Formato o tamaño de audio no válido."})
        if not self.panel.voice_lock.acquire(blocking=False):
            return self.reply(409, {"error": "Ya se está procesando una orden de voz."})
        try:
            audio = self.rfile.read(length)
            try:
                scenes = voice.scene_catalog(self.headers.get("X-Upic-Voice-Scenes"))
            except (ValueError, UnicodeError):
                return self.reply(400, {"error": "La lista de escenas de voz no es válida."})
            return self.reply(200, self.panel.voice_command(audio, mime, key=key, scenes=scenes, assistant=assistant))
        except ValueError:
            return self.reply(400, {"error": "No se pudo leer la orden de voz."})
        except Exception:
            return self.reply(502, {"error": "No se pudo procesar la voz con el motor o asistente seleccionado."})
        finally:
            self.panel.voice_lock.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version=f"kenoby&uppic {VERSION}")
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    parser.add_argument("--demo", action="store_true", help="Simular sensores y dispositivos")
    parser.add_argument("--simulate-go2rtc", action="store_true",
                        help="Probar la instalación y el visor de go2rtc sin descargar ni ejecutar el binario")
    parser.add_argument("--allow-shutdown", action="store_true", help="Permitir apagar el equipo desde el panel")
    browser_mode = parser.add_mutually_exclusive_group()
    browser_mode.add_argument("--open-browser", action="store_true", help="Abrir el panel en el navegador")
    browser_mode.add_argument("--kiosk", action="store_true", help="Abrir Chromium en modo quiosco con el perfil de Upic")
    browser_mode.add_argument("--kiosk-setup", action="store_true", help="Configurar el perfil y el micrófono en una ventana de Chromium")
    parser.add_argument("--port", type=int, default=8080, help="Puerto HTTP local (predeterminado: 8080)")
    args = parser.parse_args()
    kiosk = args.kiosk or args.kiosk_setup
    if kiosk:
        if not sys.platform.startswith("linux") or not args.port or os.geteuid() == 0:
            parser.error("El quiosco requiere Linux, un puerto fijo y el usuario del escritorio.")
        browser = shutil.which("chromium") or shutil.which("chromium-browser")
        if not browser:
            parser.error("Instala Chromium para iniciar el quiosco.")
    config_path = args.config.resolve()
    has_config = config_path.is_file()
    source = config_path if has_config else ROOT / "config.example.json"
    config = json.loads(source.read_text(encoding="utf-8-sig"))
    panel = Panel(config, config_path.parent, args.demo or not has_config,
                  args.allow_shutdown, config_path, switchable=True, simulate_go2rtc=args.simulate_go2rtc,
                  kiosk=args.kiosk)
    if args.kiosk:
        def stop_kiosk(_signal, _frame):
            raise SystemExit(0)

        signal.signal(signal.SIGTERM, stop_kiosk)
    with ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, panel=panel)) as server:
        port = server.server_port
        url = "http://127.0.0.1" if port == 80 else f"http://127.0.0.1:{port}"
        print(f"kenoby&uppic: {url}", flush=True)
        kiosk_browser = None
        stop_history = Event()
        history_thread = Thread(target=panel.collect_sensor_history, args=(stop_history,), name="sensor-history")
        history_thread.start()
        bluetooth_thread = Thread(target=panel.ble.run, args=(
            stop_history, panel.bluetooth_sensors_configured,
            partial(panel.record_event, "warning", "Bluetooth",
                    "No se pudo iniciar el escáner BLE. Comprueba el adaptador y las dependencias de Bluetooth."),
        ),
                                  name="bluetooth-sensors", daemon=True)
        bluetooth_thread.start()
        try:
            if kiosk:
                kiosk_browser = subprocess.Popen(chromium_kiosk_command(browser, url, args.kiosk_setup))
            elif args.open_browser:
                webbrowser.open(url)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            panel.display_power.set(False)
            stop_history.set()
            panel.history_wake.set()
            history_thread.join()
            bluetooth_thread.join(timeout=3)
            if kiosk_browser is not None and kiosk_browser.poll() is None:
                kiosk_browser.terminate()
            panel.pool.shutdown()


if __name__ == "__main__":
    main()
