# Panduan CI/CD Auto-Deploy — WidatraOne SCADA Platform

Sistem CI/CD ini dirancang khusus untuk server produksi on-premise/intranet (**tanpa perlu membuka port SSH publik**) dengan dukungan deteksi otomatis runtime (**Docker Compose / PM2 / systemd / aaPanel Nginx**), pengecekan kesehatan backend (`healthcheck`), dan **auto-rollback** bila deploy gagal.

---

## Arsitektur Alur Update Otomatis

```
git push origin main
   ├──► GitHub Actions CI (.github/workflows/ci.yml)
   │      • Typecheck Backend & Frontend + Verifikasi Build
   │
   └──► Trigger Deploy ke Server (Pilih salah satu opsi di bawah):
          • Opsi 1 (Rekomendasi Zero-Config): Auto-Pull 60 Detik (systemd timer)
          • Opsi 2 (Instant via GitHub Actions): Self-Hosted Runner (cd-deploy.yml)
          • Opsi 3 (Instant via HTTPS): GitHub Webhook Listener (webhook-server.mjs)
                    │
                    ▼
           deploy/auto-deploy.sh
             1. Lock flock (cegah tabrakan deploy)
             2. git fetch & git reset --hard origin/main (tanpa menyentuh .env)
             3. pnpm install (hanya bila package.json/lockfile berubah)
             4. Build Backend + pakai apps/frontend/dist/ dari commit (atau rebuild otomatis jika perlu)
             5. Sync webroot Nginx/aaPanel (opsional) & Restart Docker / PM2 / systemd
             6. Healthcheck /api/v1/ping (auto-rollback ke commit sebelumnya bila gagal!)
```

---

## Cara Aktivasi di Server Produksi (1 Menit)

Masuk ke terminal server (`utility.widatra.com`) di folder repository project (contoh: `cd /path/ke/company-scada-platform`), tarik commit terbaru sekali:

```bash
git pull origin main
chmod +x deploy/*.sh deploy/webhook-server.mjs
```

Lalu pilih **salah satu** dari 3 opsi trigger berikut:

### Opsi 1 — Auto-Pull Otomatis Tiap 60 Detik *(Paling Praktis, Zero Firewall, Zero Setting GitHub)*
Cocok jika server berada di belakang firewall perusahaan dan tidak perlu konfigurasi tambahan di GitHub:

```bash
bash deploy/setup-cicd.sh --mode autopull
```

- Server mengecek `origin/main` setiap **60 detik** (`scada-autopull.timer`).
- Jika tidak ada commit baru, selesai dalam `<0,5 detik` tanpa restart apapun.
- Begitu ada commit baru di `main`, otomatis pull → build → restart → healthcheck!

---

### Opsi 2 — GitHub Actions Self-Hosted Runner *(Instant + Log Live di Tab Actions GitHub)*
Cocok jika ingin log deploy terlihat langsung di GitHub Actions tanpa membuka port masuk di firewall:

1. Jalankan panduan helper di server:
   ```bash
   bash deploy/setup-cicd.sh --mode runner
   ```
2. Di GitHub Repo → **Settings → Actions → Runners → New self-hosted runner → Linux**, ikuti perintah download & `./config.sh`, lalu tambahkan label `production` (sehingga labelnya `self-hosted, linux, production`).
3. Jalankan sebagai background service:
   ```bash
   sudo ./svc.sh install
   sudo ./svc.sh start
   ```
4. Di GitHub Repo → **Settings → Secrets and variables → Actions → Variables**, tambahkan 2 variabel:
   - `ENABLE_SELF_HOSTED_CD` = `true`
   - `SCADA_DEPLOY_DIR` = `/path/lengkap/ke/company-scada-platform`

Setiap push ke `main` akan menjalankan job **Verify** lalu langsung **Deploy** di server!

---

### Opsi 3 — GitHub Webhook Instant via HTTPS *(Lewat Nginx / aaPanel)*
Cocok jika `https://utility.widatra.com` dapat diakses dari internet (GitHub):

```bash
bash deploy/setup-cicd.sh --mode webhook
```

Script akan otomatis mengaktifkan service `scada-webhook.service` di `127.0.0.1:9000` (terproteksi tanda tangan kriptografi **HMAC-SHA256**) dan mencetak blok `location /deploy-webhook` untuk ditempel di konfigurasi Nginx/aaPanel serta Secret untuk GitHub **Settings → Webhooks**.

---

## Konfigurasi Server (`deploy/deploy.env`)

File `deploy/deploy.env` dibuat otomatis saat setup pertama kali (dan di-ignore oleh Git agar rahasia server aman). Parameter penting:

| Variabel | Default | Keterangan |
|---|---|---|
| `DEPLOY_MODE` | `auto` | `auto` (deteksi Docker → PM2 → systemd), atau paksa `docker`, `pm2`, `systemd`, `custom` |
| `PM2_APP_NAME` | *(auto)* | Nama app PM2 spesifik (kosongkan agar otomatis mendeteksi nama yang mengandung `scada`/`backend`) |
| `FRONTEND_WEBROOT` | *(kosong)* | Path folder statis Nginx/aaPanel (mis. `/www/wwwroot/utility.widatra.com`) agar `apps/frontend/dist/` otomatis disinkronkan |
| `NGINX_RELOAD_CMD` | *(kosong)* | Perintah reload Nginx setelah sync frontend (mis. `sudo nginx -s reload`) |
| `FRONTEND_BUILD_MODE` | `auto` | `auto` (pakai `dist/` dari commit jika sudah up-to-date, rebuild otomatis bila `src/` berubah tanpa `dist/`), `always`, atau `skip` |
| `HEALTHCHECK_URL` | `http://127.0.0.1:3001/api/v1/ping` | Endpoint pengecekan kesehatan backend setelah restart |
| `AUTO_ROLLBACK` | `true` | Otomatis kembali ke commit sehat sebelumnya bila backend gagal menyala setelah restart |

---

## Perintah Operasional & Monitoring

```bash
# Lihat log deploy real-time
tail -f deploy/logs/deploy.log

# Jalankan deploy manual (paksa rebuild & restart)
bash deploy/auto-deploy.sh --force

# Jalankan deploy manual + paksa rebuild frontend Vite di server
bash deploy/auto-deploy.sh --force --force-frontend

# Cek status Auto-Pull Timer (Opsi 1)
sudo systemctl status scada-autopull.timer

# Cek status Webhook Server (Opsi 3)
sudo systemctl status scada-webhook.service
curl http://127.0.0.1:9000/health
```
