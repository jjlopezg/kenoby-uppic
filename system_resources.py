"""Read resource usage and hardware information from the machine running Upic."""

import math
import os
from pathlib import Path
import platform
import re
import shutil
import socket
import sys
from threading import Lock
from time import monotonic


def optional_text(path):
    try:
        return Path(path).read_text(encoding="utf-8").strip("\x00\n ")
    except (OSError, UnicodeError):
        return ""


def linux_cpu_totals():
    try:
        with Path("/proc/stat").open(encoding="ascii") as file:
            name, *counters = file.readline().split()
        times = [int(value) for value in counters[:8]]
        if name == "cpu" and len(times) >= 5 and min(times) >= 0:
            # Guest times are already counted in user and nice.
            return sum(times), times[3] + times[4]
    except (OSError, ValueError):
        pass
    return None


def windows_cpu_totals():
    from ctypes import byref, windll
    from ctypes.wintypes import FILETIME

    idle, kernel, user = FILETIME(), FILETIME(), FILETIME()
    if not windll.kernel32.GetSystemTimes(byref(idle), byref(kernel), byref(user)):
        return None

    def ticks(value):
        return (value.dwHighDateTime << 32) | value.dwLowDateTime

    return ticks(kernel) + ticks(user), ticks(idle)


def windows_info():
    from ctypes import Structure, byref, c_ulonglong, sizeof, windll
    from ctypes.wintypes import DWORD
    import winreg

    class MemoryStatus(Structure):
        _fields_ = [("length", DWORD), ("load", DWORD), ("total", c_ulonglong), ("available", c_ulonglong)] + [
            (name, c_ulonglong) for name in ("page_total", "page_available", "virtual_total", "virtual_available", "extended")
        ]

    memory = MemoryStatus(length=sizeof(MemoryStatus))
    has_memory = windll.kernel32.GlobalMemoryStatusEx(byref(memory))
    uptime = windll.kernel32.GetTickCount64
    uptime.restype = c_ulonglong

    def registry(path, name):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path) as key:
                value, _ = winreg.QueryValueEx(key, name)
            return value.strip() if isinstance(value, str) else None
        except OSError:
            return None

    return {
        "model": registry(r"SYSTEM\CurrentControlSet\Control\SystemInformation", "SystemProductName"),
        "cpu_model": registry(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString"),
        "cpu_temperature": None,
        "uptime_seconds": uptime() // 1000,
        "memory_total": memory.total if has_memory else None,
        "memory_available": memory.available if has_memory else None,
    }


def linux_storage(directory):
    best = None
    for line in optional_text("/proc/self/mountinfo").splitlines():
        left, _, right = line.partition(" - ")
        parts, filesystem = left.split(), right.split()
        if len(parts) < 5 or len(filesystem) < 2:
            continue
        mount = Path(re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), parts[4]))
        if directory.is_relative_to(mount) and (best is None or len(mount.parts) > best[0]):
            best = len(mount.parts), filesystem[1], filesystem[0]
    return best[1:] if best else (None, None)


def linux_info(directory):
    memory = {}
    for line in optional_text("/proc/meminfo").splitlines():
        key, _, value = line.partition(":")
        amount = value.split()
        if key in ("MemTotal", "MemAvailable") and amount and amount[0].isdigit():
            memory[key] = int(amount[0]) * 1024
    temperature = optional_text("/sys/class/thermal/thermal_zone0/temp")
    uptime = optional_text("/proc/uptime").partition(" ")[0]
    try:
        seconds = float(uptime)
        uptime_seconds = int(seconds) if math.isfinite(seconds) and seconds >= 0 else None
    except ValueError:
        uptime_seconds = None

    fields = {key.strip(): value.strip() for line in optional_text("/proc/cpuinfo").splitlines()
              for key, separator, value in [line.partition(":")] if separator}
    board = optional_text("/proc/device-tree/model")
    disk_device, filesystem = linux_storage(directory)
    network = [f"{item.name} · {'Wi-Fi' if (item / 'wireless').is_dir() else 'Ethernet'}"
               for item in sorted(Path("/sys/class/net").glob("*")) if (item / "device").exists()]
    bluetooth = [item.name for item in sorted(Path("/sys/class/bluetooth").glob("hci[0-9]*")) if item.name[3:].isdigit()]
    usb = [optional_text(item) for item in sorted(Path("/sys/bus/usb/devices").glob("*/product"))
           if not item.parent.name.startswith("usb")]
    return {
        "model": board or None,
        "board_revision": fields.get("Revision") if board.startswith("Raspberry Pi") else None,
        "cpu_model": fields.get("model name") or fields.get("Hardware"),
        "cpu_temperature": int(temperature) / 1000 if temperature.lstrip("-").isdigit() else None,
        "uptime_seconds": uptime_seconds,
        "memory_total": memory.get("MemTotal"), "memory_available": memory.get("MemAvailable"),
        "disk_device": disk_device, "disk_filesystem": filesystem,
        "network_adapters": network, "bluetooth_adapters": bluetooth,
        "usb_devices": [name for name in usb if name],
    }


class SystemResources:
    def __init__(self):
        self.lock = Lock()
        self.previous_cpu = None

    def cpu_usage(self):
        with self.lock:
            now = monotonic()
            current = (linux_cpu_totals() if sys.platform.startswith("linux") else
                       windows_cpu_totals() if sys.platform == "win32" else None)
            previous, self.previous_cpu = self.previous_cpu, (now, current) if current is not None else None
        if previous is None or current is None or now - previous[0] > 15:
            return None
        total, idle = (right - left for left, right in zip(previous[1], current))
        return round(100 * (total - idle) / total, 1) if total > 0 and 0 <= idle <= total else None

    def snapshot(self, directory, demo=False):
        if demo:
            return {
                "demo": True, "model": "Raspberry Pi 4", "hostname": "kenoby-demo", "os": "Raspberry Pi OS",
                "architecture": "aarch64", "board_revision": "1.5", "cpu_model": "ARM Cortex-A72",
                "cpu_cores": 4, "cpu_usage": 8, "cpu_temperature": 46, "uptime_seconds": 7320,
                "memory_total": 4 * 1024 ** 3, "memory_available": 4 * 1024 ** 3 - 920 * 1024 ** 2,
                "disk_total": 32000000000, "disk_free": 26800000000,
                "disk_device": "/dev/mmcblk0p2", "disk_filesystem": "ext4",
                "network_adapters": ["eth0 · Ethernet", "wlan0 · Wi-Fi"],
                "bluetooth_adapters": ["hci0"], "usb_devices": ["Micrófono USB"],
            }
        directory = Path(directory).resolve()
        try:
            os_name = platform.freedesktop_os_release().get("PRETTY_NAME")
        except OSError:
            os_name = None
        try:
            disk = shutil.disk_usage(directory)
        except OSError:
            disk = None
        info = (linux_info(directory) if sys.platform.startswith("linux") else
                windows_info() if sys.platform == "win32" else {})
        return {
            **info, "demo": False, "hostname": socket.gethostname(), "os": os_name or platform.platform(),
            "architecture": platform.machine(), "cpu_model": info.get("cpu_model") or platform.processor() or None,
            "cpu_cores": os.cpu_count(), "cpu_usage": self.cpu_usage(),
            "disk_total": disk.total if disk else None, "disk_free": disk.free if disk else None,
            "disk_device": info.get("disk_device") or directory.drive or None,
        }
