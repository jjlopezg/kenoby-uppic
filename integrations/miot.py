"""Power control for Xiaomi devices that expose an MIoT switch."""

import os
import json
import re
import socket
from functools import lru_cache
from ipaddress import IPv4Address
from time import monotonic
from urllib.parse import urlencode
from urllib.request import urlopen

from .lighting import choice, color, setting_value, slider
from .outlet import plug_setting_value, reading

ID = "miot"
LABEL = "Xiaomi MIoT · IP y token"
KIND = "device"
METERING_KINDS = ("plug",)
HELP = "Busca la IP, introduce el token del equipo y pulsa Consultar modelo. Si hay una ficha pública, Upic sugiere el control de encendido."
SPEC_ROOT = "https://miot-spec.org/miot-spec-v2"
DISCOVERY_PORT = 54321
DISCOVERY_HELLO = bytes.fromhex("21310020") + b"\xff" * 28
DEMO_HOST = "192.0.2.63"
FIELDS = [
    {"id": "host", "label": "Dirección IPv4", "placeholder": "192.168.1.50", "discover": True,
     "demo": True, "demoOptional": True},
    {"id": "token", "label": "Token miIO", "type": "password", "length": 32, "pattern": "[0-9A-Fa-f]{32}",
     "demo": True, "realOnly": True,
     "guidance": {
         "label": "Cómo conseguir el token miIO",
         "text": "El token es el código de 32 caracteres hexadecimales de ese equipo. Busca el token en la información del dispositivo de Xiaomi Home si tu modelo lo muestra. La guía recoge cómo verlo en algunas centrales Xiaomi. Si no aparece, consulta las opciones disponibles para tu modelo. La búsqueda en la red solo obtiene la IP.",
         "link": {"label": "Ver la guía de referencia sobre tokens",
                  "url": "https://www.home-assistant.io/integrations/xiaomi_miio/#retrieving-the-access-token"},
     }},
    {"id": "kind", "label": "Tipo de tarjeta", "options": [
        ["device", "Dispositivo"], ["light", "Luz"], ["plug", "Enchufe"], ["switch", "Interruptor"],
    ]},
    {"id": "siid", "label": "ID de servicio (SIID)", "type": "number", "advanced": True, "demo": True, "demoOptional": True,
     "hint": "Identifica la función que se va a controlar, como la luz o la toma. Consultar modelo puede rellenarlo."},
    {"id": "piid", "label": "ID de propiedad de encendido (PIID)", "type": "number", "advanced": True, "demo": True, "demoOptional": True,
     "hint": "Identifica la propiedad de encendido y apagado dentro de esa función."},
]


def local_host(data):
    try:
        host = IPv4Address(str(data.get("host", "")))
    except ValueError:
        raise ValueError("Introduce una dirección IPv4 local válida.") from None
    if not host.is_private or host.is_loopback or host.is_unspecified or host.is_reserved:
        raise ValueError("Introduce una dirección IPv4 local válida.")
    return str(host)


def device_config(data, demo):
    kind = data.get("kind", KIND)
    if kind not in ("light", "plug", "device", "switch"):
        raise ValueError("Selecciona un tipo de tarjeta.")
    if demo:
        return {"kind": kind, "host": DEMO_HOST if data.get("host") == DEMO_HOST else None}
    host = local_host(data)
    try:
        siid, piid = (int(str(data.get(field, ""))) for field in ("siid", "piid"))
        if not (1 <= siid <= 65535 and 1 <= piid <= 65535):
            raise ValueError
    except ValueError:
        raise ValueError("SIID y PIID deben ser números enteros positivos.") from None
    return {"host": host, "kind": kind, "siid": siid, "piid": piid}


def credentials(data):
    token = data.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"[a-fA-F0-9]{32}", token):
        raise ValueError("El token miIO debe tener 32 caracteres hexadecimales.")
    return {"token": token}


def public_spec(path, limit):
    with urlopen(SPEC_ROOT + path, timeout=5) as response:
        return json.loads(response.read(limit))


@lru_cache(maxsize=1)
def released_models():
    models = {}
    for item in public_spec("/instances?status=released", 8 * 1024 * 1024)["instances"]:
        model, urn = item.get("model"), item.get("type")
        if isinstance(model, str) and isinstance(urn, str) and urn.startswith("urn:miot-spec-v2:device:"):
            models[model] = urn
    return models


def spec_type(item, category):
    urn = str(item.get("type", "")).split(":")
    return urn[3] if len(urn) > 3 and urn[:3] == ["urn", "miot-spec-v2", category] else None


@lru_cache(maxsize=64)
def model_spec(model):
    if not isinstance(model, str) or not re.fullmatch(r"[a-zA-Z0-9._-]{1,100}", model):
        return {}
    urn = released_models().get(model)
    if not urn:
        return {}
    return public_spec("/instance?" + urlencode({"type": urn}), 512 * 1024)


def power_fields(model):
    spec = model_spec(model)
    kinds = {"light": "light", "outlet": "plug", "switch": "switch"}
    device_kind = kinds.get(spec_type(spec, "device"))
    controls = []
    for service in spec.get("services", []):
        service_kind = spec_type(service, "service")
        kind = (device_kind or "switch") if service_kind == "switch" else kinds.get(service_kind)
        siid = service.get("iid")
        if kind is None or type(siid) is not int or not 1 <= siid <= 65535:
            continue
        for field in service.get("properties", []):
            piid = field.get("iid")
            if (spec_type(field, "property") == "on" and field.get("format") == "bool"
                    and {"read", "write"}.issubset(field.get("access") or [])
                    and type(piid) is int and 1 <= piid <= 65535):
                label = str(service.get("description") or "Encendido")[:70]
                controls.append({"label": f"{label} · SIID {siid}, PIID {piid}",
                                 "values": {"siid": siid, "piid": piid, "kind": kind}})
    return controls


def identify(data, demo):
    if demo:
        kind = data.get("kind") if data.get("kind") in ("light", "plug", "switch") else "plug"
        label = {"light": "Luz simulada", "plug": "Enchufe simulado", "switch": "Interruptor simulado"}[kind]
        return {"model": "Xiaomi MIoT (simulado)", "choices": [
            {"label": label, "values": {"siid": 2, "piid": 1, "kind": kind}},
        ]}
    host = local_host(data)
    token = credentials(data)["token"]
    try:
        from miio.miot_device import MiotDevice
    except ImportError:
        raise FileNotFoundError("Instala python-miio en el entorno de Python del panel.") from None

    model = MiotDevice(host, token, timeout=2).info().model
    try:
        choices = power_fields(model)
    except (OSError, ValueError, KeyError, TypeError):
        return {"model": model, "message": "El modelo respondió, pero no se pudo consultar su ficha. Puedes indicar los campos avanzados si los conoces."}
    return {"model": model, "choices": choices, **({} if choices else {
        "message": "No hay un control de encendido estándar en la ficha. Introduce SIID y PIID solo si conoces los del equipo.",
    })}


def discover(demo):
    if demo:
        return [{"host": DEMO_HOST, "label": "Xiaomi miIO (demo)"}]
    found = set()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(DISCOVERY_HELLO, ("255.255.255.255", DISCOVERY_PORT))
        deadline = monotonic() + 3
        while (remaining := deadline - monotonic()) > 0:
            sock.settimeout(remaining)
            try:
                packet, (host, _) = sock.recvfrom(1024)
            except TimeoutError:
                break
            # Only the public discovery header is needed. Never retain the payload.
            if packet[:4] == b"\x21\x31\x00\x20" and len(packet) == 32 and packet != DISCOVERY_HELLO:
                found.add(host)
    return [{"host": host, "label": "Xiaomi miIO"}
            for host in sorted(found, key=IPv4Address)]


def miot_client(config, secrets):
    from miio.miot_device import MiotDevice

    token = secrets["token"] if secrets is not None else os.environ[config["token_env"]]
    return MiotDevice(config["host"], token, timeout=2)


def request(config, on=None, secrets=None):
    client = miot_client(config, secrets)
    siid, piid = config["siid"], config["piid"]
    response = (client.get_property_by(siid, piid) if on is None
                else client.set_property_by(siid, piid, on))
    result = response[0]
    if result["code"] != 0:
        raise ValueError(f"MIoT respondió con código {result['code']}")
    return result["value"] if on is None else on


def power(config, on=None, secrets=None):
    value = request(config, on, secrets)
    if type(value) not in (bool, int) or value not in (0, 1):
        raise ValueError("La propiedad seleccionada no devuelve un estado de encendido.")
    return bool(value)


def property_choices(field, value):
    labels = {str(item["value"]): str(item.get("description") or item["value"])[:100]
              for item in (field.get("value-list") or []) if isinstance(item, dict)
              and type(item.get("value")) is int}
    return choice(str(value), labels, labels) if type(value) is int else None


def light_controls(config, change=None, secrets=None):
    client = miot_client(config, secrets)
    siid, piid = config["siid"], config["piid"]
    response = client.get_property_by(siid, piid)[0]
    on = response.get("value")
    if response["code"] != 0 or type(on) not in (bool, int) or on not in (0, 1):
        raise ValueError("No se pudo leer el estado de la luz Xiaomi.")
    try:
        spec = model_spec(client.info().model)
    except (OSError, ValueError, KeyError, TypeError):
        spec = {}

    fields = {}
    controls = {}
    names = {"brightness": "brightness", "color-temperature": "temperature", "color": "color", "mode": "mode"}
    for service in spec.get("services", []):
        if service.get("iid") != siid:
            continue
        for field in service.get("properties", []):
            key = names.get(spec_type(field, "property"))
            prop = field.get("iid")
            if (not key or key in controls or not {"read", "write"}.issubset(field.get("access") or [])
                    or type(prop) is not int or not 1 <= prop <= 65535):
                continue
            result = client.get_property_by(siid, prop)[0]
            if result.get("code") != 0:
                continue
            value = result.get("value")
            limits = field.get("value-range", [])
            if key == "color":
                control = color(value)
            elif key == "mode":
                control = property_choices(field, value)
            elif isinstance(limits, list) and len(limits) == 3:
                control = slider(value, *limits)
            else:
                control = None
            if control:
                fields[key] = prop
                controls[key] = control
    if change:
        key = change[0]
        value = setting_value(controls, change)
        if key == "mode":
            value = int(value)
        if client.set_property_by(siid, fields[key], value)[0].get("code") != 0:
            raise ValueError("La bombilla Xiaomi rechazó el ajuste.")
        changed = client.get_property_by(siid, fields[key])[0]
        if changed.get("code") == 0:
            if key == "color":
                controls[key] = color(changed.get("value")) or controls[key]
            elif type(changed.get("value")) is int:
                controls[key]["value"] = str(changed["value"]) if key == "mode" else changed["value"]
        response = client.get_property_by(siid, piid)[0]
        if response.get("code") == 0 and response.get("value") in (0, 1):
            on = response["value"]
    return {"on": bool(on), "controls": controls}


OUTLET_METERS = {
    "electric-power": ("power", {"watt": 1, "w": 1, "mw": 0.001}),
    "power-consumption": ("total", {"kwh": 1, "wh": 0.001}),
    "voltage": ("voltage", {"volt": 1, "v": 1, "mv": 0.001}),
    "electric-current": ("current", {"ampere": 1, "a": 1, "ma": 0.001}),
}


def outlet_services(spec, siid):
    services = spec.get("services", [])
    outlet = next((service for service in services if service.get("iid") == siid), None)
    if outlet is None:
        return []
    outlets = [item for item in services if spec_type(item, "service") in ("outlet", "switch", "light")]
    return [outlet, *(item for item in services if item is not outlet)] if outlets == [outlet] else [outlet]


def outlet_meter_fields(spec, siid):
    # A shared meter on a multi-outlet strip cannot be attributed to one socket.
    outlet, *shared = outlet_services(spec, siid) or [None]
    if outlet is None:
        return {}
    meters = [item for item in shared if spec_type(item, "service") == "power-consumption"]
    candidates = [outlet, *meters] if len(meters) == 1 else [outlet]
    fields = {}
    for candidate in candidates:
        iid = candidate.get("iid")
        for field in candidate.get("properties", []):
            definition = OUTLET_METERS.get(spec_type(field, "property"))
            piid = field.get("iid")
            if not definition or "read" not in (field.get("access") or []) or type(iid) is not int or type(piid) is not int:
                continue
            key, units = definition
            factor = units.get(str(field.get("unit", "")).lower())
            description = str(field.get("description", ""))
            if scale := re.search(r"(?:^|[:：\s(])(\d+(?:\.\d+)?)\s*(kwh|wh|mw|w|mv|v|ma|a)\b", description, re.I):
                if unit := units.get(scale[2].lower()):
                    factor = float(scale[1]) * unit
            if factor and reading(factor):
                fields.setdefault(key, (iid, piid, factor))
    return fields


def outlet_setting_fields(spec, siid):
    fields = {}
    for service in outlet_services(spec, siid):
        iid = service.get("iid")
        if type(iid) is not int:
            continue
        kind = spec_type(service, "service")
        for field in service.get("properties", []):
            prop = spec_type(field, "property")
            piid = field.get("iid")
            if type(piid) is not int or not {"read", "write"}.issubset(field.get("access") or []):
                continue
            if iid == siid and prop == "default-power-on-state":
                fields.setdefault("power_restore", []).append((iid, piid, field))
            elif (kind, prop) == ("indicator-light", "on") and field.get("format") == "bool":
                fields.setdefault("led", []).append((iid, piid, field))
            elif kind in ("switch", "outlet", "physical-controls-locked") and prop == "physical-controls-locked" and field.get("format") == "bool":
                fields.setdefault("child_lock", []).append((iid, piid, field))
    return {key: items[0] for key, items in fields.items() if len(items) == 1}


def plug_controls(config, change=None, secrets=None):
    from miio.exceptions import DeviceException

    client = miot_client(config, secrets)
    siid, piid = config["siid"], config["piid"]
    result = client.get_property_by(siid, piid)[0]
    on = result.get("value")
    if result.get("code") != 0 or type(on) not in (bool, int) or on not in (0, 1):
        raise ValueError("No se pudo leer el estado del enchufe Xiaomi.")
    metrics = {}
    try:
        spec = model_spec(client.info().model)
    except (OSError, ValueError, KeyError, TypeError, DeviceException):
        spec = {}

    def read(service, prop):
        try:
            result = client.get_property_by(service, prop)[0]
            return result.get("value") if result.get("code") == 0 else None
        except (DeviceException, IndexError):
            return None

    def read_setting(key, field, value):
        if key == "power_restore":
            return property_choices(field, value)
        if type(value) in (bool, int) and value in (0, 1):
            return {"type": "toggle", "value": bool(value)}
        return None

    settings = outlet_setting_fields(spec, siid)
    controls = {}
    for key, (service, prop, field) in settings.items():
        if control := read_setting(key, field, read(service, prop)):
            controls[key] = control
    if change:
        key = change[0]
        value = plug_setting_value(controls, change)
        service, prop, field = settings[key]
        if client.set_property_by(service, prop, int(value) if key == "power_restore" else value)[0].get("code") != 0:
            raise ValueError("El enchufe Xiaomi rechazó el ajuste.")
        if control := read_setting(key, field, read(service, prop)):
            controls[key] = control
    for key, (service, prop, factor) in outlet_meter_fields(spec, siid).items():
        value = read(service, prop)
        if reading(value) and reading(value * factor):
            metrics[key] = value * factor
    return {"on": bool(on), "controls": controls, "metrics": metrics}
