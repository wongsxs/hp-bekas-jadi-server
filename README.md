# ⚡ HP Bekas Jadi Server Mini 24 Jam (Termux + PM2 + Cloudflare Tunnel)

Jalankan website portofolio, API Express/FastAPI, atau bot Telegram 24 jam nonstop modal listrik ~3 Watt tanpa bayar sewa VPS bulanan.

## 📦 File di Repo Ini
- `setup_server.sh` — skrip instalasi Node.js, Python, PM2, dan Cloudflare Tunnel di Termux.
- `app.js` — contoh web server & endpoint `/health` siap pakai.

## 🚀 Cara Setup

### 1. Install Termux dari F-Droid
Gunakan Termux versi terbaru dari [f-droid.org](https://f-droid.org) (bukan Play Store).

### 2. Jalankan Setup Otomatis
```bash
pkg update -y && pkg upgrade -y -o Dpkg::Options::="--force-confnew"
pkg install -y git
git clone https://github.com/wongsxs/hp-bekas-jadi-server.git
cd hp-bekas-jadi-server
chmod +x setup_server.sh
./setup_server.sh
```

Cek status server:
```bash
pm2 status
pm2 logs hp-server
```

### 3. Matikan Optimasi Baterai Android
Buka **Settings → Apps → Termux → Battery → Unrestricted / Don't optimize**, lalu pastikan **Wake Lock** di Termux aktif (`Acquire wakelock` di notifikasi Termux).

### 4. Online-kan ke Internet (HTTPS Gratis)
- **Quick Test (tanpa domain):**
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```
- **Domain Pribadi Permanen (Zero Trust):** hubungkan token tunnel Cloudflare Zero Trust (`cloudflared service install <TOKEN>`) atau pakai Tailscale Funnel.
