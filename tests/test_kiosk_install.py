import importlib.util
import io
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "raspberrypi" / "install-kiosk.py"
SPEC = importlib.util.spec_from_file_location("upic_kiosk_installer", SCRIPT)
installer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(installer)


class KioskInstallTests(unittest.TestCase):
    def test_installs_miio_and_uses_that_python_for_autostart(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            system_python = "/usr/bin/python3"
            environment = root / ".venv"
            panel_python = str(environment / "bin" / "python")
            verify = [[panel_python, "-c", code] for _, code in installer.PANEL_PACKAGES]
            install = [panel_python, "-m", "pip", "install", *(package for package, _ in installer.PANEL_PACKAGES)]
            calls = []

            def run(args, **options):
                calls.append(args)
                return subprocess.CompletedProcess(args, int(args in verify and install not in calls))

            system = SimpleNamespace(platform="linux", executable=system_python, prefix="/usr", base_prefix="/usr")
            output = io.StringIO()
            with patch.object(installer, "ROOT", root), patch.object(installer, "sys", system), \
                    patch.object(installer.subprocess, "run", side_effect=run), \
                    patch.object(installer.shutil, "which", return_value="/usr/bin/chromium"), \
                    patch.object(installer.os, "geteuid", return_value=1000, create=True), \
                    patch.dict(installer.os.environ, {"XDG_CONFIG_HOME": work}), \
                    patch("sys.argv", [str(SCRIPT), "--port", "8087"]), redirect_stdout(output):
                installer.main()

            self.assertEqual(calls, [
                [system_python, "-m", "venv", "--system-site-packages", str(environment)],
                *verify, [panel_python, "-m", "pip", "--version"], install, *verify,
            ])
            entry = (root / "autostart" / "upic-kiosk.desktop").read_text(encoding="utf-8")
            base = [panel_python, str(root / "panel.py"), "--port", "8087", "--config", str(root / "config.json")]
            self.assertIn("Exec=" + installer.desktop_exec([*base, "--kiosk"]), entry)
            self.assertIn(installer.shlex.join([*base, "--kiosk-setup"]), output.getvalue())

    def test_reuses_an_active_environment_with_miio(self):
        python = "/opt/upic/bin/python"
        system = SimpleNamespace(executable=python, prefix="/opt/upic", base_prefix="/usr")
        with patch.object(installer, "sys", system), patch.object(installer.subprocess, "run") as run:
            run.return_value.returncode = 0
            self.assertEqual(installer.prepare_panel_python(), python)
        self.assertEqual([result.args for result in run.call_args_list], [
            ([python, "-c", code],) for _, code in installer.PANEL_PACKAGES
        ])

    def test_failure_leaves_existing_autostart_in_place(self):
        with tempfile.TemporaryDirectory() as work:
            entry = Path(work) / "autostart" / "upic-kiosk.desktop"
            entry.parent.mkdir()
            entry.write_text("Exec=python3 panel.py --kiosk\n", encoding="utf-8")
            system = SimpleNamespace(platform="linux")
            with patch.object(installer, "sys", system), \
                    patch.object(installer, "prepare_panel_python", side_effect=subprocess.CalledProcessError(1, "pip")), \
                    patch.object(installer.shutil, "which", return_value="/usr/bin/chromium"), \
                    patch.object(installer.os, "geteuid", return_value=1000, create=True), \
                    patch.dict(installer.os.environ, {"XDG_CONFIG_HOME": work}), \
                    patch("sys.argv", [str(SCRIPT)]), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                installer.main()
            self.assertEqual(error.exception.code, 1)
            self.assertEqual(entry.read_text(encoding="utf-8"), "Exec=python3 panel.py --kiosk\n")
