#!/usr/bin/env bash
# =============================================================================
# WidatraOne SCADA Platform — Hybrid Production Auto-Deploy Script
# Supports: Auto-detect / Docker Compose / PM2 / systemd / aaPanel Host Nginx
# Safe features:
#   - flock concurrency lock (prevents overlapping deploys on rapid pushes)
#   - Zero-op fast exit (<1s) when already up-to-date (safe for 60s auto-pull)
#   - Smart pnpm install (only when package.json / pnpm-lock.yaml changed)
#   - Smart frontend dist handling (uses committed dist/ or rebuilds when needed)
#   - Post-deploy HTTP healthcheck with optional automatic rollback on failure
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_DIR}"

# Ensure common Node / pnpm / PM2 / aaPanel paths are available under non-interactive shells (cron/systemd/runner)
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${HOME}/.local/share/pnpm:${HOME}/.nvm/versions/node/$(ls -1 "${HOME}/.nvm/versions/node" 2>/dev/null | tail -n 1 || true)/bin:/www/server/nodejs/v20/bin:/www/server/nodejs/v22/bin:${PATH}"

# Load server-local configuration if present
if [[ -f "${SCRIPT_DIR}/deploy.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${SCRIPT_DIR}/deploy.env"
  set +a
fi

# Defaults
GIT_REMOTE="${GIT_REMOTE:-origin}"
GIT_BRANCH="${GIT_BRANCH:-main}"
DEPLOY_MODE="${DEPLOY_MODE:-auto}"
PM2_APP_NAME="${PM2_APP_NAME:-}"
SYSTEMD_SERVICE="${SYSTEMD_SERVICE:-scada-backend.service}"
DOCKER_COMPOSE_ARGS="${DOCKER_COMPOSE_ARGS:-}"
DOCKER_USE_SUDO="${DOCKER_USE_SUDO:-}"
FRONTEND_WEBROOT="${FRONTEND_WEBROOT:-}"
NGINX_RELOAD_CMD="${NGINX_RELOAD_CMD:-}"
FRONTEND_BUILD_MODE="${FRONTEND_BUILD_MODE:-auto}"
FORCE_INSTALL="${FORCE_INSTALL:-false}"
CUSTOM_RESTART_CMD="${CUSTOM_RESTART_CMD:-}"
HEALTHCHECK_URL="${HEALTHCHECK_URL:-http://127.0.0.1:3001/api/v1/ping}"
HEALTHCHECK_TIMEOUT_SEC="${HEALTHCHECK_TIMEOUT_SEC:-35}"
AUTO_ROLLBACK="${AUTO_ROLLBACK:-true}"
FORCE_DEPLOY="${FORCE_DEPLOY:-false}"

# Parse CLI flags (--force, --check-only, --force-frontend)
CHECK_ONLY="false"
for arg in "$@"; do
  case "${arg}" in
    --force) FORCE_DEPLOY="true" ;;
    --check-only) CHECK_ONLY="true" ;;
    --force-frontend) FRONTEND_BUILD_MODE="always" ;;
  esac
done

# Logging setup (with automatic log rotation > 5MB)
LOG_DIR="${SCRIPT_DIR}/logs"
mkdir -p "${LOG_DIR}"
LOG_FILE="${LOG_DIR}/deploy.log"
if [[ -f "${LOG_FILE}" ]] && [[ "$(wc -c < "${LOG_FILE}")" -gt 5242880 ]]; then
  mv "${LOG_FILE}" "${LOG_FILE}.1"
fi

log() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S %Z')] $*"
  echo "${msg}" | tee -a "${LOG_FILE}"
}

# Prevent overlapping deployments using flock
LOCK_FILE="/tmp/scada-auto-deploy.lock"
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  log "SKIP: Another deployment is already in progress (${LOCK_FILE})."
  exit 0
fi

# Helper: resolve docker command (with or without sudo)
docker_cmd() {
  if [[ "${DOCKER_USE_SUDO}" == "true" ]]; then
    sudo docker "$@"
  elif [[ "${DOCKER_USE_SUDO}" == "false" ]]; then
    docker "$@"
  else
    if docker info >/dev/null 2>&1; then
      docker "$@"
    else
      sudo docker "$@"
    fi
  fi
}

docker_compose_cmd() {
  if [[ -n "${DOCKER_COMPOSE_ARGS}" ]]; then
    # shellcheck disable=SC2086
    docker_cmd compose ${DOCKER_COMPOSE_ARGS} "$@"
  else
    docker_cmd compose "$@"
  fi
}

# Helper: resolve pnpm binary
resolve_pnpm() {
  if command -v pnpm >/dev/null 2>&1; then
    command -v pnpm
  elif command -v corepack >/dev/null 2>&1; then
    echo "corepack pnpm"
  elif command -v npx >/dev/null 2>&1; then
    echo "npx --yes pnpm@11"
  else
    echo ""
  fi
}

# Step 1: Ensure Git safe.directory & fetch latest commit from remote
git config --global --add safe.directory "${REPO_DIR}" >/dev/null 2>&1 || true
OLD_SHA="$(git rev-parse HEAD)"
git fetch --quiet "${GIT_REMOTE}" "${GIT_BRANCH}"
REMOTE_SHA="$(git rev-parse "${GIT_REMOTE}/${GIT_BRANCH}")"

if [[ "${OLD_SHA}" == "${REMOTE_SHA}" ]] && [[ "${FORCE_DEPLOY}" != "true" ]]; then
  if [[ "${CHECK_ONLY}" == "true" ]]; then
    exit 0
  fi
  log "UP-TO-DATE: ${GIT_BRANCH} is already at ${OLD_SHA:0:7}. Nothing to deploy."
  exit 0
fi

if [[ "${CHECK_ONLY}" == "true" ]]; then
  log "NEW COMMIT DETECTED: ${OLD_SHA:0:7} -> ${REMOTE_SHA:0:7}"
fi

log "==================================================================="
log "START DEPLOY: ${OLD_SHA:0:7} -> ${REMOTE_SHA:0:7} (branch: ${GIT_BRANCH})"
COMMIT_SUBJECT="$(git log -1 --pretty='%s (%an)' "${REMOTE_SHA}")"
log "COMMIT: ${COMMIT_SUBJECT}"
log "==================================================================="

# Collect list of changed files between OLD_SHA and REMOTE_SHA
CHANGED_FILES="$(git diff --name-only "${OLD_SHA}" "${REMOTE_SHA}" 2>/dev/null || true)"

# Pull cleanly without touching untracked files (.env, deploy.env, logs, etc.)
# Use checkout -f so Linux filemode (chmod +x) differences never block automatic updates
git checkout -q -f "${GIT_BRANCH}"
git reset --hard "${GIT_REMOTE}/${GIT_BRANCH}"

# Ensure permanent backup directories exist on dedicated /data partition (if present)
if [[ -d "/data" ]]; then
  if [[ "$(id -u)" -eq 0 ]]; then
    mkdir -p /data/scada-backups/big-data /data/scada-backups/postgres || true
  else
    mkdir -p /data/scada-backups/big-data /data/scada-backups/postgres 2>/dev/null || sudo mkdir -p /data/scada-backups/big-data /data/scada-backups/postgres 2>/dev/null || true
  fi
fi
if [[ -f "${REPO_DIR}/deploy/backup-postgres.sh" ]]; then
  chmod +x "${REPO_DIR}/deploy/backup-postgres.sh" 2>/dev/null || true
fi

# Auto-detect runtime mode if DEPLOY_MODE=auto
detect_runtime_mode() {
  if [[ "${DEPLOY_MODE}" != "auto" ]]; then
    echo "${DEPLOY_MODE}"
    return
  fi

  # 1. Check active Docker Compose backend container
  if command -v docker >/dev/null 2>&1; then
    local cid=""
    cid="$(docker_compose_cmd ps -q backend 2>/dev/null || true)"
    if [[ -n "${cid}" ]]; then
      echo "docker"
      return
    fi
  fi

  # 2. Check PM2
  if command -v pm2 >/dev/null 2>&1; then
    local pm2_list=""
    pm2_list="$(pm2 jlist 2>/dev/null || true)"
    if [[ -n "${pm2_list}" ]] && [[ "${pm2_list}" != "[]" ]]; then
      echo "pm2"
      return
    fi
  fi

  # 3. Check systemd service
  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files "${SYSTEMD_SERVICE}" >/dev/null 2>&1; then
    if systemctl is-enabled "${SYSTEMD_SERVICE}" >/dev/null 2>&1 || systemctl is-active "${SYSTEMD_SERVICE}" >/dev/null 2>&1; then
      echo "systemd"
      return
    fi
  fi

  # 4. Fallback to custom command if defined
  if [[ -n "${CUSTOM_RESTART_CMD}" ]]; then
    echo "custom"
    return
  fi

  echo "none"
}

ACTIVE_MODE="$(detect_runtime_mode)"
log "Detected runtime mode: ${ACTIVE_MODE}"

# Determine which components need install / build
NEED_INSTALL="false"
if [[ "${FORCE_INSTALL}" == "true" ]] || echo "${CHANGED_FILES}" | grep -qE '(^|/)(package\.json|pnpm-lock\.yaml)$'; then
  NEED_INSTALL="true"
fi
if [[ ! -d "${REPO_DIR}/node_modules" ]]; then
  NEED_INSTALL="true"
fi

NEED_BACKEND_BUILD="false"
if [[ "${FORCE_DEPLOY}" == "true" ]] || [[ ! -f "${REPO_DIR}/apps/backend/dist/core/server.js" ]] || echo "${CHANGED_FILES}" | grep -qE '^(apps/backend/|shared/)'; then
  NEED_BACKEND_BUILD="true"
fi

NEED_FRONTEND_BUILD="false"
if [[ "${FRONTEND_BUILD_MODE}" == "always" ]]; then
  NEED_FRONTEND_BUILD="true"
elif [[ "${FRONTEND_BUILD_MODE}" == "auto" ]]; then
  if [[ ! -f "${REPO_DIR}/apps/frontend/dist/index.html" ]]; then
    NEED_FRONTEND_BUILD="true"
  elif echo "${CHANGED_FILES}" | grep -qE '^apps/frontend/src/' && ! echo "${CHANGED_FILES}" | grep -qE '^apps/frontend/dist/'; then
    # Frontend source changed without committed dist/ -> rebuild on server!
    NEED_FRONTEND_BUILD="true"
  fi
fi

# Build & restart function (reusable for rollback too!)
perform_build_and_restart() {
  local is_rollback="${1:-false}"
  local pnpm_bin=""
  pnpm_bin="$(resolve_pnpm)"

  if [[ "${ACTIVE_MODE}" == "docker" ]]; then
    log "[Docker] Updating running Docker Compose services..."
    local backend_cid frontend_cid gateway_cid
    backend_cid="$(docker_compose_cmd ps -q backend || true)"
    frontend_cid="$(docker_compose_cmd ps -q frontend || true)"
    gateway_cid="$(docker_compose_cmd ps -q gateway-proxy || true)"

    if [[ -z "${backend_cid}" ]] || [[ -z "${frontend_cid}" ]]; then
      log "[Docker] Containers not running, starting stack via docker compose up -d..."
      docker_compose_cmd up -d
      sleep 2
      backend_cid="$(docker_compose_cmd ps -q backend)"
      frontend_cid="$(docker_compose_cmd ps -q frontend)"
      gateway_cid="$(docker_compose_cmd ps -q gateway-proxy || true)"
    fi

    # Rebuild full image if Dockerfile or docker-compose changed
    if [[ "${is_rollback}" != "true" ]] && echo "${CHANGED_FILES}" | grep -qE '(Dockerfile|docker-compose.*\.yml)$'; then
      log "[Docker] Dockerfile/compose changed -> rebuilding images with docker compose up -d --build..."
      docker_compose_cmd up -d --build backend frontend gateway-proxy
    else
      # Fast live container update (seconds instead of minutes!)
      if [[ "${NEED_BACKEND_BUILD}" == "true" ]] || [[ "${is_rollback}" == "true" ]]; then
        log "[Docker] Syncing backend source & compiling inside container..."
        docker_cmd cp "${REPO_DIR}/apps/backend/package.json" "${backend_cid}:/repo/apps/backend/package.json"
        docker_cmd cp "${REPO_DIR}/apps/backend/src/." "${backend_cid}:/repo/apps/backend/src/"
        if [[ -d "${REPO_DIR}/shared/src" ]]; then
          docker_cmd cp "${REPO_DIR}/shared/src/." "${backend_cid}:/repo/shared/src/"
        fi
        if [[ -f "${REPO_DIR}/apps/backend/.env" ]]; then
          docker_cmd cp "${REPO_DIR}/apps/backend/.env" "${backend_cid}:/repo/apps/backend/.env"
        fi
        if [[ "${NEED_INSTALL}" == "true" ]]; then
          docker_compose_cmd exec -T backend pnpm install --no-frozen-lockfile
        fi
        docker_compose_cmd exec -T backend pnpm build
      fi

      if [[ "${NEED_FRONTEND_BUILD}" == "true" ]] && [[ -n "${pnpm_bin}" ]] && [[ -d "${REPO_DIR}/apps/frontend/node_modules" ]]; then
        log "[Docker] Building frontend dist/ locally before copying into Nginx container..."
        (cd "${REPO_DIR}/apps/frontend" && node node_modules/vite/bin/vite.js build)
      fi

      if [[ -d "${REPO_DIR}/apps/frontend/dist" ]]; then
        log "[Docker] Syncing apps/frontend/dist/ into frontend Nginx container..."
        docker_compose_cmd exec -T frontend sh -c "rm -rf /usr/share/nginx/html/assets" >/dev/null 2>&1 || true
        docker_cmd cp "${REPO_DIR}/apps/frontend/dist/." "${frontend_cid}:/usr/share/nginx/html/"
      fi

      if [[ -n "${gateway_cid}" ]] && [[ -f "${REPO_DIR}/apps/gateway-proxy/nginx.conf" ]]; then
        docker_cmd cp "${REPO_DIR}/apps/gateway-proxy/nginx.conf" "${gateway_cid}:/etc/nginx/nginx.conf"
      fi

      log "[Docker] Restarting backend, frontend & gateway-proxy containers..."
      docker_compose_cmd restart backend
      docker_compose_cmd restart frontend
      if [[ -n "${gateway_cid}" ]]; then
        docker_compose_cmd restart gateway-proxy
      fi
    fi

  else
    # Bare-metal / VM / aaPanel / PM2 / systemd build flow
    if [[ "${NEED_INSTALL}" == "true" ]]; then
      if [[ -z "${pnpm_bin}" ]]; then
        log "ERROR: pnpm not found in PATH (${PATH})."
        return 1
      fi
      log "[Host] Installing dependencies (${pnpm_bin} install)..."
      ${pnpm_bin} install --frozen-lockfile || ${pnpm_bin} install
    fi

    if [[ "${NEED_BACKEND_BUILD}" == "true" ]] || [[ "${is_rollback}" == "true" ]]; then
      log "[Host] Building backend TypeScript..."
      if [[ -n "${pnpm_bin}" ]]; then
        ${pnpm_bin} --filter @scada/backend build
      else
        (cd "${REPO_DIR}/apps/backend" && npx tsc -p tsconfig.json)
      fi
    fi

    if [[ "${NEED_FRONTEND_BUILD}" == "true" ]]; then
      log "[Host] Building frontend Vite bundle inside apps/frontend..."
      (cd "${REPO_DIR}/apps/frontend" && node node_modules/vite/bin/vite.js build)
    else
      log "[Host] Using up-to-date pre-built apps/frontend/dist/ from Git commit."
    fi

    # Optional sync to external Nginx / aaPanel webroot
    if [[ -n "${FRONTEND_WEBROOT}" ]] && [[ -d "${REPO_DIR}/apps/frontend/dist" ]]; then
      log "[Host] Syncing apps/frontend/dist/ -> ${FRONTEND_WEBROOT}..."
      mkdir -p "${FRONTEND_WEBROOT}"
      if command -v rsync >/dev/null 2>&1; then
        rsync -a --delete "${REPO_DIR}/apps/frontend/dist/" "${FRONTEND_WEBROOT}/"
      else
        rm -rf "${FRONTEND_WEBROOT:?}/assets"
        cp -a "${REPO_DIR}/apps/frontend/dist/." "${FRONTEND_WEBROOT}/"
      fi
    fi

    # Restart backend process according to detected mode
    case "${ACTIVE_MODE}" in
      pm2)
        local target_app="${PM2_APP_NAME}"
        if [[ -z "${target_app}" ]]; then
          target_app="$(pm2 jlist 2>/dev/null | node -e '
            const fs = require("fs");
            try {
              const list = JSON.parse(fs.readFileSync(0, "utf8"));
              const match = list.find(p => /scada|backend|widatra|utility/i.test(p.name || "")) || list[0];
              if (match?.name) process.stdout.write(match.name);
            } catch {}
          ' || true)"
        fi
        if [[ -n "${target_app}" ]]; then
          log "[PM2] Restarting PM2 app '${target_app}'..."
          pm2 reload "${target_app}" --update-env || pm2 restart "${target_app}" --update-env
          pm2 save >/dev/null 2>&1 || true
        else
          log "[PM2] No existing PM2 process found; starting 'scada-backend'..."
          pm2 start "${REPO_DIR}/apps/backend/dist/core/server.js" --name scada-backend --cwd "${REPO_DIR}/apps/backend"
          pm2 save >/dev/null 2>&1 || true
        fi
        ;;
      systemd)
        log "[systemd] Restarting ${SYSTEMD_SERVICE}..."
        if [[ "$(id -u)" -eq 0 ]]; then
          systemctl restart "${SYSTEMD_SERVICE}"
        else
          sudo systemctl restart "${SYSTEMD_SERVICE}"
        fi
        ;;
      custom)
        log "[Custom] Running CUSTOM_RESTART_CMD..."
        eval "${CUSTOM_RESTART_CMD}"
        ;;
      *)
        log "WARNING: No PM2/systemd/Docker runtime detected! Set DEPLOY_MODE or CUSTOM_RESTART_CMD in deploy/deploy.env."
        ;;
    esac

    # Optional extra restart hook / Nginx reload
    if [[ "${ACTIVE_MODE}" != "custom" ]] && [[ -n "${CUSTOM_RESTART_CMD}" ]]; then
      log "[Hook] Running post-deploy CUSTOM_RESTART_CMD..."
      eval "${CUSTOM_RESTART_CMD}"
    fi
    if [[ -n "${NGINX_RELOAD_CMD}" ]]; then
      log "[Nginx] Reloading Nginx (${NGINX_RELOAD_CMD})..."
      eval "${NGINX_RELOAD_CMD}" || true
    fi
  fi
}

# Healthcheck verification helper (Docker container-aware + host HTTP fallback)
verify_health() {
  if [[ -z "${HEALTHCHECK_URL}" ]]; then
    return 0
  fi
  log "Running post-deploy healthcheck (mode: ${ACTIVE_MODE}, timeout: ${HEALTHCHECK_TIMEOUT_SEC}s)..."
  local elapsed=0
  while [[ "${elapsed}" -lt "${HEALTHCHECK_TIMEOUT_SEC}" ]]; do
    if [[ "${ACTIVE_MODE}" == "docker" ]]; then
      # Backend container only exposes 3001 inside scada_net; verify directly inside backend container
      if docker_compose_cmd exec -T backend node -e "fetch('http://127.0.0.1:3001/api/v1/ping').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
        log "HEALTHCHECK OK (${elapsed}s): docker backend http://127.0.0.1:3001/api/v1/ping"
        return 0
      fi
      # Fallback check via gateway-proxy port 8080 (with X-Forwarded-Proto: https to avoid 301 redirect)
      if curl -fsS --max-time 3 -H "X-Forwarded-Proto: https" "http://127.0.0.1:8080/api/v1/ping" >/dev/null 2>&1; then
        log "HEALTHCHECK OK (${elapsed}s): gateway-proxy http://127.0.0.1:8080/api/v1/ping"
        return 0
      fi
    else
      if curl -fsS --max-time 3 "${HEALTHCHECK_URL}" >/dev/null 2>&1; then
        log "HEALTHCHECK OK (${elapsed}s): ${HEALTHCHECK_URL}"
        return 0
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  log "ERROR: Healthcheck failed after ${HEALTHCHECK_TIMEOUT_SEC}s!"
  return 1
}

# Execute deploy + healthcheck with automatic rollback protection
if perform_build_and_restart "false" && verify_health; then
  log "DEPLOY SUCCESSFUL! Live at ${REMOTE_SHA:0:7} (${COMMIT_SUBJECT})"
  exit 0
else
  log "DEPLOY FAILED for commit ${REMOTE_SHA:0:7}!"
  if [[ "${AUTO_ROLLBACK}" == "true" ]] && [[ "${OLD_SHA}" != "${REMOTE_SHA}" ]]; then
    log "ROLLBACK: Reverting cleanly back to previous healthy commit ${OLD_SHA:0:7}..."
    git reset --hard "${OLD_SHA}"
    perform_build_and_restart "true" || true
    if verify_health; then
      log "ROLLBACK SUCCESSFUL: Server restored safely to ${OLD_SHA:0:7}."
    else
      log "CRITICAL: Rollback healthcheck also failed! Manual inspection required."
    fi
  fi
  exit 1
fi
