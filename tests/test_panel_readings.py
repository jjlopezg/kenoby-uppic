from threading import Event
import unittest
from unittest.mock import patch

from panel import OFFLINE_RETRY_SECONDS, Panel, ROOT


class PanelReadingsTests(unittest.TestCase):
    def setUp(self):
        self.panel = Panel({
            "devices": [
                {"id": "slow", "label": "Enchufe", "kind": "plug"},
                {"id": "fast", "label": "Luz", "kind": "light"},
            ],
            "sensors": [{"id": "room", "label": "Casa", "unit": "°C", "icon": "thermometer", "demo_value": 21}],
        }, ROOT, demo=True, switchable=True)
        self.addCleanup(self.panel.pool.shutdown)

    def test_slow_device_does_not_hide_other_readings_or_start_duplicate_work(self):
        release = Event()
        original = self.panel.describe_device

        def describe(key, **options):
            if key == "slow":
                release.wait(5)
            return original(key, **options)

        with patch.object(self.panel, "describe_device", side_effect=describe) as read:
            try:
                first = self.panel.snapshot()
                self.assertTrue(first["pendingReadings"])
                self.assertTrue(first["devices"][0]["loading"])
                self.assertIs(first["devices"][1]["on"], False)
                self.assertEqual(first["sensors"][0]["value"], 21)
                second = self.panel.snapshot()
                self.assertTrue(second["pendingReadings"])
                self.assertEqual(read.call_count, 2)
            finally:
                release.set()
            final = self.panel.snapshot()
        self.assertFalse(final["pendingReadings"])
        self.assertIs(final["devices"][0]["on"], False)

    def test_only_expired_or_invalidated_readings_are_repeated(self):
        with (
            patch("panel.monotonic") as clock,
            patch.object(self.panel, "describe_device", wraps=self.panel.describe_device) as read,
        ):
            clock.return_value = 100
            self.panel.snapshot()
            clock.return_value = 106
            self.panel.snapshot()
            self.assertEqual(read.call_count, 2)

            self.panel.power("fast", True)
            result = self.panel.snapshot()
            self.assertTrue(result["devices"][1]["on"])
            self.assertEqual(read.call_count, 3)
            read.assert_called_with("fast", background=True)

            clock.return_value = 107
            self.panel.snapshot()
            self.assertEqual(read.call_count, 4)
            read.assert_called_with("slow", background=True)

    def test_result_started_before_command_cannot_repopulate_the_cache(self):
        old_read_started = Event()
        old_read_finished = Event()
        release = Event()
        original = self.panel.describe_device

        def describe(key, **options):
            result = original(key, **options)
            if key == "fast" and not old_read_started.is_set():
                old_read_started.set()
                release.wait(5)
                old_read_finished.set()
            return result

        with patch.object(self.panel, "describe_device", side_effect=describe):
            try:
                self.assertTrue(self.panel.snapshot()["pendingReadings"])
                self.assertTrue(old_read_started.is_set())
                self.panel.power("fast", True)
                self.assertTrue(self.panel.snapshot()["devices"][1]["on"])
            finally:
                release.set()
            self.assertTrue(old_read_finished.wait(2))
            self.assertTrue(self.panel.snapshot()["devices"][1]["on"])

    def test_switching_mode_drops_cached_demo_readings(self):
        self.assertEqual(self.panel.snapshot()["sensors"][0]["value"], 21)
        self.panel.change_mode("real", "demo")
        real = self.panel.snapshot()
        self.assertFalse(real["demo"])
        self.assertIsNone(real["sensors"][0]["value"])

    def test_busy_device_defers_background_without_reporting_an_outage(self):
        with self.panel.device_locks["slow"].hold():
            result = self.panel.snapshot()
            self.assertTrue(result["pendingReadings"])
            self.assertTrue(result["devices"][0]["loading"])
            self.assertNotIn("offline", result["devices"][0])
            self.assertFalse(result["devices"][1]["on"])
        self.assertFalse(self.panel.snapshot()["pendingReadings"])

    def test_offline_device_backs_off_and_retains_last_response_until_recovery(self):
        original = self.panel.describe_device
        offline = False

        def describe(key, **options):
            value = original(key, **options)
            return {**value, "on": None, "offline": True} if offline and key == "slow" else value

        with (
            patch("panel.monotonic") as clock,
            patch.object(self.panel, "describe_device", side_effect=describe) as read,
        ):
            clock.return_value = 100
            self.panel.snapshot()
            offline = True
            now = 107
            for delay in OFFLINE_RETRY_SECONDS + (OFFLINE_RETRY_SECONDS[-1],):
                clock.return_value = now
                result = self.panel.snapshot()["devices"][0]
                self.assertTrue(result["offline"])
                self.assertIsNotNone(result["lastSeen"])
                read.reset_mock()
                clock.return_value = now + delay - 1
                self.panel.snapshot()
                self.assertNotIn("slow", [call.args[0] for call in read.call_args_list])
                now += delay
            offline = False
            clock.return_value = now
            self.assertNotIn("offline", self.panel.snapshot()["devices"][0])
            read.reset_mock()
            clock.return_value = now + 7
            self.panel.snapshot()
            self.assertIn("slow", [call.args[0] for call in read.call_args_list])
