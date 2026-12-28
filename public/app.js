const $ = id => document.getElementById(id);
const setText = (id, value) => { const el = $(id); if (el) el.textContent = value ?? "—"; };
const setMeter = (id, value) => { const el = $(id); if (el) el.style.width = value == null ? "0%" : `${Math.max(0, Math.min(100, Number(value)))}%`; };
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));

// Show one in-dashboard alert when battery drops below 40%.
let lowBatteryAlertActive = false;
let lowBatteryToastTimer = null;

function checkBatteryAlert(percentage) {
  const toast = $("batteryAlert");
  if (!toast || percentage == null || !Number.isFinite(Number(percentage))) return;

  const isLow = Number(percentage) < 40;
  if (!isLow) {
    lowBatteryAlertActive = false;
    toast.classList.remove("show");
    if (lowBatteryToastTimer) clearTimeout(lowBatteryToastTimer);
    return;
  }

  // Do not repeat the alert on every one-second poll.
  if (lowBatteryAlertActive) return;
  lowBatteryAlertActive = true;
  setText("batteryAlertMessage", `Battery is low: ${Math.round(Number(percentage))}%. Please connect a charger.`);
  toast.classList.add("show");
  if (lowBatteryToastTimer) clearTimeout(lowBatteryToastTimer);
  lowBatteryToastTimer = setTimeout(() => toast.classList.remove("show"), 10000);
}

function render(data) {
  const battery = data.battery || {};
  checkBatteryAlert(battery.percentage);
  const level = Number(battery.percentage);
  const validLevel = battery.percentage !== undefined && battery.percentage !== null && Number.isFinite(level);
  setText("batteryPercent", validLevel ? Math.round(level) : "--");
  const batteryFill = $("batteryFill");
  if (batteryFill) batteryFill.style.width = validLevel ? `${Math.max(0, Math.min(100, level))}%` : "0%";
  setText("batteryStatus", battery.status || "Status unavailable");
  setText("batteryTemp", battery.temperature != null ? `${battery.temperature} °C` : "—");

  const cpu = data.cpu || {};
  const cpuValue = Number(cpu.usagePercent);
  const validCpu = cpu.usagePercent !== null && cpu.usagePercent !== undefined && Number.isFinite(cpuValue);
  setText("cpuPercent", validCpu ? Math.round(cpuValue) : "--");
  setMeter("cpuMeter", validCpu ? cpuValue : 0);

  const memory = data.memory || {};
  setText("memoryPercent", memory.percent == null ? "--" : Math.round(memory.percent));
  setMeter("memoryMeter", memory.percent);

  const storage = data.storage || {};
  setText("storagePercent", storage.percent == null ? "--" : Math.round(storage.percent));
  setMeter("storageMeter", storage.percent);

  const temp = data.temperature?.celsius ?? battery.temperature ?? null;
  setText("deviceTemp", temp == null ? "--" : Number(temp).toFixed(1));
  setText("deviceTempSource", data.temperature?.source || "Sensor data when available");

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
  if (poll.inFlight) return;
  poll.inFlight = true;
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
    setText("lastUpdated", "Data unavailable");
    console.error("Status refresh failed:", error);
  } finally {
    poll.inFlight = false;
  }
}

function updateClock() { setText("clock", new Date().toLocaleTimeString()); }
updateClock();
setInterval(updateClock, 1000);
poll();
setInterval(poll, 1000);
