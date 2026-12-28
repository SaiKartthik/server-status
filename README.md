# Server Status — Python Edition

A Python-only Android/Termux dashboard showing a small set of live metrics: battery percentage and status, battery temperature, CPU utilization, memory percentage, storage percentage, and readable thermal sensor temperatures.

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

## Public deployment

The server is read-only and does not require login. It exposes only the selected monitoring values listed above. It does not return processor model, kernel, uptime, total RAM, total storage, battery voltage, battery technology, or other battery metadata.

Configure the hosting provider to run the Python app with:

- `HOST=0.0.0.0`
- `PORT` set to the port supplied by the host (if required)

**Privacy note:** anyone who can reach the public URL can view the current telemetry. Do not use this public unauthenticated mode if you consider live battery, CPU, memory, storage, or temperature readings private. Use HTTPS on the hosting platform.

## Metrics and troubleshooting

- Battery percentage, charging status and battery temperature come from `termux-battery-status`. Install both the Termux:API Android app and `pkg install termux-api`, then grant requested Android permissions.
- CPU utilization is measured from two `/proc/stat` samples over a short interval on each API request. The browser refreshes every two seconds.
- Memory percentage is calculated from `/proc/meminfo`; storage percentage is calculated for the Termux home filesystem.
- Device temperature uses readable thermal zones and the battery temperature sensor. Some Android vendors restrict CPU/chipset thermal sensors. Battery temperature is not the same as CPU temperature.
- If a metric is unavailable, open `/api/status` on the dashboard host to inspect the limited JSON response.

## API

- `GET /api/status` — selected read-only telemetry, no login
- `GET /health` — minimal health response
