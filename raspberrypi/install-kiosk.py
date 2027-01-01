"""Install Upic in the desktop startup of the current Raspberry Pi OS user."""

import argparse
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
MIIO_PACKAGE = "python-miio==0.6.0.dev0"
PANEL_PACKAGES = (
    (MIIO_PACKAGE, "from miio.miot_device import MiotDevice"),
    ("requests", "from requests.auth import HTTPDigestAuth"),
    ("zeroconf", "from zeroconf import Zeroconf, ServiceBrowser"),
    ("tinytuya==1.22.1", "from tinytuya import OutletDevice; from tinytuya.scanner import devices"),
)


def desktop_exec(args):
    # Desktop Entry files parse string escapes before splitting Exec arguments.
    escapes = {"\\": r"\\\\", '"': r'\\"', "`": r"\\`", "$": r"\\$", "%": "%%"}
    return " ".join('"' + "".join(escapes.get(char, char) for char in str(arg)) + '"' for arg in args)


def prepare_panel_python():
    python = sys.executable
    if sys.prefix == sys.base_prefix:
        environment = ROOT / ".venv"
        python = str(environment / "bin" / "python")
        if not Path(python).is_file() or not (environment / "pyvenv.cfg").is_file():
            print("Creando el entorno Python de Upic…", flush=True)
            subprocess.run([sys.executable, "-m", "venv", "--system-site-packages", str(environment)], check=True)

    missing = []
    for package, import_code in PANEL_PACKAGES:
        verify = [python, "-c", import_code]
        if subprocess.run(verify, capture_output=True).returncode:
            missing.append((package, verify))
    if missing:
        print("Instalando dependencias de dispositivos para Upic…", flush=True)
        if subprocess.run([python, "-m", "pip", "--version"], capture_output=True).returncode:
            subprocess.run([python, "-m", "ensurepip"], check=True)
        subprocess.run([python, "-m", "pip", "install", *(package for package, _ in missing)], check=True)
        for _, verify in missing:
            subprocess.run(verify, check=True)
    return python


def main():
    parser = argparse.ArgumentParser(description="Inicia Upic y Chromium al entrar en el escritorio de la Pi.")
    parser.add_argument("--port", type=int, default=8080, help="Puerto fijo de Upic (predeterminado: 8080)")
    parser.add_argument("--config", type=Path, default=ROOT / "config.json")
    args = parser.parse_args()
    if not sys.platform.startswith("linux") or os.geteuid() == 0:
        parser.error("Ejecuta el instalador en la Pi con el usuario del escritorio.")
    if not 1 <= args.port <= 65535:
        parser.error("Elige un puerto fijo entre 1 y 65535.")
    if not (shutil.which("chromium") or shutil.which("chromium-browser")):
        parser.error("Instala Chromium en la Pi antes de activar el arranque automático.")

    try:
        python = prepare_panel_python()
    except (OSError, subprocess.CalledProcessError):
        parser.exit(1, "No se pudo preparar el Python de Upic. Comprueba que python3-venv esté instalado "
                    "y que la Pi tenga conexión a Internet para instalar las dependencias.\n")

    base = [python, str(ROOT / "panel.py"), "--port", str(args.port), "--config", str(args.config.resolve())]
    directory = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "autostart"
    directory.mkdir(parents=True, exist_ok=True)
    entry = directory / "upic-kiosk.desktop"
    entry.write_text("[Desktop Entry]\nType=Application\nName=Upic\nTerminal=false\n"
                     f"Exec={desktop_exec([*base, '--kiosk'])}\n", encoding="utf-8")
    print(f"Arranque automático registrado en {entry}")
    print("Para configurar el micrófono por primera vez, ejecuta desde el escritorio:")
    print(shlex.join([*base, "--kiosk-setup"]))


if __name__ == "__main__":
    main()
