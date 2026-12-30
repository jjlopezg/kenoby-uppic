"""Reusable Home Assistant connection for device plugins."""

from ipaddress import ip_address
import json
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

ID = "home_assistant"
LABEL = "Home Assistant"
CONNECTION_FIELDS = [
    {"id": "host", "label": "URL de Home Assistant", "type": "url", "placeholder": "http://homeassistant.local:8123"},
    {"id": "token", "label": "Token de acceso de Home Assistant", "type": "password", "maxLength": 1024},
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
        raise ValueError("Selecciona una entidad de Home Assistant de tipo light o switch.")
    return {**connection_config(data, demo), "entity": entity,
            "kind": "light" if entity.startswith("light.") else "plug"}


def identity(config):
    return config.get("host"), config.get("entity")


def api(host, token, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    request = Request(host + path, data=body, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
    })
    with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=4) as response:
        return json.loads(response.read(1024 * 1024))


def browse_entities(data, domain):
    host = controller_url(data.get("host"))
    token = credentials(data)["token"]
    template = (
        "{% set ns = namespace(items=[]) %}"
        "{% for id in integration_entities(" + json.dumps(domain) + ") | sort %}"
        "{% if id.split('.')[0] in ['light', 'switch'] %}"
        "{% set ns.items = ns.items + [{'id': id, 'label': state_attr(id, 'friendly_name') or id}] %}"
        "{% endif %}{% endfor %}{{ ns.items | to_json }}"
    )
    return api(host, token, "/api/template", {"template": template})


def power(config, on=None, secrets=None):
    host, entity, token = config["host"], config["entity"], secrets["token"]
    if on is not None:
        domain = entity.partition(".")[0]
        action = "turn_on" if on else "turn_off"
        api(host, token, f"/api/services/{domain}/{action}", {"entity_id": entity})
        return on
    state = api(host, token, f"/api/states/{entity}")["state"]
    if state not in ("on", "off"):
        raise ValueError("La entidad de Home Assistant no está disponible.")
    return state == "on"
