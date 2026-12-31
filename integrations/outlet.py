"""Common controls and measurements for outlet integrations."""

import math

from .lighting import setting_value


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
