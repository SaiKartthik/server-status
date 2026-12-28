#!/data/data/com.termux/files/usr/bin/bash
# Termux device telemetry endpoint. Loopback-only unless BIND is overridden.
set -u

HOST="${BIND:-127.0.0.1}"
PORT="${PORT:-8787}"
INTERVAL="${INTERVAL:-2}"
PREV_CPU="${TMPDIR:-$PREFIX/tmp}/server-status-cpu.prev"

command -v python >/dev/null 2>&1 || {
  echo "Python is required. Install it with: pkg install python" >&2
  exit 1
}

cpu_sample() {
  awk '/^cpu / { total=0; for (i=2; i<=NF; i++) total += $i; print total, $5; exit }' /proc/stat 2>/dev/null
}

cpu_usage() {
  local current total idle old_total old_idle dt di
  current="$(cpu_sample)"
  [ -n "$current" ] || { echo null; return; }
  read -r total idle <<< "$current"

  if [ -f "$PREV_CPU" ]; then
    read -r old_total old_idle < "$PREV_CPU" || true
    dt=$((total - old_total))
    di=$((idle - old_idle))
    if [ "$dt" -gt 0 ]; then
      echo $(((100 * (dt - di)) / dt))
    else
      echo null
    fi
  else
    echo null
  fi
  printf '%s %s\n' "$total" "$idle" > "$PREV_CPU"
}

battery_json() {
  if command -v termux-battery-status >/dev/null 2>&1; then
    termux-battery-status 2>/dev/null || echo '{}'
  else
    echo '{}'
  fi
}

memory_json() {
  awk '
    /^MemTotal:/ { total=$2 }
    /^MemAvailable:/ { available=$2 }
    END {
      if (total > 0) {
        used=total-available
        printf "{\"totalKb\":%d,\"usedKb\":%d,\"availableKb\":%d,\"percent\":%.1f}", total, used, available, used*100/total
      } else print "null"
    }' /proc/meminfo
}

storage_json() {
  df -Pk "$HOME" 2>/dev/null |
    awk 'NR==2 { printf "{\"totalKb\":%d,\"usedKb\":%d,\"availableKb\":%d,\"percent\":%d}", $2, $3, $4, $5+0 }'
}

thermal_json() {
  python - <<'PY'
import glob, json, os
zones = []
for filename in glob.glob("/sys/class/thermal/thermal_zone*/temp"):
    try:
        raw = float(open(filename).read().strip())
        value = raw / 1000 if abs(raw) > 1000 else raw
        folder = os.path.dirname(filename)
        name = os.path.basename(folder)
        try:
            name = open(os.path.join(folder, "type")).read().strip() or name
        except OSError:
            pass
        zones.append({"zone": name, "celsius": round(value, 1)})
    except (OSError, ValueError):
        pass
print(json.dumps(zones))
PY
}

build_payload() {
  local battery cpu memory storage load uptime kernel model thermal
  battery="$(battery_json | tr -d '\n')"
  cpu="$(cpu_usage)"
  memory="$(memory_json)"
  storage="$(storage_json)"
  load="$(awk '{ printf "[%.2f,%.2f,%.2f]", $1, $2, $3 }' /proc/loadavg 2>/dev/null)"
  uptime="$(awk '{ print int($1) }' /proc/uptime 2>/dev/null)"
  kernel="$(uname -r 2>/dev/null)"
  model="$(awk -F: '/Hardware|model name/ { gsub(/^[ \t]+/, "", $2); print $2; exit }' /proc/cpuinfo 2>/dev/null)"
  thermal="$(thermal_json | tr -d '\n')"

  python - "$battery" "$cpu" "$memory" "$load" "$storage" "$uptime" "$kernel" "$model" "$thermal" <<'PY'
import datetime, json, sys
battery, cpu, memory, load, storage, uptime, kernel, model, thermal = sys.argv[1:]
def parse(value, fallback=None):
    try:
        return json.loads(value)
    except Exception:
        return fallback
try:
    cpu_value = int(cpu)
except (ValueError, TypeError):
    cpu_value = None
print(json.dumps({
    "online": True,
    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "battery": parse(battery, {}),
    "cpu": {"usagePercent": cpu_value, "loadAverage": parse(load, [])},
    "memory": parse(memory),
    "storage": parse(storage),
    "system": {
        "uptimeSeconds": int(uptime) if uptime.isdigit() else None,
        "kernel": kernel or None,
        "cpuModel": model or None
    },
    "thermal": parse(thermal, [])
}, separators=(",", ":")))
PY
}

echo "Termux Server Status agent listening on http://$HOST:$PORT"
echo "Press Ctrl+C to stop."
while true; do
  RESPONSE="$(build_payload)"
  RESPONSE="$RESPONSE" HOST="$HOST" PORT="$PORT" python - <<'PY'
import os, socket, sys
payload = os.environ["RESPONSE"].encode()
host = os.environ["HOST"]
port = int(os.environ["PORT"])
try:
    with socket.socket() as server:
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind((host, port))
        server.listen(8)
        server.settimeout(1)
        while True:
            try:
                client, _ = server.accept()
            except socket.timeout:
                break
            with client:
                request = client.recv(4096).decode("latin1", "replace").split("\r\n", 1)[0]
                if request.startswith("GET /api/status "):
                    status, body = "200 OK", payload
                    headers = "Content-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n"
                elif request.startswith("GET /health "):
                    status, body = "200 OK", b'{"ok":true}'
                    headers = "Content-Type: application/json\r\n"
                else:
                    status, body = "404 Not Found", b'{"error":"not found"}'
                    headers = "Content-Type: application/json\r\n"
                response = f"HTTP/1.1 {status}\r\n{headers}Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body
                client.sendall(response)
except OSError as error:
    if error.errno != 98:
        print(f"Agent socket error: {error}", file=sys.stderr)
PY
  sleep "$INTERVAL"
done