#!/usr/bin/env python3
"""Python-only Android/Termux system monitor and dashboard server."""
from __future__ import annotations

import datetime as dt
import glob
import json
import mimetypes
import os
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "3000"))


def read_cpu():
    """Measure aggregate CPU busy time over a short sampling window."""
    try:
        def counters():
            fields = Path("/proc/stat").read_text().splitlines()[0].split()[1:]
            values = [int(value) for value in fields]
            idle = values[3] + (values[4] if len(values) > 4 else 0)
            return sum(values), idle

        before = counters()
        time.sleep(0.35)
        after = counters()
        total = after[0] - before[0]
        idle = after[1] - before[1]
        if total <= 0:
            return None
        return round(max(0.0, min(100.0, 100.0 * (total - idle) / total)), 1)
    except (OSError, ValueError, IndexError):
        return None


def read_battery():
    try:
        result = subprocess.run(
            ["termux-battery-status"], capture_output=True, text=True, timeout=4
        )
        if result.returncode == 0:
            data = json.loads(result.stdout)
            # Termux:API reports battery temperature in Celsius on supported versions.
            return data if isinstance(data, dict) else {}
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        pass
    return {}


def read_memory():
    try:
        values = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, value = line.split(":", 1)
            values[key] = int(value.strip().split()[0])
        total = values["MemTotal"]
        available = values.get("MemAvailable", values.get("MemFree", 0))
        used = total - available
        return {"totalKb": total, "usedKb": used, "availableKb": available,
                "percent": round(used * 100 / total, 1) if total else None}
    except (OSError, ValueError, KeyError, IndexError):
        return None


def read_storage():
    try:
        usage = shutil.disk_usage(Path.home())
        total, used, free = usage.total, usage.used, usage.free
        return {"totalKb": total // 1024, "usedKb": used // 1024,
                "availableKb": free // 1024,
                "percent": round(used * 100 / total) if total else None}
    except OSError:
        return None


def read_thermal():
    zones = []
    for filename in glob.glob("/sys/class/thermal/thermal_zone*/temp"):
        try:
            raw = float(Path(filename).read_text().strip())
            value = raw / 1000 if abs(raw) > 1000 else raw
            folder = Path(filename).parent
            try:
                name = (folder / "type").read_text().strip() or folder.name
            except OSError:
                name = folder.name
            # Ignore implausible kernel sensor values.
            if -20 <= value <= 150:
                zones.append({"zone": name, "celsius": round(value, 1)})
        except (OSError, ValueError):
            continue
    return zones


def status_payload():
    battery_data = read_battery()
    thermal = read_thermal()
    raw_battery_temp = battery_data.get("temperature")
    battery_temp = float(raw_battery_temp) if isinstance(raw_battery_temp, (int, float)) else None
    temperatures = [zone["celsius"] for zone in thermal]
    if battery_temp is not None:
        temperatures.append(battery_temp)
    return {
        "online": True,
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
        "battery": {
            "percentage": battery_data.get("percentage"),
            "status": battery_data.get("status"),
            "temperature": battery_temp,
        },
        "cpu": {"usagePercent": read_cpu()},
        "memory": {"percent": (read_memory() or {}).get("percent")},
        "storage": {"percent": (read_storage() or {}).get("percent")},
        "temperature": {
            "celsius": round(max(temperatures), 1) if temperatures else None,
            "source": "battery/thermal sensors" if temperatures else None,
        },
        "thermal": thermal,
    }
if __name__ == "__main__":
    print(f"Server Status dashboard: http://localhost:{PORT}")
    print(f"Listening on {HOST}:{PORT} — press Ctrl+C to stop.")
    print("Public read-only telemetry: authentication disabled; only selected metrics are exposed.")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
