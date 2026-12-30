"""Device integrations explicitly registered by the panel."""

from . import go2rtc, home_assistant, matter, miot, tapo, xiaomi_home, yeelight

DRIVERS = {plugin.ID: plugin for plugin in (yeelight, xiaomi_home, miot, tapo, matter, go2rtc)}
CONNECTION_PROVIDERS = {provider.ID: provider for provider in (home_assistant, tapo, go2rtc)}


def connection_provider_id(driver):
    # Existing Matter profiles are Home Assistant profiles and keep their original IDs.
    return home_assistant.ID if driver == matter.ID else driver


def plugin_connection_id(plugin):
    provider = getattr(plugin, "CONNECTION_DRIVER", plugin.ID)
    return provider if provider in CONNECTION_PROVIDERS else None
