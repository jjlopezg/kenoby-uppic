from tempfile import TemporaryDirectory
from pathlib import Path
from types import SimpleNamespace
import json
import unittest
from unittest.mock import Mock, patch

from integrations import tuya
from panel import Panel


class TuyaTests(unittest.TestCase):
    def test_setup_preview_and_history_use_only_verified_local_values(self):
        with TemporaryDirectory() as work:
            path = Path(work) / "config.json"
            config = {"sensors": [], "devices": []}
            path.write_text(json.dumps(config), encoding="utf-8")
            panel = Panel(config, path.parent, False, config_path=path)
            self.addCleanup(panel.pool.shutdown)
            form = {"plugin": "tuya", "host": "192.168.10.70", "label": "Energeeks de prueba",
                    "device_id": "plug-fixture", "version": "3.4", "local_key": "test-local-key!!"}
            device = Mock()
            device.status.return_value = {"dps": {"1": True, "17": 12, "18": 185, "19": 425, "20": 2301}}
            make_client = Mock(return_value=device)
            found = {"192.168.10.70": {"gwId": "plug-fixture", "version": "3.4", "key": form["local_key"]}}
            scanner = Mock(return_value=found)
            with patch.object(tuya, "library", return_value=SimpleNamespace(OutletDevice=make_client)), patch.dict(
                "sys.modules", {"tinytuya.scanner": SimpleNamespace(devices=scanner)}
            ):
                self.assertEqual(panel.discover_integrations("tuya")["devices"][0]["device_id"], "plug-fixture")
                self.assertNotIn(form["local_key"], json.dumps(panel.discover_integrations("tuya")))
                self.assertFalse(scanner.call_args.kwargs["poll"])
                self.assertEqual(panel.preview_device(form)["metrics"], {"power": 42.5, "voltage": 230.1, "current": 0.185})
                device.set_status.assert_not_called()
                saved = panel.add_integration_device(form)
                self.assertNotIn(form["local_key"], path.read_text(encoding="utf-8"))
                self.assertNotIn(form["local_key"], json.dumps(panel.integrations()))
                panel.sensor_history.record(panel.read_meter_history((saved["id"], "plug")))
                self.assertEqual(panel.energy_series(saved["id"], "power", "day")["summary"]["last"], 42.5)
                self.assertEqual(make_client.call_args.args, ("plug-fixture", "192.168.10.70", form["local_key"]))

                device.status.side_effect = [{"dps": {"1": True}}, {"dps": {"1": False}}]
                device.set_status.return_value = {}
                self.assertFalse(panel.power(saved["id"], False))
                device.set_status.assert_called_once_with(False, switch=1)

    def test_distinguishes_unavailable_device_from_absent_measurements(self):
        device = Mock()
        config = {"host": "192.168.10.70", "device_id": "plug-fixture", "version": "3.3"}
        with patch.object(tuya, "client", return_value=device):
            device.status.return_value = {"dps": {"1": False}}
            self.assertEqual(tuya.plug_controls(config), {"on": False, "controls": {}, "metrics": {}})
            device.status.return_value = {"Err": "902"}
            with self.assertRaises(OSError):
                tuya.plug_controls(config)
            device.status.return_value = {"Err": "914"}
            with self.assertRaises(PermissionError):
                tuya.plug_controls(config)
