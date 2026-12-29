"""Control commissioned Matter lights and plugs via Home Assistant."""

from ipaddress import ip_address
import json
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

ID = "matter"
LABEL = "Matter · Home Assistant"
KIND = "plug"
HELP = "Empareja el equipo con Matter en Home Assistant usando su código. Después busca sus luces y enchufes aquí."
FIELDS = [
    {"id": "host", "label": "URL de Home Assistant", "type": "url", "placeholder": "http://homeassistant.local:8123"},
    {"id": "token", "label": "Token de acceso de Home Assistant", "type": "password", "maxLength": 1024},
    {"id": "entity", "label": "Entidad Matter", "placeholder": "switch.enchufe_tapo", "demo": True},
]
CONNECTION_FIELDS = FIELDS[:2]
DEMO_ENTITIES = [
    {"id": "switch.enchufe_matter_demo", "label": "Enchufe Matter (demo)"},
    {"id": "light.luz_matter_demo", "label": "Luz Matter (demo)"},
]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def controller_url(value):
    try:
        url = urlsplit(str(value or "").strip())
        host = url.hostname or ""
        port = url.port
        if (url.scheme not in ("http", "https") or not host or url.username is not None
                or url.password is not None or url.query or url.fragment or url.path not in ("", "/")):
            raise ValueError
        if url.scheme == "http" and not (host.endswith(".local") or host == "localhost"):
            address = ip_address(host)
            if not (address.is_private or address.is_loopback):
                raise ValueError
        authority = f"[{host}]" if ":" in host else host
        return f"{url.scheme}://{authority}" + (f":{port}" if port is not None else "")
    except ValueError:
        raise ValueError("Introduce la URL de Home Assistant. Usa HTTPS o una dirección HTTP local.") from None


def credentials(data):
    token = data.get("token")
    if not isinstance(token, str) or not 1 <= len(token.strip()) <= 1024 or any(c.isspace() for c in token.strip()):
        raise ValueError("Introduce un token de acceso de Home Assistant válido.")
    return {"token": token.strip()}


def connection_config(data, demo):
    return {"host": "demo" if demo else controller_url(data.get("host"))}


def device_config(data, demo):
    entity = data.get("entity")
    if not isinstance(entity, str) or not re.fullmatch(r"(light|switch)\.[a-z0-9_]{1,120}", entity):
        raise ValueError("Selecciona una entidad Matter de tipo light o switch.")
    return {"host": "demo" if demo else controller_url(data.get("host")),
            "entity": entity, "kind": "light" if entity.startswith("light.") else "plug"}


def identity(config):
    return config.get("host"), config.get("entity")


def api(host, token, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    request = Request(host + path, data=body, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
    })
    with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=4) as response:
        return json.loads(response.read(1024 * 1024))


def browse(data, demo):
    if demo:
        return DEMO_ENTITIES
    host = controller_url(data.get("host"))
    token = credentials(data)["token"]
    template = (
        "{% set ns = namespace(items=[]) %}"
        "{% for id in integration_entities('matter') | sort %}"
        "{% if id.split('.')[0] in ['light', 'switch'] %}"
        "{% set ns.items = ns.items + [{'id': id, 'label': state_attr(id, 'friendly_name') or id}] %}"
        "{% endif %}{% endfor %}{{ ns.items | to_json }}"
    )
    return api(host, token, "/api/template", {"template": template})


def validate_device(config, secrets):
    if not any(item["id"] == config["entity"] for item in browse({**config, **secrets}, False)):
        raise ValueError("Selecciona una luz o un enchufe de la integración Matter de Home Assistant.")


def power(config, on=None, secrets=None):
    host, entity, token = config["host"], config["entity"], secrets["token"]
    if on is not None:
        domain = entity.partition(".")[0]
        action = "turn_on" if on else "turn_off"
        api(host, token, f"/api/services/{domain}/{action}", {"entity_id": entity})
        return on
    state = api(host, token, f"/api/states/{entity}")["state"]
    if state not in ("on", "off"):
        raise ValueError("La entidad Matter no está disponible.")
    return state == "on"
