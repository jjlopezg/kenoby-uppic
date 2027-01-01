"""Receive temperature and humidity from Xiaomi clock advertisements."""

import asyncio
from collections import deque
import math
import re
from threading import Condition
from time import monotonic


ID = "xiaomi_ble"
LABEL = "Sensor Xiaomi · Bluetooth"
KIND = "sensor"
CARD_TYPES = {KIND: {"label": "Sensor Bluetooth", "icon": "bluetooth", "view": "sensor", "requiresBluetooth": True}}
HELP = "Busca el sensor con el Bluetooth del equipo que ejecuta Upic. Si cifra sus lecturas, introduce su clave BLE de 32 caracteres."
FIELDS = [
    {"id": "address", "label": "Dirección Bluetooth", "placeholder": "AA:BB:CC:DD:EE:FF", "discover": True, "demo": True},
    {"id": "bindkey", "label": "Clave BLE", "type": "password", "optional": True, "length": 32, "pattern": "[0-9A-Fa-f]{32}"},
]
METRICS = {"temperature": ("Temperatura", "°C", "home"), "humidity": ("Humedad", "%", "drop"),
           "battery": ("Batería", "%", "device")}
MODELS = {0x045B: "LYWSD02", 0x16E4: "LYWSD02MMC", 0x2542: "LYWSD02MMC"}
MIOT_MODELS = {0x16E4: "miaomiaoce.sensor_ht.o2"}
MIBEACON = "0000fe95-0000-1000-8000-00805f9b34fb"
DEMO_ADDRESS = "02:00:00:00:00:24"
DEMO_VALUES = {"temperature": 22.4, "humidity": 54.0, "battery": 87.0}
MAX_AGE = 20 * 60
DISCOVERY_TIMEOUT = 25
READ_TIMEOUT = 30


def device_config(data, demo):
    address = str(data.get("address") or "").upper()
    if not re.fullmatch(r"[0-9A-F]{2}(?::[0-9A-F]{2}){5}", address):
        raise ValueError("Selecciona o introduce la dirección Bluetooth del sensor.")
    return {"address": address, "kind": KIND}


def credentials(data):
    key = data.get("bindkey") or ""
    if not isinstance(key, str) or (key and not re.fullmatch(r"[0-9A-Fa-f]{32}", key)):
        raise ValueError("La clave BLE debe tener 32 caracteres hexadecimales.")
    return {"bindkey": key}


def identity(config):
    return config["address"]


def libraries():
    try:
        from bleak import BleakScanner
        from home_assistant_bluetooth import BluetoothServiceInfo
        from xiaomi_ble import XiaomiBluetoothDeviceData
    except ImportError:
        raise FileNotFoundError("Instala bleak y xiaomi-ble en el Python de Upic.") from None
    return BleakScanner, BluetoothServiceInfo, XiaomiBluetoothDeviceData


def model_for(packet):
    return MODELS.get(int.from_bytes(packet[2:4], "little")) if len(packet) >= 5 else None


def decode(frames, secret=None):
    _, service_info, decoder_cls = libraries()
    decoder = decoder_cls(bindkey=bytes.fromhex(secret["bindkey"]) if (secret or {}).get("bindkey") else None)
    readings = {}
    for address, model, packet, rssi in frames:
        event = service_info(name=model, address=address, rssi=rssi, manufacturer_data={},
                             service_data={MIBEACON: packet}, service_uuids=[MIBEACON], source="Upic")
        try:
            update = decoder.update(event)
        except (ValueError, IndexError):
            continue
        for key, description in update.entity_descriptions.items():
            name, unit = description.device_class, description.native_unit_of_measurement
            row = update.entity_values.get(key)
            reading = row.native_value if row is not None else None
            if name in METRICS and unit == METRICS[name][1] and type(reading) in (float, int) and math.isfinite(reading):
                readings[str(name)] = reading
    return readings


class Scanner:
    def __init__(self):
        self.condition = Condition()
        self.frames = {}
        self.keep_until = 0
        self.failed = False

    def observe(self, device, advertising):
        packet = advertising.service_data.get(MIBEACON, b"")
        model = model_for(packet)
        if model is None:
            return
        address = device.address.upper()
        with self.condition:
            now = monotonic()
            self.frames = {key: items for key, items in self.frames.items() if now - items[-1][0] <= MAX_AGE}
            if address not in self.frames and len(self.frames) >= 256:
                return
            queue = self.frames.setdefault(address, deque(maxlen=32))
            entry = (address, model, packet, advertising.rssi)
            if queue and queue[-1][1] == entry:
                queue.pop()
            queue.append((now, entry))
            self.condition.notify_all()

    def read(self, address, secrets=None):
        with self.condition:
            now = monotonic()
            frames = [entry for timestamp, entry in self.frames.get(address, ()) if now - timestamp <= MAX_AGE]
        return decode(frames, secrets) if frames else {}

    def discover(self):
        libraries()
        with self.condition:
            self.failed = False
            self.keep_until = max(self.keep_until, monotonic() + DISCOVERY_TIMEOUT + 1)
            self.condition.wait_for(lambda: self.failed or any(monotonic() - items[-1][0] <= DISCOVERY_TIMEOUT
                                                               for items in self.frames.values()), timeout=DISCOVERY_TIMEOUT)
            if self.failed:
                raise ValueError("No se pudo iniciar Bluetooth. Comprueba el adaptador del equipo que ejecuta Upic.")
            found = [items[-1][1] for items in self.frames.values() if monotonic() - items[-1][0] <= DISCOVERY_TIMEOUT]
        return [{"address": address, "model": model, "label": "Reloj Xiaomi " + model,
                 "miotModel": MIOT_MODELS.get(int.from_bytes(packet[2:4], "little"))}
                for address, model, packet, _ in sorted(found)]

    def verify(self, address, secrets):
        libraries()
        deadline = monotonic() + READ_TIMEOUT
        with self.condition:
            self.failed = False
            self.keep_until = max(self.keep_until, deadline + 1)
        while monotonic() < deadline:
            readings = self.read(address, secrets)
            if any(name in readings for name in ("temperature", "humidity")):
                return readings
            with self.condition:
                if self.failed:
                    raise ValueError("No se pudo iniciar Bluetooth en el equipo.")
                self.condition.wait(timeout=1)
        raise ValueError("El reloj no publicó temperatura ni humedad. Comprueba la distancia y la clave BLE si cifra sus lecturas.")

    def run(self, stop, configured, on_error):
        async def listen():
            scanner, _, _ = libraries()
            async with scanner(detection_callback=self.observe):
                while not stop.is_set() and (configured() or self.keep_until > monotonic()):
                    await asyncio.sleep(0.5)

        while not stop.is_set():
            if not (configured() or self.keep_until > monotonic()):
                stop.wait(0.5)
                continue
            with self.condition:
                self.failed = False
            try:
                asyncio.run(listen())
            except Exception:
                with self.condition:
                    self.failed = True
                    self.condition.notify_all()
                on_error()
                stop.wait(4)
