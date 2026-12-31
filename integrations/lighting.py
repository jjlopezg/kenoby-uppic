"""Shared control values for dimmable and color lights."""

import re


def slider(value, low, high, step=1):
    if type(value) is not int or type(low) is not int or type(high) is not int or low >= high:
        return None
    step = step if type(step) is int and 0 < step <= high - low else 1
    value = max(low, min(high, value))
    value = low + (value - low) // step * step
    return {"value": value, "min": low, "max": high, "step": step}


def color(value):
    return {"value": f"#{value:06x}"} if type(value) is int and 0 <= value <= 0xFFFFFF else None


def choice(value, options, labels=None):
    values = list(dict.fromkeys(item for item in options if isinstance(item, str) and item))
    if not values:
        return None
    control = {"value": value if value in values else None, "options": values}
    if labels:
        control["option_labels"] = labels
    return control


def setting_value(controls, change):
    key, value = change
    control = controls.get(key)
    if not control:
        raise ValueError("La bombilla no ofrece ese control.")
    if key == "color":
        if not isinstance(value, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", value):
            raise ValueError("Selecciona un color válido.")
        return int(value[1:], 16)
    if "options" in control:
        if not isinstance(value, str) or value not in control["options"]:
            raise ValueError("Selecciona una de las opciones disponibles.")
        return value
    low, high, step = control["min"], control["max"], control["step"]
    if type(value) is not int or not low <= value <= high or (value - low) % step:
        raise ValueError("El valor está fuera del rango que admite la bombilla.")
    return value
