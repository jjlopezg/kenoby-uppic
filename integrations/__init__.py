"""Device integrations explicitly registered by the panel."""

from . import garage, go2rtc, home_assistant, matter, miot, shelly, tapo, tuya, xiaomi_ble, yeelight

DRIVERS = {plugin.ID: plugin for plugin in (yeelight, miot, tapo, shelly, tuya, matter, go2rtc, garage, xiaomi_ble)}
CONNECTION_PROVIDERS = {provider.ID: provider for provider in (home_assistant, tapo, go2rtc)}

STANDARD_CARD_TYPES = {
    "light": {"label": "Luz", "icon": "light", "view": "light"},
    "plug": {"label": "Enchufe", "icon": "plug", "view": "plug"},
    "camera": {"label": "Cámara", "icon": "camera", "view": "viewer"},
    "switch": {"label": "Interruptor", "icon": "power", "view": "power"},
    "device": {"label": "Otro dispositivo", "icon": "device", "view": "power"},
}


def device_kinds(plugin):
    options = next((field["options"] for field in plugin.FIELDS if field["id"] == "kind"), ())
    supported = getattr(plugin, "KINDS", tuple(value for value, _ in options) or (plugin.KIND,))
    return tuple(dict.fromkeys((*supported, *getattr(plugin, "CARD_TYPES", {}))))


def card_type(kind, plugin=None):
    return getattr(plugin, "CARD_TYPES", {}).get(kind) or STANDARD_CARD_TYPES.get(kind)


def device_types():
    types = dict(STANDARD_CARD_TYPES)
    for plugin in DRIVERS.values():
        types.update(getattr(plugin, "CARD_TYPES", {}))
    available = {kind for plugin in DRIVERS.values() for kind in device_kinds(plugin)}
    return [{"id": kind, **metadata} for kind, metadata in types.items() if kind in available]


def connection_provider_id(driver):
    # Existing Matter profiles are Home Assistant profiles and keep their original IDs.
    return home_assistant.ID if driver == matter.ID else driver


def plugin_connection_id(plugin):
    provider = getattr(plugin, "CONNECTION_DRIVER", plugin.ID)
    return provider if provider in CONNECTION_PROVIDERS else None
