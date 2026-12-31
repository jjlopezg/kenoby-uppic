"""Local history for numeric sensor readings."""

from contextlib import closing
from itertools import groupby
import math
import sqlite3
from statistics import fmean
from time import time


SAMPLE_SECONDS = 300
PERIODS = {"day": (86400, SAMPLE_SECONDS), "week": (7 * 86400, 1800)}
RETENTION_SECONDS = 8 * 86400
ENERGY_UNITS = {"power": "W", "today": "kWh", "month": "kWh", "total": "kWh",
                "since_reboot": "kWh", "voltage": "V", "current": "A", "frequency": "Hz"}


def source_id(sensor, index):
    return str(sensor.get("id") or f"sensor:{sensor['label']}:{index}")


def energy_key(device, metric):
    return f"energy:{device}:{metric}"


class SensorHistory:
    def __init__(self, path):
        self.path = path

    def connect(self):
        return sqlite3.connect(self.path, timeout=3)

    def record(self, readings, now=None):
        now = int(time() if now is None else now)
        bucket = now // SAMPLE_SECONDS
        samples = [(key, unit, bucket, now, value) for key, unit, value in readings
                   if type(value) in (float, int) and math.isfinite(value)]
        if not samples and not self.path.is_file():
            return
        with closing(self.connect()) as database, database:
            database.execute(
                "CREATE TABLE IF NOT EXISTS samples ("
                "sensor TEXT NOT NULL, unit TEXT NOT NULL, bucket INTEGER NOT NULL, "
                "timestamp INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY(sensor, unit, bucket))"
            )
            database.executemany("INSERT OR IGNORE INTO samples VALUES (?, ?, ?, ?, ?)", samples)
            database.execute("DELETE FROM samples WHERE timestamp < ?", (now - RETENTION_SECONDS,))

    def get(self, key, sensor, period, demo=False, now=None, cumulative=False):
        duration, step = PERIODS[period]
        end = int(time() if now is None else now)
        start = end - duration
        if demo:
            rows = demo_samples(sensor, start, end)
        elif self.path.is_file():
            with closing(self.connect()) as database:
                exists = database.execute("SELECT 1 FROM sqlite_master WHERE name = 'samples'").fetchone()
                rows = database.execute(
                    "SELECT timestamp, value FROM samples WHERE sensor = ? AND unit = ? "
                    "AND bucket BETWEEN ? AND ? AND timestamp BETWEEN ? AND ? ORDER BY bucket",
                    (key, sensor["unit"], start // SAMPLE_SECONDS, end // SAMPLE_SECONDS, start, end),
                ).fetchall() if exists else []
        else:
            rows = []

        values = [value for _, value in rows]
        summary = ({"min": min(values), "average": fmean(values), "max": max(values), "last": values[-1]}
                   if values else None)
        if cumulative and len(rows) > 1 and all(
            right[0] - left[0] <= SAMPLE_SECONDS * 2 and right[1] >= left[1]
            for left, right in zip(rows, rows[1:])
        ):
            summary["consumption"] = values[-1] - values[0]
        points = rows
        if step != SAMPLE_SECONDS:
            points = []
            for _, group in groupby(rows, key=lambda row: row[0] // step):
                times, readings = zip(*group)
                points.append([round(fmean(times)), fmean(readings)])
        return {"from": start, "to": end, "step": step, "points": points, "summary": summary,
                "unit": sensor["unit"], "demo": demo}


def demo_samples(sensor, start, end):
    value = sensor.get("demo_value")
    if type(value) not in (int, float) or not math.isfinite(value):
        return []
    last = end - end % SAMPLE_SECONDS
    percent = sensor["unit"] == "%"
    amplitude = 5 if percent else max(0.6, abs(value) * 0.06)

    def wave(timestamp):
        day = timestamp / 86400
        return math.sin(math.tau * day) + 0.28 * math.sin(math.tau * day / 3)

    baseline = wave(last)
    points = []
    for timestamp in range(last, start - 1, -SAMPLE_SECONDS):
        if sensor["unit"] == "kWh":
            reading = value * max(0.0, 1 - (last - timestamp) / (8 * 86400))
        else:
            reading = value + amplitude * (wave(timestamp) - baseline)
        if sensor["unit"] in ("W", "A"):
            reading = max(0, reading)
        elif percent:
            reading = max(0, min(100, reading))
        points.append((timestamp, round(reading, 3 if sensor["unit"] in ("kWh", "A") else 1)))
    return points[::-1]
