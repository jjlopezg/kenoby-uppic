"""Use go2rtc as a shared viewer for network cameras."""

from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
import re
from urllib.parse import parse_qs, urlencode, urlsplit

ID = "go2rtc"
LABEL = "Cámara · go2rtc"
CONNECTION_LABEL = "Servidor go2rtc"
KIND = "camera"
PTZ_STEPS = {"up": 3, "left": 1, "right": 2, "down": 4}
PTZ_MODELS = {"chuangmi.camera.021a04"}
HELP = ("Para una cámara Xiaomi, comprueba el modelo y configura su fuente en go2rtc. "
        "Después elige un servidor guardado y escribe el nombre de esa fuente, o pega la URL del visor. "
        "En modo Demo puedes probar un directo simulado dejando la URL vacía.")
DOCUMENTATION = {"label": "Modelos Xiaomi compatibles con go2rtc",
                 "url": "https://github.com/AlexxIT/go2rtc/blob/master/internal/xiaomi/DEVICES.md"}
FIELDS = [
    {"id": "model", "label": "Modelo de cámara", "maxLength": 80, "optional": True, "demo": True},
    {"id": "stream", "label": "Nombre de la fuente en go2rtc", "placeholder": "entrada",
     "maxLength": 80, "when": "connection", "demo": True},
    {"id": "viewer", "label": "URL del visor", "type": "url", "maxLength": 512,
     "placeholder": "http://127.0.0.1:1984/stream.html?src=entrada", "when": "direct", "demo": True, "demoOptional": True},
]
CONNECTION_FIELDS = [
    {"id": "host", "label": "URL base de go2rtc", "type": "url",
     "placeholder": "http://127.0.0.1:1984", "maxLength": 400, "demo": True},
]


def viewer_url(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 512:
        raise ValueError("Introduce una URL del visor HTTP o HTTPS, sin credenciales.")
    value = value.strip()
    try:
        if re.search(r"[\\\s\x00-\x1f]", value):
            raise ValueError
        url = urlsplit(value)
        if (url.scheme not in ("http", "https") or not url.hostname
                or url.username is not None or url.password is not None or url.port == 0):
            raise ValueError
    except ValueError:
        raise ValueError("Introduce una URL del visor HTTP o HTTPS, sin credenciales.") from None
    return url


def connection_config(data, _demo):
    url = viewer_url(data.get("host"))
    if url.query or url.fragment:
        raise ValueError("La URL base de go2rtc no admite parámetros ni fragmentos.")
    return {"host": url.geturl().rstrip("/")}


def device_config(data, demo):
    model = data.get("model", "")
    if not isinstance(model, str) or len(model.strip()) > 80:
        raise ValueError("El modelo debe tener un máximo de 80 caracteres.")
    if data.get("connection_id"):
        host = connection_config(data, demo)["host"]
        stream = data.get("stream")
        if not isinstance(stream, str) or not re.fullmatch(r"[\w .-]{1,80}", stream.strip()):
            raise ValueError("Introduce el nombre de la fuente configurada en go2rtc.")
        stream = stream.strip()
        viewer = viewer_url(f"{host}/stream.html?{urlencode({'src': stream})}").geturl()
        return {"host": host, "stream": stream, "model": model.strip(), "viewer": viewer}
    viewer = data.get("viewer")
    if demo and not viewer:
        return {"host": None, "stream": None, "model": model.strip(), "viewer": None}
    return {"host": None, "stream": None, "model": model.strip(), "viewer": viewer_url(viewer).geturl()}


def identity(config):
    return config.get("viewer")


def ptz_source(config):
    viewer = viewer_url(config.get("viewer"))
    stream = parse_qs(viewer.query).get("src", [])
    if (viewer.hostname not in ("127.0.0.1", "localhost", "::1")
            or not re.fullmatch(r"/(?:[\w-]+/)*stream\.html", viewer.path)
            or len(stream) != 1 or not re.fullmatch(r"[\w .-]{1,80}", stream[0])):
        raise ValueError("El movimiento requiere una fuente de un servidor go2rtc local.")
    return viewer, viewer.path.removesuffix("stream.html"), stream[0]


def local_request(viewer, method, path):
    connection = (HTTPSConnection if viewer.scheme == "https" else HTTPConnection)(
        viewer.hostname, viewer.port, timeout=4)
    try:
        connection.request(method, path, body=b"" if method == "POST" else None)
        result = connection.getresponse()
        return result.status, result.read(65536)
    finally:
        connection.close()


def ptz_directions(config):
    try:
        viewer, prefix, stream = ptz_source(config)
        code, message = local_request(viewer, "GET", prefix + "api/xiaomi/motor")
        if code != 405 or message.strip() != b"POST only":
            return []
        code, data = local_request(viewer, "GET", prefix + "api/streams?" + urlencode({"src": stream}))
        if code != 200:
            return []
        for producer in json.loads(data).get("producers") or []:
            source = urlsplit(producer.get("url") or "")
            model = parse_qs(source.query).get("model", [""])[0]
            if source.scheme == "xiaomi" and model in PTZ_MODELS:
                return list(PTZ_STEPS)
    except (AttributeError, HTTPException, OSError, TypeError, ValueError):
        pass
    return []


def ptz_move(config, direction):
    if direction not in ptz_directions(config):
        raise ValueError("Esa dirección no está disponible en esta cámara.")
    viewer, prefix, stream = ptz_source(config)
    query = urlencode({"src": stream, "operation": PTZ_STEPS[direction]})
    try:
        code, _ = local_request(viewer, "POST", prefix + "api/xiaomi/motor?" + query)
    except (HTTPException, OSError):
        raise OSError("go2rtc no confirmó el movimiento de la cámara.") from None
    if code != 200:
        raise OSError("go2rtc no confirmó el movimiento de la cámara.")
