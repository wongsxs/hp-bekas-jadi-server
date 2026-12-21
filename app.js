/**
 * YuuDev Mini Server Panel — Node.js Server untuk HP Bekas (Termux + PM2 + Cloudflare Tunnel).
 * Tanpa dependensi eksternal — langsung jalan dengan `node app.js` atau `pm2 start app.js`.
 */

const http = require("node:http");
const os = require("node:os");

const PORT = Number(process.env.PORT || 3000);
const STARTED_AT = new Date();
let totalRequests = 0;
const accessLogs = [];

const BANNER_LINES = [
  "╔══════════════════════════════════════════════════════════════╗",
  "║   ⚡ YuuDev MINI SERVER PANEL • HP BEKAS 24 JAM              ║",
  "║   🚀 POWERED BY YuuDev (Termux + PM2 + Cloudflare Tunnel)    ║",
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
  return d > 0 ? `${d}h ${h}j ${m}m ${s}d` : `${h}j ${m}m ${s}d`;
}

function getStats() {
  const totalMB = Math.round(os.totalmem() / 1024 / 1024);
  const freeMB = Math.round(os.freemem() / 1024 / 1024);
  const usedMB = Math.max(0, totalMB - freeMB);
  const ramPct = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;
  const load = os.loadavg ? os.loadavg()[0] : 0;
  return {
    poweredBy: "YuuDev",
    status: "ONLINE",
    uptimeSeconds: Math.floor(process.uptime()),
    uptimeFormatted: formatUptime(process.uptime()),
    usedMemMB: usedMB,
    freeMemMB: freeMB,
    totalMemMB: totalMB,
    ramPct,
    cpuCores: os.cpus().length || 1,
    load1m: Number(load.toFixed(2)),
    platform: `${os.platform()} (${os.arch()})`,
    nodeVersion: process.version,
    port: PORT,
    totalRequests,
    startedAt: STARTED_AT.toISOString(),
    logs: accessLogs.slice(0, 8),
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
    "local";
  const line = `[${now}] ${req.method} ${req.url} • ${String(ip).split(",")[0].trim()}`;
  accessLogs.unshift(line);
  if (accessLogs.length > 15) accessLogs.pop();
  console.log(`\x1b[36m[YuuDev]\x1b[0m ${line}`);
}

const server = http.createServer((req, res) => {
  pushLog(req);

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(getStats()));
    return;
  }

  const st = getStats();
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>YuuDev Panel — HP Bekas Server</title>
  <style>
    :root{
      --bg:#060a13;--card:#0c1322;--panel:#080e1a;--border:#1e293b;
      --green:#22c55e;--cyan:#38bdf8;--text:#e2e8f0;--muted:#94a3b8;
    }
    *{box-sizing:border-box}
    body{
      margin:0;min-height:100vh;color:var(--text);
      font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
      background:
        radial-gradient(circle at 20% 10%, rgba(56,189,248,.14), transparent 40%),
        radial-gradient(circle at 80% 90%, rgba(34,197,94,.14), transparent 40%),
        var(--bg);
      display:flex;justify-content:center;align-items:center;padding:20px;
    }
    .shell{
      width:min(94vw, 720px);
      background:var(--card);
      border:1.5px solid rgba(56,189,248,.45);
      border-radius:22px;padding:24px;
      box-shadow:0 0 54px rgba(56,189,248,.16), 0 24px 60px rgba(0,0,0,.65);
    }
    .topbar{
      display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;
      padding-bottom:16px;border-bottom:1px solid var(--border);
    }
    .brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:21px;letter-spacing:.02em}
    .brand span.tag{
      background:linear-gradient(135deg,#38bdf8,#22c55e);color:#031522;
      font-size:12px;font-weight:900;padding:4px 10px;border-radius:999px;letter-spacing:.06em;
    }
    .live{
      display:inline-flex;align-items:center;gap:8px;
      padding:6px 14px;border-radius:999px;font-size:13px;font-weight:700;
      background:rgba(6,78,59,.55);border:1.5px solid var(--green);color:#86efac;
    }
    .dot{width:9px;height:9px;border-radius:50%;background:var(--green);box-shadow:0 0 10px var(--green)}
    .grid{
      display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-top:16px;
    }
    .metric{
      background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:14px 16px;
    }
    .metric .label{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
    .metric .val{margin-top:6px;font-size:20px;font-weight:800;color:#f8fafc;font-family:ui-monospace,Consolas,monospace}
    .barWrap{margin-top:10px;height:8px;border-radius:999px;background:#1e293b;overflow:hidden}
    .barFill{height:100%;background:linear-gradient(90deg,#38bdf8,#22c55e);transition:width .4s ease}
    .term{
      margin-top:16px;background:#050811;border:1px solid #1e293b;border-radius:14px;overflow:hidden;
    }
    .termHead{
      display:flex;align-items:center;justify-content:space-between;
      padding:9px 14px;background:#0b1220;border-bottom:1px solid #1e293b;
      font-family:ui-monospace,Consolas,monospace;font-size:12px;color:var(--muted);
    }
    .dots{display:flex;gap:6px}
    .dots i{display:block;width:10px;height:10px;border-radius:50%}
    .termBody{
      padding:12px 14px;font-family:ui-monospace,Consolas,monospace;font-size:13px;
      line-height:1.65;color:#86efac;min-height:110px;max-height:180px;overflow-y:auto;
    }
    .termLine.dim{color:#38bdf8}
    .footer{
      margin-top:18px;padding-top:14px;border-top:1px solid var(--border);
      display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;
      font-size:13px;color:var(--muted);
    }
    .powered{
      font-weight:800;color:#f8fafc;letter-spacing:.04em;
      padding:6px 14px;border-radius:10px;
      background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.4);
    }
    .powered b{color:#38bdf8}
  </style>
</head>
<body>
  <main class="shell">
    <div class="topbar">
      <div class="brand">
        <span>⚡ YuuDev SERVER PANEL</span>
        <span class="tag">ANDROID ARM64</span>
      </div>
      <div class="live"><span class="dot"></span> <span id="st">ONLINE • PORT ${st.port}</span></div>
    </div>

    <div class="grid">
      <div class="metric">
        <div class="label">Uptime Server</div>
        <div class="val" id="uptime">${st.uptimeFormatted}</div>
      </div>
      <div class="metric">
        <div class="label">Penggunaan RAM</div>
        <div class="val" id="ramText">${st.usedMemMB} / ${st.totalMemMB} MB (${st.ramPct}%)</div>
        <div class="barWrap"><div class="barFill" id="ramBar" style="width:${st.ramPct}%"></div></div>
      </div>
      <div class="metric">
        <div class="label">CPU &amp; Traffic</div>
        <div class="val" id="traffic">${st.cpuCores} Core • ${st.totalRequests} Hit</div>
      </div>
    </div>

    <section class="term">
      <div class="termHead">
        <div class="dots"><i style="background:#ef4444"></i><i style="background:#facc15"></i><i style="background:#22c55e"></i></div>
        <span>termux@hp-server:~/hp-bekas-jadi-server (LIVE LOG)</span>
      </div>
      <div class="termBody" id="logBox">
        <div class="termLine dim">$ pm2 status hp-server → ONLINE (${st.platform} | Node ${st.nodeVersion})</div>
      </div>
    </section>

    <footer class="footer">
      <span>Daya ~3 Watt • Termux + PM2 + Cloudflare Tunnel</span>
      <div class="powered">⚡ POWERED BY <b>YuuDev</b></div>
    </footer>
  </main>

  <script>
    const logBox = document.getElementById("logBox");
    async function refreshPanel() {
      try {
        const r = await fetch("/health", { cache: "no-store" });
        const d = await r.json();
        document.getElementById("uptime").textContent = d.uptimeFormatted;
        document.getElementById("ramText").textContent = d.usedMemMB + " / " + d.totalMemMB + " MB (" + d.ramPct + "%)";
        document.getElementById("ramBar").style.width = d.ramPct + "%";
        document.getElementById("traffic").textContent = d.cpuCores + " Core • " + d.totalRequests + " Hit";
        const base = "$ pm2 status hp-server -> ONLINE (" + d.platform + " | Node " + d.nodeVersion + ")";
        logBox.replaceChildren();
        const head = document.createElement("div");
        head.className = "termLine dim";
        head.textContent = base;
        logBox.appendChild(head);
        for (const row of d.logs) {
          const el = document.createElement("div");
          el.className = "termLine";
          el.textContent = "> " + row;
          logBox.appendChild(el);
        }
      } catch {}
    }
    refreshPanel();
    setInterval(refreshPanel, 2500);
  </script>
</body>
</html>`;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("\x1b[36m" + BANNER_LINES.join("\n") + "\x1b[0m");
});
