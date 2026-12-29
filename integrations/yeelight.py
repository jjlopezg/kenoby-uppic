"""LAN power control for Yeelight lights."""

from ipaddress import IPv4Address
import socket
from time import monotonic
from urllib.parse import urlsplit

ID = "yeelight"
LABEL = "Yeelight"
KIND = "light"
FIELDS = [{"id": "host", "label": "Dirección IPv4 de la luz", "placeholder": "192.168.1.50"}]
DISCOVERY_ADDRESS = ("239.255.255.250", 1982)
DISCOVERY_MESSAGE = (
    b'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1982\r\n'
    b'MAN: "ssdp:discover"\r\nST: wifi_bulb\r\n\r\n'
)
DEMO_HOST = "192.0.2.50"


def device_config(data, demo):
    if demo:
        return {"host": DEMO_HOST} if data.get("host") == DEMO_HOST else {}
    host = data.get("host")
    try:
        address = IPv4Address(host) if isinstance(host, str) else None
    except ValueError:
        address = None
    if (address is None or not address.is_private or address.is_loopback
            or address.is_unspecified or address.is_reserved):
        raise ValueError("Introduce la dirección IPv4 local de la luz.")
    return {"host": str(address)}


def discover(demo):
    if demo:
        return [{"host": DEMO_HOST, "label": "Yeelight encontrada (demo)", "model": "Simulada"}]
    found = {}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
        sock.sendto(DISCOVERY_MESSAGE, DISCOVERY_ADDRESS)
        deadline = monotonic() + 3
        while (remaining := deadline - monotonic()) > 0:
            sock.settimeout(remaining)
            try:
                packet, (host, _) = sock.recvfrom(4096)
            except TimeoutError:
                break
            lines = packet.decode("utf-8", errors="replace").splitlines()
            if not lines or not lines[0].startswith("HTTP/1.1 200 "):
                continue
            headers = {}
            for line in lines[1:]:
                key, separator, value = line.partition(":")
                if separator:
                    headers[key.strip().lower()] = value.strip()
            try:
                location = urlsplit(headers.get("location", ""))
                if (location.scheme != ID or location.hostname != host or location.port != 55443
                        or location.username is not None or location.password is not None):
                    continue
                device_config({"host": host}, False)
            except ValueError:
                continue
            found[host] = {
                "host": host,
                "label": headers.get("name", "")[:45] or f"Yeelight {host}",
                "model": headers.get("model", "")[:45],
            }
    return list(found.values())


def power(config, on=None):
    from yeelight import Bulb

    bulb = Bulb(config["host"], effect="sudden", timeout=2)
    if on is not None:
        (bulb.turn_on if on else bulb.turn_off)()
    state = bulb.get_properties(["power"]).get("power")
    if state not in ("on", "off"):
        raise ValueError("Yeelight no devolvió el estado de la luz")
    return state == "on"
