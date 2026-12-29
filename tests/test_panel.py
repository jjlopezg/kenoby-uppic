import threading
import unittest
from unittest.mock import patch

import panel


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        config = {
            "devices": [
                {"id": "a", "label": "Mesa", "kind": "plug"},
                {"id": "b", "label": "Techo", "kind": "light", "demo_on": True},
            ],
            "sensors": [{"label": "Interior", "icon": "home", "unit": "°C", "demo_value": 21}],
        }
        self.panel = panel.Panel(config, panel.ROOT, demo=True)
        self.addCleanup(self.panel.pool.shutdown)

    def test_power_invalidates_cached_read(self):
        self.assertFalse(self.panel.snapshot()["devices"][0]["on"])
        self.panel.power("a", True)
        self.assertTrue(self.panel.snapshot()["devices"][0]["on"])

    def test_edit_invalidates_label(self):
        self.panel.add_integration_device({"plugin": "yeelight", "label": "Luz"})
        added = self.panel.snapshot()["devices"][-1]
        self.panel.add_integration_device({"plugin": "yeelight", "label": "Otra", "id": added["id"]})
        self.assertEqual(self.panel.snapshot()["devices"][-1]["label"], "Otra")

    def test_reads_expire(self):
        with patch("panel.monotonic", return_value=0) as clock:
            self.panel.snapshot()
            self.panel.sensors[0]["demo_value"] = 25
            clock.return_value = 8
            self.assertEqual(self.panel.snapshot()["sensors"][0]["value"], 25)

    def test_slow_sources_do_not_block_others_or_duplicate_reads(self):
        release = threading.Event()
        self.addCleanup(release.set)
        original_device = self.panel.describe_device
        original_sensor = self.panel.describe_sensor

        def device(key):
            if key == "a":
                release.wait(5)
            return original_device(key)

        def sensor(source):
            release.wait(5)
            return original_sensor(source)

        with patch.object(self.panel, "describe_device", side_effect=device) as devices, \
                patch.object(self.panel, "describe_sensor", side_effect=sensor) as sensors:
            result = self.panel.snapshot()
            self.assertTrue(result["pending"])
            self.assertIsNone(result["devices"][0]["on"])
            self.assertTrue(result["devices"][1]["on"])
            self.assertIsNone(result["sensors"][0]["value"])
            self.assertTrue(self.panel.snapshot()["pending"])
            release.set()
            result = self.panel.snapshot()
            self.assertFalse(result["pending"])
            self.assertFalse(result["devices"][0]["on"])
            self.assertEqual(result["sensors"][0]["value"], 21)
            self.assertEqual(devices.call_count, 2)
            self.assertEqual(sensors.call_count, 1)

    def test_late_result_cannot_repopulate_cache_after_command(self):
        release = threading.Event()
        self.addCleanup(release.set)
        original = self.panel.describe_device

        def delayed(key):
            result = original(key)
            if key == "a":
                release.wait(5)
            return result

        with patch.object(self.panel, "describe_device", side_effect=delayed):
            self.assertTrue(self.panel.snapshot()["pending"])
            self.panel.power("a", True)
            release.set()
        self.assertTrue(self.panel.snapshot()["devices"][0]["on"])

    def test_empty_real_panel(self):
        real = panel.Panel({"devices": [], "sensors": []}, panel.ROOT, demo=False)
        self.addCleanup(real.pool.shutdown)
        result = real.snapshot()
        self.assertFalse(result["demo"])
        self.assertFalse(result["pending"])


if __name__ == "__main__":
    unittest.main()
