"""Read and control compatible Energeeks and Tuya Wi-Fi plugs on the LAN."""

import re

from .outlet import local_address, reading


ID = "tuya"
LABEL = "Energeeks y compatibles con Tuya"
KIND = "plug"
METERING_KINDS = (KIND,)
HELP = "Para enchufes Energeeks compatibles y otros enchufes Tuya por Wi-Fi. Busca el equipo e introduce su clave local."
DOCUMENTATION = {"label": "Cómo obtener la clave local", "url": "https://github.com/jasonacox/tinytuya#setup-wizard---getting-local-keys"}
VERSIONS = ("3.3", "3.4", "3.5", "3.1", "3.2")
FIELDS = [
    {"id": "host", "label": "Dirección IPv4", "discover": True, "demo": True},
    {"id": "device_id", "label": "Identificador del dispositivo", "maxLength": 64, "discovered": True},
    {"id": "local_key", "label": "Clave local del dispositivo", "type": "password", "length": 16},
    {"id": "version", "label": "Versión de conexión", "advanced": True, "discovered": True,
     "options": [[version, version] for version in VERSIONS]},
    {"id": "switch_dp", "label": "Canal de encendido (DP)", "type": "number", "min": 1, "max": 255,
     "optional": True, "placeholder": "1", "advanced": True},
]
DEMO_DEVICE = {"host": "192.0.2.72", "device_id": "demo-energeeks", "version": "3.3", "switch_dp": 1,
               "label": "Enchufe Energeeks (demo)", "model": "Energeeks EG-EW008MC"}
DEVICE_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{6,64}")
METRICS = {"18": ("current", 1000), "19": ("power", 10), "20": ("voltage", 10)}


def device_config(data, demo):
    if demo:
        return {key: DEMO_DEVICE[key] for key in ("host", "device_id", "version", "switch_dp")}
    host = local_address(data.get("host"))
    device_id = data.get("device_id")
    version = str(data.get("version") or "3.3")
    switch = str(data.get("switch_dp") or "1")
    if host is None:
        raise ValueError("Introduce la dirección IPv4 local del enchufe.")
    if not isinstance(device_id, str) or not DEVICE_ID_PATTERN.fullmatch(device_id):
        raise ValueError("Introduce el identificador del dispositivo que aparece en la búsqueda.")
    if version not in VERSIONS or not re.fullmatch(r"[1-9][0-9]{0,2}", switch) or int(switch) > 255:
        raise ValueError("Selecciona una versión y un canal de encendido válidos.")
    return {"host": host, "device_id": device_id, "version": version, "switch_dp": int(switch)}


def identity(config):
    return config["device_id"], config.get("switch_dp", 1)


def credentials(data):
    key = data.get("local_key")
    if not isinstance(key, str) or len(key) != 16 or not key.isascii() or not key.isprintable():
        raise ValueError("Introduce la clave local del equipo de 16 caracteres.")
    return {"local_key": key}


def library():
    try:
        import tinytuya
    except ImportError:
        raise FileNotFoundError("Instala tinytuya en el entorno de Python de Upic.") from None
    return tinytuya


def discover(demo):
    if demo:
        return [DEMO_DEVICE.copy()]
    library()
    from tinytuya.scanner import devices

    # Supply a list with no matching entry so the scanner doesn't read devices.json.
    found = devices(scantime=4, poll=False, forcescan=False, show_timer=False, tuyadevices=[{}], maxdevices=64)
    result = []
    for host, info in sorted(found.items()):
        device_id, version = info.get("gwId"), str(info.get("version", ""))
        if not local_address(host) or not isinstance(device_id, str) or not DEVICE_ID_PATTERN.fullmatch(device_id):
            continue
        if version in VERSIONS:
            result.append({"host": host, "device_id": device_id, "version": version, "switch_dp": 1,
                           "label": f"Equipo Wi-Fi {host}", "model": f"Tuya {version}"})
    return result


def client(config, secrets):
    settings = device_config(config, False)
    key = credentials(secrets or {})["local_key"]
    return library().OutletDevice(settings["device_id"], settings["host"], key,
                                  version=float(settings["version"]), connection_timeout=2,
                                  connection_retry_limit=1, connection_retry_delay=0, preserve_spaces=True)


def check(result):
    code = str(result.get("Err", "")) if isinstance(result, dict) else ""
    if code == "914":
        raise PermissionError("La clave local o la versión de conexión del enchufe no es válida.")
    if code and code not in ("901", "902", "905"):
        raise ValueError("El enchufe no admite la operación seleccionada.")
    if code:
        raise OSError("El enchufe no respondió por la red local.")


def state(device, switch):
    result = device.status()
    check(result)
    values = result.get("dps") if isinstance(result, dict) else None
    if values is None:
        raise OSError("El enchufe no devolvió su estado.")
    if not isinstance(values, dict) or type(values.get(str(switch))) is not bool:
        raise ValueError("El equipo no ofrece encendido en el canal seleccionado. Revisa el canal en Configuración avanzada.")
    return values


def power(config, on=None, secrets=None):
    device = client(config, secrets)
    switch = config.get("switch_dp", 1)
    values = state(device, switch)
    if on is not None and values[str(switch)] != on:
        check(device.set_status(on, switch=switch))
        values = state(device, switch)
    return values[str(switch)]


def validate_device(config, secrets):
    power(config, secrets=secrets)


def plug_controls(config, change=None, secrets=None):
    if change:
        raise ValueError("Este enchufe no ofrece ese ajuste en Upic.")
    switch = config.get("switch_dp", 1)
    values = state(client(config, secrets), switch)
    metrics = {name: values[dp] / scale for dp, (name, scale) in METRICS.items() if reading(values.get(dp))}
    return {"on": values[str(switch)], "metrics": metrics, "controls": {}}
