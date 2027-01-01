"""Discover and control Shelly Gen2+ switch outputs over the local RPC API."""

from concurrent.futures import ThreadPoolExecutor
from ipaddress import IPv4Address
from threading import Event, Lock

from .outlet import reading


ID = "shelly"
LABEL = "Shelly local"
KIND = "plug"
METERING_KINDS = (KIND,)
HELP = "Busca el Shelly en la red o introduce su IPv4. Usa la contraseña del propio dispositivo si tiene acceso protegido."
FIELDS = [
    {"id": "host", "label": "Dirección IPv4", "placeholder": "192.168.1.50", "discover": True, "demo": True},
    {"id": "password", "label": "Contraseña local de Shelly", "type": "password", "optional": True, "maxLength": 128},
    {"id": "channel", "label": "Salida del Shelly", "advanced": True, "demo": True,
     "options": [[str(channel), f"Salida {channel + 1}"] for channel in range(4)]},
]
SERVICE = "_shelly._tcp.local."
DEMO_DEVICE = {"host": "192.0.2.70", "label": "Enchufe Shelly (demo)", "model": "Shelly Plug S Gen3", "channel": 0}


def local_address(host):
    try:
        address = IPv4Address(host) if isinstance(host, str) else None
    except ValueError:
        return None
    if (address and address.is_private and not (address.is_loopback or address.is_reserved
                                                or address.is_unspecified or address.is_link_local)):
        return str(address)
    return None


def device_config(data, demo):
    address = DEMO_DEVICE["host"] if demo else local_address(data.get("host"))
    if address is None:
        raise ValueError("Introduce la dirección IPv4 local del Shelly.")
    channel = data.get("channel", "0")
    if isinstance(channel, bool) or str(channel) not in ("0", "1", "2", "3"):
        raise ValueError("Selecciona una salida válida del Shelly.")
    return {"host": address, "channel": int(channel)}


def identity(config):
    return config["host"], int(config.get("channel", 0))


def credentials(data):
    password = data.get("password", "")
    if not isinstance(password, str) or len(password) > 128:
        raise ValueError("Introduce una contraseña local válida.")
    return {"password": password} if password else None


def rpc(host, method, params=None, secrets=None):
    if local_address(host) is None:
        raise ValueError("Introduce la dirección IPv4 local del Shelly.")
    try:
        from requests import Session
        from requests.auth import HTTPDigestAuth
        from requests.exceptions import RequestException
    except ImportError:
        raise FileNotFoundError("Instala requests en el entorno de Python de Upic.") from None

    password = (secrets or {}).get("password")
    with Session() as session:
        session.trust_env = False
        if password:
            session.auth = HTTPDigestAuth("admin", password)
        try:
            response = session.get(f"http://{host}/rpc/{method}", params=params, timeout=2, allow_redirects=False)
            if response.status_code == 401:
                raise PermissionError("El Shelly requiere una contraseña local válida.")
            if response.status_code in (400, 404, 422):
                raise ValueError("El Shelly no ofrece esa operación en la salida seleccionada.")
            if response.status_code != 200:
                raise OSError("El Shelly no respondió a la consulta local.")
            result = response.json()
        except RequestException:
            raise OSError("El Shelly no respondió a la consulta local.") from None
    if not isinstance(result, dict) or "error" in result:
        raise ValueError("El Shelly no ofrece esa operación en la salida seleccionada.")
    return result


def switch_status(config, secrets):
    status = rpc(config["host"], "Switch.GetStatus", {"id": config.get("channel", 0)}, secrets)
    if type(status.get("output")) is not bool:
        raise ValueError("La salida seleccionada no está disponible como interruptor en el Shelly.")
    return status


def validate_device(config, secrets):
    info = rpc(config["host"], "Shelly.GetDeviceInfo", secrets=secrets)
    if type(info.get("gen")) is not int or info["gen"] < 2 or not info.get("model"):
        raise ValueError("Se necesita un Shelly Gen2 o posterior con una salida de interruptor.")
    switch_status(config, secrets)


def power(config, on=None, secrets=None):
    if on is not None:
        rpc(config["host"], "Switch.Set", {"id": config.get("channel", 0), "on": str(on).lower()}, secrets)
    return switch_status(config, secrets)["output"]


def plug_controls(config, change=None, secrets=None):
    if change:
        raise ValueError("Este Shelly no ofrece ese ajuste en Upic.")
    status = switch_status(config, secrets)
    fields = {"power": "apower", "voltage": "voltage", "current": "current", "frequency": "freq"}
    metrics = {name: status[key] for name, key in fields.items() if reading(status.get(key))}
    energy = status.get("aenergy")
    if isinstance(energy, dict) and reading(energy.get("total")):
        metrics["total"] = energy["total"] / 1000
    return {"on": status["output"], "controls": {}, "metrics": metrics}


def discover_device(zeroconf, name):
    service = zeroconf.get_service_info(SERVICE, name, timeout=500)
    if service is None or service.port != 80:
        return []
    host = next((address for address in service.parsed_addresses() if local_address(address)), None)
    if host is None:
        return []
    try:
        info = rpc(host, "Shelly.GetDeviceInfo")
        model = info.get("model")
        if type(info.get("gen")) is not int or info["gen"] < 2 or not isinstance(model, str):
            return []
        label = info.get("name") or info.get("app") or "Shelly"
        status = rpc(host, "Shelly.GetStatus")
        outputs = []
        for channel in range(4):
            switch = status.get(f"switch:{channel}")
            if isinstance(switch, dict) and type(switch.get("output")) is bool:
                outputs.append({"host": host, "label": f"{str(label)[:32]} · Salida {channel + 1}",
                                "model": model[:45], "channel": channel})
        return outputs
    except PermissionError:
        # A protected device can be listed before the user supplies its password.
        return [{"host": host, "label": f"Shelly {host}", "model": "Protegido", "channel": 0}]
    except (OSError, ValueError):
        return []


def discover(demo):
    if demo:
        return [DEMO_DEVICE.copy()]
    try:
        from zeroconf import IPVersion, ServiceBrowser, ServiceStateChange, Zeroconf
    except ImportError:
        raise FileNotFoundError("Instala zeroconf en el entorno de Python de Upic.") from None

    names = set()
    lock = Lock()

    def remember(zeroconf, service_type, name, state_change):
        with lock:
            if state_change is ServiceStateChange.Removed:
                names.discard(name)
            elif len(names) < 32:
                names.add(name)

    with Zeroconf(ip_version=IPVersion.V4Only) as zeroconf:
        browser = ServiceBrowser(zeroconf, SERVICE, handlers=[remember])
        try:
            Event().wait(2.5)
        finally:
            browser.cancel()
        with ThreadPoolExecutor(max_workers=8) as pool:
            matches = {identity(device): device for rows in pool.map(lambda name: discover_device(zeroconf, name), sorted(names))
                       for device in rows}
    return list(matches.values())
