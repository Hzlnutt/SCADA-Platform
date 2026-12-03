#!/usr/bin/env bash
# =============================================================================
# WidatraOne SCADA Platform — One-Command Server CI/CD Setup Wizard
# Run this script once on your Ubuntu / Linux production server:
#   bash deploy/setup-cicd.sh --mode autopull   (Option C: Zero-firewall 60s auto-pull)
#   bash deploy/setup-cicd.sh --mode webhook    (Option B: Instant GitHub Webhook)
#   bash deploy/setup-cicd.sh --mode runner     (Option A: GitHub Self-Hosted Runner guide)
#   bash deploy/setup-cicd.sh --mode test       (Dry-run check of current environment)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_OWNER="$(stat -c '%U' "${REPO_DIR}" 2>/dev/null || echo root)"
# Use repo owner (root when repo is owned by root or using Docker Compose) so git & docker never fail on permissions/sudo
if [[ "${REPO_OWNER}" == "root" ]] || (command -v docker >/dev/null 2>&1 && (docker compose ps -q backend >/dev/null 2>&1 || sudo docker compose ps -q backend >/dev/null 2>&1)); then
  RUN_USER="root"
else
  RUN_USER="${REPO_OWNER:-${SUDO_USER:-$(whoami)}}"
fi
MODE=""

# Register Git safe.directory & ignore fileMode churn (chmod +x on Linux) so git pull/deploy never stalls
git config --global --add safe.directory "${REPO_DIR}" >/dev/null 2>&1 || true
git -C "${REPO_DIR}" config core.fileMode false >/dev/null 2>&1 || true

for ((i = 1; i <= $#; i++)); do
  case "${!i}" in
    --mode)
      next=$((i + 1))
      MODE="${!next:-}"
      ;;
    --mode=*)
      MODE="${!i#--mode=}"
      ;;
  esac
done

chmod +x "${SCRIPT_DIR}/auto-deploy.sh" "${SCRIPT_DIR}/setup-cicd.sh" "${SCRIPT_DIR}/webhook-server.mjs"

# Create deploy/deploy.env on first run with sensible auto-detected defaults
ENV_FILE="${SCRIPT_DIR}/deploy.env"
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${SCRIPT_DIR}/deploy.env.example" "${ENV_FILE}"
  # Auto-generate strong random webhook secret
  RANDOM_SECRET="$(openssl rand -hex 32 2>/dev/null || node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  sed -i "s|WEBHOOK_SECRET=CHANGE_ME_TO_STRONG_RANDOM_SECRET|WEBHOOK_SECRET=${RANDOM_SECRET}|g" "${ENV_FILE}"

  # Auto-detect aaPanel webroot if present
  if [[ -d "/www/wwwroot/utility.widatra.com" ]] && [[ "/www/wwwroot/utility.widatra.com" != "${REPO_DIR}" ]]; then
    sed -i "s|^FRONTEND_WEBROOT=$|FRONTEND_WEBROOT=/www/wwwroot/utility.widatra.com|g" "${ENV_FILE}"
  fi
  chmod 600 "${ENV_FILE}"
  echo "[OK] Created ${ENV_FILE} with generated WEBHOOK_SECRET."
else
  echo "[OK] Using existing ${ENV_FILE}."
fi

if [[ -z "${MODE}" ]]; then
  echo ""
  echo "====================================================================="
  echo "  WidatraOne SCADA Platform — Setup CI/CD Auto-Deploy Server"
  echo "  Repo: ${REPO_DIR} (User: ${RUN_USER})"
  echo "====================================================================="
  echo "Pilih mode trigger otomatis yang ingin diaktifkan di server ini:"
  echo "  1) autopull  - Cek GitHub main otomatis setiap 60 detik (Zero Firewall, paling praktis!)"
  echo "  2) webhook   - Instant deploy via GitHub Webhook HTTPS (via aaPanel / Nginx)"
  echo "  3) runner    - Tampilkan panduan pasang GitHub Actions Self-Hosted Runner"
  echo "  4) test      - Tes koneksi Git & deteksi runtime (tanpa ubah service)"
  echo ""
  read -r -p "Masukkan pilihan [1-4] (default 1): " choice
  case "${choice:-1}" in
    1|autopull) MODE="autopull" ;;
    2|webhook) MODE="webhook" ;;
    3|runner) MODE="runner" ;;
    4|test) MODE="test" ;;
    *) echo "Pilihan tidak valid."; exit 1 ;;
  esac
fi

run_as_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

case "${MODE}" in
  autopull)
    echo "[Setup] Installing systemd timer: scada-autopull.timer (every 60 seconds)..."
    SERVICE_PATH="/etc/systemd/system/scada-autopull.service"
    TIMER_PATH="/etc/systemd/system/scada-autopull.timer"

    run_as_root tee "${SERVICE_PATH}" >/dev/null <<EOF
[Unit]
Description=WidatraOne SCADA Auto-Pull & Deploy from GitHub main
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=${RUN_USER}
WorkingDirectory=${REPO_DIR}
ExecStart=/usr/bin/env bash ${REPO_DIR}/deploy/auto-deploy.sh --check-only
Nice=10
EOF

    run_as_root tee "${TIMER_PATH}" >/dev/null <<EOF
[Unit]
Description=Check GitHub main for SCADA updates every 60 seconds

[Timer]
OnBootSec=45s
OnUnitActiveSec=60s
AccuracySec=5s
Persistent=true

[Install]
WantedBy=timers.target
EOF

    run_as_root systemctl daemon-reload
    run_as_root systemctl enable --now scada-autopull.timer

    echo ""
    echo "====================================================================="
    echo "  [SUKSES] Auto-Pull CI/CD AKTIF (cek GitHub main tiap 60 detik)!"
    echo "====================================================================="
    echo "  - Cek status timer : sudo systemctl status scada-autopull.timer"
    echo "  - Cek log deploy   : tail -f ${REPO_DIR}/deploy/logs/deploy.log"
    echo "  - Trigger manual   : bash ${REPO_DIR}/deploy/auto-deploy.sh --force"
    echo "  - Edit konfigurasi : nano ${ENV_FILE}"
    echo ""
    ;;

  webhook)
    echo "[Setup] Installing systemd service: scada-webhook.service..."
    NODE_BIN="$(command -v node)"
    WEBHOOK_SERVICE="/etc/systemd/system/scada-webhook.service"

    run_as_root tee "${WEBHOOK_SERVICE}" >/dev/null <<EOF
[Unit]
Description=WidatraOne SCADA GitHub Webhook Auto-Deploy Listener
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${REPO_DIR}
ExecStart=${NODE_BIN} ${REPO_DIR}/deploy/webhook-server.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

    run_as_root systemctl daemon-reload
    run_as_root systemctl enable --now scada-webhook.service

    # Read secret & port from deploy.env to display clearly
    # shellcheck disable=SC1090
    source "${ENV_FILE}"
    echo ""
    echo "====================================================================="
    echo "  [SUKSES] GitHub Webhook Listener AKTIF di 127.0.0.1:${WEBHOOK_PORT:-9000}!"
    echo "====================================================================="
    echo "Langkah 1 — Tambahkan blok ini di Nginx / aaPanel site config (utility.widatra.com):"
    echo ""
    echo "    location ${WEBHOOK_PATH:-/deploy-webhook} {"
    echo "        proxy_pass http://127.0.0.1:${WEBHOOK_PORT:-9000}${WEBHOOK_PATH:-/deploy-webhook};"
    echo "        proxy_http_version 1.1;"
    echo "        proxy_set_header Host \$host;"
    echo "        proxy_set_header X-Real-IP \$remote_addr;"
    echo "        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;"
    echo "    }"
    echo ""
    echo "Langkah 2 — Tambahkan Webhook di GitHub Repo -> Settings -> Webhooks -> Add webhook:"
    echo "  - Payload URL  : https://utility.widatra.com${WEBHOOK_PATH:-/deploy-webhook}"
    echo "  - Content type : application/json"
    echo "  - Secret       : ${WEBHOOK_SECRET}"
    echo "  - Events       : Just the push event"
    echo ""
    echo "Cek kesehatan webhook lokal: curl http://127.0.0.1:${WEBHOOK_PORT:-9000}/health"
    echo ""
    ;;

  runner)
    echo ""
    echo "====================================================================="
    echo "  Panduan Setup GitHub Actions Self-Hosted Runner (Zero Public SSH)"
    echo "====================================================================="
    echo "1. Buka GitHub Repo -> Settings -> Actions -> Runners -> New self-hosted runner -> Linux."
    echo "2. Jalankan perintah download & ./config.sh yang tampil di halaman GitHub tersebut."
    echo "   Saat ditanya 'Enter any additional labels', masukkan: production"
    echo "   (sehingga label runner adalah: self-hosted, linux, production)"
    echo "3. Pasang runner sebagai background service:"
    echo "     sudo ./svc.sh install"
    echo "     sudo ./svc.sh start"
    echo "4. Buka GitHub Repo -> Settings -> Secrets and variables -> Actions -> Variables:"
    echo "   Tambahkan 2 Repository Variables:"
    echo "     - ENABLE_SELF_HOSTED_CD = true"
    echo "     - SCADA_DEPLOY_DIR      = ${REPO_DIR}"
    echo ""
    echo "Setelah itu, setiap git push ke main otomatis menjalankan verify + deploy langsung di server!"
    echo ""
    ;;

  test)
    echo "[Test] Checking Git connectivity & dry-run status..."
    cd "${REPO_DIR}"
    echo "  Current HEAD : $(git rev-parse --short HEAD) ($(git log -1 --pretty='%s'))"
    git fetch origin main
    echo "  origin/main  : $(git rev-parse --short origin/main)"
    bash "${SCRIPT_DIR}/auto-deploy.sh" --check-only
    echo "[Test] Done! Check logs at ${REPO_DIR}/deploy/logs/deploy.log"
    ;;

  *)
    echo "Mode tidak dikenal: ${MODE}. Gunakan: autopull | webhook | runner | test"
    exit 1
    ;;
esac
