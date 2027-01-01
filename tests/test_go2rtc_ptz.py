import json
import unittest
from unittest.mock import patch

from integrations import go2rtc


class Go2RTCMovementTests(unittest.TestCase):
    camera = {"viewer": "http://127.0.0.1:1984/stream.html?src=entrada"}

    def test_only_confirmed_sources_offer_motion_and_only_the_chosen_step_is_sent(self):
        source = "xiaomi://demo:de@192.0.2.7?did=demo&model=chuangmi.camera.021a04"
        streams = json.dumps({"producers": [{"url": source}]}).encode()
        with patch.object(go2rtc, "local_request", side_effect=[(405, b"POST only\n"), (200, streams), (200, b"")]) as request:
            go2rtc.ptz_move(self.camera, "left")
        self.assertEqual([call.args[1:] for call in request.call_args_list], [
            ("GET", "/api/xiaomi/motor"),
            ("GET", "/api/streams?src=entrada"),
            ("POST", "/api/xiaomi/motor?src=entrada&operation=1"),
        ])

    def test_unpatched_server_and_other_camera_models_offer_no_movement(self):
        other = b'{"producers":[{"url":"xiaomi://demo@192.0.2.7?model=other"}]}'
        with patch.object(go2rtc, "local_request", return_value=(404, b"")) as request:
            self.assertEqual(go2rtc.ptz_directions(self.camera), [])
            request.assert_called_once()
        with patch.object(go2rtc, "local_request", side_effect=[(405, b"POST only"), (200, other)]):
            self.assertEqual(go2rtc.ptz_directions(self.camera), [])

    def test_never_sends_motion_requests_to_an_external_viewer(self):
        with patch.object(go2rtc, "local_request") as request:
            self.assertEqual(go2rtc.ptz_directions({"viewer": "https://example.org/stream.html?src=entrada"}), [])
            request.assert_not_called()
