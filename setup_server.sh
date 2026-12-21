#!/data/data/com.termux/files/usr/bin/bash
set -e

echo "=== Setup HP Bekas Jadi Server Mini 24 Jam ==="
pkg update -y && pkg upgrade -y -o Dpkg::Options::="--force-confnew"
pkg install -y nodejs python git cloudflared termux-api

echo "Menginstall PM2 process manager..."
npm install -g pm2

echo "Mengaktifkan Termux Wake Lock agar CPU tidak sleep..."
termux-wake-lock || true

echo "Menjalankan server via PM2..."
pm2 delete hp-server >/dev/null 2>&1 || true
pm2 start app.js --name hp-server
pm2 save

echo ""
echo "=================================================="
echo "  ⚡ POWERED BY YuuDev • SERVER AKTIF PORT 3000  "
echo "  📘 FB : Tri Wahyudi                             "
echo "=================================================="
echo "Buka panel lokal: http://localhost:3000"
echo "Jalankan tunnel HTTPS:"
echo "  cloudflared tunnel --protocol http2 --url http://localhost:3000"
