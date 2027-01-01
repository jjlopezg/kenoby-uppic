import http.client
import json
import threading
from tempfile import TemporaryDirectory
from functools import partial
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.parse import quote

from panel import Handler, Panel, ThreadingHTTPServer
import voice


class VoiceTests(unittest.TestCase):
    def test_only_command_endpoint_accepts_wav_from_panel(self):
        panel = Panel({"devices": [], "sensors": []}, Path.cwd(), True)
        self.addCleanup(panel.pool.shutdown)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, panel=panel)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            origin = f"http://127.0.0.1:{server.server_port}"

            def post(path="/api/voice/command", mime="audio/wav", site=origin, metadata=None):
                conn = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    headers = {"Origin": site, "Content-Type": mime}
                    if metadata is not None:
                        headers["X-Upic-Voice-Scenes"] = metadata
                    conn.request("POST", path, b"test", headers)
                    response = conn.getresponse()
                    return response.status, json.loads(response.read())
                finally:
                    conn.close()

            try:
                command = {"action": "volume", "operation": "up"}
                with patch.object(voice, "api_key", return_value="demo"), \
                        patch.object(voice, "interpret", return_value=command) as interpret:
                    self.assertNotEqual(post("/api/voice")[0], 200)
                    self.assertEqual(post(site="https://example.org")[0], 403)
                    self.assertEqual(post(mime="audio/webm")[0], 400)
                    interpret.assert_not_called()
                    self.assertEqual(post(), (200, {**command, "level": 10}))
                    interpret.assert_called_once_with(b"test", "audio/wav", {}, {}, key="demo", scenes={})
                scene_id = "scene:00000000-0000-4000-8000-000000000001"
                with patch.object(voice, "api_key", return_value="demo"), \
                        patch.object(voice, "transcribe", return_value="Activa la escena Cine."), \
                        patch.object(voice, "openai") as api:
                    scenes = quote(json.dumps({scene_id: "Cine"}))
                    self.assertEqual(post(metadata=scenes), (200, {"action": "scene", "id": scene_id}))
                    self.assertEqual(post()[1]["action"], "clarify")
                    self.assertEqual(post(metadata="%7B")[0], 400)
                    api.assert_not_called()
            finally:
                server.shutdown()

    def test_api_key_stays_on_server(self):
        with TemporaryDirectory() as folder, patch.object(voice, "api_key", return_value=""):
            directory = Path(folder)
            panel = Panel({"devices": [], "sensors": []}, directory, True)
            self.addCleanup(panel.pool.shutdown)
            with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, panel=panel)) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                origin = f"http://127.0.0.1:{server.server_port}"
                key = "sk-test-0123456789"
                conn = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    body = json.dumps({"key": key}).encode()
                    conn.request("POST", "/api/voice/key", body,
                                 {"Origin": origin, "Content-Type": "application/json"})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(json.loads(response.read()), {"available": True, "source": "settings"})
                    conn.request("GET", "/api/voice")
                    self.assertEqual(json.loads(conn.getresponse().read()), {"available": True, "source": "settings"})
                    self.assertEqual(voice.stored_key(directory), (key, "settings"))
                finally:
                    conn.close()
                    server.shutdown()

    def test_empty_command_is_ignored(self):
        with patch.object(voice, "transcribe", return_value=" "), patch.object(voice, "openai") as api:
            self.assertEqual(voice.interpret(b"test", "audio/wav", {}, {}), {"action": "ignore"})
            api.assert_not_called()

    def test_local_commands_take_priority_over_an_external_assistant(self):
        config = {
            "devices": [{"id": "luz", "label": "Luz del salón", "kind": "light"},
                        {"id": "mesa", "label": "Luz de la mesa", "kind": "light"}],
            "sensors": [{"label": "Salón", "unit": "°C", "icon": "home", "demo_value": 22.4}],
        }
        panel = Panel(config, Path.cwd(), True)
        self.addCleanup(panel.pool.shutdown)
        with (
            patch.object(panel.local_voice, "transcribe") as recognize,
            patch.object(voice, "interpret_text", return_value={"action": "volume", "operation": "read"}) as external,
        ):
            recognize.return_value = "Enciende la luz del salón."
            options = {"assistant": "claude", "key": "test-key"}
            self.assertEqual(panel.voice_command(b"test", "audio/wav", **options),
                             {"action": "power", "id": "luz", "on": True})
            recognize.return_value = "Apaga la luz"
            self.assertEqual(panel.voice_command(b"test", "audio/wav", **options)["action"], "clarify")
            recognize.return_value = "¿Qué temperatura hay en el salón?"
            self.assertEqual(panel.voice_command(b"test", "audio/wav", **options),
                             {"action": "sensor", "message": "Salón: 22.4 °C."})
            recognize.return_value = "Pon una alarma diaria a las doce de la noche."
            self.assertEqual(panel.voice_command(b"test", "audio/wav", assistant="local"),
                             {"action": "alarm", "time": "00:00", "repeat": True, "label": ""})
            recognize.return_value = "¿A qué volumen está?"
            self.assertEqual(panel.voice_command(b"test", "audio/wav", assistant="local")["action"], "clarify")
            external.assert_not_called()
            self.assertEqual(panel.voice_command(b"test", "audio/wav", **options),
                             {"action": "volume", "operation": "read"})
            self.assertEqual(external.call_args.args[0], recognize.return_value)
            self.assertEqual(external.call_args.kwargs, {"key": "test-key", "provider": "claude"})

    def test_voice_scene_requires_an_explicit_unambiguous_name(self):
        scenes = {"scene:a": "Café y Luz", "scene:b": "Lectura"}
        self.assertEqual(voice.scene_command("Por favor, activa la escena Café y Luz.", scenes),
                         {"action": "scene", "target": "scene:a"})
        self.assertIsNone(voice.scene_command("Apaga la luz", scenes))
        self.assertEqual(voice.scene_command("Activa la escena Cine", scenes)["action"], "clarify")
        ambiguous = {**scenes, "scene:c": "Cafe y Luz"}
        self.assertEqual(voice.scene_command("Activa la escena Café y Luz", ambiguous)["action"], "clarify")

    def test_spanish_command_uses_structured_output(self):
        result = {"action": "alarm", "time": "07:00"}
        response = {"output": [{"content": [{"type": "output_text", "text": json.dumps(result)}]}]}
        with (
            patch.object(voice, "transcribe", return_value="Pon una alarma a las siete de la mañana."),
            patch.object(voice, "openai", return_value=response) as api,
        ):
            self.assertEqual(voice.interpret(b"test", "audio/wav", {}, {}), result)
            payload = json.loads(api.call_args.args[1])
            self.assertFalse(payload["store"])
            self.assertIn("hoy", json.loads(payload["input"]))
            self.assertEqual(set(voice.SCHEMA["required"]), set(voice.SCHEMA["properties"]))

    def test_validate_voice_controls(self):
        for command in [
            {"action": "volume", "operation": "set", "level": 0},
            {"action": "radio", "operation": "play", "target": "Rock FM"},
            {"action": "calendar", "operation": "read", "day": "2027-01-01"},
            {"action": "calendar", "operation": "add", "day": "2028-02-29", "label": "Viaje", "time": "09:30"},
        ]:
            self.assertEqual(voice.panel_action({**command, "extra": "discard"}), command)
        self.assertEqual(voice.panel_action({"action": "volume", "operation": "down"})["level"], 10)

    def test_invalid_voice_controls(self):
        for command in [
            {"action": "radio", "operation": "play", "target": "https://example.org"},
            {"action": "radio", "operation": "mute"},
            {"action": "volume", "operation": "set", "level": True},
            {"action": "volume", "operation": "up", "level": 101},
            {"action": "volume", "operation": "set"},
            {"action": "calendar", "operation": "read", "day": "2027-02-29"},
            {"action": "calendar", "operation": "remove", "day": "2027-01-01"},
            {"action": "calendar", "operation": "add", "day": "2027-01-01", "label": "Viaje", "time": "24:10"},
        ]:
            self.assertIsNone(voice.panel_action(command))

    def test_panel_validates_actions_and_reads_sensors(self):
        config = {
            "devices": [{"id": "luz", "label": "Luz", "kind": "light"},
                        {"id": "camara", "label": "Cámara", "kind": "camera"}],
            "sensors": [{"label": "Salón", "unit": "°C", "icon": "home", "demo_value": 22.4}],
        }
        panel = Panel(config, Path.cwd(), True)
        self.addCleanup(panel.pool.shutdown)
        with patch.object(voice, "interpret", return_value={"action": "power", "target": "luz", "on": True}):
            self.assertEqual(panel.voice_command(b"test", "audio/webm"),
                             {"action": "power", "id": "luz", "on": True})
            self.assertFalse(panel.power("luz"))
        with patch.object(voice, "interpret", return_value={"action": "power", "target": "camara", "on": False}):
            self.assertEqual(panel.voice_command(b"test", "audio/webm")["action"], "clarify")
        with patch.object(voice, "interpret", return_value={"action": "alarm", "time": "25:00"}):
            self.assertEqual(panel.voice_command(b"test", "audio/webm")["action"], "clarify")
        with patch.object(voice, "interpret", return_value={"action": "sensor", "target": "0"}):
            self.assertEqual(panel.voice_command(b"test", "audio/webm"),
                             {"action": "sensor", "message": "Salón: 22.4 °C."})


if __name__ == "__main__":
    unittest.main()
