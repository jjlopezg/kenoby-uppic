"""Municipality search and five-day forecasts for the dashboard."""

from datetime import date, datetime, timedelta, timezone
from http.client import HTTPSConnection, HTTPException
import json
from math import isfinite
from urllib.parse import urlencode


DEMO_PLACES = (
    {"name": "Madrid", "label": "Madrid, España", "latitude": 40.42, "longitude": -3.70},
    {"name": "Valencia", "label": "Valencia, España", "latitude": 39.47, "longitude": -0.38},
    {"name": "Sevilla", "label": "Sevilla, España", "latitude": 37.39, "longitude": -5.99},
)
DAILY_FIELDS = {"code": "weather_code", "min": "temperature_2m_min", "max": "temperature_2m_max",
                "rain": "precipitation_probability_max"}
CURRENT_FIELDS = {"temperature": "temperature_2m", "code": "weather_code",
                  "humidity": "relative_humidity_2m", "wind": "wind_speed_10m"}


def fetch(host, path, params):
    connection = HTTPSConnection(host, timeout=4)
    try:
        connection.request("GET", f"{path}?{urlencode(params)}")
        with connection.getresponse() as response:
            if response.status != 200:
                raise OSError("Open-Meteo did not return data")
            return json.loads(response.read(65536))
    finally:
        connection.close()


def coordinates(latitude, longitude):
    latitude, longitude = float(latitude), float(longitude)
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise ValueError("Coordinates outside supported range")
    return latitude, longitude


def places(query, demo):
    if demo:
        return [place for place in DEMO_PLACES if query.casefold() in place["label"].casefold()]
    data = fetch("geocoding-api.open-meteo.com", "/v1/search", {"name": query, "language": "es", "count": 5})
    results = []
    for item in data.get("results", []):
        name = item["name"]
        latitude, longitude = coordinates(item["latitude"], item["longitude"])
        parts = (name, item.get("admin1"), item.get("country"))
        results.append({"name": name, "label": ", ".join(dict.fromkeys(part for part in parts if part)),
                        "latitude": latitude, "longitude": longitude})
    return results


def measurement(value):
    return value if type(value) in (int, float) and isfinite(value) else None


def forecast(latitude, longitude, demo):
    if demo:
        today = date.today()
        days = [
            {"date": (today + timedelta(days=index)).isoformat(), "code": code, "min": low,
             "max": high, "rain": rain}
            for index, (code, low, high, rain) in enumerate(
                ((0, 12, 24, 0), (2, 14, 23, 10), (61, 13, 19, 80), (3, 11, 20, 20), (1, 12, 22, 5))
            )
        ]
        current = {"temperature": 22, "code": 0, "humidity": 48, "wind": 11}
    else:
        data = fetch("api.open-meteo.com", "/v1/forecast", {
            "latitude": latitude, "longitude": longitude, "timezone": "auto", "forecast_days": 5,
            "daily": ",".join(DAILY_FIELDS.values()), "current": ",".join(CURRENT_FIELDS.values()),
        })
        daily = data["daily"]
        days = [
            {"date": date.fromisoformat(day).isoformat(), **{
                key: measurement(daily[field][index]) for key, field in DAILY_FIELDS.items()
            }}
            for index, day in enumerate(daily["time"][:5])
        ]
        if len(days) != 5:
            raise ValueError("Incomplete forecast")
        current = {
            key: measurement(data["current"].get(field))
            for key, field in CURRENT_FIELDS.items()
        }
    return {"days": days, "current": current, "demo": demo,
            "updatedAt": datetime.now(timezone.utc).isoformat()}


def response(path, params, demo):
    if path == "/api/weather/places":
        query = params.get("name", [""])[0].strip()
        if not 2 <= len(query) <= 100:
            return 400, {"error": "Escribe entre 2 y 100 caracteres para buscar la localidad."}
    else:
        try:
            latitude, longitude = coordinates(params.get("latitude", [""])[0], params.get("longitude", [""])[0])
        except ValueError:
            return 400, {"error": "Selecciona una localidad válida."}
    try:
        if path == "/api/weather/places":
            return 200, {"places": places(query, demo)}
        return 200, forecast(latitude, longitude, demo)
    except (HTTPException, OSError, ValueError, KeyError, TypeError, IndexError):
        return 502, {"error": "No se pudo consultar el tiempo. Comprueba la conexión e inténtalo de nuevo."}
