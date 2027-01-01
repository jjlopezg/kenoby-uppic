"""Common controls and measurements for outlet integrations."""

import math
from ipaddress import IPv4Address

from .lighting import setting_value


def local_address(host):
    try:
        address = IPv4Address(host) if isinstance(host, str) else None
    except ValueError:
        return None
    if address and address.is_private and not (address.is_loopback or address.is_reserved or address.is_unspecified
                                               or address.is_link_local or address.is_multicast):
        return str(address)
    return None


def reading(value):
    return type(value) in (int, float) and 0 <= value < math.inf


def plug_setting_value(controls, change):
    key, value = change
    control = controls.get(key)
    if control is None:
        raise ValueError("Este enchufe no ofrece ese ajuste.")
    if "options" in control:
        return setting_value(controls, change)
    if control["type"] == "toggle" and type(value) is bool:
        return value
    if (control["type"] == "number" and type(value) is int
            and control["min"] <= value <= control["max"]):
        return value
    raise ValueError("El valor del ajuste no es válido.")
