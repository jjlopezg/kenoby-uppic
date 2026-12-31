"""Discover and control TP-Link Tapo lights and plugs using python-kasa."""

import asyncio
from colorsys import hsv_to_rgb, rgb_to_hsv
from contextlib import asynccontextmanager
from ipaddress import IPv4Address

from .lighting import choice, color, setting_value, slider
from .outlet import plug_setting_value, reading

ID = "tapo"
LABEL = "TP-Link Tapo"
KIND = "plug"
METERING_KINDS = ("plug",)
HELP = "Busca tu Tapo en la red o introduce su IP. Para los modelos Matter, puedes usar la integración Matter sin cuenta TP-Link."
ALTERNATE = {"id": "matter", "label": "Usar Matter si es compatible"}
FIELDS = [
    {"id": "host", "label": "Dirección IPv4", "placeholder": "192.168.1.50"},
    {"id": "kind", "label": "Tipo de tarjeta", "options": [["plug", "Enchufe"], ["light", "Luz"]]},
    {"id": "username", "label": "Correo de la cuenta TP-Link", "type": "email", "secret": True},
    {"id": "password", "label": "Contraseña de la cuenta TP-Link", "type": "password"},
]
CONNECTION_FIELDS = FIELDS[2:]
FAMILIES = {"SMART.TAPOPLUG": "plug", "SMART.TAPOBULB": "light"}
DEMO_DEVICES = (
    {"host": "192.0.2.61", "kind": "plug", "label": "Enchufe Tapo (demo)", "model": "P110"},
    {"host": "192.0.2.62", "kind": "light", "label": "Luz Tapo (demo)", "model": "L530"},
)


def device_config(data, demo):
    kind = data.get("kind", KIND)
    if kind not in ("light", "plug"):
        raise ValueError("Selecciona luz o enchufe.")
    if demo:
        return {"kind": kind, "host": next(
            (device["host"] for device in DEMO_DEVICES if device["host"] == data.get("host")), None
        )}
    try:
        address = IPv4Address(str(data.get("host", "")))
        if not address.is_private or address.is_loopback or address.is_unspecified or address.is_reserved:
            raise ValueError
    except ValueError:
        raise ValueError("Introduce la dirección IPv4 local del Tapo.") from None
    return {"host": str(address), "kind": kind}


def credentials(data):
    username, password = data.get("username"), data.get("password")
    if (not isinstance(username, str) or not 1 <= len(username.strip()) <= 254
            or not isinstance(password, str) or not 1 <= len(password) <= 256):
        raise ValueError("Introduce el correo y la contraseña de la cuenta TP-Link.")
    return {"username": username.strip(), "password": password}


def kasa_discovery():
    try:
        from kasa import Discover
    except ImportError:
        raise FileNotFoundError("Instala python-kasa en el entorno de Python del panel.") from None
    return Discover


def family_kind(device):
    return FAMILIES.get(device.config.connection_type.device_family.value)


async def discover_tapo():
    devices = await kasa_discovery().discover(discovery_timeout=3, timeout=2)
    try:
        found = []
        for host, device in devices.items():
            kind = family_kind(device)
            if kind:
                model = device.model or "Tapo"
                found.append({"host": host, "kind": kind, "model": model,
                              "label": (device.alias or f"Tapo {host}")[:45]})
        return found
    finally:
        await asyncio.gather(*(device.disconnect() for device in devices.values()), return_exceptions=True)


def discover(demo):
    return list(DEMO_DEVICES) if demo else asyncio.run(discover_tapo())


@asynccontextmanager
async def connected_device(config, secrets):
    discover = kasa_discovery()
    from kasa import Credentials

    device = await discover.discover_single(
        config["host"], credentials=Credentials(secrets["username"], secrets["password"]),
        discovery_timeout=3, timeout=2,
    )
    try:
        if family_kind(device) != config["kind"]:
            raise ValueError("El equipo no corresponde al tipo de Tapo seleccionado.")
        yield device
    finally:
        await device.disconnect()


async def set_or_read_power(config, on, secrets):
    async with connected_device(config, secrets) as device:
        if on is not None:
            await (device.turn_on() if on else device.turn_off())
        await device.update()
        return device.is_on


def power(config, on=None, secrets=None):
    return asyncio.run(set_or_read_power(config, on, secrets))


def read_light(device, light, effects, preset):
    controls = {}
    if light.has_feature("brightness"):
        controls["brightness"] = slider(light.brightness, 1, 100)
    if temperature := light.get_feature("color_temp"):
        controls["temperature"] = slider(light.color_temp or temperature.minimum_value,
                                         temperature.minimum_value, temperature.maximum_value)
    if light.has_feature("hsv"):
        hsv = light.hsv
        rgb = [round(channel * 255) for channel in hsv_to_rgb(hsv.hue / 360, hsv.saturation / 100, 1)]
        controls["color"] = color((rgb[0] << 16) | (rgb[1] << 8) | rgb[2])
    if effects and effects.effect_list:
        controls["effect"] = choice(effects.effect, effects.effect_list)
    if preset:
        from kasa import KasaException

        try:
            controls["preset"] = choice(preset.value, preset.choices or ())
        except (KasaException, KeyError, ValueError):
            pass
    return {"on": device.is_on, "controls": {key: item for key, item in controls.items() if item}}


async def adjust_light(config, change, secrets):
    from kasa import Module

    async with connected_device(config, secrets) as device:
        await device.update()
        light = device.modules.get(Module.Light)
        effects = device.modules.get(Module.LightEffect)
        preset = device.features.get("light_preset")
        if light is None:
            if change:
                raise ValueError("Esta bombilla solo admite el control de encendido.")
            return {"on": device.is_on, "controls": {}}
        state = read_light(device, light, effects, preset)
        if change:
            value = setting_value(state["controls"], change)
            if change[0] == "brightness":
                await light.set_brightness(value)
            elif change[0] == "temperature":
                await light.set_color_temp(value)
            elif change[0] == "effect":
                await effects.set_effect(value)
            elif change[0] == "preset":
                await preset.set_value(value)
            else:
                hue, saturation, _ = rgb_to_hsv((value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255)
                await light.set_hsv(round(hue * 360) % 360, round(saturation * 100))
            await device.update()
            state = read_light(device, light, effects, preset)
        return state


def light_controls(config, change=None, secrets=None):
    return asyncio.run(adjust_light(config, change, secrets))


PLUG_SWITCHES = {"auto_off_enabled": "auto_off", "led": "led", "child_lock": "child_lock"}
PLUG_METERS = {
    "current_consumption": "power", "consumption_today": "today",
    "consumption_this_month": "month", "consumption_total": "since_reboot",
    "voltage": "voltage", "current": "current",
}


def plug_features(features, read_errors):
    controls, metrics, setters = {}, {}, {}
    for feature_id, key in {**PLUG_SWITCHES, **PLUG_METERS, "auto_off_minutes": "auto_off_minutes"}.items():
        feature = features.get(feature_id)
        if feature is None:
            continue
        try:
            value = feature.value
        except read_errors:
            continue
        if feature_id in PLUG_METERS:
            if reading(value):
                metrics[key] = value
            continue
        if feature_id in PLUG_SWITCHES and type(value) is bool:
            controls[key] = {"type": "toggle", "value": value}
        elif feature_id == "auto_off_minutes" and type(value) is int:
            # Some versions expose a generic number range instead of device-specific limits.
            low, high = feature.minimum_value, feature.maximum_value
            controls[key] = {"type": "number", "value": value, "min": max(1, low or 1),
                             "max": high if high is not None else 1440}
        if key in controls:
            setters[key] = feature
    return controls, metrics, setters


async def adjust_plug(config, change, secrets):
    from kasa import KasaException

    async with connected_device(config, secrets) as device:
        await device.update()
        errors = (KasaException, KeyError, ValueError)
        controls, metrics, setters = plug_features(device.features, errors)
        if change:
            value = plug_setting_value(controls, change)
            await setters[change[0]].set_value(value)
            await device.update()
            controls, metrics, _ = plug_features(device.features, errors)
        return {"on": device.is_on, "controls": controls, "metrics": metrics}


def plug_controls(config, change=None, secrets=None):
    return asyncio.run(adjust_plug(config, change, secrets))
