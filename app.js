/**
 * Contoh Server Mini Node.js untuk HP Bekas (Termux + PM2 + Cloudflare Tunnel).
 * Tanpa dependensi eksternal — langsung jalan dengan `node app.js` atau `pm2 start app.js`.
 */

const http = require("node:http");
const os = require("node:os");

const PORT = Number(process.env.PORT || 3000);

function formatUptime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${h}j ${m}m ${s}d`;
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        status: "online",
        uptimeSeconds: Math.floor(process.uptime()),
        freeMemMB: Math.round(os.freemem() / 1024 / 1024),
        totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
        platform: `${os.platform()} ${os.arch()}`,
      }),
    );
    return;
  }

  const freeMB = Math.round(os.freemem() / 1024 / 1024);
  const totalMB = Math.round(os.totalmem() / 1024 / 1024);
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>HP Bekas Server Mini</title>
  <style>
    body{margin:0;background:#090d16;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh}
    .box{background:#111827;border:2px solid #22c55e;border-radius:20px;padding:28px;max-width:440px;width:90%;box-shadow:0 0 40px rgba(34,197,94,.2)}
    h1{margin:0 0 8px;font-size:24px;color:#4ade80}
    .stat{margin-top:14px;padding:12px;border-radius:12px;background:#0f172a;font-family:monospace;font-size:14px;line-height:1.7}
  </style>
</head>
<body>
  <div class="box">
    <h1>⚡ HP Server Online 24 Jam!</h1>
    <div>Berjalan dari Termux + PM2 modal listrik ~3 Watt.</div>
    <div class="stat">
      <div>Status  : ONLINE ✅</div>
      <div>Uptime  : ${formatUptime(process.uptime())}</div>
      <div>RAM     : ${totalMB - freeMB} MB / ${totalMB} MB</div>
      <div>Arsitek : ${os.platform()} (${os.arch()})</div>
      <div>Port    : ${PORT}</div>
    </div>
  </div>
</body>
</html>`;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server mini HP aktif di http://localhost:${PORT}`);
});
