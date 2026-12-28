#!/usr/bin/env python3
"""Python-only Android/Termux system monitor and dashboard server."""
from __future__ import annotations

import base64
import datetime as dt
import glob
import hmac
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
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "3000"))
STATUS_USER = os.environ.get("STATUS_USER", "")
STATUS_PASSWORD = os.environ.get("STATUS_PASSWORD", "")
_cpu_lock = threading.Lock()
_previous_cpu = None


def _cpu_counters():
    """Return aggregate CPU counters from /proc/stat."""
    fields = Path("/proc/stat").read_text().splitlines()[0].split()[1:]
    values = [int(value) for value in fields]
    idle = values[3] + (values[4] if len(values) > 4 else 0)
    return sum(values), idle


def read_cpu():
    """Calculate CPU busy percentage from two samples, including first request."""
    global _previous_cpu
    with _cpu_lock:
        try:
            current = _cpu_counters()
            if _previous_cpu is None:
                _previous_cpu = current
                time.sleep(0.35)
                current = _cpu_counters()
            previous = _previous_cpu
            _previous_cpu = current
            delta_total = current[0] - previous[0]
            delta_idle = current[1] - previous[1]
            if delta_total <= 0:
                return None
            busy = 100.0 * (delta_total - delta_idle) / delta_total
            return round(max(0.0, min(100.0, busy)), 1)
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


def read_system():
    try:
        uptime = int(float(Path("/proc/uptime").read_text().split()[0]))
    except (OSError, ValueError, IndexError):
        uptime = None
    try:
        load = [round(float(x), 2) for x in Path("/proc/loadavg").read_text().split()[:3]]
    except (OSError, ValueError):
        load = []
    try:
        cpuinfo = Path("/proc/cpuinfo").read_text().splitlines()
        model = next((line.split(":", 1)[1].strip() for line in cpuinfo
                      if line.lower().startswith(("model name", "hardware")) and ":" in line), None)
    except OSError:
        model = None
    try:
        kernel = os.uname().release
    except AttributeError:
        kernel = None
    return {"uptimeSeconds": uptime, "kernel": kernel, "cpuModel": model}, load


def status_payload():
    system, load = read_system()
    battery = read_battery()
    thermal = read_thermal()
    battery_temp = battery.get("temperature") if isinstance(battery, dict) else None
    temperatures = [zone["celsius"] for zone in thermal]
    if isinstance(battery_temp, (int, float)):
        temperatures.append(float(battery_temp))
    device_temp = round(max(temperatures), 1) if temperatures else None
    return {
        "online": True,
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
        "battery": battery,
        "cpu": {"usagePercent": read_cpu(), "loadAverage": load},
        "memory": read_memory(),
        "storage": read_storage(),
        "system": system,
        "temperature": {"celsius": device_temp, "source": "battery/thermal sensors" if temperatures else None},
        "thermal": thermal,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "TermuxStatus/1.1"

    def authorized(self):
        if not STATUS_USER or not STATUS_PASSWORD:
            return HOST in ("127.0.0.1", "localhost", "::1")
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            decoded = base64.b64decode(header[6:], validate=True).decode("utf-8")
            username, password = decoded.split(":", 1)
        except (ValueError, UnicodeDecodeError):
            return False
        return hmac.compare_digest(username, STATUS_USER) and hmac.compare_digest(password, STATUS_PASSWORD)

    def send_bytes(self, status, body, content_type, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.authorized():
            self.send_bytes(401, b"Authentication required", "text/plain; charset=utf-8",
                            {"WWW-Authenticate": 'Basic realm="Server Status"'})
            return

        path = unquote(urlsplit(self.path).path)
        if path == "/api/status":
            try:
                body = json.dumps(status_payload()).encode()
                self.send_bytes(200, body, "application/json; charset=utf-8")
            except Exception as exc:
                body = json.dumps({"online": False, "error": str(exc)}).encode()
                self.send_bytes(500, body, "application/json; charset=utf-8")
            return
        if path == "/health":
            self.send_bytes(200, b'{"ok":true}', "application/json")
            return

        relative = "index.html" if path == "/" else path.lstrip("/")
        target = (PUBLIC / relative).resolve()
        if target != PUBLIC.resolve() and PUBLIC.resolve() not in target.parents:
            self.send_bytes(403, b"Forbidden", "text/plain; charset=utf-8")
            return
        if not target.is_file():
            self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            return
        content_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if content_type.startswith(("text/", "application/javascript")):
            content_type += "; charset=utf-8"
        self.send_bytes(200, target.read_bytes(), content_type)

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    if HOST not in ("127.0.0.1", "localhost", "::1") and (not STATUS_USER or not STATUS_PASSWORD):
        raise SystemExit(
            "Refusing public bind without authentication. Set STATUS_USER and STATUS_PASSWORD, "
            "or use HOST=127.0.0.1 for local-only access."
        )
    print(f"Server Status dashboard: http://localhost:{PORT}")
    print(f"Listening on {HOST}:{PORT} — press Ctrl+C to stop.")
    if STATUS_USER and STATUS_PASSWORD:
        print("HTTP Basic Authentication is enabled.")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
