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
  // Also use the browser notification system when the user has enabled it.
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification("Server Status · Low battery", {
      body: `Battery is at ${Math.round(Number(percentage))}%. Please connect a charger.`,
      tag: "server-status-low-battery"
    });
  }
  if (lowBatteryToastTimer) clearTimeout(lowBatteryToastTimer);
  lowBatteryToastTimer = setTimeout(() => toast.classList.remove("show"), 10000);
}


/* Ask for browser notification permission only after an explicit user click. */
async function enableNotifications() {
  const status = $("notificationStatus");
  const button = $("enableNotifications");
  if (!("Notification" in window)) {
    setText("notificationStatus", "Browser notifications are not supported here.");
    return;
  }
  if (!window.isSecureContext) {
    setText("notificationStatus", "Notifications require HTTPS or localhost.");
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      setText("notificationStatus", "Notifications enabled on this browser.");
      if (button) button.textContent = "Notifications enabled";
      new Notification("Server Status", { body: "Low-battery alerts are enabled." });
    } else if (permission === "denied") {
      setText("notificationStatus", "Notifications blocked. Allow them in browser site settings.");
    } else {
      setText("notificationStatus", "Permission not granted yet.");
    }
  } catch (error) {
    setText("notificationStatus", "Could not enable browser notifications.");
    console.error("Notification permission error:", error);
  }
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

  // Network counters are sampled by the Python API on each one-second poll.
  const network = data.network || {};
  const formatSpeed = value => value == null || !Number.isFinite(Number(value))
    ? "--" : Number(value).toFixed(2);
  setText("downloadSpeed", formatSpeed(network.downloadMbps));
  setText("uploadSpeed", formatSpeed(network.uploadMbps));
  setText("networkInterface", network.interface
    ? `Live · ${network.interface}`
    : (network.message || "Waiting for network counters"));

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
    ((point.cpu !== null && point.cpu !== undefined && Number.isFinite(Number(point.cpu))) ||
     (point.memory !== null && point.memory !== undefined && Number.isFinite(Number(point.memory))))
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
  chart.innerHTML = `
    ${grid}
    <path d="${makePath("cpu")}" class="chart-line chart-cpu"/>
    <path d="${makePath("memory")}" class="chart-line chart-memory"/>
    <line id="chartHoverLine" x1="0" y1="${top}" x2="0" y2="${height-bottom}" class="chart-hover-line" visibility="hidden"/>
    <circle id="chartHoverCpu" r="5" class="chart-hover-cpu" visibility="hidden"/>
    <circle id="chartHoverMemory" r="5" class="chart-hover-memory" visibility="hidden"/>
    <text x="${left}" y="${height-8}" class="chart-axis">${startLabel}</text>
    <text x="${width-right}" y="${height-8}" text-anchor="end" class="chart-axis">${endLabel}</text>
  `;

  const cpuValues = valid.filter(p => p.cpu !== null && p.cpu !== undefined).map(p => Number(p.cpu)).filter(Number.isFinite);
  const memoryValues = valid.filter(p => p.memory !== null && p.memory !== undefined).map(p => Number(p.memory)).filter(Number.isFinite);
  const average = values => values.length ? `${(values.reduce((a,b)=>a+b,0)/values.length).toFixed(1)}%` : "—";
  setText("historyCpuAverage", average(cpuValues));
  setText("historyMemoryAverage", average(memoryValues));

  // A floating tooltip shows the closest recorded sample while hovering or touching.
  const wrap = chart.parentElement;
  let tooltip = $("usageChartTooltip");
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = "usageChartTooltip";
    tooltip.className = "usage-chart-tooltip";
    wrap.appendChild(tooltip);
  }

  const hoverLine = $("chartHoverLine");
  const cpuDot = $("chartHoverCpu");
  const memoryDot = $("chartHoverMemory");

  function showSample(clientX) {
    const rect = chart.getBoundingClientRect();
    const svgX = Math.max(left, Math.min(width-right, (clientX - rect.left) * width / rect.width));
    const ratio = (svgX - left) / plotWidth;
    const targetTime = firstTime + ratio * timeSpan;
    let nearest = valid[0];
    for (const point of valid) {
      if (Math.abs(Number(point.timestamp) - targetTime) < Math.abs(Number(nearest.timestamp) - targetTime)) nearest = point;
    }

    const px = x(nearest);
    hoverLine.setAttribute("x1", px);
    hoverLine.setAttribute("x2", px);
    hoverLine.setAttribute("visibility", "visible");

    const hasCpu = nearest.cpu !== null && nearest.cpu !== undefined && Number.isFinite(Number(nearest.cpu));
    const hasMemory = nearest.memory !== null && nearest.memory !== undefined && Number.isFinite(Number(nearest.memory));
    cpuDot.setAttribute("visibility", hasCpu ? "visible" : "hidden");
    memoryDot.setAttribute("visibility", hasMemory ? "visible" : "hidden");
    if (hasCpu) { cpuDot.setAttribute("cx", px); cpuDot.setAttribute("cy", y(nearest.cpu)); }
    if (hasMemory) { memoryDot.setAttribute("cx", px); memoryDot.setAttribute("cy", y(nearest.memory)); }

    const stamp = new Date(Number(nearest.timestamp) * 1000).toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"});
    tooltip.innerHTML = `<strong>${stamp}</strong><span class="tooltip-cpu">CPU <b>${hasCpu ? Number(nearest.cpu).toFixed(1)+"%" : "N/A"}</b></span><span class="tooltip-memory">Memory <b>${hasMemory ? Number(nearest.memory).toFixed(1)+"%" : "N/A"}</b></span>`;
    const localX = Math.max(8, Math.min(wrap.clientWidth - 180, clientX - rect.left + chart.offsetLeft - 80));
    tooltip.style.left = `${localX}px`;
    tooltip.style.top = "8px";
    tooltip.classList.add("visible");
  }

  chart.onmousemove = event => showSample(event.clientX);
  chart.ontouchstart = event => { if (event.touches.length) showSample(event.touches[0].clientX); };
  chart.ontouchmove = event => { if (event.touches.length) showSample(event.touches[0].clientX); };
  chart.onmouseleave = () => {
    tooltip.classList.remove("visible");
    hoverLine.setAttribute("visibility", "hidden");
    cpuDot.setAttribute("visibility", "hidden");
    memoryDot.setAttribute("visibility", "hidden");
  };
}

$("enableNotifications")?.addEventListener("click", enableNotifications);
if ("Notification" in window) {
  setText("notificationStatus", Notification.permission === "granted"
    ? "Browser notifications are enabled."
    : Notification.permission === "denied"
      ? "Notifications are blocked in browser settings."
      : "Enable browser notifications for low-battery alerts.");
}

function updateClock() { setText("clock", new Date().toLocaleTimeString()); }
updateClock();
setInterval(updateClock, 1000);
poll();
loadUsageHistory();
setInterval(poll, 1000);
setInterval(loadUsageHistory, 60000);
