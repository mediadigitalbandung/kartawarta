#!/bin/bash
#
# backup-restore-drill.sh — Once-a-month restore test.
#
# Picks the latest backup, restores it to a temporary database
# `kartawarta_drill` (via local `postgres` superuser peer auth when running
# as root so the web app DB role keeps least privilege), runs sanity SELECTs,
# and always drops the temp DB via trap.
#
# Usage:
#   /var/www/kartawarta/scripts/backup-restore-drill.sh
#
# Cron (1st of month at 04:00):
#   0 4 1 * * /var/www/kartawarta/scripts/backup-restore-drill.sh >> /var/log/kartawarta-restore-drill.log 2>&1
#

set -euo pipefail

BACKUP_DIR="/var/backups/kartawarta"
DRILL_DB="kartawarta_drill"
ENV_FILE="/var/www/kartawarta/.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE" || true
  set +a
fi

LATEST=$(ls -1t "$BACKUP_DIR"/kartawarta-*.sql.gz 2>/dev/null | head -1 || true)
if [ -z "$LATEST" ]; then
  echo "[$(date -Is)] ERROR: No backup found in $BACKUP_DIR" >&2
  exit 1
fi

run_pg_admin() {
  if [ "$(id -u)" -eq 0 ] && id postgres >/dev/null 2>&1; then
    su - postgres -c "psql -v ON_ERROR_STOP=1 $1"
  else
    local base_url="${DATABASE_URL%%\?*}"
    local admin_url="${base_url%/*}/postgres"
    psql "$admin_url" -v ON_ERROR_STOP=1 "$1"
  fi
}

run_pg_drill() {
  if [ "$(id -u)" -eq 0 ] && id postgres >/dev/null 2>&1; then
    su - postgres -c "psql -v ON_ERROR_STOP=1 -d $DRILL_DB $1"
  else
    local base_url="${DATABASE_URL%%\?*}"
    local drill_url="${base_url%/*}/$DRILL_DB"
    psql "$drill_url" -v ON_ERROR_STOP=1 "$1"
  fi
}

cleanup() {
  run_pg_admin "-c \"DROP DATABASE IF EXISTS $DRILL_DB;\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[$(date -Is)] Drilling restore from: $LATEST"

# Ensure clean slate — drop drill DB if left over from a prior run, then recreate.
run_pg_admin "-c \"DROP DATABASE IF EXISTS $DRILL_DB;\"" >/dev/null
run_pg_admin "-c \"CREATE DATABASE $DRILL_DB;\"" >/dev/null

# Restore (stop on fatal pipe error; ignore benign owner/extension notices).
if [ "$(id -u)" -eq 0 ] && id postgres >/dev/null 2>&1; then
  zcat "$LATEST" | su - postgres -c "psql -d $DRILL_DB -q" >/dev/null
else
  BASE_URL="${DATABASE_URL%%\?*}"
  DRILL_URL="${BASE_URL%/*}/$DRILL_DB"
  zcat "$LATEST" | psql "$DRILL_URL" -q >/dev/null
fi

# Sanity SELECTs — counts on key tables.
ARTICLE_COUNT=$(run_pg_drill "-tAc \"SELECT COUNT(*) FROM articles;\"" | tr -d '[:space:]')
USER_COUNT=$(run_pg_drill "-tAc \"SELECT COUNT(*) FROM users;\"" | tr -d '[:space:]')
CATEGORY_COUNT=$(run_pg_drill "-tAc \"SELECT COUNT(*) FROM categories;\"" | tr -d '[:space:]')

echo "[$(date -Is)] Restored counts — articles: $ARTICLE_COUNT, users: $USER_COUNT, categories: $CATEGORY_COUNT"

if [ "${ARTICLE_COUNT:-0}" -lt 1 ] || [ "${USER_COUNT:-0}" -lt 1 ] || [ "${CATEGORY_COUNT:-0}" -lt 1 ]; then
  echo "[$(date -Is)] FAIL: One or more core tables empty after restore — backup is broken." >&2
  exit 1
fi

echo "[$(date -Is)] OK: restore drill passed."
