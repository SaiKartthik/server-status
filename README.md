# Server Status

A live dashboard for monitoring an Android device running Termux.

## Architecture

- A lightweight dashboard served by Node.js.
- A Termux shell agent reads device metrics and exposes a local JSON endpoint.
- The dashboard polls the endpoint every two seconds.

## Metrics

- Battery level, charging status, temperature, voltage and health (Termux:API)
- CPU utilization and load averages
- Memory usage
- Termux home storage usage
- Device uptime, kernel and CPU model
- Thermal zone readings when Android exposes them

## Setup

### 1. Install and run the dashboard

Requires Node.js 18 or newer.

```bash
npm start
```

Open http://localhost:3000.

To point the dashboard at another agent endpoint:

```bash
AGENT_URL=http://127.0.0.1:8787 npm start
```

### 2. Install the Termux agent

In Termux, install the Termux:API companion app from the same source as Termux, then run:

```bash
pkg update
pkg install python termux-api
chmod +x termux/agent.sh
./termux/agent.sh
```

The agent binds to 127.0.0.1 by default.

For access from another device on a trusted Wi-Fi network:

```bash
BIND=0.0.0.0 PORT=8787 ./termux/agent.sh
```

Then configure the dashboard with the phone's LAN address:

```bash
AGENT_URL=http://PHONE_LAN_IP:8787 npm start
```

## Security

The agent has no authentication or TLS. Binding to 0.0.0.0 makes device telemetry accessible to other devices on the LAN. Use only on a trusted network. Do not port-forward this endpoint or expose it directly to the public internet.

## Platform notes

Android devices expose different kernel interfaces. Some readings may be unavailable. CPU utilization is calculated from /proc/stat deltas, so the first sample can be blank. Battery data requires both the Termux:API Android app and the Termux package.
