"""Control commissioned Matter lights and plugs via Home Assistant."""

from . import home_assistant
from .home_assistant import credentials, device_config, identity, power

ID = "matter"
LABEL = "Matter · Home Assistant"
CONNECTION_DRIVER = home_assistant.ID
KIND = "plug"
KINDS = ("plug", "light", "switch")
METERING_KINDS = ("plug", "light")
HELP = "Empareja el equipo con Matter en Home Assistant usando su código. Después busca sus luces y enchufes aquí."
FIELDS = [
    *home_assistant.CONNECTION_FIELDS,
    {"id": "entity", "label": "Entidad Matter", "placeholder": "switch.enchufe_tapo", "demo": True},
]
DEMO_ENTITIES = [
    {"id": "switch.enchufe_matter_demo", "label": "Enchufe Matter con medidor (demo)"},
    {"id": "switch.enchufe_matter_basico_demo", "label": "Enchufe Matter básico (demo)"},
    {"id": "light.luz_matter_demo", "label": "Luz Matter (demo)"},
]


def browse(data, demo):
    return DEMO_ENTITIES if demo else home_assistant.browse_entities(data, ID)


def validate_device(config, secrets):
    if not any(item["id"] == config["entity"] for item in browse({**config, **secrets}, False)):
        raise ValueError("Selecciona una luz o un enchufe de la integración Matter de Home Assistant.")


def light_controls(config, change=None, secrets=None):
    state = home_assistant.light_controls(config, change, secrets)
    return {**state, "metrics": home_assistant.electrical_metrics(config, secrets, ID)}


def plug_controls(config, change=None, secrets=None):
    if change:
        raise ValueError("Este enchufe Matter no ofrece ese ajuste.")
    return {"on": power(config, secrets=secrets), "controls": {},
            "metrics": home_assistant.electrical_metrics(config, secrets, ID)}
