const $ = id => document.getElementById(id);
const setText = (id, value) => { const el = $(id); if (el) el.textContent = value ?? "—"; };
const setMeter = (id, value) => { const el = $(id); if (el) el.style.width = value == null ? "0%" : `${Math.max(0, Math.min(100, Number(value)))}%`; };
const formatSize = kb => {
  if (kb == null || !Number.isFinite(Number(kb))) return "—";
  let value = Number(kb) * 1024;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
};
const formatUptime = seconds => {
  if (seconds == null) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [days ? `${days}d` : "", `${hours}h`, `${minutes}m`].filter(Boolean).join(" ");
};
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));

function render(data) {
  const battery = data.battery || {};
  const level = Number(battery.percentage);
  const validLevel = battery.percentage !== undefined && battery.percentage !== null && Number.isFinite(level);
  setText("batteryPercent", validLevel ? Math.round(level) : "--");
  const batteryFill = $("batteryFill");
  if (batteryFill) batteryFill.style.width = validLevel ? `${Math.max(0, Math.min(100, level))}%` : "0%";
  setText("batteryStatus", battery.status || "Status unavailable");
  setText("batteryHealth", battery.health ? `Health ${battery.health}` : "Health —");
  setText("batteryTemp", battery.temperature != null ? `${battery.temperature} °C` : "—");
  setText("batteryVoltage", battery.voltage != null ? `${battery.voltage} mV` : "—");
  setText("batteryTech", battery.technology || "—");

  const cpu = data.cpu || {};
  const cpuValue = Number(cpu.usagePercent);
  const validCpu = cpu.usagePercent !== null && cpu.usagePercent !== undefined && Number.isFinite(cpuValue);
  setText("cpuPercent", validCpu ? Math.round(cpuValue) : "--");
  setMeter("cpuMeter", validCpu ? cpuValue : 0);
  setText("loadAverage", Array.isArray(cpu.loadAverage) ? cpu.loadAverage.map(n => Number(n).toFixed(2)).join(" / ") : "—");
  setText("cpuModel", data.system?.cpuModel || "CPU model —");
  setText("cpuName", data.system?.cpuModel || "—");

  const memory = data.memory || {};
  setText("memoryPercent", memory.percent == null ? "--" : Math.round(memory.percent));
  setMeter("memoryMeter", memory.percent);
  setText("memoryUsed", `${formatSize(memory.usedKb)} used`);
  setText("memoryTotal", `${formatSize(memory.totalKb)} total`);

  const storage = data.storage || {};
  setText("storagePercent", storage.percent == null ? "--" : Math.round(storage.percent));
  setMeter("storageMeter", storage.percent);
  setText("storageUsed", `${formatSize(storage.usedKb)} used`);
  setText("storageTotal", `${formatSize(storage.totalKb)} total`);

  const temp = data.temperature?.celsius ?? battery.temperature ?? null;
  setText("deviceTemp", temp == null ? "--" : Number(temp).toFixed(1));
  setText("deviceTempSource", data.temperature?.source || "Sensor data when available");
  setText("uptime", formatUptime(data.system?.uptimeSeconds));
  setText("kernel", data.system?.kernel || "—");

  const zones = Array.isArray(data.thermal) ? data.thermal : [];
  const thermalList = $("thermalList");
  if (thermalList) {
    const batteryTemp = Number(battery.temperature);
    const hasBatteryTemp = battery.temperature !== undefined && battery.temperature !== null && Number.isFinite(batteryTemp);
    const cards = zones.map(zone =>
      `<div class="thermal-item"><span>${escapeHTML(zone.zone || "Thermal zone")}</span><strong>${Number(zone.celsius).toFixed(1)}°C</strong></div>`
    );
    // Android vendors often hide thermal-zone sysfs entries. Use the Termux battery sensor as a live fallback.
    if (!cards.length && hasBatteryTemp) {
      cards.push(`<div class="thermal-item"><span>Battery temperature sensor</span><strong>${batteryTemp.toFixed(1)}°C</strong></div>`);
      cards.push('<p class="empty-state">Additional CPU / chipset thermal sensors are restricted by this Android device.</p>');
    } else if (!cards.length) {
      cards.push('<p class="empty-state">No readable thermal sensors. Battery temperature requires Termux:API permission and device support.</p>');
    } else if (hasBatteryTemp) {
      cards.unshift(`<div class="thermal-item"><span>Battery temperature sensor</span><strong>${batteryTemp.toFixed(1)}°C</strong></div>`);
    }
    thermalList.innerHTML = cards.join("");
  }
  setText("lastUpdated", new Date(data.timestamp || Date.now()).toLocaleTimeString());
}

async function poll() {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.online) throw new Error(data.error || "Device data unavailable");
    render(data);
    setText("connectionText", "LIVE");
    $("liveDot")?.parentElement.classList.remove("offline");
  } catch (error) {
    setText("connectionText", "OFFLINE");
    $("liveDot")?.parentElement.classList.add("offline");
    setText("lastUpdated", error.message === "HTTP 401" ? "Authentication required" : "Data unavailable");
    console.error("Status refresh failed:", error);
  }
}

function updateClock() { setText("clock", new Date().toLocaleTimeString()); }
updateClock();
setInterval(updateClock, 1000);
poll();
setInterval(poll, 2000);
