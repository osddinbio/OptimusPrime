#!/usr/bin/env bash
# Loads ClickHouse data only. Same logic as the ClickHouse-related steps in
# setup.sh (data/build/containers/clickhouse-wait/clickhouse-ingest), pulled
# out standalone for when you only need to (re)load ClickHouse without
# touching Neo4j or the rest of the stack. Idempotent, same as setup.sh: safe
# to re-run, only does what's missing.
#
# Usage:
#   ./setup-clickhouse.sh
#   ./setup-clickhouse.sh --skip-download   # never touch Google Drive
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Git Bash / MSYS rewrites arguments that look like unix paths into Windows
# paths - harmless no-ops on Linux and macOS. See setup.sh for the long version.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

SKIP_DOWNLOAD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-download) SKIP_DOWNLOAD=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

CLICKHOUSE_ZIP_ID="1GyoPD44Z8RUBBGou_ILk32DgfbwztTQq"   # see DATA.txt / README
CH_BACKUP_DIR="scripts/data/backup/clickhouse"

if [ -t 1 ]; then C='\033[36m'; G='\033[32m'; Y='\033[33m'; R='\033[31m'; D='\033[90m'; N='\033[0m'
else C=''; G=''; Y=''; R=''; D=''; N=''; fi
step() { printf "\n${C}==> %s${N}\n" "$1"; }
ok()   { printf "    ${G}[ok]   %s${N}\n" "$1"; }
skip() { printf "    ${D}[skip] %s${N}\n" "$1"; }
warn() { printf "    ${Y}[warn] %s${N}\n" "$1"; }
info() { printf "    ${D}%s${N}\n" "$1"; }
die()  { printf "    ${R}[fail] %s${N}\n" "$1"; exit 1; }

ensure_dir() { [ -d "$1" ] || mkdir -p "$1" || die "could not create $1"; }

wait_for() {  # wait_for <label> <timeout-seconds> <command...>
  local label="$1" timeout="$2"; shift 2
  local deadline=$(( SECONDS + timeout ))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if "$@" >/dev/null 2>&1; then ok "$label ready"; return 0; fi
    sleep 3
  done
  die "timed out after ${timeout}s waiting for $label"
}

# =============================================================================
step "Checking prerequisites"
# =============================================================================
command -v docker >/dev/null || die "docker not found. Install Docker and put it on PATH."
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || die "the docker daemon is not reachable."
docker compose version >/dev/null 2>&1 || die "the docker compose plugin is required."
ok "docker + compose available"

# =============================================================================
step "Loading .env"
# =============================================================================
[ -f .env ] || die "no .env - run ./setup.sh once first, or copy .env.example to .env"
sed -i 's/\r$//' .env   # CRLF from a Windows checkout breaks `source`
set -a; . ./.env; set +a
for k in CLICKHOUSE_USER CLICKHOUSE_PASSWORD; do
  [ -n "${!k:-}" ] || die "set $k in .env"
done
ok ".env has ClickHouse credentials"

# =============================================================================
step "Checking ClickHouse backup files"
# =============================================================================
shopt -s nullglob
ch_files=("$CH_BACKUP_DIR"/*.native "$CH_BACKUP_DIR"/*.tsv "$CH_BACKUP_DIR"/*.tsv.gz)
shopt -u nullglob
if [ "${#ch_files[@]}" -gt 0 ]; then
  ok "${#ch_files[@]} clickhouse backup file(s) present"
elif [ "$SKIP_DOWNLOAD" -eq 1 ]; then
  die "no clickhouse backup files in $CH_BACKUP_DIR and --skip-download was passed"
else
  step "Downloading ClickHouse backup from Google Drive"
  PYTHON=""
  for c in python3 python py; do command -v "$c" >/dev/null && { PYTHON="$c"; break; }; done
  [ -n "$PYTHON" ] || die "python not found; required to install gdown"
  if ! "$PYTHON" -c 'import gdown' >/dev/null 2>&1; then
    info "installing gdown..."
    # Debian/Ubuntu's system python (PEP 668) refuses a plain pip install -
    # fall back to --break-system-packages only if that's actually why it failed.
    pip_err="$("$PYTHON" -m pip install --quiet --user gdown 2>&1)" || {
      if grep -q externally-managed-environment <<<"$pip_err"; then
        "$PYTHON" -m pip install --quiet --user --break-system-packages gdown || die "pip install gdown failed"
      else
        echo "$pip_err" >&2; die "pip install gdown failed"
      fi
    }
  fi
  export PATH="$HOME/.local/bin:$PATH"
  command -v unzip >/dev/null || die "unzip is required to expand the clickhouse backup"
  ensure_dir "$CH_BACKUP_DIR"
  TMPDIR_DL="$(mktemp -d)"
  trap 'rm -rf "$TMPDIR_DL"' EXIT
  info "downloading -> $TMPDIR_DL/clickhouse.zip"
  "$PYTHON" -m gdown "https://drive.google.com/uc?id=$CLICKHOUSE_ZIP_ID" -O "$TMPDIR_DL/clickhouse.zip" \
    || die "download of clickhouse backup failed"
  unzip -o -j "$TMPDIR_DL/clickhouse.zip" -d "$CH_BACKUP_DIR"   # -j flattens any top-level folder
  rm -rf "$TMPDIR_DL"; trap - EXIT
  ok "unzipped clickhouse backup into $CH_BACKUP_DIR"
fi

# =============================================================================
step "Starting clickhouse + nestjs"
# =============================================================================
# nestjs runs backend/src/clickhouse/migrations on boot and creates the
# schema - clickhouse alone isn't enough, same dependency setup.sh has.
docker compose up -d --no-deps clickhouse nestjs || die "docker compose up failed"
ok "clickhouse + nestjs started"

# =============================================================================
step "Waiting for the ClickHouse schema"
# =============================================================================
ch() { docker exec clickhouse clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1"; }
ch_ready()        { [ "$(ch 'SELECT 1' 2>/dev/null)" = "1" ]; }
migrations_done() { [ "$(ch 'SELECT max(toUInt32(version)) FROM migrations' 2>/dev/null)" = "10" ]; }
wait_for "clickhouse" 180 ch_ready
wait_for "clickhouse migrations (run by nestjs)" 300 migrations_done

# =============================================================================
step "Ingesting ClickHouse data"
# =============================================================================
# scripts/data/backup/load-clickhouse.sh is mounted at /backup inside the
# clickhouse container by compose.yml - the same ingest logic setup.sh,
# setup.ps1 and this script all share.
[ -f scripts/data/backup/load-clickhouse.sh ] || die "scripts/data/backup/load-clickhouse.sh is missing"
docker exec -e CH_USER="$CLICKHOUSE_USER" -e CH_PASS="$CLICKHOUSE_PASSWORD" \
  clickhouse bash /backup/load-clickhouse.sh || die "clickhouse ingest failed"
ok "clickhouse data ingested"

step "Done"
ok "ClickHouse is loaded"
