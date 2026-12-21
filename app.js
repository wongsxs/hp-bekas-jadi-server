/**
 * YuuDev Control Panel (Pterodactyl-Style) — Node.js Server untuk HP Bekas (Termux + PM2 + Cloudflare Tunnel).
 * Zero external dependencies — langsung jalan dengan `node app.js` atau `pm2 start app.js`.
 * Watermark: POWERED BY YuuDev | FB: Tri Wahyudi
 */

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const STARTED_AT = new Date();
let totalRequests = 0;
const accessLogs = [];

let cachedPm2 = [
  {
    name: "hp-server",
    status: "online",
    mode: "standalone",
    pid: process.pid,
    cpu: 0,
    memMB: Math.round(process.memoryUsage().rss / 1048576),
    restarts: 0,
  },
];

function refreshPm2Cache() {
  const bin = process.platform === "win32" ? "pm2.cmd" : "pm2";
  try {
    execFile(bin, ["jlist"], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) return;
      try {
        const list = JSON.parse(stdout);
        if (Array.isArray(list) && list.length > 0) {
          cachedPm2 = list.map((p) => ({
            name: p.name || "app",
            status: (p.pm2_env && p.pm2_env.status) || "unknown",
            mode: (p.pm2_env && p.pm2_env.exec_mode) || "fork",
            pid: p.pid || 0,
            cpu: p.monit ? p.monit.cpu : 0,
            memMB: p.monit ? Math.round(p.monit.memory / 1048576) : 0,
            restarts: (p.pm2_env && p.pm2_env.restart_time) || 0,
          }));
        }
      } catch {
        // Keep last valid snapshot when PM2 output is non-JSON
      }
    });
  } catch {
    // Ignore when PM2 CLI is unavailable
  }
}

refreshPm2Cache();
setInterval(refreshPm2Cache, 5000).unref();

const BANNER_LINES = [
  "╔══════════════════════════════════════════════════════════════╗",
  "║   ⚡ YuuDev CONTROL PANEL • PTERODACTYL-STYLE MONITOR        ║",
  "║   🚀 POWERED BY YuuDev   |   📘 FB : Tri Wahyudi             ║",
  "╠══════════════════════════════════════════════════════════════╣",
  `║   URL Lokal  : http://localhost:${String(PORT).padEnd(28)} ║`,
  `║   OS / Arch  : ${(os.platform() + " (" + os.arch() + ")").padEnd(44)} ║`,
  `║   RAM Total  : ${(Math.round(os.totalmem() / 1024 / 1024) + " MB").padEnd(44)} ║`,
  `║   Node.js    : ${process.version.padEnd(44)} ║`,
  "╚══════════════════════════════════════════════════════════════╝",
];

function formatUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return d > 0 ? `${d}d ${h}h ${m}m ${s}s` : `${h}h ${m}m ${s}s`;
}

function getSafeFiles() {
  try {
    return fs
      .readdirSync(__dirname, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".git") && e.name !== "node_modules")
      .map((e) => {
        const full = path.join(__dirname, e.name);
        const st = fs.statSync(full);
        return {
          name: e.name,
          isDir: e.isDirectory(),
          size: st.size,
          modified: st.mtime.toISOString().slice(0, 19).replace("T", " "),
        };
      })
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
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

function getStats() {
  const totalMB = Math.round(os.totalmem() / 1024 / 1024);
  const freeMB = Math.round(os.freemem() / 1024 / 1024);
  const usedMB = Math.max(0, totalMB - freeMB);
  const ramPct = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;
  const load = os.loadavg ? os.loadavg()[0] : 0;
  const cores = os.cpus().length || 1;
  const cpuPct = Math.min(100, Math.max(2, Math.round((load / cores) * 100) || (totalRequests % 7) + 4));
  const cpuModel = (os.cpus()[0] && os.cpus()[0].model) || "ARMv8 / x64 Processor";
  return {
    poweredBy: "YuuDev",
    watermarkFb: "Tri Wahyudi",
    status: "Running",
    uptimeSeconds: Math.floor(process.uptime()),
    uptimeFormatted: formatUptime(process.uptime()),
    usedMemMB: usedMB,
    freeMemMB: freeMB,
    totalMemMB: totalMB,
    ramPct,
    cpuCores: cores,
    cpuPct,
    cpuModel: cpuModel.trim(),
    load1m: Number(load.toFixed(2)),
    platform: `${os.platform()} (${os.arch()})`,
    hostname: os.hostname(),
    nodeVersion: process.version,
    port: PORT,
    totalRequests,
    startedAt: STARTED_AT.toISOString(),
    logs: accessLogs.slice(0, 14),
    files: getSafeFiles(),
    interfaces: getInterfaces(),
    pm2: cachedPm2,
  };
}

function pushLog(req) {
  if (req.url === "/health") return;
  totalRequests += 1;
  const now = new Date().toTimeString().slice(0, 8);
  const ip =
    req.headers["cf-connecting-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.socket.remoteAddress ||
    "127.0.0.1";
  const cleanIp = String(ip).split(",")[0].trim().replace(/^::ffff:/, "");
  const line = `[${now}] ${req.method} ${req.url} • 200 OK • ${cleanIp}`;
  accessLogs.unshift(line);
  if (accessLogs.length > 20) accessLogs.pop();
  console.log(`\x1b[36m[YuuDev | FB: Tri Wahyudi]\x1b[0m ${line}`);
}

const server = http.createServer((req, res) => {
  pushLog(req);

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(getStats()));
    return;
  }

  const st = getStats();
  const initialJson = JSON.stringify(st).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>YuuDev Panel | FB: Tri Wahyudi</title>
  <style>
    :root {
      color-scheme: dark;
      --bg-app: #0d1117;
      --bg-nav: #131a24;
      --bg-card: #161f2c;
      --bg-card-inner: #1d2838;
      --bg-term: #090c12;
      --border: #263245;
      --text: #e2e8f0;
      --muted: #8b9bb4;
      --indigo: #3b82f6;
      --cyan: #38bdf8;
      --emerald: #10b981;
      scrollbar-color: #334155 #0d1117;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg-app);
      color: var(--text);
      font-family: Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      display: flex;
      flex-direction: column;
    }
    .navbar {
      min-height: 58px;
      background: var(--bg-nav);
      border-bottom: 1px solid var(--border);
      padding: 8px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .nav-left { display: flex; align-items: center; gap: 14px; min-width: 0; }
    .logo-box {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-weight: 800;
      font-size: 16px;
      letter-spacing: .02em;
      color: #fff;
      white-space: nowrap;
    }
    .logo-mark {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: linear-gradient(135deg, #2563eb, #06b6d4);
      display: grid;
      place-items: center;
      font-size: 16px;
      box-shadow: 0 0 18px rgba(56, 189, 248, .35);
    }
    .crumb {
      color: var(--muted);
      font-size: 13px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .crumb b { color: var(--text); font-weight: 600; }
    @media (max-width: 680px) { .crumb { display: none; } }

    .nav-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .wm-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 8px;
      background: rgba(16, 185, 129, .14);
      border: 1px solid rgba(16, 185, 129, .45);
      font-size: 12px;
      font-weight: 700;
      color: #a7f3d0;
      white-space: nowrap;
    }
    .powered-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 8px;
      background: rgba(59, 130, 246, .14);
      border: 1px solid rgba(56, 189, 248, .45);
      font-size: 12px;
      font-weight: 700;
      color: #bae6fd;
      letter-spacing: .03em;
      white-space: nowrap;
    }
    .powered-pill b { color: var(--cyan); }

    .subnav-wrap {
      background: #101620;
      border-bottom: 1px solid var(--border);
      padding: 0 20px;
    }
    .tablist {
      display: flex;
      gap: 4px;
      overflow-x: auto;
      max-width: 1280px;
      margin: 0 auto;
    }
    [role="tab"] {
      position: relative;
      background: transparent;
      border: 0;
      color: var(--muted);
      font: inherit;
      font-size: 13.5px;
      font-weight: 600;
      padding: 13px 16px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex: none;
      transition: color .15s ease;
    }
    [role="tab"]:hover { color: var(--text); }
    [role="tab"][aria-selected="true"] { color: #fff; }
    [role="tab"][aria-selected="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0 0;
      border-block-end: 2.5px solid var(--cyan);
    }

    .container {
      width: 100%;
      max-width: 1280px;
      margin: 0 auto;
      padding: 20px;
      flex: 1;
    }
    .server-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      margin-bottom: 18px;
    }
    .server-title { display: flex; flex-direction: column; gap: 4px; }
    .server-title h1 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      color: #f8fafc;
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 700;
      padding: 3px 10px;
      border-radius: 999px;
      background: rgba(16, 185, 129, .15);
      border: 1px solid rgba(16, 185, 129, .45);
      color: #6ee7b7;
    }
    .dot-pulse {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 8px var(--emerald);
    }
    .server-sub { font-size: 13px; color: var(--muted); }
    .action-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn {
      border: 1px solid transparent;
      border-radius: 7px;
      padding: 9px 14px;
      font: inherit;
      font-size: 13px;
      font-weight: 700;
      color: #fff;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: filter .15s ease, transform .1s ease;
    }
    .btn:hover { filter: brightness(1.12); }
    .btn:active { transform: translateY(1px); }
    .btn-primary { background: #2563eb; }
    .btn-emerald { background: #059669; }
    .btn-slate { background: #1e293b; border-color: #334155; color: #e2e8f0; }

    .console-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 330px;
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 960px) {
      .console-grid { grid-template-columns: 1fr; }
    }

    .terminal-card {
      background: var(--bg-term);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      box-shadow: 0 12px 32px rgba(0, 0, 0, .45);
    }
    .terminal-output {
      height: 435px;
      overflow-y: auto;
      padding: 14px 16px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 13px;
      line-height: 1.6;
      color: #cbd5e1;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .t-daemon { color: #94a3b8; }
    .t-cyan { color: #38bdf8; }
    .t-green { color: #34d399; }
    .t-cmd { color: #a78bfa; }
    .terminal-input-row {
      display: flex;
      align-items: center;
      gap: 8px;
      background: #121722;
      border-top: 1px solid var(--border);
      padding: 10px 14px;
      font-family: ui-monospace, Consolas, monospace;
    }
    .prompt-chev { color: var(--cyan); font-weight: 800; font-size: 14px; }
    .terminal-input-row input {
      flex: 1;
      background: transparent;
      border: 0;
      outline: 0;
      color: #f8fafc;
      font: inherit;
      font-size: 13.5px;
    }
    .terminal-input-row input::placeholder { color: #64748b; }

    .stats-col { display: flex; flex-direction: column; gap: 12px; }
    .stat-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .stat-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .stat-label {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: .06em;
      color: var(--muted);
    }
    .stat-val {
      font-family: ui-monospace, Consolas, monospace;
      font-size: 15px;
      font-weight: 700;
      color: #f8fafc;
    }
    .spark-wrap {
      height: 46px;
      width: 100%;
      background: var(--bg-term);
      border: 1px solid #1e293b;
      border-radius: 6px;
      overflow: hidden;
    }
    .spark-wrap svg { width: 100%; height: 100%; display: block; }
    .copy-addr {
      cursor: pointer;
      background: var(--bg-card-inner);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 7px 10px;
      font-family: ui-monospace, Consolas, monospace;
      font-size: 12.5px;
      color: var(--cyan);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      width: 100%;
      text-align: left;
    }
    .copy-addr:hover { border-color: var(--cyan); }

    .panel-box {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 18px 20px;
      overflow-x: auto;
    }
    .panel-title {
      margin: 0 0 14px;
      font-size: 16px;
      font-weight: 700;
      color: #f8fafc;
    }
    table.ptero-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13.5px;
    }
    table.ptero-table th {
      text-align: left;
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: .06em;
      color: var(--muted);
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
    }
    table.ptero-table td {
      padding: 11px 12px;
      border-bottom: 1px solid rgba(38, 50, 69, .6);
      font-family: ui-monospace, Consolas, monospace;
    }
    .code-box {
      background: var(--bg-term);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
      font-family: ui-monospace, Consolas, monospace;
      font-size: 13px;
      color: #86efac;
      overflow-x: auto;
      margin: 8px 0 14px;
    }

    .footer {
      border-top: 1px solid var(--border);
      background: var(--bg-nav);
      padding: 13px 20px;
      font-size: 12.5px;
      color: var(--muted);
    }
    .footer-in {
      max-width: 1280px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .footer-in b { color: var(--cyan); }
  </style>
</head>
<body>
  <header class="navbar">
    <div class="nav-left">
      <div class="logo-box">
        <span class="logo-mark">⚡</span>
        <span>YuuDev Panel</span>
      </div>
      <div class="crumb">/ Servers / <b>hp-bekas-node-01</b></div>
    </div>
    <div class="nav-right">
      <div class="wm-pill">📘 FB : Tri Wahyudi</div>
      <div class="powered-pill">POWERED BY <b>YuuDev</b></div>
    </div>
  </header>

  <nav class="subnav-wrap" aria-label="Server navigation">
    <div class="tablist" role="tablist" aria-label="Server sections">
      <button type="button" role="tab" id="tab-console" aria-selected="true" data-tab="console">▶ Console</button>
      <button type="button" role="tab" id="tab-processes" aria-selected="false" data-tab="processes">🧩 Processes (PM2)</button>
      <button type="button" role="tab" id="tab-files" aria-selected="false" data-tab="files">📁 Files</button>
      <button type="button" role="tab" id="tab-network" aria-selected="false" data-tab="network">🌐 Network</button>
      <button type="button" role="tab" id="tab-startup" aria-selected="false" data-tab="startup">⚙️ Startup</button>
    </div>
  </nav>

  <main class="container">
    <div class="server-header">
      <div class="server-title">
        <h1>
          <span>hp-bekas-server-01</span>
          <span class="status-badge"><span class="dot-pulse"></span> <span id="hdrStatus">Online</span></span>
        </h1>
        <div class="server-sub">Read-Only Live Telemetry • ${st.platform} • Node ${st.nodeVersion} • FB: Tri Wahyudi</div>
      </div>
      <div class="action-group">
        <button type="button" class="btn btn-primary" id="btnPing">⚡ Ping Latency</button>
        <button type="button" class="btn btn-emerald" id="btnRefresh">↻ Refresh Stats</button>
        <button type="button" class="btn btn-slate" id="btnCopyTop">📋 Copy URL</button>
      </div>
    </div>

    <!-- TAB 1: CONSOLE -->
    <section role="tabpanel" id="panel-console" aria-labelledby="tab-console" tabindex="0">
      <div class="console-grid">
        <div class="terminal-card">
          <div class="terminal-output" id="termOut"></div>
          <form class="terminal-input-row" id="cmdForm">
            <span class="prompt-chev">&gt;_</span>
            <input type="text" id="cmdInput" placeholder="Ketik perintah (help, status, pm2, neofetch, free, ping, clear)..." autocomplete="off">
          </form>
        </div>

        <aside class="stats-col">
          <div class="stat-card">
            <div class="stat-top">
              <span class="stat-label">Public / Local URL</span>
              <span class="stat-label" id="copyHint">Click to copy</span>
            </div>
            <button type="button" class="copy-addr" id="copyHostBtn">
              <span id="hostAddr">localhost:${st.port}</span>
              <span>📋</span>
            </button>
          </div>

          <div class="stat-card">
            <div class="stat-top">
              <span class="stat-label">Uptime</span>
              <span class="stat-val" id="uptimeVal">${st.uptimeFormatted}</span>
            </div>
            <div class="stat-top">
              <span class="stat-label">Arch / Cores</span>
              <span class="stat-val" style="font-size:13px;color:#94a3b8">${st.platform} • ${st.cpuCores}c</span>
            </div>
          </div>

          <div class="stat-card">
            <div class="stat-top">
              <span class="stat-label">CPU Load</span>
              <span class="stat-val" id="cpuVal">${st.cpuPct}% (load ${st.load1m})</span>
            </div>
            <div class="spark-wrap" id="cpuSpark"></div>
          </div>

          <div class="stat-card">
            <div class="stat-top">
              <span class="stat-label">Memory</span>
              <span class="stat-val" id="ramVal">${st.usedMemMB} / ${st.totalMemMB} MB</span>
            </div>
            <div class="spark-wrap" id="ramSpark"></div>
          </div>

          <div class="stat-card">
            <div class="stat-top">
              <span class="stat-label">Network Inbound</span>
              <span class="stat-val" id="netVal">${st.totalRequests} Hits</span>
            </div>
            <div class="spark-wrap" id="netSpark"></div>
          </div>
        </aside>
      </div>
    </section>

    <!-- TAB 2: PM2 PROCESSES -->
    <section role="tabpanel" id="panel-processes" aria-labelledby="tab-processes" hidden>
      <div class="panel-box">
        <h2 class="panel-title">🧩 Active Processes (PM2 / Node Runtime)</h2>
        <table class="ptero-table">
          <thead><tr><th>Name</th><th>Status</th><th>Mode</th><th>PID</th><th>CPU</th><th>Memory</th><th>Restarts</th></tr></thead>
          <tbody id="pm2Tbody"></tbody>
        </table>
      </div>
    </section>

    <!-- TAB 3: FILES -->
    <section role="tabpanel" id="panel-files" aria-labelledby="tab-files" hidden>
      <div class="panel-box">
        <h2 class="panel-title">📁 File Manager (/home/hp-bekas-jadi-server)</h2>
        <table class="ptero-table">
          <thead><tr><th>Name</th><th>Size</th><th>Last Modified</th></tr></thead>
          <tbody id="filesTbody"></tbody>
        </table>
      </div>
    </section>

    <!-- TAB 4: NETWORK -->
    <section role="tabpanel" id="panel-network" aria-labelledby="tab-network" hidden>
      <div class="panel-box">
        <h2 class="panel-title">🌐 Allocations &amp; Network Interfaces</h2>
        <table class="ptero-table">
          <thead><tr><th>Interface</th><th>IPv4 Address</th><th>Port</th><th>Visibility</th></tr></thead>
          <tbody id="netTbody"></tbody>
        </table>
        <div class="code-box">cloudflared tunnel --protocol http2 --url http://localhost:${st.port}</div>
      </div>
    </section>

    <!-- TAB 5: STARTUP -->
    <section role="tabpanel" id="panel-startup" aria-labelledby="tab-startup" hidden>
      <div class="panel-box">
        <h2 class="panel-title">⚙️ Startup Command &amp; Termux Keep-Alive</h2>
        <div style="font-size:13px;color:var(--muted)">Startup Invocation</div>
        <div class="code-box">pm2 start app.js --name hp-server &amp;&amp; pm2 save</div>
        <div style="font-size:13px;color:var(--muted)">Anti-Kill Android (Wake Lock + Battery Unrestricted)</div>
        <div class="code-box">termux-wake-lock &amp;&amp; pm2 logs hp-server</div>
        <div style="font-size:13px;color:var(--muted)">Environment &amp; Credits</div>
        <div class="code-box">NODE=${st.nodeVersion} | PORT=${st.port} | POWERED_BY=YuuDev | FB=Tri Wahyudi</div>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="footer-in">
      <span>⚡ <b>POWERED BY YuuDev</b> • 📘 <b>FB : Tri Wahyudi</b> — Termux + PM2 + Cloudflare Tunnel (~3 Watt)</span>
      <span>Node ${st.nodeVersion} • ${st.platform}</span>
    </div>
  </footer>

  <script>
    const initStats = ${initialJson};
    let latestStats = initStats;
    const cpuHist = Array(18).fill(initStats.cpuPct);
    const ramHist = Array(18).fill(initStats.ramPct);
    const netHist = Array(18).fill(initStats.totalRequests);
    const customCmdLines = [];
    let lastLogSet = new Set();

    const termOut = document.getElementById("termOut");
    const hostAddr = document.getElementById("hostAddr");
    hostAddr.textContent = location.host + " (:" + initStats.port + ")";

    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const panels = [...document.querySelectorAll('[role="tabpanel"]')];
    tabs.forEach((t) => {
      t.addEventListener("click", () => {
        const key = t.dataset.tab;
        tabs.forEach((b) => b.setAttribute("aria-selected", String(b === t)));
        panels.forEach((p) => { p.hidden = p.id !== "panel-" + key; });
      });
    });

    function appendLine(cls, text) {
      const div = document.createElement("div");
      div.className = cls;
      div.textContent = text;
      termOut.appendChild(div);
      termOut.scrollTop = termOut.scrollHeight;
    }

    function printBootBanner(st) {
      termOut.replaceChildren();
      appendLine("t-daemon", "[YuuDev Daemon]: Initializing read-only Termux server telemetry...");
      appendLine("t-cyan", "container@yuudev~ pm2 start app.js --name hp-server");
      appendLine("t-green", "⚡ POWERED BY YuuDev | 📘 FB : Tri Wahyudi | Listening 0.0.0.0:" + st.port);
      appendLine("t-daemon", "Ketik 'help' di bawah (help, status, pm2, neofetch, free, ping, clear).");
      lastLogSet = new Set();
      for (const line of [...st.logs].reverse()) {
        lastLogSet.add(line);
        appendLine("t-green", "[HTTP] " + line);
      }
      for (const c of customCmdLines) appendLine(c.cls, c.text);
    }

    function renderSpark(elId, series, stroke, fill, maxVal) {
      const el = document.getElementById(elId);
      const w = 300, h = 46;
      const hi = Math.max(maxVal || 100, ...series, 1);
      const pts = series.map((v, i) => {
        const x = (i / Math.max(1, series.length - 1)) * w;
        const y = h - 4 - (Math.min(hi, v) / hi) * (h - 10);
        return x.toFixed(1) + "," + y.toFixed(1);
      });
      const poly = pts.join(" ");
      const area = "0," + h + " " + poly + " " + w + "," + h;
      el.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
        '<polygon points="' + area + '" fill="' + fill + '"/>' +
        '<polyline points="' + poly + '" fill="none" stroke="' + stroke + '" stroke-width="2.2" stroke-linejoin="round"/>' +
        '</svg>';
    }

    function populateTables(st) {
      const pBody = document.getElementById("pm2Tbody");
      pBody.replaceChildren();
      for (const p of st.pm2 || []) {
        const tr = document.createElement("tr");
        const cells = [p.name, "✅ " + p.status, p.mode, String(p.pid), p.cpu + "%", p.memMB + " MB", String(p.restarts)];
        for (const val of cells) {
          const td = document.createElement("td"); td.textContent = val; tr.appendChild(td);
        }
        pBody.appendChild(tr);
      }

      const fBody = document.getElementById("filesTbody");
      fBody.replaceChildren();
      for (const f of st.files || []) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td"); td1.textContent = (f.isDir ? "📁 " : "📄 ") + f.name;
        const td2 = document.createElement("td"); td2.textContent = f.isDir ? "-" : f.size + " B";
        const td3 = document.createElement("td"); td3.textContent = f.modified;
        tr.append(td1, td2, td3); fBody.appendChild(tr);
      }

      const nBody = document.getElementById("netTbody");
      nBody.replaceChildren();
      for (const n of st.interfaces || []) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td"); td1.textContent = n.iface;
        const td2 = document.createElement("td"); td2.textContent = n.address;
        const td3 = document.createElement("td"); td3.textContent = String(st.port);
        const td4 = document.createElement("td"); td4.textContent = n.internal ? "Localhost" : "LAN / Wi-Fi";
        tr.append(td1, td2, td3, td4); nBody.appendChild(tr);
      }
    }

    printBootBanner(initStats);
    populateTables(initStats);
    renderSpark("cpuSpark", cpuHist, "#38bdf8", "rgba(56,189,248,0.18)", 100);
    renderSpark("ramSpark", ramHist, "#10b981", "rgba(16,185,129,0.18)", 100);
    renderSpark("netSpark", netHist, "#a78bfa", "rgba(167,139,250,0.18)", Math.max(10, initStats.totalRequests + 5));

    async function doPing(fromBtn) {
      const t0 = performance.now();
      await pollStats();
      const ms = Math.max(1, Math.round(performance.now() - t0));
      const msg = "[YuuDev Ping]: 200 OK (" + ms + " ms) • RAM " + latestStats.ramPct + "% • Uptime " + latestStats.uptimeFormatted;
      if (fromBtn) customCmdLines.push({ cls: "t-cyan", text: msg });
      appendLine("t-cyan", msg);
      return ms;
    }

    document.getElementById("cmdForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = document.getElementById("cmdInput");
      const raw = inp.value.trim();
      if (!raw) return;
      inp.value = "";
      const cmd = raw.toLowerCase();
      const pushOut = (cls, text) => { customCmdLines.push({ cls, text }); appendLine(cls, text); };
      pushOut("t-cmd", "container@yuudev~ " + raw);
      if (cmd === "clear") {
        customCmdLines.length = 0;
        printBootBanner(latestStats);
      } else if (cmd === "help") {
        pushOut("t-cyan", "Commands: help, status, pm2, neofetch, free, uptime, ping, clear");
      } else if (cmd === "ping") {
        await doPing(true);
      } else if (cmd === "pm2") {
        for (const p of latestStats.pm2 || []) {
          pushOut("t-green", "PM2 [" + p.name + "] status=" + p.status + " pid=" + p.pid + " mem=" + p.memMB + "MB mode=" + p.mode);
        }
      } else if (cmd === "status" || cmd === "uptime") {
        pushOut("t-green", "Status: " + latestStats.status + " | Uptime: " + latestStats.uptimeFormatted + " | Hits: " + latestStats.totalRequests);
      } else if (cmd === "free" || cmd === "free -m") {
        pushOut("t-green", "Mem: " + latestStats.totalMemMB + "MB total | " + latestStats.usedMemMB + "MB used | " + latestStats.freeMemMB + "MB free (" + latestStats.ramPct + "%)");
      } else if (cmd === "neofetch" || cmd === "yuudev") {
        pushOut("t-cyan", "⚡ POWERED BY YuuDev | FB: Tri Wahyudi | Host: " + latestStats.platform + " | CPU: " + latestStats.cpuModel + " (" + latestStats.cpuCores + "c) | Node: " + latestStats.nodeVersion);
      } else {
        pushOut("t-daemon", "Command '" + raw + "' tidak dikenal. Ketik 'help'.");
      }
    });

    document.getElementById("btnPing").addEventListener("click", () => doPing(true));
    document.getElementById("btnRefresh").addEventListener("click", async () => {
      await pollStats();
      populateTables(latestStats);
      const msg = "[YuuDev Monitor]: Telemetry & PM2 tables refreshed (" + latestStats.totalRequests + " total hits).";
      customCmdLines.push({ cls: "t-green", text: msg });
      appendLine("t-green", msg);
    });

    async function copyUrl() {
      try { await navigator.clipboard.writeText(location.origin); } catch {}
      document.getElementById("copyHint").textContent = "Copied!";
      document.getElementById("btnCopyTop").textContent = "✓ URL Copied";
      setTimeout(() => {
        document.getElementById("copyHint").textContent = "Click to copy";
        document.getElementById("btnCopyTop").textContent = "📋 Copy URL";
      }, 1800);
    }
    document.getElementById("copyHostBtn").addEventListener("click", copyUrl);
    document.getElementById("btnCopyTop").addEventListener("click", copyUrl);

    async function pollStats() {
      try {
        const res = await fetch("/health", { cache: "no-store" });
        const d = await res.json();
        latestStats = d;
        document.getElementById("uptimeVal").textContent = d.uptimeFormatted;
        document.getElementById("cpuVal").textContent = d.cpuPct + "% (load " + d.load1m + ")";
        document.getElementById("ramVal").textContent = d.usedMemMB + " / " + d.totalMemMB + " MB (" + d.ramPct + "%)";
        document.getElementById("netVal").textContent = d.totalRequests + " Hits";

        cpuHist.push(d.cpuPct); if (cpuHist.length > 18) cpuHist.shift();
        ramHist.push(d.ramPct); if (ramHist.length > 18) ramHist.shift();
        netHist.push(d.totalRequests); if (netHist.length > 18) netHist.shift();

        renderSpark("cpuSpark", cpuHist, "#38bdf8", "rgba(56,189,248,0.18)", 100);
        renderSpark("ramSpark", ramHist, "#10b981", "rgba(16,185,129,0.18)", 100);
        renderSpark("netSpark", netHist, "#a78bfa", "rgba(167,139,250,0.18)", Math.max(10, ...netHist));
        populateTables(d);

        for (const line of [...d.logs].reverse()) {
          if (!lastLogSet.has(line)) {
            lastLogSet.add(line);
            appendLine("t-green", "[HTTP] " + line);
          }
        }
      } catch {}
    }
    setInterval(pollStats, 2500);
  </script>
</body>
</html>`;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("\x1b[36m" + BANNER_LINES.join("\n") + "\x1b[0m");
});
