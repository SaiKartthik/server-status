# Server Status — Python Edition

A live Android device dashboard served entirely by Python in Termux. No Node.js, npm, or separate agent process is required.

## Features

- Battery level, charging status, health, temperature, voltage and technology (Termux:API)
- CPU utilization and load averages
- RAM and Termux home storage usage
- Device uptime, kernel and CPU model
- Thermal-zone readings when Android exposes them
- Responsive browser dashboard with automatic refresh every 2 seconds

## Install on Android

1. Install **Termux** and the **Termux:API** companion app from the same trusted source.
2. Open Termux and run:

```bash
pkg update && pkg upgrade
pkg install python termux-api git
git clone https://github.com/SaiKartthik/server-status.git
cd server-status
python app.py
```

3. On the same phone, open **http://127.0.0.1:3000** in your browser.

The server reads Android/Linux metrics directly and calls `termux-battery-status` for battery details. No background agent or Node runtime is needed.

## Configuration

Change the listening port:

```bash
PORT=8080 python app.py
```

By default it listens on all network interfaces (`0.0.0.0`) so another device on the same Wi-Fi can open `http://PHONE_LAN_IP:3000`. To restrict it to the phone only:

```bash
HOST=127.0.0.1 python app.py
```

## API

- `GET /api/status` — JSON telemetry
- `GET /health` — server health check

## Notes and security

- Battery details require the Termux:API Android app and the `termux-api` package.
- Android may restrict access to some thermal zones or system information; unavailable readings are omitted or shown as unavailable.
- CPU utilization is calculated from consecutive `/proc/stat` samples, so the first reading may be blank.
- The server has no authentication or TLS. Do not expose it to the public internet or port-forward it. Use loopback mode if LAN access is not needed.
