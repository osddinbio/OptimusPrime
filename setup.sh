#!/usr/bin/env bash
# End-to-end setup of the tbep stack. Linux/macOS/WSL equivalent of setup.ps1.
#
# Every step checks what is already present before doing anything, so the script
# is safe to re-run and only does the work that is actually missing:
#
#   prereqs -> env files -> data download -> build -> neo4j alone -> neo4j dumps
#           -> remaining containers -> clickhouse ingest -> verify.sh
#
# The neo4j dumps go in before the rest of the stack exists, per README
# "Importing/Exporting Neo4j Data Dump", so nothing queries a database that is
# stopped mid-load.
#
# Usage:
#   ./setup.sh
#   ./setup.sh --force              # re-download data, rebuild with --no-cache
#   ./setup.sh --recreate           # docker compose down -v first, then full setup
#   ./setup.sh --skip-download      # never touch Google Drive
#   ./setup.sh --skip-tooluniverse  # skip the optional tooluniverse-mcp service
#   ./setup.sh --wipe-neo4j-data    # also clear ../neo4j/data (destroys ALL databases)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Git Bash / MSYS rewrites arguments that look like unix paths into Windows
# paths, which would turn `docker exec ... /backup/load-clickhouse.sh` into
# C:/Program Files/Git/backup/... Harmless no-ops on Linux and macOS.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

FORCE=0; RECREATE=0; WIPE_NEO4J=0; SKIP_DOWNLOAD=0; SKIP_TOOLUNIVERSE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --force)              FORCE=1 ;;
    --recreate)           RECREATE=1 ;;
    --wipe-neo4j-data)    WIPE_NEO4J=1 ;;
    --skip-download)      SKIP_DOWNLOAD=1 ;;
    --skip-tooluniverse)  SKIP_TOOLUNIVERSE=1 ;;
    -h|--help)            sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# --- Google Drive file ids (see DATA.txt / README) ---------------------------
OPTIMUS_DUMP_ID="1_WDrT6Yu1-cR33-hkGsfs9xllhIdJT5g"
TBEP_DUMP_ID="1oWPsAqvJutOO4V7iHKdJxMf1WlkPUiCO"
CLICKHOUSE_ZIP_ID="1GyoPD44Z8RUBBGou_ILk32DgfbwztTQq"

CH_BACKUP_DIR="scripts/data/backup/clickhouse"
NEO4J_DATA_DIR="../neo4j/data"

# --- output helpers ----------------------------------------------------------
if [ -t 1 ]; then C='\033[36m'; G='\033[32m'; Y='\033[33m'; R='\033[31m'; D='\033[90m'; N='\033[0m'
else C=''; G=''; Y=''; R=''; D=''; N=''; fi
step() { printf "\n${C}==> %s${N}\n" "$1"; }
ok()   { printf "    ${G}[ok]   %s${N}\n" "$1"; }
skip() { printf "    ${D}[skip] %s${N}\n" "$1"; }
warn() { printf "    ${Y}[warn] %s${N}\n" "$1"; }
info() { printf "    ${D}%s${N}\n" "$1"; }
die()  { printf "    ${R}[fail] %s${N}\n" "$1"; exit 1; }

# A downloaded artifact only counts as present if it is non-trivially large;
# gdown writes an HTML error page (a few KB) when a download fails.
big_enough() { [ -f "$1" ] && [ "$(wc -c < "$1")" -gt "$(( $2 * 1024 * 1024 ))" ]; }

# =============================================================================
step "Checking prerequisites"
# =============================================================================
command -v docker >/dev/null || die "docker not found. Install Docker and put it on PATH."
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || die "the docker daemon is not reachable."
ok "docker $(docker version --format '{{.Server.Version}}')"
docker compose version >/dev/null 2>&1 || die "the docker compose plugin is required."
ok "$(docker compose version)"

PYTHON=""
for c in python3 python py; do command -v "$c" >/dev/null && { PYTHON="$c"; break; }; done
if [ -z "$PYTHON" ] && [ "$SKIP_DOWNLOAD" -eq 0 ]; then
  die "python not found; required to install gdown. Install Python or pass --skip-download."
fi
[ -n "$PYTHON" ] && ok "python -> $(command -v "$PYTHON")"

# =============================================================================
step "Preparing env files"
# =============================================================================
for pair in ".env:.env.example" "backend/.env:backend/.env.example" "frontend/.env:frontend/.env.example"; do
  target="${pair%%:*}"; example="${pair##*:}"
  if [ -f "$target" ]; then skip "$target already exists"
  elif [ -f "$example" ]; then cp "$example" "$target"; ok "created $target from $example"
  else die "neither $target nor $example exists"; fi
done

# Root .env drives compose variable substitution.
set -a; . ./.env; set +a
for k in NEO4J_USERNAME NEO4J_PASSWORD REDIS_PASSWORD CLICKHOUSE_USER CLICKHOUSE_PASSWORD; do
  [ -n "${!k:-}" ] || die "set $k in .env"
done
ok "root .env has all required credentials"

# backend/.env is shared between "nest runs on the host" and "nest runs in
# compose". Inside compose, localhost is the nestjs container itself, so the
# service hostnames have to win. Patch in place (keeping a .bak) rather than
# clobbering the file, because it also holds API keys.
# Content check, not a diff: Git Bash's sed rewrites the whole file to LF, so
# comparing bytes would report "changed" on every run.
be_has() { tr -d '\r' < backend/.env | grep -qx "$1"; }
if be_has 'NEO4J_HOST=neo4j' && be_has 'REDIS_HOST=redis' \
   && be_has 'CLICKHOUSE_URL=http://clickhouse:8123' \
   && be_has 'NEO4J_URI_chat=bolt://neo4j:7687'; then
  skip "backend/.env already points at compose service hostnames"
else
  # Never overwrite an existing backup: a second patch would replace the
  # pristine original with an already-patched copy.
  [ -f backend/.env.bak ] || cp backend/.env backend/.env.bak
  sed -i -E \
    -e 's|^[[:space:]]*NEO4J_HOST[[:space:]]*=.*$|NEO4J_HOST=neo4j|' \
    -e 's|^[[:space:]]*REDIS_HOST[[:space:]]*=.*$|REDIS_HOST=redis|' \
    -e 's|^[[:space:]]*CLICKHOUSE_URL[[:space:]]*=.*$|CLICKHOUSE_URL=http://clickhouse:8123|' \
    -e 's|^[[:space:]]*NEO4J_URI_chat[[:space:]]*=.*$|NEO4J_URI_chat=bolt://neo4j:7687|' \
    backend/.env
  be_has 'NEO4J_URI_chat=bolt://neo4j:7687' || echo 'NEO4J_URI_chat=bolt://neo4j:7687' >> backend/.env
  ok "patched backend/.env to use compose service hostnames (backup: backend/.env.bak)"
fi

# compose bind-mounts ../neo4j/data; docker would create it as root-owned junk.
if [ -d "$NEO4J_DATA_DIR" ]; then skip "$NEO4J_DATA_DIR exists"
else mkdir -p "$NEO4J_DATA_DIR"; ok "created $NEO4J_DATA_DIR"; fi

# =============================================================================
step "Checking data files"
# =============================================================================
need_tbep=1; need_optimus=1; need_ch=1
if [ "$FORCE" -eq 0 ]; then
  if big_enough scripts/tbep.dump 10; then
    need_tbep=0; ok "scripts/tbep.dump present ($(( $(wc -c < scripts/tbep.dump) / 1024 / 1024 ))MB)"
  fi
  if big_enough scripts/optimus.dump 10; then
    need_optimus=0; ok "scripts/optimus.dump present ($(( $(wc -c < scripts/optimus.dump) / 1024 / 1024 ))MB)"
  fi
  shopt -s nullglob
  ch_files=("$CH_BACKUP_DIR"/*.native "$CH_BACKUP_DIR"/*.tsv "$CH_BACKUP_DIR"/*.tsv.gz)
  shopt -u nullglob
  if [ "${#ch_files[@]}" -gt 0 ]; then
    need_ch=0; ok "${#ch_files[@]} clickhouse backup file(s) present"
  fi
fi

if [ $(( need_tbep + need_optimus + need_ch )) -gt 0 ] && [ "$SKIP_DOWNLOAD" -eq 1 ]; then
  die "data files are missing but --skip-download was passed"
fi

if [ $(( need_tbep + need_optimus + need_ch )) -gt 0 ]; then
  step "Downloading data from Google Drive"
  if ! "$PYTHON" -c 'import gdown' >/dev/null 2>&1; then
    info "installing gdown..."
    "$PYTHON" -m pip install --quiet --user gdown || die "pip install gdown failed"
  fi
  export PATH="$HOME/.local/bin:$PATH"
  ok "gdown available"

  get_drive() {  # get_drive <file-id> <dest>
    info "downloading -> $2"
    "$PYTHON" -m gdown "https://drive.google.com/uc?id=$1" -O "$2" || die "download of $2 failed"
  }

  mkdir -p "$CH_BACKUP_DIR"
  TMPDIR_DL="$(mktemp -d)"
  trap 'rm -rf "$TMPDIR_DL"' EXIT
  [ "$need_tbep" -eq 1 ]    && get_drive "$TBEP_DUMP_ID"    scripts/tbep.dump
  [ "$need_optimus" -eq 1 ] && get_drive "$OPTIMUS_DUMP_ID" scripts/optimus.dump
  if [ "$need_ch" -eq 1 ]; then
    command -v unzip >/dev/null || die "unzip is required to expand the clickhouse backup"
    get_drive "$CLICKHOUSE_ZIP_ID" "$TMPDIR_DL/clickhouse.zip"
    unzip -o -j "$TMPDIR_DL/clickhouse.zip" -d "$CH_BACKUP_DIR"   # -j flattens any top-level folder
    ok "unzipped clickhouse backup into $CH_BACKUP_DIR"
  fi
  rm -rf "$TMPDIR_DL"; trap - EXIT

  big_enough scripts/tbep.dump 10    || die "scripts/tbep.dump is missing or too small after download"
  big_enough scripts/optimus.dump 10 || die "scripts/optimus.dump is missing or too small after download"
fi

# =============================================================================
step "Preparing the docker stack"
# =============================================================================
if [ "$RECREATE" -eq 1 ]; then
  warn "tearing down existing stack (--recreate): containers + named volumes"
  docker compose down -v --remove-orphans
  ok "containers and named volumes removed"
fi
# ../neo4j/data is a bind mount that may hold databases beyond tbep/optimus, so
# it survives --recreate; the dumps are loaded with --overwrite-destination.
if [ "$WIPE_NEO4J" -eq 1 ] && [ -d "$NEO4J_DATA_DIR" ]; then
  warn "wiping $NEO4J_DATA_DIR (--wipe-neo4j-data): ALL neo4j databases will be lost"
  docker compose down >/dev/null 2>&1 || true
  rm -rf "${NEO4J_DATA_DIR:?}"/*
  ok "cleared $NEO4J_DATA_DIR"
fi

# Published ports have to be free before `up`, otherwise compose fails halfway
# through with half the stack running. Ports already held by our own containers
# are fine - those get replaced. Not fatal on its own; `up` is the real arbiter,
# it just gets to blame the right process when it fails.
CONFLICTS=()
if command -v ss >/dev/null || command -v lsof >/dev/null; then
  running_now="$(docker ps --format '{{.Names}}')"
  port_owner() { case "$1" in
    3000) echo frontend ;; 4000) echo nestjs ;; 5000) echo gsea ;; 8000) echo tooluniverse-mcp ;;
    8001) echo graphbackend ;; 8123|9000) echo clickhouse ;; 6379) echo redis ;; 7474|7687) echo neo4j ;;
  esac; }
  for port in 3000 4000 5000 6379 7474 7687 8000 8001 8123 9000; do
    owner="$(port_owner "$port")"
    [ "$SKIP_TOOLUNIVERSE" -eq 1 ] && [ "$owner" = tooluniverse-mcp ] && continue
    grep -qx "$owner" <<<"$running_now" && continue
    if command -v ss >/dev/null; then
      holder="$(ss -ltnp "sport = :$port" 2>/dev/null | awk 'NR>1 {print $NF}' | head -1)"
    else
      holder="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -Fcp 2>/dev/null | tr '\n' ' ')"
    fi
    [ -n "$holder" ] && CONFLICTS+=("port $port (needed by $owner) is held by $holder")
  done
fi
if [ "${#CONFLICTS[@]}" -gt 0 ]; then printf '%s\n' "${CONFLICTS[@]}" | while read -r l; do warn "$l"; done
else ok "all published ports are free"; fi

SERVICES=(neo4j redis clickhouse nestjs frontend gsea graphbackend tooluniverse-mcp)
if [ "$SKIP_TOOLUNIVERSE" -eq 1 ]; then
  SERVICES=(neo4j redis clickhouse nestjs frontend gsea graphbackend)
  warn "skipping tooluniverse-mcp (--skip-tooluniverse); LLM chat loses its external MCP tools"
  docker compose rm -sf tooluniverse-mcp >/dev/null 2>&1 || true
fi

BUILD_ARGS=(compose build)
[ "$FORCE" -eq 1 ] && BUILD_ARGS+=(--no-cache)
BUILD_ARGS+=("${SERVICES[@]}")
info "building images (first run pulls + compiles, this takes a while)..."
# The python images pull ~1GB of wheels from PyPI; on a flaky link that times
# out. The Dockerfiles keep a BuildKit pip cache, so a retry resumes cheaply.
for attempt in 1 2 3; do
  if docker "${BUILD_ARGS[@]}"; then break; fi
  [ "$attempt" -eq 3 ] && die "docker compose build failed after 3 attempts"
  warn "build attempt $attempt failed (usually a PyPI/registry timeout) - retrying"
done
ok "images built"

# --- wait helper -------------------------------------------------------------
wait_for() {  # wait_for <label> <timeout-seconds> <command...>
  local label="$1" timeout="$2"; shift 2
  local deadline=$(( SECONDS + timeout ))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if "$@" >/dev/null 2>&1; then ok "$label ready"; return 0; fi
    sleep 3
  done
  die "timed out after ${timeout}s waiting for $label"
}

cypher() {  # cypher <query> [database]
  if [ -n "${2:-}" ]; then
    docker exec neo4j cypher-shell -u "$NEO4J_USERNAME" -p "$NEO4J_PASSWORD" -d "$2" "$1"
  else
    docker exec neo4j cypher-shell -u "$NEO4J_USERNAME" -p "$NEO4J_PASSWORD" "$1"
  fi
}
db_online() { cypher 'RETURN 1' "$1" >/dev/null 2>&1; }

# =============================================================================
step "Starting neo4j on its own"
# =============================================================================
# The dumps go in before anything else exists, so nestjs is not hammering a
# database that is stopped mid-load. --no-deps keeps compose from pulling the
# rest of the stack in on its own.
if ! docker compose up -d --no-deps neo4j; then
  [ "${#CONFLICTS[@]}" -gt 0 ] && printf '%s\n' "${CONFLICTS[@]}" | while read -r l; do warn "likely cause: $l"; done
  die "docker compose up neo4j failed"
fi
wait_for "neo4j bolt" 300 cypher 'RETURN 1'

# =============================================================================
step "Loading neo4j dumps"
# =============================================================================
# Follows README "Importing/Exporting Neo4j Data Dump" step 2: stop both
# databases, load both dumps, recreate the container, and only then CREATE/START
# - the DBMS has to restart before it sees the new store files.
for db in tbep optimus; do
  cypher "STOP DATABASE $db" >/dev/null 2>&1 || true   # a started db locks its store files
done
for db in tbep optimus; do
  info "loading $db..."
  docker exec neo4j neo4j-admin database load --overwrite-destination \
    --from-path=/var/lib/neo4j/import/ "$db" || die "neo4j-admin database load $db failed"
  ok "loaded dump for $db"
done

info "recreating the neo4j container..."
docker compose down neo4j >/dev/null 2>&1 || true
docker compose up -d --no-deps neo4j >/dev/null || die "could not restart neo4j after loading the dumps"
wait_for "neo4j bolt" 300 cypher 'RETURN 1'

for db in tbep optimus; do
  cypher "CREATE DATABASE $db IF NOT EXISTS" >/dev/null 2>&1 || true
  cypher "START DATABASE $db" >/dev/null 2>&1 || true
done
for db in tbep optimus; do
  wait_for "database $db online" 300 db_online "$db"
done

# =============================================================================
step "Starting the remaining containers"
# =============================================================================
# --no-deps + an explicit list, so nestjs's depends_on cannot drag
# tooluniverse-mcp back in when it was skipped.
REST=()
for s in "${SERVICES[@]}"; do [ "$s" != neo4j ] && REST+=("$s"); done
if ! docker compose up -d --no-deps "${REST[@]}"; then
  [ "${#CONFLICTS[@]}" -gt 0 ] && printf '%s\n' "${CONFLICTS[@]}" | while read -r l; do warn "likely cause: $l"; done
  die "docker compose up failed"
fi
ok "containers started: ${REST[*]}"

# =============================================================================
step "Waiting for nestjs to create the ClickHouse schema"
# =============================================================================
ch() { docker exec clickhouse clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1"; }
ch_ready()      { [ "$(ch 'SELECT 1' 2>/dev/null)" = "1" ]; }
migrations_done() { [ "$(ch 'SELECT max(toUInt32(version)) FROM migrations' 2>/dev/null)" = "10" ]; }

wait_for "clickhouse" 180 ch_ready
# nestjs runs backend/src/clickhouse/migrations on boot; 010 is the last one.
wait_for "clickhouse migrations (run by nestjs)" 300 migrations_done

# =============================================================================
step "Ingesting ClickHouse data"
# =============================================================================
# The ingest itself lives in scripts/data/backup/load-clickhouse.sh, which is
# the same file setup.ps1 runs - compose mounts that directory at /backup inside
# the clickhouse container, so both host scripts share one copy of the logic.
[ -f scripts/data/backup/load-clickhouse.sh ] || die "scripts/data/backup/load-clickhouse.sh is missing"
docker exec -e CH_USER="$CLICKHOUSE_USER" -e CH_PASS="$CLICKHOUSE_PASSWORD" \
  clickhouse bash /backup/load-clickhouse.sh || die "clickhouse ingest failed"
ok "clickhouse data ingested"

# =============================================================================
step "Verifying"
# =============================================================================
exec bash ./verify.sh
