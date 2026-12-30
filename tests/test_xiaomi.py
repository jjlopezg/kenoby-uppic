import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from integrations import home_assistant, miot
from panel import Panel


class XiaomiTests(unittest.TestCase):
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

    def test_existing_matter_connection_is_shared_with_xiaomi_home(self):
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
                    domain = "xiaomi_home" if '"xiaomi_home"' in data["template"] else "matter"
                    return [{"id": f"switch.{domain}_test", "label": domain}]
                if endpoint.startswith("/api/states/"):
                    return {"state": "off"}
                self.fail(f"Unexpected operation: {endpoint}")

            with patch.object(home_assistant, "api", side_effect=controller):
                public = panel.integrations()
                self.assertEqual(public["connections"], [
                    {"id": "controlador", "driver": "home_assistant", "label": "Casa", "host": host}
                ])
                for driver in ("matter", "xiaomi_home"):
                    fields = {"plugin": driver, "connection_id": "controlador", "label": driver,
                              "entity": f"switch.{driver}_test"}
                    self.assertFalse(panel.preview_device(fields)["on"])
                    self.assertFalse(panel.add_integration_device(fields)["on"])
            saved = json.loads(config_path.read_text(encoding="utf-8"))
            self.assertEqual({device["connection_id"] for device in saved["devices"]}, {"controlador"})
            self.assertNotIn("test-home-assistant-token", json.dumps(saved))


if __name__ == "__main__":
    unittest.main()
