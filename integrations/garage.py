"""Garage doors exposed as garage cover entities by Home Assistant."""

import re

from . import home_assistant
from .home_assistant import credentials, identity


ID = "garage"
LABEL = "Puerta de garaje · Home Assistant"
KIND = "garage"
CONNECTION_DRIVER = home_assistant.ID
CARD_TYPES = {
    KIND: {"label": "Puerta de garaje", "icon": "garage", "view": "actions"},
}
HELP = "Selecciona un controlador de garaje configurado en Home Assistant con clase Puerta de garaje."
FIELDS = [
    *home_assistant.CONNECTION_FIELDS,
    {"id": "entity", "label": "Entidad del garaje", "placeholder": "cover.garaje", "demo": True},
]
STATES = {"closed": "Cerrada", "open": "Abierta", "opening": "Abriendo", "closing": "Cerrando"}
# Home Assistant CoverEntityFeature flags: OPEN=1, CLOSE=2, STOP=8.
ACTIONS = {
    "open": (1, "Abrir puerta", "open_cover", ("closed",), True),
    "close": (2, "Cerrar puerta", "close_cover", ("open",), True),
    "stop": (8, "Detener", "stop_cover", ("opening", "closing"), False),
}


def device_config(data, demo):
    entity = data.get("entity")
    if not isinstance(entity, str) or not re.fullmatch(r"cover\.[a-z0-9_]{1,120}", entity):
        raise ValueError("Selecciona una entidad de puerta de garaje (cover).")
    return {**home_assistant.connection_config(data, demo), "entity": entity, "kind": KIND}


def browse(data, demo):
    if demo:
        return [{"id": "cover.garaje_demo", "label": "Puerta de garaje (demo)"}]
    template = (
        "{% set ns = namespace(items=[]) %}"
        "{% for item in states.cover if item.attributes.device_class == 'garage' %}"
        "{% set ns.items = ns.items + [{'id': item.entity_id, 'label': item.name}] %}"
        "{% endfor %}{{ ns.items | to_json }}"
    )
    return home_assistant.api(home_assistant.controller_url(data.get("host")), credentials(data)["token"],
                              "/api/template", {"template": template})


def garage_state(config, secrets):
    entity = device_config(config, False)["entity"]
    state = home_assistant.api(config["host"], secrets["token"], f"/api/states/{entity}")
    if state.get("attributes", {}).get("device_class") != "garage":
        raise ValueError("La entidad debe tener la clase Puerta de garaje en Home Assistant.")
    return state


def validate_device(config, secrets):
    state = garage_state(config, secrets)
    if state.get("state") not in STATES:
        raise ValueError("La puerta no informa de su estado. Comprueba el controlador.")
    features = state["attributes"].get("supported_features")
    if type(features) is not int or not features & 3:
        raise ValueError("La puerta no ofrece apertura ni cierre desde el controlador.")


def card_controls(config, secrets=None, demo_state=None):
    if demo_state is not None:
        state = demo_state.get("state", "closed")
        features, position = 11, 100 if state == "open" else 0
    else:
        data = garage_state(config, secrets)
        state = data.get("state")
        features = data["attributes"].get("supported_features")
        position = data["attributes"].get("current_position")
    return {
        "status": STATES.get(state, "Estado no disponible"),
        "capabilities": [{"label": label} for flag, label, *_ in ACTIONS.values()
                         if type(features) is int and features & flag],
        "actions": [{"id": key, "label": label, "confirm": confirm}
                    for key, (flag, label, _, allowed, confirm) in ACTIONS.items()
                    if type(features) is int and features & flag and state in allowed],
        "readings": [{"label": "Posición", "value": f"{position} %"}]
        if type(position) is int and 0 <= position <= 100 and state in STATES else [],
    }


def card_action(config, action, secrets=None, demo_state=None):
    if demo_state is not None:
        if action in ("open", "close"):
            demo_state["state"] = "open" if action == "open" else "closed"
    else:
        home_assistant.api(config["host"], secrets["token"], f"/api/services/cover/{ACTIONS[action][2]}",
                           {"entity_id": config["entity"]})
    return card_controls(config, secrets, demo_state)
