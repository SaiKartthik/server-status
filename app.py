#!/usr/bin/env python
"""Python-only Android/Termux system monitor and dashboard server."""
from __future__ import annotations

import datetime as dt
import glob
import json
import mimetypes
import os
import shutil
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "3000"))
_previous_cpu = None


def read_cpu():
    global _previous_cpu
    try:
        fields = Path("/proc/stat").read_text().splitlines()[0].split()[1:]
        values = [int(x) for x in fields]
        total = sum(values)
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        usage = None
        if _previous_cpu:
            delta_total = total - _previous_cpu[0]
            delta_idle = idle - _previous_cpu[1]
            if delta_total > 0:
                usage = round(100 * (delta_total - delta_idle) / delta_total, 1)
        _previous_cpu = (total, idle)
        return usage
    except (OSError, ValueError, IndexError):
        return None


def read_battery():
    try:
        result = subprocess.run(
            ["termux-battery-status"], capture_output=True, text=True, timeout=3
        )
        if result.returncode == 0:
            return json.loads(result.stdout)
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
                      if line.lower().startswith(("model name", "hardware", "processor")) and ":" in line), None)
    except OSError:
        model = None
    try:
        kernel = os.uname().release
    except AttributeError:
        kernel = None
    return {"uptimeSeconds": uptime, "kernel": kernel, "cpuModel": model}, load


def status_payload():
    system, load = read_system()
    return {
        "online": True,
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
        "battery": read_battery(),
        "cpu": {"usagePercent": read_cpu(), "loadAverage": load},
        "memory": read_memory(),
        "storage": read_storage(),
        "system": system,
        "thermal": read_thermal(),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "TermuxStatus/1.0"

    def send_bytes(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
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
    print(f"Server Status dashboard: http://localhost:{PORT}")
    print(f"Listening on {HOST}:{PORT} — press Ctrl+C to stop.")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
