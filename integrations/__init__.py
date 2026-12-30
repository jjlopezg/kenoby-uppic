"""Device integrations explicitly registered by the panel."""

from . import go2rtc, matter, miot, tapo, yeelight

DRIVERS = {plugin.ID: plugin for plugin in (yeelight, miot, tapo, matter, go2rtc)}
