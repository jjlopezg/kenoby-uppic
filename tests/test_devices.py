import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from integrations import miot
from panel import Panel, ROOT


class SavedDevicesTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "config.json"
        self.original = (ROOT / "config.example.json").read_text(encoding="utf-8")
        self.path.write_text(self.original, encoding="utf-8")

    def panel(self, demo):
        config = json.loads(self.path.read_text(encoding="utf-8"))
        panel = Panel(config, self.path.parent, demo, config_path=self.path)
        self.addCleanup(panel.pool.shutdown)
        return panel

    def test_existing_devices_and_cameras_keep_ids_when_renamed(self):
        panel = self.panel(demo=False)
        panel.update_saved_device("enchufe-mesa", "Mesa de trabajo")
        panel.update_saved_device("luz-salon", "Luz del salón")
        panel.update_saved_device("camera:entrada", "Portero")
        devices = self.panel(demo=False).integrations()
        self.assertIn({"id": "enchufe-mesa", "label": "Mesa de trabajo", "kind": "plug",
                       "replacementDriver": None}, devices["unmanaged"])
        yeelight = next(plugin for plugin in devices["plugins"] if plugin["id"] == "yeelight")
        self.assertEqual(yeelight["devices"][0]["id"], "luz-salon")
        self.assertEqual(yeelight["devices"][0]["label"], "Luz del salón")
        self.assertEqual(devices["cameras"], [{"id": "entrada", "label": "Portero", "viewer": None}])
        self.assertIn("enchufe-mesa", panel.config["spaces"][0]["cards"])

    def test_demo_removal_and_rename_survive_restart_without_editing_real_config(self):
        panel = self.panel(demo=True)
        panel.update_saved_device("enchufe-mesa", remove=True)
        panel.update_saved_device("camera:entrada", remove=True)
        panel.update_saved_device("luz-taller", "Luz de pruebas")
        restarted = self.panel(demo=True)
        self.assertNotIn("enchufe-mesa", restarted.devices)
        self.assertNotIn("entrada", restarted.cameras)
        self.assertNotIn("enchufe-mesa", restarted.config["spaces"][0]["cards"])
        self.assertEqual(restarted.devices["luz-taller"]["label"], "Luz de pruebas")
        self.assertEqual(self.path.read_text(encoding="utf-8"), self.original)

    def test_light_controls_are_independent_and_only_for_lights(self):
        panel = self.panel(demo=True)
        controls = panel.light_controls("luz-salon")
        self.assertEqual(set(controls["controls"]), {"brightness", "temperature", "color"})
        self.assertEqual(panel.light_controls("luz-salon", ("brightness", 45))["controls"]["brightness"]["value"], 45)
        self.assertEqual(panel.light_controls("luz-salon", ("color", "#123Abc"))["controls"]["color"]["value"], "#123abc")
        self.assertFalse(panel.power("luz-salon", False))
        self.assertFalse(panel.light_controls("luz-salon")["on"])
        self.assertIsNone(panel.light_controls("enchufe-mesa"))
        self.assertEqual(panel.light_controls("luz-taller")["controls"], {})
        with self.assertRaisesRegex(ValueError, "fuera del rango"):
            panel.light_controls("luz-salon", ("temperature", 17000))

    def test_real_light_controls_use_registered_driver(self):
        panel = self.panel(demo=False)
        expected = {"on": True, "controls": {"brightness": {"value": 45, "min": 1, "max": 100, "step": 1}}}
        with patch("integrations.yeelight.light_controls", return_value=expected) as light:
            self.assertEqual(panel.light_controls("luz-salon", ("brightness", 45)), expected)
        light.assert_called_once_with(panel.devices["luz-salon"], change=("brightness", 45), secrets=None)

    def test_global_mode_uses_one_configuration(self):
        config = json.loads(self.original)
        panel = Panel(config, self.path.parent, True, config_path=self.path, switchable=True)
        self.addCleanup(panel.pool.shutdown)
        panel.update_saved_device("enchufe-mesa", "Enchufe renombrado")
        with self.assertRaisesRegex(ValueError, "modo Real"):
            panel.add_integration_device({"plugin": "miot"})
        with patch.object(miot, "discover", side_effect=lambda demo: [{"host": "192.0.2.63" if demo else "192.168.1.133"}]), \
                patch("integrations.tapo.discover", return_value=[]), \
                patch("integrations.yeelight.discover", return_value=[]):
            self.assertEqual(panel.discover_integrations()["devices"][0]["host"], "192.0.2.63")
            panel.active_requests = 1
            with self.assertRaises(BlockingIOError):
                panel.change_mode("real", "demo")
            panel.active_requests = 0
            panel.change_mode("real", "demo")
            self.assertEqual(panel.discover_integrations()["devices"][0]["host"], "192.168.1.133")
        self.assertEqual(panel.devices["enchufe-mesa"]["label"], "Enchufe renombrado")
        self.assertIn("enchufe-mesa", panel.config["spaces"][0]["cards"])
        self.assertFalse((self.path.parent / ".demo-integrations.json").exists())

    def test_light_controls_are_independent_and_only_for_lights(self):
        panel = self.panel(demo=True)
        controls = panel.light_controls("luz-salon")
        self.assertEqual(set(controls["controls"]), {"brightness", "temperature", "color"})
        self.assertEqual(panel.light_controls("luz-salon", ("brightness", 45))["controls"]["brightness"]["value"], 45)
        self.assertEqual(panel.light_controls("luz-salon", ("color", "#123Abc"))["controls"]["color"]["value"], "#123abc")
        self.assertFalse(panel.power("luz-salon", False))
        self.assertFalse(panel.light_controls("luz-salon")["on"])
        self.assertIsNone(panel.light_controls("enchufe-mesa"))
        self.assertEqual(panel.light_controls("luz-taller")["controls"], {})
        with self.assertRaisesRegex(ValueError, "fuera del rango"):
            panel.light_controls("luz-salon", ("temperature", 17000))

    def test_real_light_controls_use_registered_driver(self):
        panel = self.panel(demo=False)
        expected = {"on": True, "controls": {"brightness": {"value": 45, "min": 1, "max": 100, "step": 1}}}
        with patch("integrations.yeelight.light_controls", return_value=expected) as light:
            self.assertEqual(panel.light_controls("luz-salon", ("brightness", 45)), expected)
        light.assert_called_once_with(panel.devices["luz-salon"], change=("brightness", 45), secrets=None)
