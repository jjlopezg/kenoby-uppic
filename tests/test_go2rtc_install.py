import hashlib
import io
from pathlib import Path
import tarfile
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
        archive = self.installer.directory / "fixture.tar.gz"
        with patch("integrations.go2rtc_install.build_opener") as opener:
            opener.return_value.open.side_effect = lambda *_args, **_kwargs: io.BytesIO(b"new")
            with self.assertRaisesRegex(ValueError, "versión verificada"):
                go2rtc_install.download_archive(go2rtc_install.SOURCE_URL, hashlib.sha256(b"wrong").hexdigest(), 64, archive)
            self.assertEqual(binary.read_bytes(), b"old")
            go2rtc_install.download_archive(go2rtc_install.SOURCE_URL, hashlib.sha256(b"new").hexdigest(), 64, archive)
            self.assertEqual(archive.read_bytes(), b"new")

    def test_build_archive_rejects_paths_outside_the_build_directory(self):
        archive = self.installer.directory / "fixture.tar.gz"
        with tarfile.open(archive, "w:gz") as bundle:
            info = tarfile.TarInfo("../outside")
            info.size = 3
            bundle.addfile(info, io.BytesIO(b"bad"))
        with self.assertRaisesRegex(ValueError, "contenido inesperado"):
            go2rtc_install.unpack(archive, self.installer.directory)

    def test_release_redirect_requires_https_and_an_approved_download_host(self):
        redirect = go2rtc_install.ReleaseRedirect()
        original = Request("https://go.dev/dl/fake.tar.gz")
        for target in ("https://example.org/asset", "http://dl.google.com/asset", "https://go.dev:123/asset"):
            with self.assertRaises(OSError):
                redirect.redirect_request(original, None, 302, "", {}, target)
        verified = "https://dl.google.com/go/fake.tar.gz"
        self.assertEqual(redirect.redirect_request(original, None, 302, "", {}, verified).full_url, verified)

    def test_install_preserves_existing_camera_configuration(self):
        config = self.installer.directory / "go2rtc.yaml"
        config.write_bytes(b"streams: {entrada: fixture}")
        self.installer.binary.write_bytes(b"already verified")
        digest = hashlib.sha256(b"already verified").hexdigest()
        (self.installer.directory / "go2rtc.build").write_text(f"{go2rtc_install.REVISION} {digest}")
        with (
            patch("integrations.go2rtc_install.raspberry_target", return_value=("arm64", "")),
            patch("integrations.go2rtc_install.shutil.which", return_value="/usr/bin/systemctl"),
            patch.object(self.installer, "port_in_use", return_value=False),
            patch.object(self.installer, "responds", return_value=True),
            patch.object(self.installer, "supports_ptz", return_value=True),
            patch.object(self.installer, "systemctl", return_value=True) as systemctl,
            patch("integrations.go2rtc_install.build_go2rtc") as build,
        ):
            self.installer.install()
        build.assert_not_called()
        systemctl.assert_any_call("start", go2rtc_install.SERVICE)
        systemctl.assert_any_call("enable", go2rtc_install.SERVICE)
        self.assertEqual(config.read_bytes(), b"streams: {entrada: fixture}")

    def test_updates_a_running_service_and_restores_the_binary_on_failure(self):
        config = self.installer.directory / "go2rtc.yaml"
        config.write_bytes(b"streams: {entrada: fixture}")
        self.installer.binary.write_bytes(b"old server")
        self.installer.configure()

        def build(_target, work):
            output = work / "candidate"
            output.write_bytes(b"patched server")
            return output

        with (
            patch("integrations.go2rtc_install.raspberry_target", return_value=("arm64", "")),
            patch("integrations.go2rtc_install.shutil.which", return_value="/usr/bin/systemctl"),
            patch.object(self.installer, "systemctl", return_value=True) as systemctl,
            patch.object(self.installer, "responds", return_value=True),
            patch.object(self.installer, "supports_ptz", return_value=False),
            patch("integrations.go2rtc_install.build_go2rtc", side_effect=build),
        ):
            self.assertTrue(self.installer.status(False)["needsUpdate"])
            with patch.object(self.installer, "start_patched", side_effect=ValueError("test startup")):
                with self.assertRaisesRegex(ValueError, "test startup"):
                    self.installer.install()
                self.assertEqual(self.installer.binary.read_bytes(), b"old server")
                systemctl.assert_any_call("restart", go2rtc_install.SERVICE)
            with patch.object(self.installer, "start_patched"):
                self.installer.install()
        self.assertEqual(config.read_bytes(), b"streams: {entrada: fixture}")
        self.assertEqual(self.installer.binary.read_bytes(), b"patched server")
        self.assertEqual((self.installer.directory / "go2rtc.previous").read_bytes(), b"old server")
        self.assertTrue(self.installer.verified_binary())
