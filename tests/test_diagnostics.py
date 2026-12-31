import http.client
import json
import threading
import unittest
from functools import partial
from unittest.mock import patch

from panel import Handler, Panel, ROOT, ThreadingHTTPServer


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        self.panel = Panel({"devices": [], "sensors": []}, ROOT, demo=True, switchable=True)
        self.addCleanup(self.panel.pool.shutdown)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, panel=self.panel))
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.origin = f"http://127.0.0.1:{self.server.server_port}"

    def request(self, path, data=None, headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        try:
            request_headers = {"Origin": self.origin, **(headers or {})}
            connection.request("GET" if data is None else "POST", path,
                               None if data is None else json.dumps(data), request_headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_api_logs_sanitized_errors_and_groups_repetitions(self):
        with patch.object(self.panel, "preview_device", side_effect=RuntimeError("upstream-secret-example")):
            for _ in range(2):
                status, _ = self.request("/api/devices/preview?key=query-secret-example",
                                         {"token": "body-secret-example"})
                self.assertEqual(status, 502)
        status, result = self.request("/api/diagnostics")
        self.assertEqual(status, 200)
        event, startup = result["events"]
        self.assertEqual((event["level"], event["status"], event["count"], event["mode"]),
                         ("error", 502, 2, "demo"))
        self.assertEqual(startup["level"], "info")
        self.assertNotIn("secret-example", json.dumps(result))

    def test_diagnostics_stay_local_and_only_accept_known_browser_events(self):
        path = "/api/diagnostics"
        self.assertEqual(self.request(path, headers={"Host": "example.com"})[0], 403)
        self.assertEqual(self.request(path, {"event": "microphone-denied"},
                                      {"Origin": "http://example.com"})[0], 403)
        self.assertEqual(self.request(path, {"event": "texto libre"})[0], 400)
        self.assertEqual(self.request(path, {"event": "microphone-denied", "message": "secreto local"})[0], 200)
        events = self.request(path)[1]["events"]
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["area"], "Voz")
        self.assertNotIn("secreto local", json.dumps(events))
