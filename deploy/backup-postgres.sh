#!/usr/bin/env bash
# ==============================================================================
# Permanent Automated PostgreSQL Backup Script for WidatraOne SCADA Server
# Target Partition: /data/scada-backups/postgres (292.3 GB dedicated partition)
# Policy          : PERMANENT RETENTION — backups are NEVER auto-deleted.
#
# Cron example (every day at 02:00 WIB — can be added directly in aaPanel -> Cron):
#   0 2 * * * /bin/bash /path/to/SCADA-Platform/deploy/backup-postgres.sh >> /data/scada-backups/backup-postgres.log 2>&1
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Preserve explicit caller overrides (if passed on command line / cron)
CALLER_PG_HOST="${POSTGRES_HOST:-}"
CALLER_PG_PORT="${POSTGRES_PORT:-}"
CALLER_PG_DB="${POSTGRES_DB:-}"
CALLER_PG_USER="${POSTGRES_USER:-}"
CALLER_PG_PASS="${POSTGRES_PASSWORD:-}"

# Load environment variables (.env takes highest precedence, matching `docker compose`)
for env_file in "$REPO_DIR/.env.production" "$REPO_DIR/apps/backend/.env" "$REPO_DIR/.env"; do
  if [[ -f "$env_file" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$env_file"
    set +a
  fi
done

PG_HOST="${CALLER_PG_HOST:-${POSTGRES_HOST:-localhost}}"
if [[ "$PG_HOST" == "host.docker.internal" ]]; then
  PG_HOST="127.0.0.1"
fi
PG_PORT="${CALLER_PG_PORT:-${POSTGRES_PORT:-5432}}"
PG_DB="${CALLER_PG_DB:-${POSTGRES_DB:-scada_test}}"
PG_USER="${CALLER_PG_USER:-${POSTGRES_USER:-test_user}}"
PG_PASS="${CALLER_PG_PASS:-${POSTGRES_PASSWORD:-}}"

BACKUP_ROOT="${BACKUP_DIR:-/data/scada-backups/postgres}"
YEAR_MONTH="$(date +%Y-%m)"
STAMP="$(date +%Y%m%d_%H%M%S)"

mkdir -p "$BACKUP_ROOT/full/$YEAR_MONTH" "$BACKUP_ROOT/big-data/$YEAR_MONTH"

export PGPASSWORD="$PG_PASS"

FULL_FILE="$BACKUP_ROOT/full/$YEAR_MONTH/scada_full_${PG_DB}_${STAMP}.sql.gz"
BIGDATA_FILE="$BACKUP_ROOT/big-data/$YEAR_MONTH/scada_bigdata_${PG_DB}_${STAMP}.sql.gz"

cleanup_tmp() {
  rm -f "${FULL_FILE}.tmp" "${BIGDATA_FILE}.tmp"
  unset PGPASSWORD
}
trap cleanup_tmp EXIT

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting permanent PostgreSQL backup for ${PG_DB}@${PG_HOST}:${PG_PORT}..."

pg_dump -w -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" \
  --no-owner --no-acl --format=plain | gzip -9 > "${FULL_FILE}.tmp"
mv "${FULL_FILE}.tmp" "$FULL_FILE"

if pg_dump -w -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" \
  --no-owner --no-acl --format=plain \
  -t big_data_utility_yearly \
  -t big_data_utility_monthly \
  -t big_data_program_cep \
  -t big_data_import_logs | gzip -9 > "${BIGDATA_FILE}.tmp"; then
  mv "${BIGDATA_FILE}.tmp" "$BIGDATA_FILE"
  BIGDATA_STATUS="$BIGDATA_FILE ($(du -h "$BIGDATA_FILE" | cut -f1))"
else
  rm -f "${BIGDATA_FILE}.tmp"
  BIGDATA_STATUS="skipped (big_data_* tables not initialized yet; restart backend first)"
fi

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Backup saved permanently (no auto-delete):"
echo "  Full     : $FULL_FILE ($(du -h "$FULL_FILE" | cut -f1))"
echo "  Big Data : $BIGDATA_STATUS"
if [[ -d /data ]]; then
  echo "  /data df : $(df -h /data | awk 'NR==2 {print $3 " used / " $2 " total (" $5 ")"}')"
fi
