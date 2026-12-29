"""Power control for Xiaomi devices that expose an MIoT switch."""

import os
import re
import socket
from ipaddress import IPv4Address
from time import monotonic

ID = "miot"
LABEL = "Xiaomi MIoT"
KIND = "device"
HELP = "Introduce el token miIO y pulsa Consultar modelo antes de elegir el tipo de tarjeta. Configura la propiedad de encendido en Avanzado."
DISCOVERY_PORT = 54321
DISCOVERY_HELLO = bytes.fromhex("21310020") + b"\xff" * 28
DEMO_HOST = "192.0.2.63"
FIELDS = [
    {"id": "host", "label": "Dirección IPv4", "placeholder": "192.168.1.50"},
    {"id": "kind", "label": "Tipo de tarjeta", "options": [
        ["device", "Dispositivo"], ["light", "Luz"], ["plug", "Enchufe"],
    ]},
    {"id": "siid", "label": "ID de servicio (SIID)", "type": "number"},
    {"id": "piid", "label": "ID de propiedad de encendido (PIID)", "type": "number"},
    {"id": "token", "label": "Token miIO", "type": "password", "length": 32},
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
    if kind not in ("light", "plug", "device"):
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


def identify(data, demo):
    if demo:
        return "Xiaomi MIoT (simulado)"
    host = local_host(data)
    token = credentials(data)["token"]
    try:
        from miio.miot_device import MiotDevice
    except ImportError:
        raise FileNotFoundError("Instala python-miio en el entorno de Python del panel.") from None

    return MiotDevice(host, token, timeout=2).info().model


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


def request(config, on=None, secrets=None):
    from miio.miot_device import MiotDevice

    token = secrets["token"] if secrets is not None else os.environ[config["token_env"]]
    client = MiotDevice(config["host"], token, timeout=2)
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
