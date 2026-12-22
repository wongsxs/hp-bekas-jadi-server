/**
 * HP Server Dashboard (YuuDev) — Node.js 24/7 Server Monitor untuk HP Bekas (Termux + PM2 + Cloudflare Tunnel).
 * Zero external dependencies — langsung jalan dengan `node app.js` atau `pm2 start app.js`.
 * Branding: By YuuDev | FB = Tri Wahyudi
 */

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const STARTED_AT = new Date();
let totalRequests = 0;
let lastPublicUrl = "";
const accessLogs = [];
const metricHistory = [];

function addSysLog(level, msg) {
  const now = new Date().toTimeString().slice(0, 8);
  const entry = { time: now, level, msg };
  accessLogs.unshift(entry);
  if (accessLogs.length > 60) accessLogs.pop();
  const color = level === "WARN" ? "\x1b[33m" : "\x1b[32m";
  console.log(`\x1b[36m[YuuDev | FB = Tri Wahyudi]\x1b[0m [${now}] ${color}${level}\x1b[0m ${msg}`);
}

// Accurate cross-platform CPU % via tick delta, with real Android/Termux fallback
let prevCpu = os.cpus().map((c) => c.times);
let prevProcUsage = process.cpuUsage();
let prevProcAt = Date.now();
let latestCpuPct = 0;
function sampleCpuPct() {
  const cur = os.cpus().map((c) => c.times);
  let idleDiff = 0;
  let totalDiff = 0;
  for (let i = 0; i < cur.length; i++) {
    const a = prevCpu[i] || cur[i];
    const b = cur[i];
    const idle = b.idle - a.idle;
    const total = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
    idleDiff += Math.max(0, idle);
    totalDiff += Math.max(0, total);
  }
  prevCpu = cur;
  if (totalDiff > 0) {
    latestCpuPct = Number((((totalDiff - idleDiff) / totalDiff) * 100).toFixed(1));
    return latestCpuPct;
  }

  // Fallback for non-root Android 10–16 where SELinux blocks /proc/stat:
  // use real PM2 process CPU sum if available, otherwise real Node.js process CPU delta.
  if (pm2Available && cachedPm2.length > 0) {
    const sumCpu = cachedPm2.reduce((acc, p) => acc + (Number(p.cpu) || 0), 0);
    if (sumCpu > 0) {
      latestCpuPct = Number(Math.min(100, sumCpu).toFixed(1));
      return latestCpuPct;
    }
  }
  const now = Date.now();
  const elapsedMs = Math.max(100, now - prevProcAt);
  const diff = process.cpuUsage(prevProcUsage);
  prevProcUsage = process.cpuUsage();
  prevProcAt = now;
  const usedMs = (diff.user + diff.system) / 1000;
  latestCpuPct = Number(Math.min(100, (usedMs / elapsedMs) * 100).toFixed(1));
  return latestCpuPct;
}

// Storage telemetry via built-in fs.statfsSync (Node >= 18.15)
function getStorageStats() {
  try {
    const st = fs.statfsSync(__dirname);
    const totalBytes = st.blocks * st.bsize;
    const freeBytes = st.bavail * st.bsize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const pct = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
    return {
      usedGB: Number((usedBytes / 1073741824).toFixed(1)),
      totalGB: Number((totalBytes / 1073741824).toFixed(1)),
      pct,
    };
  } catch {
    return { usedGB: 0, totalGB: 0, pct: 0 };
  }
}

// Cached PM2 snapshot
let cachedPm2 = [
  {
    id: 0,
    name: "hp-server",
    status: "online",
    mode: "standalone",
    pid: process.pid,
    uptimeSec: 0,
    cpu: 0,
    memMB: Number((process.memoryUsage().rss / 1048576).toFixed(1)),
    restarts: 0,
  },
];
let pm2Available = false;

function refreshPm2Cache() {
  const bin = process.platform === "win32" ? "pm2.cmd" : "pm2";
  try {
    execFile(bin, ["jlist"], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) return;
      try {
        const list = JSON.parse(stdout);
        if (Array.isArray(list) && list.length > 0) {
          pm2Available = true;
          cachedPm2 = list.map((p, idx) => {
            const upMs = p.pm2_env && p.pm2_env.pm_uptime ? Math.max(0, Date.now() - p.pm2_env.pm_uptime) : 0;
            return {
              id: typeof p.pm_id === "number" ? p.pm_id : idx,
              name: p.name || "app",
              status: (p.pm2_env && p.pm2_env.status) || "unknown",
              mode: (p.pm2_env && p.pm2_env.exec_mode) || "fork",
              pid: p.pid || 0,
              uptimeSec: Math.floor(upMs / 1000),
              cpu: p.monit ? Number(p.monit.cpu || 0) : 0,
              memMB: p.monit ? Number((p.monit.memory / 1048576).toFixed(1)) : 0,
              restarts: (p.pm2_env && p.pm2_env.restart_time) || 0,
            };
          });
        }
      } catch {
        // Keep last valid snapshot
      }
    });
  } catch {
    // Ignore when PM2 CLI unavailable
  }
}

// Device info + Android Termux hardware sensors (non-blocking async cache)
const IS_ANDROID = os.platform() === "android";
const deviceCache = {
  model: os.hostname(),
  osLabel: `${os.platform()} (${os.arch()})`,
  cpuCores: os.cpus().length || 1,
  batteryPct: null,
  batteryStatus: IS_ANDROID ? "Checking..." : "AC / Desktop",
  tempC: null,
  wakeLock: IS_ANDROID ? "Termux Managed" : "Desktop Active",
  tunnelRunning: false,
};

function detectAndroidProps() {
  if (!IS_ANDROID) return;
  execFile("getprop", ["ro.product.model"], { timeout: 1500 }, (err, modelOut) => {
    const model = (!err && modelOut.trim()) || os.hostname();
    execFile("getprop", ["ro.build.version.release"], { timeout: 1500 }, (err2, verOut) => {
      const rel = !err2 && verOut.trim() ? `Android ${verOut.trim()}` : "Android";
      deviceCache.model = model;
      deviceCache.osLabel = rel;
    });
  });
  execFile("nproc", [], { timeout: 1500 }, (err, out) => {
    const n = !err ? parseInt((out || "").trim(), 10) : 0;
    if (Number.isFinite(n) && n > 0) deviceCache.cpuCores = n;
  });
}

function readSysNumber(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

function refreshHardwareSensors() {
  // Check cloudflared running locally on Linux/Android/Windows
  if (os.platform() === "win32") {
    execFile("tasklist", ["/FI", "IMAGENAME eq cloudflared.exe", "/NH"], { timeout: 1500 }, (err, out) => {
      deviceCache.tunnelRunning = !err && /cloudflared\.exe/i.test(out || "");
    });
  } else {
    execFile("pgrep", ["-x", "cloudflared"], { timeout: 1500 }, (err, out) => {
      deviceCache.tunnelRunning = !err && Boolean((out || "").trim());
    });
  }

  // Android Termux battery + temperature
  if (os.platform() === "android") {
    execFile("termux-battery-status", [], { timeout: 1800 }, (err, out) => {
      if (!err && out) {
        try {
          const b = JSON.parse(out);
          if (typeof b.percentage === "number") deviceCache.batteryPct = b.percentage;
          if (typeof b.temperature === "number") deviceCache.tempC = Number(b.temperature.toFixed(1));
          if (b.status) {
            deviceCache.batteryStatus =
              b.status === "CHARGING" ? "Mengisi Daya" : b.status === "FULL" ? "Penuh" : "Baterai";
          }
          return;
        } catch {
          // Fall through to sysfs probe
        }
      }
      const cap = readSysNumber("/sys/class/power_supply/battery/capacity");
      if (cap !== null) deviceCache.batteryPct = cap;
      const tz = readSysNumber("/sys/class/thermal/thermal_zone0/temp");
      if (tz !== null) deviceCache.tempC = Number((tz > 1000 ? tz / 1000 : tz).toFixed(1));
      if (cap === null && tz === null) {
        deviceCache.batteryStatus = "Butuh Termux:API";
      } else if (deviceCache.batteryStatus === "Checking...") {
        deviceCache.batteryStatus = "Sensor Sysfs";
      }
    });
  }
}

// Network RX/TX throughput (reads /proc/net/dev on Linux/Android or HTTP traffic fallback)
let prevNetBytes = null;
let prevNetAt = Date.now();
let httpRxBytes = 0;
let httpTxBytes = 0;
let latestRxBps = 0;
let latestTxBps = 0;
let latestRxKBps = 0;
let latestTxKBps = 0;

function sampleNetworkRate() {
  const now = Date.now();
  const dt = Math.max(0.5, (now - prevNetAt) / 1000);
  prevNetAt = now;

  try {
    if (fs.existsSync("/proc/net/dev")) {
      const lines = fs.readFileSync("/proc/net/dev", "utf8").split("\n");
      let rx = 0;
      let tx = 0;
      for (const line of lines) {
        if (!line.includes(":")) continue;
        const [ifaceRaw, rest] = line.split(":");
        const iface = ifaceRaw.trim();
        if (iface === "lo") continue;
        const cols = rest.trim().split(/\s+/);
        if (cols.length >= 9) {
          rx += Number(cols[0]) || 0;
          tx += Number(cols[8]) || 0;
        }
      }
      if (prevNetBytes && (rx > 0 || tx > 0)) {
        latestRxBps = Math.round(Math.max(0, rx - prevNetBytes.rx) / dt);
        latestTxBps = Math.round(Math.max(0, tx - prevNetBytes.tx) / dt);
        latestRxKBps = Number((latestRxBps / 1024).toFixed(1));
        latestTxKBps = Number((latestTxBps / 1024).toFixed(1));
        prevNetBytes = { rx, tx };
        return;
      }
      prevNetBytes = { rx, tx };
    }
  } catch {
    // Fallback to HTTP traffic below
  }

  latestRxBps = Math.round(httpRxBytes / dt);
  latestTxBps = Math.round(httpTxBytes / dt);
  latestRxKBps = Number((latestRxBps / 1024).toFixed(1));
  latestTxKBps = Number((latestTxBps / 1024).toFixed(1));
  httpRxBytes = 0;
  httpTxBytes = 0;
}

function recordHistoryTick() {
  const cpuPct = sampleCpuPct();
  const totalMB = os.totalmem() / 1048576;
  const freeMB = os.freemem() / 1048576;
  const ramPct = Number((((totalMB - freeMB) / (totalMB || 1)) * 100).toFixed(1));
  const storage = getStorageStats();
  sampleNetworkRate();

  const label = new Date().toTimeString().slice(0, 8);
  metricHistory.push({
    ts: Date.now(),
    label,
    cpuPct,
    ramPct,
    storagePct: storage.pct,
    tempC: deviceCache.tempC,
    isAndroid: IS_ANDROID,
    rxBps: latestRxBps,
    txBps: latestTxBps,
    rxKBps: latestRxKBps,
    txKBps: latestTxKBps,
  });
  if (metricHistory.length > 240) metricHistory.shift();
}

detectAndroidProps();
refreshPm2Cache();
refreshHardwareSensors();
recordHistoryTick();

setInterval(recordHistoryTick, 2000).unref();
setInterval(refreshPm2Cache, 5000).unref();
setInterval(refreshHardwareSensors, 10000).unref();

addSysLog("INFO", `App hp-server running on port ${PORT}`);
addSysLog("INFO", "YuuDev HP Server Dashboard initialized");

function formatUptime(sec, short = false) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (short) return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
  return d > 0 ? `${d}d ${h}h ${m}m ${s}s` : `${h}h ${m}m ${s}s`;
}

function getInterfaces() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const item of list || []) {
      if (item.family === "IPv4") {
        out.push({ iface: name, address: item.address, internal: item.internal });
      }
    }
  }
  return out;
}

function getStatsSnapshot(req) {
  const totalGB = Number((os.totalmem() / 1073741824).toFixed(1));
  const freeGB = Number((os.freemem() / 1073741824).toFixed(1));
  const usedGB = Number(Math.max(0, totalGB - freeGB).toFixed(1));
  const ramPct = totalGB > 0 ? Number(((usedGB / totalGB) * 100).toFixed(1)) : 0;
  const cpus = os.cpus();
  const cpuCores = deviceCache.cpuCores || cpus.length || 1;
  const cpuGHz = cpus[0] && cpus[0].speed ? (cpus[0].speed / 1000).toFixed(2) : "2.00";
  const storage = getStorageStats();
  const pm2List = pm2Available
    ? cachedPm2
    : [
        {
          id: 0,
          name: "hp-server",
          status: "online",
          mode: "standalone",
          pid: process.pid,
          uptimeSec: Math.floor(process.uptime()),
          cpu: latestCpuPct,
          memMB: Number((process.memoryUsage().rss / 1048576).toFixed(1)),
          restarts: 0,
        },
      ];

  const reqHost = req && req.headers ? String(req.headers.host || "") : "";
  const isTryCloudflare = /\.trycloudflare\.com$/i.test(reqHost.split(":")[0]);
  const tunnelActive = Boolean(deviceCache.tunnelRunning || isTryCloudflare);
  const proto = isTryCloudflare || (req && req.headers["x-forwarded-proto"] === "https") ? "https" : "http";
  const activeUrl = reqHost ? `${proto}://${reqHost}` : lastPublicUrl || `http://localhost:${PORT}`;
  if (isTryCloudflare) lastPublicUrl = activeUrl;

  return {
    poweredBy: "YuuDev",
    watermarkFb: "Tri Wahyudi",
    uptimeSec: Math.floor(process.uptime()),
    uptimeFormatted: formatUptime(process.uptime()),
    cpuPct: latestCpuPct,
    cpuCores,
    cpuGHz,
    cpuModel: (cpus[0] && cpus[0].model ? cpus[0].model : "ARMv8 / x64").trim(),
    ramPct,
    usedRamGB: usedGB,
    totalRamGB: totalGB,
    storagePct: storage.pct,
    usedStorageGB: storage.usedGB,
    totalStorageGB: storage.totalGB,
    tempC: deviceCache.tempC,
    batteryPct: deviceCache.batteryPct,
    batteryStatus: deviceCache.batteryStatus,
    wakeLock: deviceCache.wakeLock,
    deviceModel: deviceCache.model,
    deviceOs: deviceCache.osLabel,
    nodeVersion: process.version,
    pm2Running: pm2Available,
    pm2: pm2List.map((p) => ({ ...p, uptimeShort: formatUptime(p.uptimeSec, true) })),
    internetConnected: getInterfaces().some((i) => !i.internal),
    tunnelActive,
    publicUrl: activeUrl,
    isAndroid: IS_ANDROID,
    rxBps: latestRxBps,
    txBps: latestTxBps,
    rxKBps: latestRxKBps,
    txKBps: latestTxKBps,
    port: PORT,
    totalRequests,
    interfaces: getInterfaces(),
    history: metricHistory.slice(-120),
    logs: accessLogs.slice(0, 24),
  };
}

const BANNER_LINES = [
  "╔══════════════════════════════════════════════════════════════╗",
  "║   ⚡ HP SERVER DASHBOARD • TERMUX + NODE.JS 24/7             ║",
  "║   🚀 By YuuDev   |   📘 FB = Tri Wahyudi                     ║",
  "╠══════════════════════════════════════════════════════════════╣",
  `║   URL Lokal  : http://localhost:${String(PORT).padEnd(28)} ║`,
  `║   Device     : ${(os.platform() + " (" + os.arch() + ")").padEnd(44)} ║`,
  `║   RAM Total  : ${(Math.round(os.totalmem() / 1048576) + " MB").padEnd(44)} ║`,
  `║   Node.js    : ${process.version.padEnd(44)} ║`,
  "╚══════════════════════════════════════════════════════════════╝",
];

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  httpRxBytes += Number(req.headers["content-length"] || 280);

  if (urlPath === "/health" || urlPath === "/api/stats") {
    const payload = JSON.stringify(getStatsSnapshot(req));
    httpTxBytes += Buffer.byteLength(payload);
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(payload);
    return;
  }

  if (urlPath === "/api/ping") {
    totalRequests += 1;
    const ip = String(req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "127.0.0.1").replace(/^::ffff:/, "");
    addSysLog("INFO", `Health ping 200 OK from ${ip}`);
    const payload = JSON.stringify({ ok: true, ts: Date.now(), node: process.version });
    httpTxBytes += Buffer.byteLength(payload);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(payload);
    return;
  }

  totalRequests += 1;
  const ip = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1")
    .split(",")[0]
    .trim()
    .replace(/^::ffff:/, "");
  if (urlPath === "/") {
    const viaCf = req.headers["cf-connecting-ip"] ? " via Cloudflare Tunnel" : "";
    addSysLog("INFO", `Dashboard opened (${ip})${viaCf}`);
  }

  const initialJson = JSON.stringify(getStatsSnapshot(req)).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>HP Server Dashboard | By YuuDev • FB = Tri Wahyudi</title>
  <style>
    :root {
      color-scheme: dark;
      scrollbar-color: #1e293b #070c12;
      --bg: #070c12;
      --panel: rgba(13, 21, 31, 0.92);
      --panel-soft: rgba(17, 27, 40, 0.78);
      --border: #1e2d3d;
      --text: #e6edf3;
      --muted: #8b9bb0;
      --green: #22c55e;
      --green-soft: rgba(34, 197, 94, 0.16);
      --blue: #38bdf8;
      --purple: #a855f7;
      --amber: #f59e0b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      background:
        radial-gradient(circle at 18% 8%, rgba(34, 197, 94, 0.10), transparent 36%),
        radial-gradient(circle at 82% 14%, rgba(56, 189, 248, 0.08), transparent 34%),
        linear-gradient(180deg, #060a0f 0%, #091018 55%, #060b10 100%);
      color: var(--text);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }

    /* Top Bar */
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 10px 18px;
      background: rgba(10, 16, 24, 0.96);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .tb-left { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
    .logo-wrap { display: flex; align-items: center; gap: 11px; }
    .logo-box {
      width: 36px; height: 36px; border-radius: 9px;
      background: linear-gradient(135deg, #16a34a, #0f172a);
      border: 1px solid #22c55e;
      display: flex; align-items: center; justify-content: center;
      font-weight: 900; font-size: 16px; color: #dcfce7;
      box-shadow: 0 0 16px rgba(34, 197, 94, 0.35);
    }
    .logo-title { font-weight: 800; font-size: 17px; color: #f8fafc; line-height: 1.15; }
    .logo-sub { font-size: 12px; color: var(--muted); }
    .brand-tag {
      border-left: 1px solid var(--border);
      padding-left: 16px;
      line-height: 1.25;
    }
    .brand-tag .yuudev { color: #86efac; font-weight: 800; font-size: 14px; }
    .brand-tag .fb { color: #cbd5e1; font-size: 12px; font-weight: 600; }

    .tb-right { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
    .status-pill {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 14px; border-radius: 99px;
      background: rgba(20, 83, 45, 0.45);
      border: 1px solid #22c55e;
      color: #4ade80; font-weight: 700; font-size: 13px;
      box-shadow: 0 0 14px rgba(34, 197, 94, 0.25);
    }
    .dot-pulse {
      width: 9px; height: 9px; border-radius: 50%; background: #4ade80;
      box-shadow: 0 0 10px #4ade80;
      animation: pulse 1.8s infinite;
    }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }
    .tb-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); line-height: 1.25; }
    .tb-meta strong { color: #f1f5f9; font-size: 13px; display: block; }
    .refresh-sel {
      background: #0d1520; border: 1px solid var(--border); color: #86efac;
      border-radius: 8px; padding: 5px 10px; font-size: 12px; font-weight: 700; cursor: pointer;
    }

    /* Main Shell */
    .shell {
      flex: 1;
      display: grid;
      grid-template-columns: 204px 1fr;
      min-height: 0;
    }
    @media (max-width: 920px) { .shell { grid-template-columns: 1fr; } }

    /* Sidebar */
    .sidebar {
      background: rgba(11, 17, 25, 0.94);
      border-right: 1px solid var(--border);
      padding: 14px 10px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 16px;
    }
    .nav-list { display: flex; flex-direction: column; gap: 5px; }
    @media (max-width: 920px) {
      .nav-list { flex-direction: row; overflow-x: auto; padding-bottom: 4px; }
      .sidebar { border-right: 0; border-bottom: 1px solid var(--border); }
    }
    .nav-btn {
      display: flex; align-items: center; gap: 10px;
      width: 100%; border: 1px solid transparent; background: transparent;
      color: #cbd5e1; padding: 10px 12px; border-radius: 9px;
      font-size: 14px; font-weight: 600; cursor: pointer; text-align: left;
      white-space: nowrap; transition: background .15s, color .15s;
    }
    .nav-btn:hover { background: rgba(34, 197, 94, 0.08); color: #fff; }
    .nav-btn[aria-selected="true"] {
      background: linear-gradient(90deg, #16a34a 0%, #15803d 100%);
      border-color: #4ade80;
      color: #ffffff;
      box-shadow: 0 0 18px rgba(34, 197, 94, 0.32);
    }

    .side-device {
      background: rgba(15, 24, 36, 0.9);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px;
      font-size: 12px;
    }
    .side-dev-head { text-align: center; margin-bottom: 8px; }
    .side-dev-model { font-weight: 800; color: #f8fafc; font-size: 13px; margin-top: 3px; }
    .side-dev-os { color: #7dd3fc; font-size: 11px; }
    .bat-bar-row { display: flex; align-items: center; gap: 8px; margin: 8px 0; }
    .bat-track { flex: 1; height: 7px; border-radius: 99px; background: #070c12; border: 1px solid #1e2d3d; overflow: hidden; }
    .bat-fill { height: 100%; background: linear-gradient(90deg, #22c55e, #4ade80); border-radius: 99px; }
    .side-kv { display: flex; justify-content: space-between; color: var(--muted); margin-top: 4px; }
    .side-kv strong { color: #e2e8f0; }

    /* Workspace */
    .workspace { padding: 14px 16px; min-width: 0; }
    .panel[hidden] { display: none; }

    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 13px 15px;
      position: relative;
      overflow: hidden;
    }
    .c-green { border-color: rgba(34, 197, 94, 0.42); box-shadow: inset 0 -18px 34px rgba(34, 197, 94, 0.08); }
    .c-blue  { border-color: rgba(56, 189, 248, 0.42); box-shadow: inset 0 -18px 34px rgba(56, 189, 248, 0.08); }
    .c-purple{ border-color: rgba(168, 85, 247, 0.42); box-shadow: inset 0 -18px 34px rgba(168, 85, 247, 0.08); }
    .c-amber { border-color: rgba(245, 158, 11, 0.42); box-shadow: inset 0 -18px 34px rgba(245, 158, 11, 0.08); }

    /* Row 1: 4 KPI cards */
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 12px; }
    @media (max-width: 1080px) { .kpi-grid { grid-template-columns: repeat(2, 1fr); } }
    @media (max-width: 560px)  { .kpi-grid { grid-template-columns: 1fr; } }

    .kpi-top { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
    .kpi-icon {
      width: 40px; height: 40px; border-radius: 10px;
      display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .kpi-lbl { font-size: 12px; color: var(--muted); font-weight: 600; }
    .kpi-val { font-size: 26px; font-weight: 800; color: #f8fafc; line-height: 1.1; }
    .kpi-foot { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
    .kpi-sub { font-size: 12px; color: #cbd5e1; white-space: nowrap; }
    .spark { width: 118px; height: 32px; flex-shrink: 0; }

    /* Row 2: Chart + Net/Tunnel + Node/PM2 */
    .mid-grid { display: grid; grid-template-columns: 1.55fr 1.02fr 0.9fr; gap: 12px; margin-bottom: 12px; }
    @media (max-width: 1160px) { .mid-grid { grid-template-columns: 1fr; } }

    .card-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
    .card-title { font-size: 14px; font-weight: 700; color: #f1f5f9; display: flex; align-items: center; gap: 7px; }
    .tf-group { display: inline-flex; gap: 4px; background: #080d14; border: 1px solid var(--border); padding: 3px; border-radius: 7px; }
    .tf-btn {
      border: 0; background: transparent; color: var(--muted);
      padding: 3px 8px; border-radius: 5px; font-size: 11px; font-weight: 700; cursor: pointer;
    }
    .tf-btn.active { background: #16a34a; color: #fff; }
    .legend { display: flex; gap: 12px; font-size: 12px; color: #cbd5e1; align-items: center; justify-content: flex-end; margin-bottom: 4px; }
    .dot-sm { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 4px; }

    .net-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
    .net-mini { background: rgba(8, 13, 20, 0.72); border: 1px solid #1b2838; border-radius: 9px; padding: 9px 10px; }
    .net-mini .k { font-size: 11px; color: var(--muted); margin-bottom: 2px; }
    .net-mini .v { font-size: 15px; font-weight: 800; color: #f1f5f9; display: flex; align-items: center; gap: 6px; }
    .url-row { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
    .url-box {
      flex: 1; min-width: 0; background: #070b11; border: 1px solid var(--border);
      color: #cbd5e1; border-radius: 7px; padding: 7px 9px; font-size: 12px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .btn-ic {
      background: #131f2e; border: 1px solid var(--border); color: #cbd5e1;
      border-radius: 7px; padding: 6px 9px; font-size: 12px; font-weight: 700; cursor: pointer;
    }
    .btn-ic:hover { border-color: var(--blue); color: #fff; }
    .btn-go { background: #16a34a; border: 1px solid #22c55e; color: #fff; border-radius: 7px; padding: 6px 12px; font-size: 12px; font-weight: 700; cursor: pointer; text-decoration: none; }
    .btn-go:hover { background: #15803d; }

    .node-hero { display: flex; align-items: center; gap: 12px; margin: 6px 0 12px; }
    .node-hex {
      width: 46px; height: 46px; border-radius: 12px;
      background: rgba(34, 197, 94, 0.14); border: 1px solid rgba(34, 197, 94, 0.45);
      display: flex; align-items: center; justify-content: center; font-weight: 900; color: #4ade80; font-size: 15px;
    }
    .app-row {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      background: rgba(8, 13, 20, 0.72); border: 1px solid #1b2838; border-radius: 9px; padding: 8px 10px;
    }
    .mini-btns { display: flex; gap: 5px; }

    /* Row 3: Processes + Logs + Device Status */
    .bot-grid { display: grid; grid-template-columns: 1.15fr 1.45fr 0.9fr; gap: 12px; }
    @media (max-width: 1160px) { .bot-grid { grid-template-columns: 1fr; } }

    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { text-align: left; color: var(--muted); font-weight: 700; padding: 6px 6px; border-bottom: 1px solid var(--border); }
    td { padding: 8px 6px; border-bottom: 1px solid rgba(30, 45, 61, 0.55); color: #e2e8f0; }

    .log-stream {
      background: #070b11; border: 1px solid #1b2838; border-radius: 9px;
      padding: 9px 11px; max-height: 152px; overflow-y: auto;
      font-size: 12px; line-height: 1.5;
    }
    .log-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .lvl-ok { color: #4ade80; font-weight: 700; }
    .lvl-warn { color: #fbbf24; font-weight: 700; }

    .dev-status-list { display: flex; flex-direction: column; gap: 9px; font-size: 13px; }
    .ds-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .ds-k { color: var(--muted); display: flex; align-items: center; gap: 6px; }
    .ds-v { font-weight: 700; color: #f1f5f9; }
    .ds-green { color: #4ade80; }

    /* Secondary Tabs styling */
    .sub-card-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
    @media (max-width: 780px) { .sub-card-grid { grid-template-columns: 1fr; } }

    .toast {
      position: fixed; right: 18px; bottom: 54px; z-index: 50;
      background: #0d1b2a; border: 1px solid #22c55e; color: #86efac;
      padding: 9px 14px; border-radius: 9px; font-size: 13px; font-weight: 700;
      box-shadow: 0 12px 30px rgba(0,0,0,.55); display: none;
    }

    /* Footer */
    .footer {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
      padding: 9px 18px;
      background: rgba(8, 13, 20, 0.98);
      border-top: 1px solid var(--border);
      font-size: 13px;
    }
    .f-left { color: #86efac; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .f-right { color: #cbd5e1; font-weight: 700; }
    .f-right .yuudev { color: #fde047; font-style: italic; font-weight: 800; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="tb-left">
      <div class="logo-wrap">
        <div class="logo-box mono">&gt;_</div>
        <div>
          <div class="logo-title">HP Server Dashboard</div>
          <div class="logo-sub">Termux &bull; Node.js 24/7</div>
        </div>
      </div>
      <div class="brand-tag">
        <div class="yuudev">By YuuDev</div>
        <div class="fb">FB = Tri Wahyudi</div>
      </div>
    </div>

    <div class="tb-right">
      <div class="status-pill"><span class="dot-pulse"></span> Server Online</div>
      <div class="tb-meta">
        <span>🕒</span>
        <div><strong id="clockDate">--</strong><span id="clockTime">-- WIB</span></div>
      </div>
      <div class="tb-meta">
        <div><span>Uptime</span><strong id="topUptime">--</strong></div>
      </div>
      <select class="refresh-sel" id="refreshRate" title="Auto Refresh Interval">
        <option value="2000">Auto: 2s</option>
        <option value="5000" selected>Auto: 5s</option>
        <option value="10000">Auto: 10s</option>
        <option value="0">Paused</option>
      </select>
    </div>
  </header>

  <div class="shell">
    <aside class="sidebar">
      <nav class="nav-list" role="tablist" aria-label="Dashboard Navigation">
        <button class="nav-btn" role="tab" aria-selected="true" data-tab="dashboard">🏠 Dashboard</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="processes">🧩 Processes</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="logs">📄 Logs</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="network">🌐 Network</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="device">📱 Device</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="settings">⚙️ Settings</button>
        <button class="nav-btn" role="tab" aria-selected="false" data-tab="about">ℹ️ About</button>
      </nav>

      <div class="side-device">
        <div class="side-dev-head">
          <div style="font-size:20px">📱</div>
          <div class="side-dev-model" id="sideModel">--</div>
          <div class="side-dev-os" id="sideOs">--</div>
        </div>
        <div class="bat-bar-row">
          <div class="bat-track"><div class="bat-fill" id="sideBatBar" style="width:100%"></div></div>
          <span class="mono" id="sideBatTxt" style="font-weight:700">--</span>
        </div>
        <div class="side-kv"><span>🌡️ Suhu</span><strong id="sideTemp">--</strong></div>
        <div class="side-kv"><span>⚡ Status</span><strong id="sideChg" style="color:#86efac">--</strong></div>
      </div>
    </aside>

    <main class="workspace">
      <!-- TAB 1: DASHBOARD -->
      <section class="panel" id="tab-dashboard" role="tabpanel">
        <!-- Row 1: 4 KPI cards -->
        <div class="kpi-grid">
          <div class="card c-green">
            <div class="kpi-top">
              <div class="kpi-icon" style="background:rgba(34,197,94,.16);border:1px solid #22c55e;color:#4ade80">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>
              </div>
              <div>
                <div class="kpi-lbl">CPU Usage</div>
                <div class="kpi-val" id="kpiCpu">0%</div>
              </div>
            </div>
            <div class="kpi-foot">
              <span class="kpi-sub" id="kpiCpuSub">Core: -</span>
              <svg class="spark" id="sparkCpu" viewBox="0 0 120 34"></svg>
            </div>
          </div>

          <div class="card c-blue">
            <div class="kpi-top">
              <div class="kpi-icon" style="background:rgba(56,189,248,.16);border:1px solid #38bdf8;color:#7dd3fc">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10v4M11 10v4M15 10v4M7 18v2M12 18v2M17 18v2"/></svg>
              </div>
              <div>
                <div class="kpi-lbl">RAM Usage</div>
                <div class="kpi-val" id="kpiRam">0%</div>
              </div>
            </div>
            <div class="kpi-foot">
              <span class="kpi-sub" id="kpiRamSub">- / - GB</span>
              <svg class="spark" id="sparkRam" viewBox="0 0 120 34"></svg>
            </div>
          </div>

          <div class="card c-purple">
            <div class="kpi-top">
              <div class="kpi-icon" style="background:rgba(168,85,247,.16);border:1px solid #a855f7;color:#d8b4fe">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/></svg>
              </div>
              <div>
                <div class="kpi-lbl">Storage</div>
                <div class="kpi-val" id="kpiSto">0%</div>
              </div>
            </div>
            <div class="kpi-foot">
              <span class="kpi-sub" id="kpiStoSub">- / - GB</span>
              <svg class="spark" id="sparkSto" viewBox="0 0 120 34"></svg>
            </div>
          </div>

          <div class="card c-amber">
            <div class="kpi-top">
              <div class="kpi-icon" style="background:rgba(245,158,11,.16);border:1px solid #f59e0b;color:#fcd34d">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z"/></svg>
              </div>
              <div>
                <div class="kpi-lbl">Suhu Perangkat</div>
                <div class="kpi-val" id="kpiTemp">N/A</div>
              </div>
            </div>
            <div class="kpi-foot">
              <span class="kpi-sub" id="kpiTempSub">Thermal Sensor</span>
              <svg class="spark" id="sparkTemp" viewBox="0 0 120 34"></svg>
            </div>
          </div>
        </div>

        <!-- Row 2: Main Chart + Network/Tunnel + Node/PM2 -->
        <div class="mid-grid">
          <div class="card">
            <div class="card-hd">
              <div class="card-title">📊 Grafik Penggunaan</div>
              <div class="tf-group" id="tfGroup">
                <button class="tf-btn active" data-range="30">1m</button>
                <button class="tf-btn" data-range="90">5m</button>
                <button class="tf-btn" data-range="240">All</button>
              </div>
            </div>
            <div class="legend">
              <span><i class="dot-sm" style="background:#22c55e"></i>CPU</span>
              <span><i class="dot-sm" style="background:#38bdf8"></i>RAM</span>
            </div>
            <svg id="mainChart" viewBox="0 0 540 165" style="width:100%;height:175px;display:block"></svg>
          </div>

          <div class="card">
            <div class="card-hd">
              <div class="card-title">🌐 Jaringan &amp; Tunnel</div>
            </div>
            <div class="net-pair">
              <div class="net-mini">
                <div class="k">Internet</div>
                <div class="v" id="netInternet">● Terhubung</div>
              </div>
              <div class="net-mini">
                <div class="k">Cloudflare Tunnel</div>
                <div class="v" id="netTunnel">● Checking</div>
              </div>
            </div>
            <div class="net-pair">
              <div class="net-mini">
                <div class="k" style="color:#4ade80">↓ Download</div>
                <div class="v mono" id="netRx">0 KB/s</div>
              </div>
              <div class="net-mini">
                <div class="k" style="color:#a855f7">↑ Upload</div>
                <div class="v mono" id="netTx">0 KB/s</div>
              </div>
            </div>
            <div class="k" style="font-size:12px;color:var(--muted)">🔗 URL Publik (HTTPS / Lokal)</div>
            <div class="url-row">
              <div class="url-box mono" id="pubUrlBox">--</div>
              <button class="btn-ic" onclick="copyUrl()" title="Salin URL">📋</button>
              <a class="btn-go" id="openUrlBtn" href="#" target="_blank" rel="noopener">Buka</a>
            </div>
          </div>

          <div class="card">
            <div class="card-hd">
              <div class="card-title">⬢ Node.js &amp; PM2</div>
            </div>
            <div class="node-hero">
              <div class="node-hex">JS</div>
              <div>
                <div style="font-size:12px;color:var(--muted)">Node.js Version</div>
                <div style="font-size:20px;font-weight:800;color:#fff" id="nodeVer">v--</div>
              </div>
            </div>
            <div style="margin-bottom:10px">
              <div style="font-size:12px;color:var(--muted)">PM2 Status</div>
              <div style="font-weight:800;font-size:15px" id="pm2StatusTxt">● Running</div>
            </div>
            <div style="font-size:12px;color:var(--muted);margin-bottom:5px" id="activeAppTitle">Aplikasi Aktif (1)</div>
            <div class="app-row">
              <div>
                <div style="font-weight:700;font-size:13px" id="primaryAppName">hp-server</div>
                <div style="font-size:11px;color:#4ade80" id="primaryAppState">● online</div>
              </div>
              <span style="font-size:11px;color:#94a3b8;font-family:monospace">PM2</span>
            </div>
          </div>
        </div>

        <!-- Row 3: Processes Table + System Logs + Device Status -->
        <div class="bot-grid">
          <div class="card">
            <div class="card-hd">
              <div class="card-title">☰ Daftar Proses (PM2)</div>
            </div>
            <table>
              <thead><tr><th>App Name</th><th>Status</th><th>Uptime</th><th>CPU</th><th>Mem</th></tr></thead>
              <tbody id="miniPm2Body"></tbody>
            </table>
          </div>

          <div class="card">
            <div class="card-hd">
              <div class="card-title">📄 Log Sistem (Terbaru)</div>
              <button class="btn-ic" style="color:#4ade80;border-color:rgba(34,197,94,.4)" onclick="switchTab('logs')">Lihat Semua &rarr;</button>
            </div>
            <div class="log-stream mono" id="miniLogs"></div>
          </div>

          <div class="card">
            <div class="card-hd">
              <div class="card-title">📱 Status Perangkat</div>
            </div>
            <div class="dev-status-list">
              <div class="ds-row">
                <span class="ds-k">🔋 Baterai</span>
                <span class="ds-v" id="dsBat">--</span>
              </div>
              <div class="ds-row">
                <span class="ds-k">⚡ Status Charger</span>
                <span class="ds-v ds-green" id="dsChg">--</span>
              </div>
              <div class="ds-row">
                <span class="ds-k">🔒 Wake-Lock</span>
                <span class="ds-v ds-green" id="dsWake">--</span>
              </div>
              <div class="ds-row">
                <span class="ds-k">🌡️ Suhu Baterai</span>
                <span class="ds-v" id="dsTemp">--</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 2: PROCESSES -->
      <section class="panel" id="tab-processes" role="tabpanel" hidden>
        <div class="card">
          <div class="card-hd">
            <div class="card-title">🧩 Semua Proses PM2 / Node.js Aktif</div>
            <button class="btn-go" onclick="refreshNow()">↻ Refresh PM2</button>
          </div>
          <table>
            <thead><tr><th>ID</th><th>App Name</th><th>Status</th><th>Mode</th><th>PID</th><th>Uptime</th><th>CPU</th><th>Memory</th><th>Restarts</th></tr></thead>
            <tbody id="fullPm2Body"></tbody>
          </table>
        </div>
      </section>

      <!-- TAB 3: LOGS -->
      <section class="panel" id="tab-logs" role="tabpanel" hidden>
        <div class="card">
          <div class="card-hd">
            <div class="card-title">📄 Riwayat Log Sistem &amp; Akses Server</div>
            <div style="display:flex;gap:8px">
              <button class="btn-go" onclick="pingServer()">📡 Test Ping (/api/ping)</button>
              <button class="btn-ic" onclick="refreshNow()">↻ Refresh</button>
            </div>
          </div>
          <div class="log-stream mono" id="fullLogs" style="max-height:480px"></div>
        </div>
      </section>

      <!-- TAB 4: NETWORK -->
      <section class="panel" id="tab-network" role="tabpanel" hidden>
        <div class="sub-card-grid">
          <div class="card">
            <div class="card-hd"><div class="card-title">🌐 Interface Jaringan IPv4</div></div>
            <table>
              <thead><tr><th>Interface</th><th>IP Address</th><th>Tipe</th></tr></thead>
              <tbody id="ifaceBody"></tbody>
            </table>
          </div>
          <div class="card">
            <div class="card-hd"><div class="card-title">☁️ Cloudflare Tunnel &amp; Port</div></div>
            <div class="dev-status-list">
              <div class="ds-row"><span class="ds-k">Local Port</span><span class="ds-v mono" id="netPort">--</span></div>
              <div class="ds-row"><span class="ds-k">Tunnel Status</span><span class="ds-v" id="netTunDetail">--</span></div>
              <div class="ds-row"><span class="ds-k">Total HTTP Hits</span><span class="ds-v mono" id="netHits">0</span></div>
              <div class="ds-row"><span class="ds-k">Download / Upload</span><span class="ds-v mono" id="netSpeed">--</span></div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 5: DEVICE -->
      <section class="panel" id="tab-device" role="tabpanel" hidden>
        <div class="card">
          <div class="card-hd"><div class="card-title">📱 Detail Perangkat Server</div></div>
          <div class="sub-card-grid">
            <div class="dev-status-list">
              <div class="ds-row"><span class="ds-k">Model Perangkat</span><span class="ds-v" id="devModel">--</span></div>
              <div class="ds-row"><span class="ds-k">OS / Android</span><span class="ds-v" id="devOs">--</span></div>
              <div class="ds-row"><span class="ds-k">CPU Hardware</span><span class="ds-v" id="devCpuModel">--</span></div>
              <div class="ds-row"><span class="ds-k">Node.js Runtime</span><span class="ds-v mono" id="devNode">--</span></div>
            </div>
            <div class="dev-status-list">
              <div class="ds-row"><span class="ds-k">RAM Total</span><span class="ds-v mono" id="devRam">--</span></div>
              <div class="ds-row"><span class="ds-k">Storage Total</span><span class="ds-v mono" id="devSto">--</span></div>
              <div class="ds-row"><span class="ds-k">Baterai &amp; Suhu</span><span class="ds-v" id="devBatTemp">--</span></div>
              <div class="ds-row"><span class="ds-k">Wake-Lock Status</span><span class="ds-v" id="devWake">--</span></div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 6: SETTINGS -->
      <section class="panel" id="tab-settings" role="tabpanel" hidden>
        <div class="card">
          <div class="card-hd"><div class="card-title">⚙️ Pengaturan Monitoring &amp; Keamanan</div></div>
          <p style="color:var(--muted);font-size:13px;margin-top:0">
            Dashboard publik ini sengaja bersifat <strong>read-only + live telemetry</strong> agar aman saat dibuka lewat link <code>trycloudflare.com</code>.
          </p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
            <button class="btn-go" onclick="pingServer()">📡 Cek Latency Server (/api/ping)</button>
            <button class="btn-ic" onclick="copyUrl()">📋 Salin URL Panel</button>
            <button class="btn-ic" onclick="refreshNow()">↻ Paksa Sync Sekarang</button>
          </div>
        </div>
      </section>

      <!-- TAB 7: ABOUT -->
      <section class="panel" id="tab-about" role="tabpanel" hidden>
        <div class="card">
          <div class="card-hd"><div class="card-title">ℹ️ HP Server Dashboard &mdash; By YuuDev</div></div>
          <p style="font-size:14px;color:#cbd5e1;margin-top:0">
            Ubah HP Android bekas di laci menjadi server Node.js 24/7 modal listrik ~3 Watt menggunakan Termux, PM2, dan Cloudflare Tunnel.
          </p>
          <div class="dev-status-list" style="max-width:480px">
            <div class="ds-row"><span class="ds-k">Creator</span><span class="ds-v" style="color:#86efac">By YuuDev</span></div>
            <div class="ds-row"><span class="ds-k">Facebook</span><span class="ds-v">FB = Tri Wahyudi</span></div>
            <div class="ds-row"><span class="ds-k">GitHub Repo</span><span class="ds-v mono">wongsxs/hp-bekas-jadi-server</span></div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <footer class="footer">
    <div class="f-left"><span class="mono" style="font-weight:900">&gt;_</span> HP Bekas, Jadi Server 24 Jam!</div>
    <div class="f-right"><span class="yuudev">By YuuDev</span> &nbsp;|&nbsp; 📘 FB = Tri Wahyudi</div>
  </footer>

  <div class="toast" id="toast"></div>

  <script>
    let latestData = ${initialJson};
    let chartMaxPoints = 30;
    let pollTimer = null;

    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function showToast(msg) {
      const el = document.getElementById("toast");
      el.textContent = msg;
      el.style.display = "block";
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.style.display = "none"; }, 3000);
    }

    function switchTab(name) {
      document.querySelectorAll(".nav-btn").forEach((b) => {
        b.setAttribute("aria-selected", b.dataset.tab === name ? "true" : "false");
      });
      document.querySelectorAll(".panel").forEach((p) => {
        p.hidden = p.id !== "tab-" + name;
      });
    }

    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.addEventListener("click", () => switchTab(b.dataset.tab));
    });

    document.querySelectorAll(".tf-btn").forEach((b) => {
      b.addEventListener("click", () => {
        document.querySelectorAll(".tf-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        chartMaxPoints = Number(b.dataset.range || 30);
        renderMainChart(latestData.history || []);
      });
    });

    function buildSparkline(svgId, values, color, maxVal = 100) {
      const svg = document.getElementById(svgId);
      if (!svg) return;
      const pts = values.length >= 2 ? values.slice(-20) : [values[0] || 0, values[0] || 0];
      const w = 120, h = 34;
      const coords = pts.map((v, i) => {
        const x = (i / (pts.length - 1)) * w;
        const clamped = Math.min(maxVal, Math.max(0, Number(v) || 0));
        const y = h - 3 - (clamped / (maxVal || 1)) * (h - 8);
        return [x.toFixed(1), y.toFixed(1)];
      });
      const lineD = coords.map(([x, y], i) => (i === 0 ? "M" : "L") + x + "," + y).join(" ");
      const areaD = lineD + " L" + w + "," + h + " L0," + h + " Z";
      svg.innerHTML =
        '<path d="' + areaD + '" fill="' + color + '" fill-opacity="0.18"/>' +
        '<path d="' + lineD + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round"/>';
    }

    function renderMainChart(history) {
      const svg = document.getElementById("mainChart");
      if (!svg) return;
      const pts = history.slice(-chartMaxPoints);
      const padL = 36, padR = 12, padT = 10, padB = 22;
      const cw = 540 - padL - padR;
      const ch = 165 - padT - padB;

      let grid = "";
      [0, 25, 50, 75, 100].forEach((pct) => {
        const y = padT + ch - (pct / 100) * ch;
        grid += '<line x1="' + padL + '" y1="' + y + '" x2="' + (540 - padR) + '" y2="' + y + '" stroke="#1e2d3d" stroke-width="1"/>';
        grid += '<text x="' + (padL - 6) + '" y="' + (y + 3) + '" fill="#8b9bb0" font-size="10" text-anchor="end">' + pct + '%</text>';
      });

      if (pts.length < 2) {
        svg.innerHTML = grid;
        return;
      }

      const toCoords = (key) =>
        pts.map((p, i) => {
          const x = padL + (i / (pts.length - 1)) * cw;
          const v = Math.min(100, Math.max(0, Number(p[key]) || 0));
          const y = padT + ch - (v / 100) * ch;
          return [x.toFixed(1), y.toFixed(1)];
        });

      const ramC = toCoords("ramPct");
      const cpuC = toCoords("cpuPct");
      const pathFrom = (arr) => arr.map(([x, y], i) => (i === 0 ? "M" : "L") + x + "," + y).join(" ");
      const ramLine = pathFrom(ramC);
      const cpuLine = pathFrom(cpuC);
      const cpuArea = cpuLine + " L" + cpuC[cpuC.length - 1][0] + "," + (padT + ch) + " L" + cpuC[0][0] + "," + (padT + ch) + " Z";
      const ramArea = ramLine + " L" + ramC[ramC.length - 1][0] + "," + (padT + ch) + " L" + ramC[0][0] + "," + (padT + ch) + " Z";

      let xLabels = "";
      const idxs = [0, Math.floor(pts.length / 3), Math.floor((pts.length * 2) / 3), pts.length - 1];
      idxs.forEach((idx) => {
        if (!pts[idx]) return;
        const x = padL + (idx / (pts.length - 1)) * cw;
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (165 - 4) + '" fill="#8b9bb0" font-size="10" text-anchor="middle">' + esc(pts[idx].label.slice(0, 5)) + '</text>';
      });

      svg.innerHTML =
        grid +
        '<path d="' + ramArea + '" fill="#38bdf8" fill-opacity="0.10"/>' +
        '<path d="' + cpuArea + '" fill="#22c55e" fill-opacity="0.16"/>' +
        '<path d="' + ramLine + '" fill="none" stroke="#38bdf8" stroke-width="2.2"/>' +
        '<path d="' + cpuLine + '" fill="none" stroke="#22c55e" stroke-width="2.4"/>' +
        xLabels;
    }

    function updateClock() {
      const now = new Date();
      const months = ["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agu","Sep","Okt","Nov","Des"];
      document.getElementById("clockDate").textContent = now.getDate() + " " + months[now.getMonth()] + " " + now.getFullYear();
      document.getElementById("clockTime").textContent = now.toTimeString().slice(0, 8) + " WIB";
    }
    updateClock();
    setInterval(updateClock, 1000);

    function render(d) {
      latestData = d;
      document.getElementById("topUptime").textContent = d.uptimeFormatted;
      document.getElementById("sideModel").textContent = d.deviceModel;
      document.getElementById("sideOs").textContent = d.deviceOs;
      const batText = d.batteryPct !== null ? d.batteryPct + "%" : (d.isAndroid ? "N/A" : "AC");
      document.getElementById("sideBatTxt").textContent = batText;
      document.getElementById("sideBatBar").style.width = (d.batteryPct !== null ? d.batteryPct : (d.isAndroid ? 0 : 100)) + "%";
      document.getElementById("sideTemp").textContent = d.tempC !== null ? d.tempC + " °C" : "N/A";
      document.getElementById("sideChg").textContent = d.batteryStatus;

      // KPIs
      document.getElementById("kpiCpu").textContent = d.cpuPct + "%";
      document.getElementById("kpiCpuSub").textContent = "Core: " + d.cpuCores + " | " + d.cpuGHz + " GHz";
      document.getElementById("kpiRam").textContent = d.ramPct + "%";
      document.getElementById("kpiRamSub").textContent = d.usedRamGB + " / " + d.totalRamGB + " GB";
      document.getElementById("kpiSto").textContent = d.storagePct + "%";
      document.getElementById("kpiStoSub").textContent = d.usedStorageGB + " / " + d.totalStorageGB + " GB";
      document.getElementById("kpiTemp").textContent = d.tempC !== null ? d.tempC + " °C" : "N/A";
      document.getElementById("kpiTempSub").textContent = d.tempC !== null
        ? "Thermal OK"
        : (d.isAndroid ? "Butuh Termux:API" : "No Sensor");

      const hist = d.history || [];
      buildSparkline("sparkCpu", hist.map((h) => h.cpuPct), "#22c55e", 100);
      buildSparkline("sparkRam", hist.map((h) => h.ramPct), "#38bdf8", 100);
      buildSparkline("sparkSto", hist.map((h) => h.storagePct), "#a855f7", 100);
      buildSparkline("sparkTemp", hist.map((h) => h.tempC || 35), "#f59e0b", 85);
      renderMainChart(hist);

      // Network & Tunnel
      const fmtRate = (bps, kbps) => {
        if (kbps >= 1024) return (kbps / 1024).toFixed(2) + " MB/s";
        if (kbps >= 1) return kbps + " KB/s";
        return (bps || 0) + " B/s";
      };
      document.getElementById("netInternet").innerHTML = d.internetConnected
        ? '<span style="color:#4ade80">● Terhubung</span>'
        : '<span style="color:#f87171">● Offline</span>';
      document.getElementById("netTunnel").innerHTML = d.tunnelActive
        ? '<span style="color:#4ade80">● Aktif</span>'
        : '<span style="color:#fbbf24">● Lokal</span>';
      document.getElementById("netRx").textContent = fmtRate(d.rxBps, d.rxKBps);
      document.getElementById("netTx").textContent = fmtRate(d.txBps, d.txKBps);

      const liveUrl = window.location.origin;
      document.getElementById("pubUrlBox").textContent = liveUrl;
      document.getElementById("openUrlBtn").href = liveUrl;

      // Node & PM2
      document.getElementById("nodeVer").textContent = d.nodeVersion;
      document.getElementById("pm2StatusTxt").innerHTML = d.pm2Running
        ? '<span style="color:#4ade80">● Running</span>'
        : '<span style="color:#fbbf24">● Standalone</span>';
      const apps = d.pm2 || [];
      document.getElementById("activeAppTitle").textContent = "Aplikasi Aktif (" + apps.length + ")";
      if (apps[0]) {
        document.getElementById("primaryAppName").textContent = apps[0].name;
        document.getElementById("primaryAppState").textContent = "● " + apps[0].status;
      }

      document.getElementById("miniPm2Body").innerHTML = apps
        .map(
          (p) =>
            '<tr><td style="font-weight:700"><span style="color:#4ade80">●</span> ' +
            esc(p.name) +
            '</td><td style="color:#4ade80;font-weight:700">' +
            esc(p.status) +
            "</td><td>" +
            esc(p.uptimeShort) +
            "</td><td>" +
            esc(p.cpu) +
            "%</td><td>" +
            esc(p.memMB) +
            " MB</td></tr>"
        )
        .join("");

      document.getElementById("fullPm2Body").innerHTML = apps
        .map(
          (p) =>
            "<tr><td>" +
            esc(p.id) +
            '</td><td style="font-weight:700">' +
            esc(p.name) +
            '</td><td style="color:#4ade80;font-weight:700">' +
            esc(p.status) +
            "</td><td>" +
            esc(p.mode) +
            "</td><td>" +
            esc(p.pid) +
            "</td><td>" +
            esc(p.uptimeShort) +
            "</td><td>" +
            esc(p.cpu) +
            "%</td><td>" +
            esc(p.memMB) +
            " MB</td><td>" +
            esc(p.restarts) +
            "</td></tr>"
        )
        .join("");

      const logsHtml = (d.logs || [])
        .map(
          (l) =>
            '<div class="log-line"><span style="color:#64748b">[' +
            esc(l.time) +
            ']</span> <span class="' +
            (l.level === "WARN" ? "lvl-warn" : "lvl-ok") +
            '">' +
            esc(l.level) +
            "</span> " +
            esc(l.msg) +
            "</div>"
        )
        .join("");
      document.getElementById("miniLogs").innerHTML = logsHtml;
      document.getElementById("fullLogs").innerHTML = logsHtml;

      // Device Status Card
      document.getElementById("dsBat").textContent = d.batteryPct !== null ? d.batteryPct + "%" : (d.isAndroid ? "N/A" : "AC / Non-Battery");
      document.getElementById("dsChg").textContent = d.batteryStatus;
      document.getElementById("dsWake").textContent = d.wakeLock;
      document.getElementById("dsTemp").textContent = d.tempC !== null ? d.tempC + " °C" : "N/A";

      // Secondary Tabs
      document.getElementById("ifaceBody").innerHTML = (d.interfaces || [])
        .map(
          (i) =>
            '<tr><td style="font-weight:700">' +
            esc(i.iface) +
            '</td><td class="mono">' +
            esc(i.address) +
            "</td><td>" +
            (i.internal ? "Loopback" : "LAN / Wi-Fi") +
            "</td></tr>"
        )
        .join("");
      document.getElementById("netPort").textContent = ":" + d.port;
      document.getElementById("netTunDetail").textContent = d.tunnelActive ? "Aktif (cloudflared)" : "Lokal (:3000)";
      document.getElementById("netHits").textContent = d.totalRequests;
      document.getElementById("netSpeed").textContent = d.rxKBps + " KB/s ↓  •  " + d.txKBps + " KB/s ↑";

      document.getElementById("devModel").textContent = d.deviceModel;
      document.getElementById("devOs").textContent = d.deviceOs;
      document.getElementById("devCpuModel").textContent = d.cpuModel;
      document.getElementById("devNode").textContent = d.nodeVersion;
      document.getElementById("devRam").textContent = d.usedRamGB + " / " + d.totalRamGB + " GB (" + d.ramPct + "%)";
      document.getElementById("devSto").textContent = d.usedStorageGB + " / " + d.totalStorageGB + " GB (" + d.storagePct + "%)";
      document.getElementById("devBatTemp").textContent = (d.batteryPct !== null ? d.batteryPct + "%" : "AC") + (d.tempC !== null ? " • " + d.tempC + "°C" : "");
      document.getElementById("devWake").textContent = d.wakeLock;
    }

    async function refreshNow() {
      const res = await fetch("/api/stats");
      render(await res.json());
    }

    async function pingServer() {
      const t0 = performance.now();
      const res = await fetch("/api/ping");
      const ms = Math.round(performance.now() - t0);
      if (res.ok) {
        showToast("📡 Ping OK: " + ms + " ms");
        await refreshNow();
      }
    }

    function copyUrl() {
      navigator.clipboard.writeText(window.location.origin).then(() => {
        showToast("📋 URL disalin: " + window.location.origin);
      });
    }

    function setupPolling() {
      clearInterval(pollTimer);
      const ms = Number(document.getElementById("refreshRate").value);
      if (ms > 0) pollTimer = setInterval(refreshNow, ms);
    }

    document.getElementById("refreshRate").addEventListener("change", () => {
      setupPolling();
      showToast("Interval auto-refresh diperbarui.");
    });

    render(latestData);
    setupPolling();
  </script>
</body>
</html>`;

  httpTxBytes += Buffer.byteLength(html);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("\n" + BANNER_LINES.join("\n") + "\n");
});
