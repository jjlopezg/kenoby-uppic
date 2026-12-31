"""Reusable Home Assistant connection for device plugins."""

from ipaddress import ip_address
import json
import math
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .lighting import choice, color, setting_value, slider

ID = "home_assistant"
LABEL = "Home Assistant"
CONNECTION_FIELDS = [
    {"id": "host", "label": "URL de Home Assistant", "type": "url", "placeholder": "http://homeassistant.local:8123"},
    {"id": "token", "label": "Token de acceso de Home Assistant", "type": "password", "maxLength": 1024},
]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def controller_url(value):
    try:
        url = urlsplit(str(value or "").strip())
        host = url.hostname or ""
        port = url.port
        if (url.scheme not in ("http", "https") or not host or url.username is not None
                or url.password is not None or url.query or url.fragment or url.path not in ("", "/")):
            raise ValueError
        if url.scheme == "http" and not (host.endswith(".local") or host == "localhost"):
            address = ip_address(host)
            if not (address.is_private or address.is_loopback):
                raise ValueError
        authority = f"[{host}]" if ":" in host else host
        return f"{url.scheme}://{authority}" + (f":{port}" if port is not None else "")
    except ValueError:
        raise ValueError("Introduce la URL de Home Assistant. Usa HTTPS o una dirección HTTP local.") from None


def credentials(data):
    token = data.get("token")
    if not isinstance(token, str) or not 1 <= len(token.strip()) <= 1024 or any(c.isspace() for c in token.strip()):
        raise ValueError("Introduce un token de acceso de Home Assistant válido.")
    return {"token": token.strip()}


def connection_config(data, demo):
    return {"host": "demo" if demo else controller_url(data.get("host"))}


def device_config(data, demo):
    entity = data.get("entity")
    if not isinstance(entity, str) or not re.fullmatch(r"(light|switch)\.[a-z0-9_]{1,120}", entity):
        raise ValueError("Selecciona una entidad de Home Assistant de tipo light o switch.")
    kind = "light" if entity.startswith("light.") else "switch" if data.get("kind") == "switch" else "plug"
    requested = data.get("kind")
    if requested in ("light", "plug", "switch") and requested != kind:
        raise ValueError("La entidad no corresponde al tipo de dispositivo seleccionado.")
    return {**connection_config(data, demo), "entity": entity, "kind": kind}


def identity(config):
    return config.get("host"), config.get("entity")


def api(host, token, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    request = Request(host + path, data=body, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
    })
    with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=4) as response:
        return json.loads(response.read(1024 * 1024))


def browse_entities(data, domain):
    host = controller_url(data.get("host"))
    token = credentials(data)["token"]
    template = (
        "{% set ns = namespace(items=[]) %}"
        "{% for id in integration_entities(" + json.dumps(domain) + ") | sort %}"
        "{% if id.split('.')[0] in ['light', 'switch'] %}"
        "{% set ns.items = ns.items + [{'id': id, 'label': state_attr(id, 'friendly_name') or id}] %}"
        "{% endif %}{% endfor %}{{ ns.items | to_json }}"
    )
    return api(host, token, "/api/template", {"template": template})


def power(config, on=None, secrets=None):
    host, entity, token = config["host"], config["entity"], secrets["token"]
    if on is not None:
        domain = entity.partition(".")[0]
        action = "turn_on" if on else "turn_off"
        api(host, token, f"/api/services/{domain}/{action}", {"entity_id": entity})
        return on
    state = api(host, token, f"/api/states/{entity}")["state"]
    if state not in ("on", "off"):
        raise ValueError("La entidad de Home Assistant no está disponible.")
    return state == "on"


ELECTRICAL_UNITS = {
    "power": ("power", {"mW": 0.001, "W": 1, "kW": 1000, "MW": 1000000}),
    "energy": ("total", {"mWh": 0.000001, "Wh": 0.001, "kWh": 1, "MWh": 1000,
                         "J": 1 / 3600000, "kJ": 1 / 3600, "MJ": 1 / 3.6}),
    "voltage": ("voltage", {"mV": 0.001, "V": 1, "kV": 1000}),
    "current": ("current", {"µA": 0.000001, "mA": 0.001, "A": 1}),
    "frequency": ("frequency", {"Hz": 1, "kHz": 1000}),
}


def electrical_metrics(config, secrets, integration):
    """Read metering entities belonging to the configured device and integration."""
    template = (
        "{% set entity = " + json.dumps(config["entity"]) + " %}"
        "{% set device = device_id(entity) %}"
        "{% set ids = integration_entities(" + json.dumps(integration) + ") %}"
        "{% set ns = namespace(actuators=[], sensors=[]) %}"
        "{% if device %}{% for id in device_entities(device) if id in ids %}"
        "{% set domain = id.split('.')[0] %}"
        "{% if domain in ['switch', 'light', 'fan', 'cover', 'climate', 'valve', 'water_heater'] %}"
        "{% set ns.actuators = ns.actuators + [id] %}"
        "{% elif domain == 'sensor' and state_attr(id, 'device_class') in "
        + json.dumps(list(ELECTRICAL_UNITS)) + " %}"
        "{% set ns.sensors = ns.sensors + [[state_attr(id, 'device_class'), "
        "state_attr(id, 'unit_of_measurement'), state_attr(id, 'state_class'), states(id)]] %}"
        "{% endif %}{% endfor %}{% endif %}"
        "{{ (ns.sensors if ns.actuators == [entity] else []) | to_json }}"
    )
    try:
        rows = api(config["host"], secrets["token"], "/api/template", {"template": template})
    except (OSError, ValueError):
        return {}
    if not isinstance(rows, list):
        return {}
    candidates = {}
    for row in rows:
        if not isinstance(row, list) or len(row) != 4:
            continue
        kind, unit, state_class, value = row
        if not isinstance(kind, str) or not isinstance(unit, str) or kind not in ELECTRICAL_UNITS:
            continue
        if kind == "energy" and state_class not in ("total_increasing", "total"):
            continue
        key, units = ELECTRICAL_UNITS[kind]
        if unit not in units:
            continue
        try:
            number = float(value) * units[unit] if type(value) in (str, int, float) else None
        except (ValueError, OverflowError):
            number = None
        if number is not None and (not math.isfinite(number) or (key in ("total", "frequency") and number < 0)):
            number = None
        candidates.setdefault(key, []).append(number)
    # Multiple entities of one class may report different channels or directions.
    return {key: values[0] for key, values in candidates.items() if len(values) == 1 and values[0] is not None}


def light_controls(config, change=None, secrets=None):
    host, entity, token = config["host"], config["entity"], secrets["token"]
    if not entity.startswith("light."):
        raise ValueError("La entidad configurada no es una luz.")

    def read():
        state = api(host, token, f"/api/states/{entity}")
        if state["state"] not in ("on", "off"):
            raise ValueError("La bombilla no está disponible.")
        attrs = state.get("attributes", {})
        modes = set(attrs.get("supported_color_modes") or [])
        controls = {}
        if modes - {"onoff", "unknown"}:
            brightness = attrs.get("brightness")
            controls["brightness"] = slider(round(brightness * 100 / 255) if type(brightness) is int else 100, 1, 100)
        if "color_temp" in modes:
            low, high = attrs.get("min_color_temp_kelvin"), attrs.get("max_color_temp_kelvin")
            controls["temperature"] = slider(attrs.get("color_temp_kelvin") or low, low, high)
        if modes & {"hs", "xy", "rgb", "rgbw", "rgbww"}:
            rgb = attrs.get("rgb_color") or [255, 255, 255]
            if len(rgb) == 3 and all(type(channel) is int and 0 <= channel <= 255 for channel in rgb):
                controls["color"] = color((rgb[0] << 16) | (rgb[1] << 8) | rgb[2])
        options = [effect for effect in attrs.get("effect_list") or [] if isinstance(effect, str)]
        if options:
            controls["effect"] = choice(attrs.get("effect"), options)
        if "white" in modes:
            controls["white"] = {"type": "action"}
        features = attrs.get("supported_features")
        if type(features) is int and features & 8:  # LightEntityFeature.FLASH
            controls["flash"] = {"type": "action"}
        return {"on": state["state"] == "on", "controls": {key: item for key, item in controls.items() if item}}

    state = read()
    if change:
        key = change[0]
        if state["controls"].get(key, {}).get("type") == "action":
            if change[1] is not True:
                raise ValueError("Selecciona una acción disponible en la luz.")
            brightness = state["controls"].get("brightness", {}).get("value", 100)
            fields = {"white": {"white": max(1, round(brightness * 255 / 100))},
                      "flash": {"flash": "short"}}[key]
        else:
            value = setting_value(state["controls"], change)
            field = {"brightness": "brightness_pct", "temperature": "color_temp_kelvin",
                     "color": "rgb_color", "effect": "effect"}[key]
            if key == "color":
                value = [value >> 16, (value >> 8) & 255, value & 255]
            fields = {field: value}
        api(host, token, "/api/services/light/turn_on", {"entity_id": entity, **fields})
        state = read()
    return state
