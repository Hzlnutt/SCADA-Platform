#!/bin/bash
set -e

echo "=== Updating SCADA Platform (Fast Live Update) ==="

BACKEND_CID=$(sudo docker compose ps -q backend)
FRONTEND_CID=$(sudo docker compose ps -q frontend)

if [ -z "$BACKEND_CID" ] || [ -z "$FRONTEND_CID" ]; then
  echo "Containers not running. Starting them first..."
  sudo docker compose up -d
  sleep 2
  BACKEND_CID=$(sudo docker compose ps -q backend)
  FRONTEND_CID=$(sudo docker compose ps -q frontend)
fi

echo "[1/3] Copying updated backend source and compiling TypeScript inside container..."
sudo docker cp apps/backend/package.json "${BACKEND_CID}:/repo/apps/backend/package.json"
sudo docker cp apps/backend/src/. "${BACKEND_CID}:/repo/apps/backend/src/"
if [ -f apps/backend/.env ]; then
  sudo docker cp apps/backend/.env "${BACKEND_CID}:/repo/apps/backend/.env"
fi
sudo docker compose exec -T backend pnpm --filter @scada/backend add exceljs xlsx jszip
sudo docker compose exec -T backend pnpm build


echo "[2/3] Copying updated frontend build into Nginx..."
sudo docker cp apps/frontend/dist/. "${FRONTEND_CID}:/usr/share/nginx/html/"

echo "[3/3] Updating Nginx gateway config & restarting services..."
GATEWAY_CID=$(sudo docker compose ps -q gateway-proxy)
if [ -n "$GATEWAY_CID" ] && [ -f apps/gateway-proxy/nginx.conf ]; then
  sudo docker cp apps/gateway-proxy/nginx.conf "${GATEWAY_CID}:/etc/nginx/nginx.conf"
fi
sudo docker compose restart backend
sudo docker compose restart frontend
sudo docker compose restart gateway-proxy

echo "=== UPDATE SUCCESSFUL! SCADA Platform is live and running. ==="
