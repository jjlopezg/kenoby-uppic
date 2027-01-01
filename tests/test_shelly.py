import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from integrations import shelly
from panel import Panel


class ShellyTests(unittest.TestCase):
    def test_device_setup_credentials_control_and_history(self):
        with TemporaryDirectory() as work:
            path = Path(work) / "config.json"
            config = {"devices": [], "sensors": []}
            path.write_text(json.dumps(config), encoding="utf-8")
            panel = Panel(config, path.parent, False, config_path=path)
            self.addCleanup(panel.pool.shutdown)
            data = {"plugin": "shelly", "label": "Enchufe de prueba", "host": "192.168.10.50",
                    "channel": "1", "password": "credencial-de-prueba"}
            state = {"output": True, "apower": 42.5, "voltage": 229, "current": 0.19,
                     "freq": 50, "aenergy": {"total": 1360}}
            discovery = [{"host": data["host"], "label": "Shelly · Salida " + str(i + 1), "channel": i} for i in range(2)]

            def device_rpc(host, method, params=None, secrets=None):
                self.assertEqual(host, data["host"])
                self.assertEqual(secrets, {"password": data["password"]})
                if method == "Shelly.GetDeviceInfo":
                    return {"gen": 3, "model": "Shelly de prueba"}
                self.assertEqual(params["id"], 1)
                if method == "Switch.Set":
                    state["output"] = params["on"] == "true"
                    return {}
                self.assertEqual(method, "Switch.GetStatus")
                return state

            with patch.object(shelly, "rpc", side_effect=device_rpc), patch.object(shelly, "discover", return_value=discovery):
                self.assertEqual(panel.discover_integrations("shelly")["devices"][1]["channel"], 1)
                self.assertTrue(panel.preview_device(data)["on"])
                saved = panel.add_integration_device(data)
                self.assertTrue(saved["on"])
                self.assertTrue(panel.history_wake.is_set())
                self.assertNotIn(data["password"], path.read_text(encoding="utf-8"))
                self.assertEqual(panel.preview_device({**data, "id": saved["id"], "password": ""})["on"], True)
                self.assertEqual(panel.device_controls("plug", saved["id"])["metrics"],
                                 {"power": 42.5, "voltage": 229, "current": 0.19, "frequency": 50, "total": 1.36})
                panel.sensor_history.record(panel.read_meter_history((saved["id"], "plug")))
                self.assertEqual(panel.energy_series(saved["id"], "power", "day")["summary"]["last"], 42.5)
                self.assertEqual(panel.energy_series(saved["id"], "total", "week")["summary"]["last"], 1.36)
                self.assertFalse(panel.power(saved["id"], False))

    def test_discovery_lists_only_switch_outputs_and_keeps_protected_devices(self):
        service = SimpleNamespace(port=80, parsed_addresses=lambda: ["192.168.10.50"])
        zeroconf = SimpleNamespace(get_service_info=lambda *args, **kwargs: service)
        with patch.object(shelly, "rpc", side_effect=[{"gen": 3, "model": "Shelly Gen3"},
                                                     {"switch:0": {"output": False}, "cover:1": {}}]):
            found = shelly.discover_device(zeroconf, "example")
        self.assertEqual([(item["host"], item["channel"]) for item in found], [("192.168.10.50", 0)])
        with patch.object(shelly, "rpc", side_effect=PermissionError):
            self.assertEqual(shelly.discover_device(zeroconf, "example")[0]["model"], "Protegido")

    def test_does_not_invent_measurements_for_a_switch_without_a_meter(self):
        with patch.object(shelly, "rpc", return_value={"output": False, "aenergy": None, "apower": True}):
            result = shelly.plug_controls({"host": "192.168.10.50"})
        self.assertEqual(result, {"on": False, "metrics": {}, "controls": {}})
