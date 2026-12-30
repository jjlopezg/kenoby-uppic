"""Discover and control TP-Link Tapo lights and plugs using python-kasa."""

import asyncio
from ipaddress import IPv4Address

ID = "tapo"
LABEL = "TP-Link Tapo"
KIND = "plug"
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


async def set_or_read_power(config, on, secrets):
    discover = kasa_discovery()
    from kasa import Credentials

    device = await discover.discover_single(
        config["host"], credentials=Credentials(secrets["username"], secrets["password"]),
        discovery_timeout=3, timeout=2,
    )
    try:
        if family_kind(device) != config["kind"]:
            raise ValueError("El equipo no corresponde al tipo de Tapo seleccionado.")
        if on is not None:
            await (device.turn_on() if on else device.turn_off())
        await device.update()
        return device.is_on
    finally:
        await device.disconnect()


def power(config, on=None, secrets=None):
    return asyncio.run(set_or_read_power(config, on, secrets))
