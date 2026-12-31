"""Local executables selected by the user for Upic shortcuts."""

import json
import os
from pathlib import Path
import subprocess
import sys


DEMO_PROGRAM = {"id": "demo", "path": "Programa de ejemplo (Demo)"}


def executable(path):
    source = Path(path)
    if not source.is_absolute() or source.drive.startswith("\\\\"):
        raise ValueError("Selecciona un ejecutable con una ruta local absoluta.")
    try:
        target = source.resolve(strict=True)
    except (OSError, RuntimeError):
        raise ValueError("El programa ya no está en la ruta seleccionada.") from None
    valid = (target.suffix.lower() == ".exe" if os.name == "nt" else os.access(target, os.X_OK))
    if not target.is_file() or target.drive.startswith("\\\\") or not valid:
        raise ValueError("Selecciona un archivo ejecutable de este equipo.")
    return target


def choose():
    try:
        result = subprocess.run(
            [sys.executable, "-B", __file__], capture_output=True, encoding="utf-8",
            timeout=180, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True,
        )
    except subprocess.TimeoutExpired:
        raise ValueError("El selector de programas se cerró por inactividad.") from None
    except subprocess.CalledProcessError:
        raise ValueError("No se pudo abrir el selector. Usa una sesión de escritorio con Tk instalado.") from None
    path = json.loads(result.stdout)
    return executable(path) if path else None


def choose_in_desktop():
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        filetypes = [("Programas", "*.exe")] if os.name == "nt" else [("Archivos", "*")]
        path = filedialog.askopenfilename(parent=root, title="Elegir programa para Upic", filetypes=filetypes)
        print(json.dumps(path))
    finally:
        root.destroy()


if __name__ == "__main__":
    choose_in_desktop()
