#!/usr/bin/env python3
"""Python-only Android/Termux system monitor and dashboard server."""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import mimetypes
import os
import shutil
import sqlite3
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

# Resolve paths relative to this file so the app works from any working directory.
ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"

# Defaults can be overridden with command-line flags or environment variables.
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "3000"))

# Keep a rolling 48-hour history, sampled once per minute.
HISTORY_DB = ROOT / "data" / "usage_history.sqlite3"
HISTORY_HOURS = 48
HISTORY_INTERVAL_SECONDS = 60


# Keep the previous CPU snapshot between API requests. This avoids sleeping
# inside the request handler, so the dashboard can poll once per second.
_previous_cpu_snapshot = None

# Keep per-interface byte counters between API requests to calculate live speed.
_previous_network_snapshot = None


def read_network():
    """Calculate live throughput using sysfs counters, with /proc fallback."""
    global _previous_network_snapshot
    now = time.monotonic()
    current = {}
    source = None
    ignored_prefixes = ("tun", "dummy", "ifb", "br-", "veth", "lo")

    # Preferred source: Android/Linux per-interface sysfs byte counters.
    try:
        for interface in Path("/sys/class/net").iterdir():
            if interface.name.startswith(ignored_prefixes):
                continue
            stats = interface / "statistics"
            try:
                rx = int((stats / "rx_bytes").read_text().strip())
                tx = int((stats / "tx_bytes").read_text().strip())
                current[interface.name] = (rx, tx)
            except (OSError, ValueError):
                continue
        if current:
            source = "sysfs"
    except OSError:
        pass

    # Some Android builds restrict sysfs statistics. /proc/net/dev is a
    # second standard Linux source and often remains readable in Termux.
    if not current:
        try:
            for line in Path("/proc/net/dev").read_text().splitlines()[2:]:
                if ":" not in line:
                    continue
                name, counters = line.split(":", 1)
                name = name.strip()
                if name.startswith(ignored_prefixes):
                    continue
                values = counters.split()
                if len(values) < 9:
                    continue
                current[name] = (int(values[0]), int(values[8]))
            if current:
                source = "proc"
        except (OSError, ValueError, IndexError):
            pass

    previous = _previous_network_snapshot
    _previous_network_snapshot = (now, current)

    if not current:
        return {
            "downloadMbps": None, "uploadMbps": None, "interface": None,
            "source": None, "available": False,
            "message": "Android did not expose readable network counters",
        }

    if previous is None:
        return {
            "downloadMbps": None, "uploadMbps": None, "interface": None,
            "source": source, "available": True,
            "message": "Taking first network sample",
        }

    previous_time, previous_values = previous
    elapsed = now - previous_time
    if elapsed <= 0:
        return {
            "downloadMbps": None, "uploadMbps": None, "interface": None,
            "source": source, "available": True,
            "message": "Waiting for next network sample",
        }

    # Pick the interface with the largest combined traffic delta to avoid
    # double-counting mirrored Android virtual interfaces.
    candidates = []
    for name, (rx, tx) in current.items():
        old_rx, old_tx = previous_values.get(name, (rx, tx))
        rx_delta = max(0, rx - old_rx)
        tx_delta = max(0, tx - old_tx)
        candidates.append((rx_delta + tx_delta, name, rx_delta, tx_delta))

    _, name, rx_delta, tx_delta = max(candidates)
    return {
        "downloadMbps": round(rx_delta * 8 / elapsed / 1_000_000, 3),
        "uploadMbps": round(tx_delta * 8 / elapsed / 1_000_000, 3),
        "interface": name,
        "source": source,
        "available": True,
        "message": "Live network counters",
    }



def read_cpu():
    """Estimate CPU utilization from per-core cpuidle counters.

    Each call takes a quick snapshot and compares it with the previous call.
    The first reading is unavailable because there is no earlier snapshot.
    """
    global _previous_cpu_snapshot
    cpu_root = Path("/sys/devices/system/cpu")
    online_file = cpu_root / "online"

    def online_cpu_ids():
        spec = online_file.read_text().strip()
        ids = set()
        for part in spec.split(","):
            if "-" in part:
                first, last = part.split("-", 1)
                ids.update(range(int(first), int(last) + 1))
            elif part:
                ids.add(int(part))
        return sorted(ids)

    def idle_snapshot(cpu_ids):
        snapshot = {}
        for cpu_id in cpu_ids:
            state_files = sorted(
                (cpu_root / f"cpu{cpu_id}" / "cpuidle").glob("state*/time")
            )
            if not state_files:
                return None
            total_us = 0
            for filename in state_files:
                try:
                    total_us += int(filename.read_text().strip())
                except (OSError, ValueError):
                    return None
            snapshot[cpu_id] = total_us
        return snapshot

    try:
        cpu_ids = online_cpu_ids()
        current = idle_snapshot(cpu_ids)
        if not cpu_ids or current is None:
            _previous_cpu_snapshot = None
            return None

        now = time.monotonic()
        previous = _previous_cpu_snapshot
        _previous_cpu_snapshot = (now, cpu_ids, current)

        # The first sample, or a changed CPU set, cannot produce a valid delta.
        if previous is None:
            return None
        previous_time, previous_ids, previous_values = previous
        elapsed = now - previous_time
        if previous_ids != cpu_ids or elapsed <= 0:
            return None

        idle_delta_us = sum(
            max(0, current[cpu_id] - previous_values[cpu_id])
            for cpu_id in cpu_ids
        )
        total_capacity_us = elapsed * 1_000_000 * len(cpu_ids)
        idle_percent = max(
            0.0, min(100.0, idle_delta_us * 100.0 / total_capacity_us)
        )
        return round(100.0 - idle_percent, 1)
    except (OSError, ValueError):
        _previous_cpu_snapshot = None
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


# Calculate memory usage from Linux memory information.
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


# Report storage usage for the filesystem containing the user's home folder.
def read_storage():
    try:
        usage = shutil.disk_usage(Path.home())
        total, used, free = usage.total, usage.used, usage.free
        return {"totalKb": total // 1024, "usedKb": used // 1024,
                "availableKb": free // 1024,
                "percent": round(used * 100 / total) if total else None}
    except OSError:
        return None


# Android exposes thermal sensor readings through sysfs thermal zones.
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


# Combine the individual readings into the JSON structure used by the dashboard.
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
        "network": read_network(),
        "memory": {"percent": (read_memory() or {}).get("percent")},
        "storage": {"percent": (read_storage() or {}).get("percent")},
        "temperature": {
            "celsius": round(max(temperatures), 1) if temperatures else None,
            "source": "battery/thermal sensors" if temperatures else None,
        },
        "thermal": thermal,
    }

# SQLite stores history locally so samples survive server restarts.
def init_history():
    HISTORY_DB.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(HISTORY_DB) as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS usage_samples (
                sampled_at REAL PRIMARY KEY,
                cpu_percent REAL,
                memory_percent REAL
            )
        """)
        connection.execute(
            "DELETE FROM usage_samples WHERE sampled_at < ?",
            (time.time() - HISTORY_HOURS * 3600,)
        )


def save_usage_sample():
    """Capture one CPU/memory sample and retain only the latest 48 hours."""
    cpu_percent = read_cpu()
    memory = read_memory() or {}
    memory_percent = memory.get("percent")
    sampled_at = time.time()
    with sqlite3.connect(HISTORY_DB) as connection:
        connection.execute(
            "INSERT OR REPLACE INTO usage_samples "
            "(sampled_at, cpu_percent, memory_percent) VALUES (?, ?, ?)",
            (sampled_at, cpu_percent, memory_percent)
        )
        connection.execute(
            "DELETE FROM usage_samples WHERE sampled_at < ?",
            (sampled_at - HISTORY_HOURS * 3600,)
        )


def history_sampler():
    """Run independently of browser traffic so history continues collecting."""
    while True:
        try:
            save_usage_sample()
        except Exception as error:
            print(f"History sampling error: {error}")
        time.sleep(HISTORY_INTERVAL_SECONDS)


def read_usage_history():
    cutoff = time.time() - HISTORY_HOURS * 3600
    with sqlite3.connect(HISTORY_DB) as connection:
        rows = connection.execute(
            "SELECT sampled_at, cpu_percent, memory_percent "
            "FROM usage_samples WHERE sampled_at >= ? ORDER BY sampled_at",
            (cutoff,)
        ).fetchall()
    return [
        {
            "timestamp": row[0],
            "cpu": row[1],
            "memory": row[2],
        }
        for row in rows
    ]


# Handle browser requests for the dashboard, API data, and health check.
class Handler(BaseHTTPRequestHandler):
    server_version = "TermuxStatus/1.2"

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
        # Decode the requested URL path before matching routes or static files.
        path = unquote(urlsplit(self.path).path)
        if path == "/api/status":
            try:
                body = json.dumps(status_payload()).encode()
                self.send_bytes(200, body, "application/json; charset=utf-8")
            except Exception:
                body = json.dumps({"online": False, "error": "Telemetry unavailable"}).encode()
                self.send_bytes(500, body, "application/json; charset=utf-8")
            return
        if path == "/api/history":
            try:
                body = json.dumps({
                    "hours": HISTORY_HOURS,
                    "intervalSeconds": HISTORY_INTERVAL_SECONDS,
                    "samples": read_usage_history(),
                }).encode()
                self.send_bytes(200, body, "application/json; charset=utf-8")
            except Exception:
                body = json.dumps({"error": "Usage history unavailable"}).encode()
                self.send_bytes(500, body, "application/json; charset=utf-8")
            return
        if path == "/health":
            self.send_bytes(200, b'{"ok":true}', "application/json")
            return

        # Serve files only from public/; the resolved-path check blocks traversal.
        relative = "index.html" if path == "/" else path.lstrip("/")
        target = (PUBLIC / relative).resolve()
        public_root = PUBLIC.resolve()
        if target != public_root and public_root not in target.parents:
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


# Read optional startup flags, e.g. --host 0.0.0.0 --port 3000.
def parse_args():
    parser = argparse.ArgumentParser(
        description="Run the Python-only Server Status dashboard."
    )
    parser.add_argument(
        "--host", default=HOST,
        help=f"Interface/address to bind to (default: {HOST})"
    )
    parser.add_argument(
        "--port", type=int, default=PORT,
        help=f"Port to listen on (default: {PORT})"
    )
    return parser.parse_args()


# Start the web server only when this file is run directly.
if __name__ == "__main__":
    args = parse_args()
    print(f"Server Status dashboard: http://localhost:{args.port}")
    print(f"Listening on {args.host}:{args.port} — press Ctrl+C to stop.")
    print("Public read-only telemetry: authentication disabled; only selected metrics are exposed.")
    init_history()
    threading.Thread(target=history_sampler, daemon=True, name="usage-history").start()
    print("CPU and memory history: rolling 48 hours, sampled every 60 seconds.")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
