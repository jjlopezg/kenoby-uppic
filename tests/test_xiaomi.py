import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from integrations import home_assistant, matter, miot
from panel import Panel


class XiaomiTests(unittest.TestCase):
    def test_matter_reads_matching_electrical_units_and_keeps_unavailable_values_out(self):
        config = {"host": "http://127.0.0.1:8123", "entity": "switch.enchufe"}
        secrets = {"token": "test-key"}
        sensors = [
            ["power", "mW", "measurement", "24700"],
            ["energy", "Wh", "total_increasing", "1284"],
            ["voltage", "V", "measurement", "230.1"],
            ["current", "mA", "measurement", "0"],
            ["frequency", "Hz", "measurement", "unavailable"],
            ["battery", "%", "measurement", "82"],
        ]
        with patch.object(home_assistant, "api", side_effect=[{"state": "on"}, sensors]) as api:
            result = matter.plug_controls(config, secrets=secrets)
        self.assertTrue(result["on"])
        self.assertEqual(result["controls"], {})
        self.assertEqual(result["metrics"], {"power": 24.7, "total": 1.284, "voltage": 230.1, "current": 0.0})
        template = api.call_args.args[3]["template"]
        self.assertIn('integration_entities("matter")', template)
        self.assertIn("device_entities(device)", template)
        self.assertIn("ns.actuators == [entity]", template)

    def test_matter_plug_keeps_switch_controls_when_metering_is_missing(self):
        config = {"host": "http://127.0.0.1:8123", "entity": "switch.enchufe"}
        secrets = {"token": "test-key"}
        for sensors in ([], OSError("no template access"),
                        [["energy", "kWh", "total", "1"], ["energy", "kWh", "total", "2"]]):
            with self.subTest(sensors=sensors), patch.object(home_assistant, "api", side_effect=[{"state": "off"}, sensors]):
                self.assertEqual(matter.plug_controls(config, secrets=secrets), {"on": False, "controls": {}, "metrics": {}})

    def test_matter_light_exposes_white_and_flash_only_when_declared(self):
        config = {"host": "http://127.0.0.1:8123", "entity": "light.taller"}
        secrets = {"token": "test-key"}
        plain = {"state": "on", "attributes": {"supported_color_modes": ["onoff"], "supported_features": 0}}
        featured = {"state": "on", "attributes": {"supported_color_modes": ["rgbw", "white"], "brightness": 128,
                                                "supported_features": 8}}
        with patch.object(home_assistant, "api", side_effect=[plain, []]):
            self.assertEqual(matter.light_controls(config, secrets=secrets)["controls"], {})
        with patch.object(home_assistant, "api", side_effect=[featured, [], featured, []]) as api:
            result = matter.light_controls(config, change=("white", True), secrets=secrets)
        self.assertEqual(result["controls"]["flash"], {"type": "action"})
        self.assertIn("white", result["controls"])
        self.assertEqual(api.call_args_list[1].args[2], "/api/services/light/turn_on")
        self.assertEqual(api.call_args_list[1].args[3], {"entity_id": "light.taller", "white": 128})

    def test_miot_outlet_settings_are_writable_and_owned_by_the_outlet(self):
        def property_data(iid, name, fmt, access):
            return {"iid": iid, "type": f"urn:miot-spec-v2:property:{name}:1", "format": fmt, "access": access}

        outlet = {"iid": 2, "type": "urn:miot-spec-v2:service:outlet:1", "properties": [
            property_data(2, "default-power-on-state", "uint8", ["read", "write"]),
            property_data(3, "physical-controls-locked", "bool", ["read"]),
        ]}
        indicator = {"iid": 3, "type": "urn:miot-spec-v2:service:indicator-light:1", "properties": [
            property_data(1, "on", "bool", ["read", "write"]),
        ]}
        self.assertEqual(set(miot.outlet_setting_fields({"services": [outlet, indicator]}, 2)), {"led", "power_restore"})
        strip = {"services": [outlet, indicator, {**outlet, "iid": 4}]}
        self.assertEqual(set(miot.outlet_setting_fields(strip, 2)), {"power_restore"})

    def test_plug_meter_maps_only_known_units_to_the_correct_outlet(self):
        outlet = {"iid": 2, "type": "urn:miot-spec-v2:service:outlet:1", "properties": []}
        meter = {"iid": 3, "type": "urn:miot-spec-v2:service:power-consumption:1", "properties": [
            {"iid": 1, "type": "urn:miot-spec-v2:property:electric-power:1", "access": ["read"],
             "unit": "watt", "description": "Power (0.1W)"},
            {"iid": 2, "type": "urn:miot-spec-v2:property:power-consumption:1", "access": ["read"],
             "unit": "none", "description": "Power Consumption Unit:0.001kwh"},
            {"iid": 3, "type": "urn:miot-spec-v2:property:voltage:1", "access": ["read"], "unit": "none"},
        ]}
        self.assertEqual(miot.outlet_meter_fields({"services": [outlet, meter]}, 2),
                         {"power": (3, 1, 0.1), "total": (3, 2, 0.001)})
        self.assertEqual(miot.outlet_meter_fields({"services": [outlet, meter, {**outlet, "iid": 4}]}, 2), {})

    def test_light_controls_use_only_verified_properties_of_selected_service(self):
        config = {"siid": 2, "piid": 1}
        brightness = {"iid": 3, "type": "urn:miot-spec-v2:property:brightness:0000000D",
                      "access": ["read", "write"], "value-range": [1, 100, 1]}
        read_only = {**brightness, "iid": 4, "type": "urn:miot-spec-v2:property:color-temperature:0000000F",
                     "access": ["read"]}
        spec = {"services": [{"iid": 2, "properties": [brightness, read_only]},
                             {"iid": 5, "properties": [brightness]}]}
        with patch.object(miot, "miot_client") as make_client, patch.object(miot, "model_spec", return_value=spec):
            client = make_client.return_value
            client.get_property_by.side_effect = lambda siid, piid: [{"code": 0, "value": piid == 1 or 50}]
            client.set_property_by.return_value = [{"code": 0}]
            state = miot.light_controls(config, change=("brightness", 50))
            self.assertEqual(list(state["controls"]), ["brightness"])
            self.assertEqual(state["controls"]["brightness"]["value"], 50)
            client.set_property_by.assert_called_once_with(2, 3, 50)
            with self.assertRaisesRegex(ValueError, "no ofrece"):
                miot.light_controls(config, change=("temperature", 3000))

    def test_selects_readable_and_writable_power_controls(self):
        switch = {"iid": 2, "type": "urn:miot-spec-v2:service:switch:0000780C"}
        power = {"iid": 1, "type": "urn:miot-spec-v2:property:on:00000006", "format": "bool"}
        spec = {
            "type": "urn:miot-spec-v2:device:outlet:0000A002:demo:1",
            "services": [
                {**switch, "properties": [{**power, "access": ["read", "write"]}]},
                {**switch, "iid": 5, "properties": [{**power, "access": ["read"]}]},
            ],
        }
        with patch.object(miot, "released_models", return_value={"xiaomi.plug.test": spec["type"]}), \
                patch.object(miot, "public_spec", return_value=spec):
            choices = miot.power_fields("xiaomi.plug.test")
            self.assertEqual(len(choices), 1)
            self.assertEqual(choices[0]["values"], {"kind": "plug", "siid": 2, "piid": 1})

    def test_find_ip_scans_only_selected_protocol_and_can_find_existing_device(self):
        config = {"devices": [{"id": "luz", "kind": "light", "driver": "miot",
                               "host": "192.168.1.133", "label": "Luz"}], "sensors": []}
        panel = Panel(config, Path.cwd(), False)
        self.addCleanup(panel.pool.shutdown)
        with patch.object(miot, "discover", return_value=[
            {"host": "192.168.1.133", "label": "Xiaomi miIO"},
            {"host": "192.168.1.136", "label": "Xiaomi miIO"},
        ]) as search, patch("integrations.yeelight.discover") as other_search:
            found = panel.discover_integrations("miot")
        search.assert_called_once_with(False)
        other_search.assert_not_called()
        self.assertEqual([device["host"] for device in found["devices"]], ["192.168.1.133", "192.168.1.136"])
        self.assertEqual(found["unavailable"], [])

    def test_existing_matter_connection_keeps_its_id(self):
        with TemporaryDirectory() as folder:
            config_path = Path(folder) / "config.json"
            host = "http://127.0.0.1:8123"
            key = "a" * 32
            config = {"devices": [], "sensors": [], "integration_connections": [
                {"id": "controlador", "driver": "matter", "label": "Casa", "host": host, "credential_id": key}
            ]}
            config_path.write_text(json.dumps(config), encoding="utf-8")
            credential_dir = config_path.parent / ".integration-credentials"
            credential_dir.mkdir()
            (credential_dir / key).write_text('{"token":"test-home-assistant-token"}', encoding="utf-8")
            panel = Panel(config, config_path.parent, False, config_path=config_path)
            self.addCleanup(panel.pool.shutdown)

            def controller(url, token, endpoint, data=None):
                self.assertEqual((url, token), (host, "test-home-assistant-token"))
                if endpoint == "/api/template":
                    return [{"id": "switch.matter_test", "label": "Matter"}]
                if endpoint.startswith("/api/states/"):
                    return {"state": "off"}
                self.fail(f"Unexpected operation: {endpoint}")

            with patch.object(home_assistant, "api", side_effect=controller):
                public = panel.integrations()
                self.assertEqual(public["connections"], [
                    {"id": "controlador", "driver": "home_assistant", "label": "Casa", "host": host}
                ])
                fields = {"plugin": "matter", "connection_id": "controlador", "label": "Matter",
                          "entity": "switch.matter_test"}
                self.assertFalse(panel.preview_device(fields)["on"])
                self.assertFalse(panel.add_integration_device(fields)["on"])
            saved = json.loads(config_path.read_text(encoding="utf-8"))
            self.assertEqual({device["connection_id"] for device in saved["devices"]}, {"controlador"})
            self.assertNotIn("test-home-assistant-token", json.dumps(saved))

    def test_saved_xiaomi_can_switch_to_local_miio(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "config.json"
            config = {"devices": [{"id": "enchufe", "driver": "xiaomi_home", "host": "http://ha:8123",
                                   "connection_id": "anterior", "entity": "switch.plug",
                                   "kind": "plug", "label": "Enchufe"}],
                      "sensors": [], "spaces": [{"id": "casa", "label": "Casa", "cards": ["enchufe"]}]}
            path.write_text(json.dumps(config), encoding="utf-8")
            panel = Panel(config, path.parent, False, config_path=path)
            self.addCleanup(panel.pool.shutdown)
            inventory = panel.integrations()
            self.assertNotIn("xiaomi_home", {plugin["id"] for plugin in inventory["plugins"]})
            self.assertEqual(inventory["unmanaged"][0]["replacementDriver"], "miot")
            self.assertIsNone(panel.power("enchufe"))

            fields = {"id": "enchufe", "plugin": "miot", "label": "Enchufe", "host": "192.168.1.133",
                      "kind": "plug", "siid": 2, "piid": 1}
            with self.assertRaisesRegex(ValueError, "token miIO"):
                panel.preview_device(fields)
            with patch.object(miot, "power", return_value=False) as power, patch.object(
                miot, "plug_controls", return_value={"on": False, "controls": {}, "metrics": {"power": 0}}
            ):
                token = "b" * 32
                self.assertFalse(panel.preview_device({**fields, "token": token})["on"])
                saved = panel.add_integration_device({**fields, "token": token})
                self.assertEqual(saved["id"], "enchufe")
                self.assertFalse(saved["on"])
                self.assertEqual(power.call_args.args[-1], {"token": token})
            stored = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(stored["spaces"], config["spaces"])
            self.assertEqual(stored["devices"][0]["driver"], "miot")
            self.assertNotIn("connection_id", stored["devices"][0])
            self.assertNotIn("entity", stored["devices"][0])


if __name__ == "__main__":
    unittest.main()
