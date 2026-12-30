import json
import tempfile
import unittest
from pathlib import Path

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
