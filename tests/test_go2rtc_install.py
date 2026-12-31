import hashlib
import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.request import Request

from integrations import go2rtc_install


class Go2RTCInstallTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.installer = go2rtc_install.Go2RTCInstall()
        self.installer.directory = Path(directory.name)
        self.installer.binary = Path(directory.name) / "go2rtc"
        self.installer.unit = Path(directory.name) / "unit" / go2rtc_install.SERVICE

    def test_hash_failure_keeps_previous_executable(self):
        binary = self.installer.binary
        binary.write_bytes(b"old")
        with patch("integrations.go2rtc_install.build_opener") as opener:
            opener.return_value.open.side_effect = lambda *_args, **_kwargs: io.BytesIO(b"new")
            with self.assertRaisesRegex(ValueError, "versión verificada"):
                self.installer.download(("asset", hashlib.sha256(b"wrong").hexdigest()))
            self.assertEqual(binary.read_bytes(), b"old")
            self.installer.download(("asset", hashlib.sha256(b"new").hexdigest()))
            self.assertEqual(binary.read_bytes(), b"new")

    def test_release_redirect_requires_https_and_a_github_release_host(self):
        redirect = go2rtc_install.ReleaseRedirect()
        original = Request("https://github.com/AlexxIT/go2rtc/releases/download/v1.11.0/asset")
        for target in ("https://example.org/asset", "http://github.com/asset", "https://github.com:123/asset"):
            with self.assertRaises(OSError):
                redirect.redirect_request(original, None, 302, "", {}, target)
        verified = "https://release-assets.githubusercontent.com/asset"
        self.assertEqual(redirect.redirect_request(original, None, 302, "", {}, verified).full_url, verified)

    def test_install_preserves_existing_camera_configuration(self):
        config = self.installer.directory / "go2rtc.yaml"
        config.write_bytes(b"streams: {entrada: fixture}")
        self.installer.binary.write_bytes(b"already verified")
        asset = ("asset", hashlib.sha256(b"already verified").hexdigest())
        with (
            patch("integrations.go2rtc_install.raspberry_asset", return_value=asset),
            patch("integrations.go2rtc_install.shutil.which", return_value="/usr/bin/systemctl"),
            patch.object(self.installer, "port_in_use", return_value=False),
            patch.object(self.installer, "responds", return_value=True),
            patch.object(self.installer, "systemctl", return_value=True) as systemctl,
            patch.object(self.installer, "download") as download,
        ):
            self.installer.install()
        download.assert_not_called()
        systemctl.assert_any_call("start", go2rtc_install.SERVICE)
        systemctl.assert_any_call("enable", go2rtc_install.SERVICE)
        self.assertEqual(config.read_bytes(), b"streams: {entrada: fixture}")
