import json
from pathlib import Path
import unittest
from unittest.mock import patch

from panel import Panel
import voice


class VoiceTests(unittest.TestCase):
    def test_wake_phrase_is_required(self):
        with patch.object(voice, "transcribe", return_value="Enciende la luz"), patch.object(voice, "openai") as api:
            self.assertEqual(voice.interpret(b"test", "audio/webm", {}, {}), {"action": "ignore"})
            api.assert_not_called()

    def test_spanish_command_uses_structured_output(self):
        result = {"action": "alarm", "time": "07:00"}
        response = {"output": [{"content": [{"type": "output_text", "text": json.dumps(result)}]}]}
        with (
            patch.object(voice, "transcribe", return_value="ChatGPT, pon una alarma a las siete de la mañana."),
            patch.object(voice, "openai", return_value=response) as api,
        ):
            self.assertEqual(voice.interpret(b"test", "audio/webm", {}, {}), result)
            self.assertFalse(json.loads(api.call_args.args[1])["store"])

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
