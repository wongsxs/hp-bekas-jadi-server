#!/data/data/com.termux/files/usr/bin/bash
set -e

echo "=== Setup HP Bekas Jadi Server Mini 24 Jam ==="
pkg update -y && pkg upgrade -y -o Dpkg::Options::="--force-confnew"
pkg install -y nodejs python git cloudflared termux-api

echo "Menginstall PM2 process manager..."
npm install -g pm2

echo "Mengaktifkan Termux Wake Lock agar CPU tidak sleep..."
termux-wake-lock || true

echo "Menjalankan server contoh via PM2..."
pm2 start app.js --name hp-server
pm2 save

echo ""
echo "Server aktif di http://localhost:3000"
echo "Langkah terakhir agar bisa diakses online HTTPS dari luar rumah:"
echo "  cloudflared tunnel --url http://localhost:3000"
