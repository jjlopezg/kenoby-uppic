"""System battery status and a failsafe for the kiosk backlight."""

import os
from pathlib import Path
import sys
from threading import Lock, Timer

from system_resources import optional_text


def linux_battery(directory=Path("/sys/class/power_supply")):
    for supply in sorted(directory.glob("*")):
        if optional_text(supply / "type") not in {"Battery", "UPS"}:
            continue
        if optional_text(supply / "present") == "0" or optional_text(supply / "scope") == "Device":
            continue
        capacity = optional_text(supply / "capacity")
        if capacity.isdigit() and 0 <= int(capacity) <= 100:
            return {"percent": int(capacity), "charging": optional_text(supply / "status") == "Charging",
                    "demo": False}
    return None


def windows_battery():
    from ctypes import Structure, byref, windll
    from ctypes.wintypes import BYTE, DWORD

    class PowerStatus(Structure):
        _fields_ = [("ac", BYTE), ("flags", BYTE), ("percent", BYTE), ("saver", BYTE),
                    ("remaining", DWORD), ("full", DWORD)]

    status = PowerStatus()
    if not windll.kernel32.GetSystemPowerStatus(byref(status)) or status.flags & 128 or status.percent > 100:
        return None
    return {"percent": status.percent, "charging": bool(status.flags & 8), "demo": False}


class DisplayPower:
    def __init__(self, kiosk=False):
        self.path = None
        if kiosk and sys.platform.startswith("linux"):
            controls = list(Path("/sys/class/backlight").glob("*/bl_power"))
            if len(controls) == 1 and os.access(controls[0], os.W_OK):
                self.path = controls[0]
        self.lock = Lock()
        self.timer = None
        self.lease = 0
        self.asleep = False

    def status(self, demo):
        if demo:
            battery = {"percent": 76, "charging": True, "demo": True}
        elif sys.platform == "win32":
            battery = windows_battery()
        elif sys.platform.startswith("linux"):
            battery = linux_battery()
        else:
            battery = None
        return {"battery": battery, "backlight": bool(self.path) and not demo}

    def set(self, sleep):
        if not self.path:
            return False
        with self.lock:
            if not sleep:
                return self.restore()
            if not self.asleep:
                if optional_text(self.path) != "0":
                    return False
                try:
                    self.path.write_text("4\n", encoding="ascii")
                except OSError:
                    return False
                self.asleep = True
            self.arm_timer(35)
            return True

    def arm_timer(self, seconds):
        if self.timer:
            self.timer.cancel()
        self.lease += 1
        self.timer = Timer(seconds, self.expire, args=(self.lease,))
        self.timer.daemon = True
        self.timer.start()

    def expire(self, lease):
        with self.lock:
            if lease == self.lease:
                self.restore()

    def restore(self):
        if self.asleep:
            try:
                self.path.write_text("0\n", encoding="ascii")
            except OSError:
                self.arm_timer(5)
                return False
            self.asleep = False
        if self.timer:
            self.timer.cancel()
            self.timer = None
        return True
