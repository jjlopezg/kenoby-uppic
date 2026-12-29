import http.client
import json
import threading
import unittest
from functools import partial
from unittest.mock import patch

import panel


class MultimediaTests(unittest.TestCase):
    def setUp(self):
        self.panel = panel.Panel({"devices": [], "sensors": []}, panel.ROOT, demo=True)
        self.addCleanup(self.panel.pool.shutdown)

    def test_demo_leaves_mixer_alone(self):
        with patch("panel.subprocess.run") as run:
            self.assertEqual(self.panel.volume(10, True), {"system": False})
            run.assert_not_called()

    def test_linux_mixer(self):
        self.panel.demo = False
        with patch("panel.sys.platform", "linux"), patch("panel.shutil.which", return_value="/bin/wpctl"), \
                patch("panel.subprocess.run") as run:
            run.return_value.stdout = "Volume: 0.35 [MUTED]\n"
            self.assertEqual(self.panel.volume(35, True), {"system": True, "level": 35, "muted": True})
            self.assertEqual([call.args[0] for call in run.call_args_list], [
                ["/bin/wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "35%"],
                ["/bin/wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "1"],
                ["/bin/wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"],
            ])

    def test_amazon_launcher(self):
        with patch("panel.shutil.which", return_value="/bin/chromium"), patch("panel.subprocess.Popen") as popen:
            self.panel.launch("amazon", "https://music.amazon.es/")
            self.assertEqual(popen.call_args.args[0],
                             ["/bin/chromium", "--start-fullscreen", "--app=https://music.amazon.es/"])
            self.panel.launch("amazon", "https://music.amazon.es/", False)
            self.assertEqual(popen.call_args.args[0], ["/bin/chromium", "--app=https://music.amazon.es/"])

    def test_requests(self):
        handler = partial(panel.Handler, panel=self.panel)
        with panel.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            origin = f"http://127.0.0.1:{server.server_port}"

            def post(path, data, site=origin):
                conn = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    conn.request("POST", path, json.dumps(data), {"Origin": site})
                    response = conn.getresponse()
                    response.read()
                    return response.status
                finally:
                    conn.close()

            try:
                with patch.object(self.panel, "launch") as launch:
                    for url in ("https://music.amazon.es.ejemplo.org/", "http://music.amazon.es/",
                                "https://music.amazon.es@ejemplo.org/", "file:///test", "--help", None):
                        self.assertEqual(post("/api/launch", {"app": "amazon", "url": url}), 400)
                    launch.assert_not_called()
                    self.assertEqual(post("/api/launch", {"app": "amazon"}), 200)
                    launch.assert_called_once_with("amazon", "https://music.amazon.es/", True)
                with patch.object(self.panel, "volume", return_value={"system": False}) as volume:
                    self.assertEqual(post("/api/volume", {"level": 50}, "https://example.org"), 403)
                    for data in ({}, {"level": True}, {"muted": 1}, {"level": -1}, {"level": 101}):
                        self.assertEqual(post("/api/volume", data), 400)
                    volume.assert_not_called()
                    self.assertEqual(post("/api/volume", {"level": 0}), 200)
                    volume.assert_called_once_with(0, None)
            finally:
                server.shutdown()
