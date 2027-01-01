from io import StringIO
from pathlib import Path
import unittest
from unittest.mock import patch

import system_resources


class SystemResourcesTests(unittest.TestCase):
    def test_linux_cpu_totals_exclude_guest_time_already_counted(self):
        with patch.object(Path, "open", return_value=StringIO("cpu  100 20 30 400 15 2 3 10 5 2\ncpu0 20 0 2 100\n")):
            self.assertEqual(system_resources.linux_cpu_totals(), (580, 415))

    def test_cpu_uses_recent_counter_deltas(self):
        monitor = system_resources.SystemResources()
        with patch.object(system_resources.sys, "platform", "linux"), patch.object(
            system_resources, "linux_cpu_totals", side_effect=[(100, 60), (200, 135), (500, 300), (600, 400)]
        ), patch.object(system_resources, "monotonic", side_effect=[10, 14, 90, 94]):
            self.assertIsNone(monitor.cpu_usage())
            self.assertEqual(monitor.cpu_usage(), 25)
            self.assertIsNone(monitor.cpu_usage())
            self.assertEqual(monitor.cpu_usage(), 0)

    def test_mount_information_describes_the_volume_that_hosts_upic(self):
        info = ("32 21 179:2 / / rw - ext4 /dev/mmcblk0p2 rw\n"
                "39 32 8:1 / /media/Upic\\040data rw - ext4 /dev/sda1 rw\n")
        with patch.object(system_resources, "optional_text", return_value=info):
            self.assertEqual(system_resources.linux_storage(Path("/media/Upic data/panel")), ("/dev/sda1", "ext4"))

    def test_demo_does_not_read_host_cpu(self):
        monitor = system_resources.SystemResources()
        with patch.object(monitor, "cpu_usage") as usage:
            demo = monitor.snapshot(Path.cwd(), demo=True)
        usage.assert_not_called()
        self.assertEqual(demo["cpu_usage"], 8)
        self.assertEqual(demo["cpu_temperature"], 46)
        self.assertEqual(demo["cpu_model"], "ARM Cortex-A72")
