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


/* Fetch the rolling two-day CPU and memory history from the Python API. */
async function loadUsageHistory() {
  try {
    const response = await fetch("/api/history", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const history = await response.json();
    drawUsageChart(Array.isArray(history.samples) ? history.samples : []);
    setText("historyStatus", `${history.samples.length} samples · last 48 hours`);
  } catch (error) {
    setText("historyStatus", "History unavailable");
    console.error("Usage history load failed:", error);
  }
}

function drawUsageChart(samples) {
  const chart = $("usageChart");
  if (!chart) return;

  const width = 1000, height = 270;
  const left = 48, right = 18, top = 18, bottom = 38;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const valid = samples.filter(point =>
    Number.isFinite(Number(point.timestamp)) &&
    (Number.isFinite(Number(point.cpu)) || Number.isFinite(Number(point.memory)))
  );

  if (!valid.length) {
    chart.innerHTML = `<text x="500" y="135" text-anchor="middle" class="chart-empty">Collecting usage history…</text>`;
    setText("historyCpuAverage", "—");
    setText("historyMemoryAverage", "—");
    return;
  }

  const firstTime = Number(valid[0].timestamp);
  const lastTime = Number(valid[valid.length - 1].timestamp);
  const timeSpan = Math.max(1, lastTime - firstTime);
  const x = point => left + ((Number(point.timestamp) - firstTime) / timeSpan) * plotWidth;
  const y = value => top + (100 - Math.max(0, Math.min(100, Number(value)))) / 100 * plotHeight;

  const makePath = key => {
    let started = false;
    return valid.reduce((path, point) => {
      const value = point[key];
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return path;
      const command = `${started ? "L" : "M"} ${x(point).toFixed(1)} ${y(value).toFixed(1)}`;
      started = true;
      return path ? `${path} ${command}` : command;
    }, "");
  };

  const grid = [0,25,50,75,100].map(value => {
    const yy = y(value);
    return `<line x1="${left}" y1="${yy}" x2="${width-right}" y2="${yy}" class="chart-grid"/><text x="${left-12}" y="${yy+4}" text-anchor="end" class="chart-axis">${value}%</text>`;
  }).join("");

  const startLabel = new Date(firstTime * 1000).toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
  const endLabel = new Date(lastTime * 1000).toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
  const cpuPath = makePath("cpu");
  const memoryPath = makePath("memory");
  chart.innerHTML = `
    ${grid}
    <path d="${cpuPath}" class="chart-line chart-cpu"/>
    <path d="${memoryPath}" class="chart-line chart-memory"/>
    <text x="${left}" y="${height-8}" class="chart-axis">${startLabel}</text>
    <text x="${width-right}" y="${height-8}" text-anchor="end" class="chart-axis">${endLabel}</text>
  `;

  const cpuValues = valid.map(p => Number(p.cpu)).filter(Number.isFinite);
  const memoryValues = valid.map(p => Number(p.memory)).filter(Number.isFinite);
  const average = values => values.length ? `${(values.reduce((a,b)=>a+b,0)/values.length).toFixed(1)}%` : "—";
  setText("historyCpuAverage", average(cpuValues));
  setText("historyMemoryAverage", average(memoryValues));
}

function updateClock() { setText("clock", new Date().toLocaleTimeString()); }
updateClock();
setInterval(updateClock, 1000);
poll();
loadUsageHistory();
setInterval(poll, 1000);
setInterval(loadUsageHistory, 60000);
