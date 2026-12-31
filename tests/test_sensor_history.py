from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from panel import Panel
from sensor_history import RETENTION_SECONDS, SensorHistory, energy_key


class SensorHistoryTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.path = self.folder / "history.sqlite3"
        self.history = SensorHistory(self.path)
        self.now = 12 * 86400

    def test_persistent_history_filters_period_and_units(self):
        key = "sensor:salon"
        start = self.now - 3600
        self.history.record([(key, "°C", 18)], now=start)
        self.history.record([(key, "°C", 99)], now=start + 15)
        self.history.record([(key, "°C", 22), (key, "%", 60)], now=start + 300)
        self.history.record([(key, "°C", float("nan")), ("otro", "°C", 42)], now=start + 600)
        restarted = SensorHistory(self.path)
        day = restarted.get(key, {"unit": "°C"}, "day", now=self.now)
        self.assertEqual(day["points"], [(start, 18), (start + 300, 22)])
        self.assertEqual(day["summary"], {"min": 18, "max": 22, "last": 22, "average": 20})
        week = restarted.get(key, {"unit": "°C"}, "week", now=self.now)
        self.assertEqual(week["points"], [[start + 150, 20]])

    def test_history_prunes_old_samples_and_keeps_demo_out_of_database(self):
        self.history.record([("salon", "°C", 21)], now=self.now - RETENTION_SECONDS - 300)
        self.history.record([("salon", "°C", 22)], now=self.now)
        demo = self.history.get("salon", {"unit": "°C", "demo_value": 38}, "day", demo=True, now=self.now)
        self.assertEqual(demo["summary"]["last"], 38)
        real = self.history.get("salon", {"unit": "°C"}, "week", now=self.now)
        self.assertEqual(real["points"], [[self.now, 22]])
        with closing(self.history.connect()) as database:
            self.assertEqual(database.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 1)

    def test_energy_tracks_the_selected_metric_and_handles_meter_resets(self):
        key = energy_key("enchufe", "total")
        for offset, value in ((-600, 1.0), (-300, 1.25), (0, 1.5)):
            self.history.record([(key, "kWh", value)], now=self.now + offset)
        cumulative = self.history.get(key, {"unit": "kWh"}, "day", now=self.now, cumulative=True)
        self.assertEqual(cumulative["summary"]["consumption"], .5)
        self.history.record([(key, "kWh", .1)], now=self.now + 300)
        reset = self.history.get(key, {"unit": "kWh"}, "day", now=self.now + 300, cumulative=True)
        self.assertNotIn("consumption", reset["summary"])

    def test_demo_meter_has_history_only_when_it_exposes_the_metric(self):
        devices = [{"id": "mesa", "label": "Mesa", "kind": "plug", "demo_profile": "matter-meter"},
                   {"id": "basico", "label": "Básico", "kind": "plug"}]
        panel = Panel({"devices": devices, "sensors": []}, self.folder, True)
        self.addCleanup(panel.pool.shutdown)
        self.assertTrue(panel.energy_series("mesa", "total", "day")["points"])
        self.assertFalse(panel.energy_series("basico", "total", "day")["points"])
        self.assertFalse(panel.sensor_history.path.exists())
