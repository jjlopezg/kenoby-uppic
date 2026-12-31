"""Bluetooth adapter and paired peripherals managed by BlueZ."""

import os
import re
import shutil
import subprocess
import sys


def command(*args):
    executable = shutil.which("bluetoothctl") if sys.platform.startswith("linux") else None
    if not executable:
        return ""
    try:
        return subprocess.run([executable, "--timeout", "3", *args], capture_output=True,
                              env={**os.environ, "LC_ALL": "C"}, encoding="utf-8", errors="replace",
                              timeout=4, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def devices(output):
    rows = (re.fullmatch(r"Device ([\dA-F]{2}(?::[\dA-F]{2}){5})(?: (.*))?", line.strip(), re.I)
            for line in output.splitlines())
    return {row[1].upper(): row[2] or row[1] for row in rows if row}


def status(demo, details=False):
    if demo:
        result = {"available": True, "powered": True}
        if details:
            result.update(demo=True, manager=True,
                          devices=[{"name": "Altavoz Bluetooth (demo)", "connected": True},
                                   {"name": "Teclado Bluetooth (demo)", "connected": False}])
        return result
    output = command("show")
    available = bool(re.search(r"^Controller [\dA-F:]+", output, re.I | re.M))
    result = {"available": available, "powered": bool(re.search(r"^\s*Powered:\s*yes\s*$", output, re.M))}
    if details:
        paired = devices(command("devices", "Paired")) if available else {}
        connected = devices(command("devices", "Connected")) if paired else {}
        result.update(manager=available and bool(shutil.which("blueman-manager")),
                      devices=[{"name": name, "connected": address in connected}
                               for address, name in sorted(paired.items(), key=lambda item: item[1].casefold())])
    return result
