import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from integrations import DRIVERS, bluetooth, device_types, garage, home_assistant, miot, programs, tapo, xiaomi_ble
from panel import Handler, Panel, ROOT


class SavedDevicesTests(unittest.TestCase):
    def test_port_80_accepts_default_http_authority_without_relaxing_origin(self):
        handler = object.__new__(Handler)
        handler.server = SimpleNamespace(server_port=80)
        for host in ("127.0.0.1", "localhost"):
            for suffix in ("", ":80"):
                with self.subTest(host=host, suffix=suffix):
                    handler.headers = {"Host": host + suffix, "Origin": "http://" + host}
                    self.assertTrue(handler.local_request())
                    self.assertTrue(handler.local_origin())
        handler.headers = {"Host": "127.0.0.1", "Origin": "http://localhost"}
        self.assertFalse(handler.local_origin())
        handler.headers = {"Host": "127.0.0.1", "Origin": "https://127.0.0.1"}
        self.assertFalse(handler.local_origin())
        handler.headers = {"Host": "192.168.1.207", "Origin": "http://192.168.1.207"}
        self.assertFalse(handler.local_request())
        self.assertFalse(handler.local_origin())
        handler.server.server_port = 8765
        handler.headers = {"Host": "127.0.0.1", "Origin": "http://127.0.0.1"}
        self.assertFalse(handler.local_request())
        self.assertFalse(handler.local_origin())

    def test_network_addresses_are_grouped_by_interface(self):
        panel = self.panel(demo=False)
        devices = SimpleNamespace(stdout="wlan0:wifi:connected:Casa\\:Taller\neth0:ethernet:disconnected:--\nlo:loopback:connected:lo")
        addresses = SimpleNamespace(stdout="GENERAL.DEVICE:wlan0\nIP4.ADDRESS[1]:192.0.2.21/24\n"
                                    "IP6.ADDRESS[1]:2001:db8::21/64\nIP4.ADDRESS[2]:--\nGENERAL.DEVICE:lo\n"
                                    "IP4.ADDRESS[1]:127.0.0.1/8\nGENERAL.DEVICE:eth0")
        with patch("panel.shutil.which", return_value="/usr/bin/nmcli"), \
                patch("panel.subprocess.run", side_effect=[devices, addresses]):
            status = panel.network_status(details=True)
        self.assertTrue(status["wifi"])
        self.assertFalse(status["ethernet"])
        self.assertEqual(status["interfaces"]["wifi"], [{
            "name": "wlan0", "state": "on", "connection": "Casa:Taller",
            "addresses": ["192.0.2.21", "2001:db8::21"],
        }])
        self.assertEqual(status["interfaces"]["ethernet"][0]["addresses"], [])

    def test_device_types_come_from_registered_integrations(self):
        types = {item["id"] for item in self.panel(demo=True).integrations()["deviceTypes"]}
        self.assertTrue({"light", "plug", "camera", "switch", "garage"}.issubset(types))
        custom = SimpleNamespace(KIND="blind", FIELDS=[], CARD_TYPES={
            "blind": {"label": "Persiana", "icon": "device", "view": "actions"}
        })
        with patch.dict(DRIVERS, {"custom": custom}):
            self.assertIn({"id": "blind", **custom.CARD_TYPES["blind"]}, device_types())

    def test_garage_demo_requires_confirmation_and_has_no_generic_power_switch(self):
        panel = self.panel(demo=True)
        device = panel.add_integration_device({"plugin": "garage", "entity": "cover.garaje_demo", "label": "Garaje"})
        key = device["id"]
        self.assertEqual(device["cardType"]["view"], "actions")
        self.assertEqual(device["status"], "Cerrada")
        self.assertIsNone(panel.power(key, True))
        with self.assertRaisesRegex(ValueError, "Confirma"):
            panel.card_controls(key, "open")
        with self.assertRaisesRegex(ValueError, "no está disponible"):
            panel.card_controls(key, "close", confirmed=True)
        opened = panel.card_controls(key, "open", confirmed=True)
        self.assertEqual(opened["status"], "Abierta")
        self.assertEqual([action["id"] for action in opened["actions"]], ["close"])
        self.assertEqual(panel.card_controls(key, "close", confirmed=True)["status"], "Cerrada")

    def test_garage_uses_current_state_and_supported_cover_actions(self):
        config = {"host": "http://127.0.0.1:8123", "entity": "cover.garaje"}
        secrets = {"token": "test-key"}
        closed = {"state": "closed", "attributes": {"device_class": "garage", "supported_features": 9}}
        opening = {"state": "opening", "attributes": {"device_class": "garage", "supported_features": 9}}
        with patch.object(home_assistant, "api", side_effect=[closed, [], opening]) as api:
            self.assertEqual([item["id"] for item in garage.card_controls(config, secrets)["actions"]], ["open"])
            self.assertEqual([item["id"] for item in garage.card_action(config, "open", secrets)["actions"]], ["stop"])
        self.assertEqual(api.call_args_list[1].args[2:], ("/api/services/cover/open_cover", {"entity_id": "cover.garaje"}))
        with patch.object(home_assistant, "api", return_value={"state": "closed", "attributes": {"device_class": "blind"}}):
            with self.assertRaisesRegex(ValueError, "clase"):
                garage.card_controls(config, secrets)

    def test_bluetooth_indicator_detects_adapter_and_paired_connections(self):
        with patch.object(bluetooth.sys, "platform", "linux"), patch.object(bluetooth, "command", side_effect=[
            "Controller AA:BB:CC:00:00:01 Equipo [default]\n\tPowered: yes",
            "Device AA:BB:CC:00:00:02 Altavoz\nDevice AA:BB:CC:00:00:03 Teclado",
            "Device AA:BB:CC:00:00:02 Altavoz",
        ]), patch.object(bluetooth.shutil, "which", return_value="/usr/bin/blueman-manager"):
            result = bluetooth.status(False, details=True)
        self.assertTrue(result["available"])
        self.assertTrue(result["powered"])
        self.assertEqual(result["devices"], [{"name": "Altavoz", "connected": True},
                                             {"name": "Teclado", "connected": False}])
        with patch.object(bluetooth.sys, "platform", "linux"), patch.object(
            bluetooth, "command", return_value="No default controller available"
        ):
            self.assertFalse(bluetooth.status(False)["available"])

    def test_windows_bluetooth_status_enables_sensor_setup_without_bluez(self):
        with patch.object(bluetooth.sys, "platform", "win32"), patch.object(
            bluetooth, "windows_adapter", side_effect=[(True, True), (True, False), ImportError()]
        ), patch.object(bluetooth, "command") as bluez:
            self.assertEqual(bluetooth.status(False, details=True), {
                "available": True, "powered": True, "manager": False, "devices": [],
            })
            self.assertEqual(bluetooth.status(False), {"available": True, "powered": False})
            self.assertEqual(bluetooth.status(False), {"available": False, "powered": False})
            bluez.assert_not_called()

    def test_bluetooth_history_follows_device_and_address_instead_of_label(self):
        addresses = ("AA:BB:CC:00:00:01", "AA:BB:CC:00:00:02")
        devices = [{"id": f"reloj-{index}", "label": "Reloj", "kind": "sensor", "driver": xiaomi_ble.ID,
                    "address": address} for index, address in enumerate(addresses)]
        panel = Panel({"devices": devices, "sensors": []}, self.path.parent, False)
        self.addCleanup(panel.pool.shutdown)
        sensors = [sensor for sensor in panel.sensors if sensor["metric"] == "temperature"]
        with patch.object(panel.ble, "read", side_effect=lambda address, _: {
            "temperature": 21 if address == addresses[0] else 27,
        }):
            readings = [panel.describe_sensor(sensor) for sensor in sensors]
        self.assertEqual([reading["value"] for reading in readings], [21, 27])
        self.assertEqual([reading["device_id"] for reading in readings], ["reloj-0", "reloj-1"])
        panel.sensor_history.record(("sensor:" + sensor["history_key"], "°C", reading["value"])
                                    for sensor, reading in zip(sensors, readings))
        self.assertEqual(panel.sensor_series("reloj-0:temperature", "day")["summary"]["last"], 21)
        self.assertEqual(panel.sensor_series("reloj-1:temperature", "day")["summary"]["last"], 27)
        panel.devices["reloj-0"]["address"] = "AA:BB:CC:00:00:03"
        self.assertEqual(panel.sensor_series("reloj-0:temperature", "day")["points"], [])

    def test_shortcut_program_runs_only_a_selection_registered_on_this_host(self):
        executable = Path(sys.executable).resolve()
        panel = self.panel(demo=False)
        with patch.object(programs, "choose", return_value=executable):
            selection = panel.choose_shortcut_program()["program"]
            self.assertEqual(panel.choose_shortcut_program()["program"], selection)
        self.assertEqual(selection["path"], str(executable))
        with patch("panel.subprocess.Popen") as launch:
            with self.assertRaises(ValueError):
                panel.run_shortcut_program(str(executable))
            with self.assertRaises(ValueError):
                panel.run_shortcut_program("demo")
            launch.assert_not_called()
            self.assertEqual(self.panel(demo=False).run_shortcut_program(selection["id"]), {"ok": True})
            self.assertEqual(launch.call_args.args[0], [str(executable)])

    def test_shortcut_program_demo_does_not_open_desktop_or_persist_selection(self):
        panel = self.panel(demo=True)
        with patch.object(programs, "choose") as choose, patch("panel.subprocess.Popen") as launch:
            selection = panel.choose_shortcut_program()["program"]
            self.assertEqual(panel.run_shortcut_program(selection["id"]), {"demo": True})
            choose.assert_not_called()
            launch.assert_not_called()
        self.assertFalse((self.path.parent / ".shortcut-programs.json").exists())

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
                       "driver": None, "replacementDriver": None}, devices["unmanaged"])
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

    def test_change_connection_mode_preserves_card_and_requires_valid_connection(self):
        panel = self.panel(demo=False)
        fields = {"id": "luz-salon", "plugin": "miot", "previous_driver": "yeelight",
                  "label": "Luz del salón", "host": "192.168.1.133", "token": "b" * 32,
                  "kind": "light", "siid": 2, "piid": 1}
        with self.assertRaisesRegex(ValueError, "tipo de dispositivo"):
            panel.preview_device({**fields, "kind": "plug"})
        with patch.object(miot, "power", return_value=None):
            with self.assertRaisesRegex(ValueError, "verificar"):
                panel.add_integration_device(fields)
        self.assertEqual(self.path.read_text(encoding="utf-8"), self.original)

        with patch.object(miot, "power", return_value=False), patch.object(
            miot, "light_controls", return_value={"on": False, "controls": {"brightness": {"value": 60}}}
        ):
            self.assertFalse(panel.preview_device(fields)["on"])
            self.assertIn("brightness", panel.preview_device(fields)["controls"])
            self.assertEqual(panel.add_integration_device(fields)["id"], "luz-salon")
        with self.assertRaisesRegex(ValueError, "conexión cambió"):
            panel.add_integration_device(fields)
        restarted = self.panel(demo=False)
        self.assertEqual(restarted.devices["luz-salon"]["driver"], "miot")
        self.assertIn("luz-salon", restarted.config["spaces"][0]["cards"])

    def test_global_mode_uses_one_configuration(self):
        config = json.loads(self.original)
        panel = Panel(config, self.path.parent, True, config_path=self.path, switchable=True)
        self.addCleanup(panel.pool.shutdown)
        panel.update_saved_device("enchufe-mesa", "Enchufe renombrado")
        with self.assertRaisesRegex(ValueError, "modo Real"):
            panel.add_integration_device({"plugin": "miot"})
        with patch.object(miot, "discover", side_effect=lambda demo: [{"host": "192.0.2.63" if demo else "192.168.1.133"}]), \
                patch("integrations.tapo.discover", return_value=[]), \
                patch("integrations.shelly.discover", return_value=[]), \
                patch("integrations.tuya.discover", return_value=[]), \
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

    def test_plug_demo_controls_and_readings_are_per_device(self):
        panel = self.panel(demo=True)
        settings = panel.device_controls("plug", "enchufe-mesa", ("auto_off_minutes", 15))
        self.assertEqual(settings["controls"]["auto_off_minutes"]["value"], 15)
        self.assertGreater(settings["metrics"]["power"], 0)
        panel.power("enchufe-mesa", False)
        metrics = panel.device_controls("plug", "enchufe-mesa")["metrics"]
        self.assertEqual(metrics["power"], 0)
        self.assertEqual(metrics["today"], settings["metrics"]["today"])
        self.assertEqual(panel.device_controls("plug", "enchufe-impresora")["metrics"], {})
        self.assertIsNone(panel.device_controls("plug", "luz-salon"))
        with self.assertRaises(ValueError):
            panel.device_controls("plug", "enchufe-impresora", ("auto_off", True))
        with self.assertRaises(ValueError):
            panel.device_controls("plug", "enchufe-mesa", ("auto_off_minutes", True))
        self.assertIsNone(self.panel(demo=False).device_controls("plug", "enchufe-mesa")["on"])

    def test_existing_demo_mesa_without_meter_setting_still_has_readings(self):
        config = json.loads(self.original)
        mesa = next(device for device in config["devices"] if device["id"] == "enchufe-mesa")
        mesa.pop("demo_meter")
        self.path.write_text(json.dumps(config), encoding="utf-8")
        self.assertIn("power", self.panel(demo=True).device_controls("plug", "enchufe-mesa")["metrics"])
        self.assertEqual(self.panel(demo=False).device_controls("plug", "enchufe-mesa")["controls"], {})
        mesa["demo_meter"] = False
        self.path.write_text(json.dumps(config), encoding="utf-8")
        self.assertEqual(self.panel(demo=True).device_controls("plug", "enchufe-mesa")["metrics"], {})

    def test_tapo_plug_describes_only_available_features(self):
        switches, metrics, setters = tapo.plug_features({
            "auto_off_enabled": SimpleNamespace(value=False),
            "current_consumption": SimpleNamespace(value=0),
            "voltage": SimpleNamespace(value=None),
            "consumption_this_month": SimpleNamespace(value=float("nan")),
        }, (ValueError,))
        self.assertEqual(switches, {"auto_off": {"type": "toggle", "value": False}})
        self.assertEqual(metrics, {"power": 0})
        self.assertEqual(set(setters), {"auto_off"})
