"""Import switches and lights authorized in Xiaomi Home for Home Assistant."""

from . import home_assistant
from .home_assistant import credentials, device_config, identity, power

ID = "xiaomi_home"
LABEL = "Xiaomi Home · Cuenta"
KIND = "plug"
CONNECTION_DRIVER = home_assistant.ID
HELP = "Autoriza tu cuenta en la integración oficial Xiaomi Home de Home Assistant. Después importa aquí las luces y enchufes de esa cuenta."
DOCUMENTATION = {"label": "Vincular la cuenta Xiaomi Home", "url": "https://github.com/XiaoMi/ha_xiaomi_home"}
FIELDS = [
    *home_assistant.CONNECTION_FIELDS,
    {"id": "entity", "label": "Entidad Xiaomi Home", "placeholder": "switch.enchufe_xiaomi", "demo": True},
]
DEMO_ENTITIES = [
    {"id": "switch.xiaomi_enchufe_demo", "label": "Enchufe Xiaomi (demo)"},
    {"id": "light.xiaomi_luz_demo", "label": "Luz Xiaomi (demo)"},
]


def browse(data, demo):
    return DEMO_ENTITIES if demo else home_assistant.browse_entities(data, ID)


def validate_device(config, secrets):
    if not any(item["id"] == config["entity"] for item in browse({**config, **secrets}, False)):
        raise ValueError("Selecciona una luz o un enchufe de la integración Xiaomi Home de Home Assistant.")
