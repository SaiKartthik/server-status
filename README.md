# Server Status — Python Edition

A live Android/Termux dashboard served by Python. It displays battery percentage, battery/device temperature, CPU utilization, RAM, storage and system details.

## Run locally on Android

Install Termux and the Termux:API companion app from the same trusted source. Then:

```bash
pkg update && pkg upgrade
pkg install python termux-api git
git clone https://github.com/SaiKartthik/server-status.git
cd server-status
HOST=127.0.0.1 python app.py
```

Open http://127.0.0.1:3000 on the phone.

## Public deployment / security

This dashboard exposes live device telemetry, so do not publish it without access control.

For a public host, configure these environment variables in the hosting provider:

- `HOST=0.0.0.0`
- `PORT=3000` (or the port supplied by the host)
- `STATUS_USER` = a unique username
- `STATUS_PASSWORD` = a long, random password

The app refuses to start on a non-local interface if credentials are missing. The dashboard and JSON API both require HTTP Basic Authentication. Use HTTPS at the hosting provider/reverse proxy; Basic Authentication must not be sent over plain HTTP on the public internet.

For phone-only access, use `HOST=127.0.0.1`. To access over a trusted LAN, use `HOST=0.0.0.0` with credentials set.

## Metrics and troubleshooting

- Battery percentage, status and battery temperature come from `termux-battery-status`. Install both the Termux:API Android app and `pkg install termux-api`, then grant requested Android permissions.
- CPU busy percentage is calculated from two aggregate `/proc/stat` samples; the first API request waits briefly to produce an initial reading. It refreshes every two seconds.
- Memory comes from `/proc/meminfo`.
- Device temperature uses the battery sensor and any readable Linux thermal zones. Some Android vendors restrict thermal sensor access, so a temperature can be unavailable.
- If a metric is unavailable, open `http://127.0.0.1:3000/api/status` locally to inspect the raw JSON response.

## API

- `GET /api/status` — telemetry JSON (authentication required when configured)
- `GET /health` — health response (also protected on public binds)
