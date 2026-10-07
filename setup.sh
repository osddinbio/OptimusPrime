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
#   ./setup.sh --skip-gsea          # skip the gsea service (e.g. its build is broken on this host)
#   ./setup.sh --wipe-neo4j-data    # also clear ../neo4j/data (destroys ALL databases)
#   ./setup.sh --list               # print the numbered steps and exit, nothing runs
#   ./setup.sh --only "4 7 9"       # run just these steps (numbers or names, space/comma separated)
#                                    # prereqs+env always run first regardless of --only
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Git Bash / MSYS rewrites arguments that look like unix paths into Windows
# paths, which would turn `docker exec ... /backup/load-clickhouse.sh` into
# C:/Program Files/Git/backup/... Harmless no-ops on Linux and macOS.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

ulimit -n 65536 2>/dev/null || true
export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-2}"

FORCE=0; RECREATE=0; WIPE_NEO4J=0; SKIP_DOWNLOAD=0; SKIP_TOOLUNIVERSE=0; SKIP_GSEA=0
LIST_ONLY=0; ONLY_SPEC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --force)              FORCE=1 ;;
    --recreate)           RECREATE=1 ;;
    --wipe-neo4j-data)    WIPE_NEO4J=1 ;;
    --skip-download)      SKIP_DOWNLOAD=1 ;;
    --skip-tooluniverse)  SKIP_TOOLUNIVERSE=1 ;;
    --skip-gsea)          SKIP_GSEA=1 ;;
    --list)               LIST_ONLY=1 ;;
    --only)                ONLY_SPEC="${2:-}"; [ -n "$ONLY_SPEC" ] || { echo "--only needs an argument, e.g. --only \"4 7 9\"" >&2; exit 2; }; shift ;;
    -h|--help)            sed -n '2,24p' "$0"; exit 0 ;;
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

# mkdir -p already no-ops on an existing dir, but a prior partial `docker
# build`/`up` can leave a bind-mount dir owned by root, so a plain mkdir -p
# here would fail with Permission denied instead of just being a no-op.
# Re-check after a failed attempt: if it exists now (docker made it, or a
# race with another process), that's a skip, not a fatal error.
ensure_dir() {
  [ -d "$1" ] && { skip "$1 already exists"; return 0; }
  mkdir -p "$1" 2>/dev/null && { ok "created $1"; return 0; }
  [ -d "$1" ] && { skip "$1 already exists"; return 0; }
  die "could not create $1 (likely owned by root from a previous docker run - try: sudo chown -R \$USER:\$USER $1)"
}

# =============================================================================
# Step catalogue: prereqs(1) and env(2) always run first - everything below
# needs credentials sourced from .env, and the check is instant anyway. Steps
# 3-10 are selectable with --only; each is still idempotent on its own the
# same way the whole script always was, so re-running one is safe.
# =============================================================================
STEP_NUMS=(1 2 3 4 5 6 7 8 9 10)
STEP_SLUGS=(prereqs env data build neo4j-start neo4j-dumps containers clickhouse-wait clickhouse-ingest verify)
STEP_DESCS=(
  "Checking prerequisites (always runs)"
  "Preparing env files (always runs)"
  "Checking data files / downloading from Google Drive"
  "Preparing the docker stack (build images)"
  "Starting neo4j on its own"
  "Loading neo4j dumps"
  "Starting the remaining containers"
  "Waiting for nestjs to create the ClickHouse schema"
  "Ingesting ClickHouse data"
  "Verifying"
)

print_steps() {
  local i
  for i in "${!STEP_NUMS[@]}"; do
    printf "  %2d  %-16s %s\n" "${STEP_NUMS[$i]}" "${STEP_SLUGS[$i]}" "${STEP_DESCS[$i]}"
  done
}

if [ "$LIST_ONLY" -eq 1 ]; then
  echo "Steps (pass to --only as numbers or names, e.g. --only \"4 7 9\"):"
  print_steps
  exit 0
fi

# Resolve --only into a set of slugs. Accepts numbers or names, comma or
# space separated. Unknown tokens are fatal - better than silently no-op'ing
# a typo'd step name.
ONLY_STEPS=()
if [ -n "$ONLY_SPEC" ]; then
  spec="${ONLY_SPEC//,/ }"
  for tok in $spec; do
    resolved=""
    for i in "${!STEP_NUMS[@]}"; do
      if [ "$tok" = "${STEP_NUMS[$i]}" ] || [ "$tok" = "${STEP_SLUGS[$i]}" ]; then
        resolved="${STEP_SLUGS[$i]}"; break
      fi
    done
    [ -n "$resolved" ] || { echo "unknown step: $tok (see --list)" >&2; exit 2; }
    ONLY_STEPS+=("$resolved")
  done
fi
step_selected() {  # step_selected <slug> - true if no --only was given, or slug is in it
  [ -z "$ONLY_SPEC" ] && return 0
  local s; for s in "${ONLY_STEPS[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

# Declared up front so a step run in isolation via --only never trips
# `set -u` on an array only some other step would otherwise have populated.
CONFLICTS=(); SERVICES=(); SERVICES_COMPUTED=0

# =============================================================================
step_prereqs() {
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
}

# =============================================================================
step_env() {
step "Preparing env files"
# =============================================================================
for pair in ".env:.env.example" "backend/.env:backend/.env.example" "frontend/.env:frontend/.env.example"; do
  target="${pair%%:*}"; example="${pair##*:}"
  if [ -f "$target" ]; then skip "$target already exists"
  elif [ -f "$example" ]; then cp "$example" "$target"; ok "created $target from $example"
  else die "neither $target nor $example exists"; fi
  # Windows editors/checkouts leave CRLF, which breaks `source` (stray $'\r')
  # and sneaks a trailing \r into every value. Normalize in place, every run.
  sed -i 's/\r$//' "$target"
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
be_has() { grep -qx "$1" backend/.env; }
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
ensure_dir "$NEO4J_DATA_DIR"
}

# =============================================================================
step_data() {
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
    # Debian/Ubuntu's system python (PEP 668) refuses any pip install outside
    # a venv, even --user, to protect apt-managed packages. --user already
    # scopes this to the user's own site-packages, not system-wide, so
    # overriding that guard here is safe - fall back to it only if the plain
    # install actually hits it.
    pip_err="$("$PYTHON" -m pip install --quiet --user gdown 2>&1)" || {
      if grep -q externally-managed-environment <<<"$pip_err"; then
        "$PYTHON" -m pip install --quiet --user --break-system-packages gdown || die "pip install gdown failed"
      else
        echo "$pip_err" >&2; die "pip install gdown failed"
      fi
    }
  fi
  export PATH="$HOME/.local/bin:$PATH"
  ok "gdown available"

  get_drive() {  # get_drive <file-id> <dest>
    info "downloading -> $2"
    "$PYTHON" -m gdown "https://drive.google.com/uc?id=$1" -O "$2" || die "download of $2 failed"
  }

  ensure_dir "$CH_BACKUP_DIR"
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
}

# Port-conflict check + the service list (which services this run should
# start). Split out of the old "Preparing the docker stack" step because
# step_containers (7) needs SERVICES/CONFLICTS too, and either step can run
# without the other via --only. Cheap (no build), so always safe to re-run.
compute_services() {
  [ "$SERVICES_COMPUTED" -eq 1 ] && return 0
  SERVICES_COMPUTED=1

  # Published ports have to be free before `up`, otherwise compose fails halfway
  # through with half the stack running. Ports already held by our own containers
  # are fine - those get replaced. Not fatal on its own; `up` is the real arbiter,
  # it just gets to blame the right process when it fails.
  if command -v ss >/dev/null || command -v lsof >/dev/null; then
    running_now="$(docker ps --format '{{.Names}}')" || true
    port_owner() { case "$1" in
      3000) echo frontend ;; 4000) echo nestjs ;; 5000) echo gsea ;; 8000) echo tooluniverse-mcp ;;
      8001) echo graphbackend ;; 8123|9000) echo clickhouse ;; 6379) echo redis ;; 7474|7687) echo neo4j ;;
    esac; }
    for port in 3000 4000 5000 6379 7474 7687 8000 8001 8123 9000; do
      owner="$(port_owner "$port")"
      [ "$SKIP_TOOLUNIVERSE" -eq 1 ] && [ "$owner" = tooluniverse-mcp ] && continue
      [ "$SKIP_GSEA" -eq 1 ] && [ "$owner" = gsea ] && continue
      grep -qx "$owner" <<<"$running_now" && continue
      # `|| true` throughout: under set -e + pipefail, a bare failing
      # assignment aborts the whole script - and both ss and lsof exit
      # non-zero on some systems when a port simply has no listener, which is
      # the common/expected case here, not an error.
      if command -v ss >/dev/null; then
        holder="$(ss -ltnp "sport = :$port" 2>/dev/null | awk 'NR>1 {print $NF}' | head -1)" || true
      else
        holder="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -Fcp 2>/dev/null | tr '\n' ' ')" || true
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
  if [ "$SKIP_GSEA" -eq 1 ]; then
    KEPT=()
    for s in "${SERVICES[@]}"; do [ "$s" != gsea ] && KEPT+=("$s"); done
    SERVICES=("${KEPT[@]}")
    warn "skipping gsea (--skip-gsea); GSEA-dependent features will be unavailable"
    docker compose rm -sf gsea >/dev/null 2>&1 || true
  fi
}

# =============================================================================
step_build() {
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

compute_services

# neo4j/redis/clickhouse are pull-only (no `build:` in compose.yml) - they
# never need an image build, so the build-skip/availability checks below must
# never apply to them or they'd get silently dropped from SERVICES and neo4j
# would never start.
BUILDABLE=(nestjs frontend gsea graphbackend tooluniverse-mcp)
is_buildable() { local s; for s in "${BUILDABLE[@]}"; do [ "$s" = "$1" ] && return 0; done; return 1; }
# `docker compose images -q <svc>` only lists images belonging to a container
# that already exists, so a service built but never `up`'d (or built by hand
# with `docker compose build <svc>`) reads as "no image" and gets silently
# dropped from SERVICES below. Resolve the service's configured `image:` from
# `docker compose config` instead and check it directly against the image store.
service_image() {
  docker compose config 2>/dev/null | awk -v svc="$1" '
    $0 ~ "^  "svc":" { found=1; next }
    found && /^  [a-zA-Z0-9_-]+:/ { found=0 }
    found && /^    image:/ { print $2; exit }
  '
}
has_image() { local img; img="$(service_image "$1")" || true; [ -n "$img" ] && docker image inspect "$img" >/dev/null 2>&1; }

# A service someone already built by hand (e.g. `docker compose up --build
# gsea`) doesn't need rebuilding - skip it like every other "already done"
# step in this script, unless --force says to rebuild everything.
TO_BUILD=()
for s in "${SERVICES[@]}"; do
  is_buildable "$s" || continue
  if [ "$FORCE" -eq 0 ] && has_image "$s"; then skip "$s image already built"
  else TO_BUILD+=("$s"); fi
done

if [ "${#TO_BUILD[@]}" -eq 0 ]; then
  ok "all service images already built"
else
  BUILD_ARGS=(compose build)
  [ "$FORCE" -eq 1 ] && BUILD_ARGS+=(--no-cache)
  BUILD_ARGS+=("${TO_BUILD[@]}")
  info "building images: ${TO_BUILD[*]} (first run pulls + compiles, this takes a while)..."
  # The python images pull ~1GB of wheels from PyPI; on a flaky link that times
  # out. The Dockerfiles keep a BuildKit pip cache, so a retry resumes cheaply.
  # A build failure here is NOT fatal: neo4j/redis/clickhouse never build (pull-
  # only images) and nothing in the neo4j-load or clickhouse-ingest steps below
  # depends on gsea/graphbackend/frontend/tooluniverse-mcp, so the script keeps
  # going and just skips whichever service never got an image (see below).
  for attempt in 1 2 3; do
    docker "${BUILD_ARGS[@]}" && break
    if [ "$attempt" -eq 3 ]; then
      warn "docker compose build failed after 3 attempts - continuing without whichever images didn't build"
    else
      warn "build attempt $attempt failed (usually a PyPI/registry timeout) - retrying"
    fi
  done
fi

AVAILABLE=()
for s in "${SERVICES[@]}"; do
  if is_buildable "$s" && ! has_image "$s"; then warn "$s has no built image - it will not be started"
  else AVAILABLE+=("$s"); fi
done
SERVICES=("${AVAILABLE[@]}")
[ "${#SERVICES[@]}" -eq 0 ] && die "no service images available - nothing to start"
ok "images ready: ${SERVICES[*]}"
}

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
step_neo4j_start() {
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
}

# =============================================================================
step_neo4j_dumps() {
step "Loading neo4j dumps"
# =============================================================================
# Follows README "Importing/Exporting Neo4j Data Dump" step 2: stop both
# databases, load both dumps, recreate the container, and only then CREATE/START
# - the DBMS has to restart before it sees the new store files.
db_status() {  # currentStatus of a database, or empty if it doesn't exist yet
  # Retries on empty output: a transient bolt hiccup reading as "database
  # doesn't exist" would otherwise trigger a real reload of a live database.
  local i out
  for i in 1 2 3; do
    # `|| true`: under `set -e -o pipefail`, a bare failing assignment (not
    # gated by &&/||/if) aborts the whole script right here with no message -
    # exactly the transient failure this retry loop exists to survive.
    out="$(cypher "SHOW DATABASES YIELD name, currentStatus WHERE name = '$1' RETURN currentStatus" 2>/dev/null \
      | tail -1 | tr -d '"\r')" || true
    [ -n "$out" ] && { printf '%s' "$out"; return 0; }
    sleep 2
  done
}
db_node_count() { cypher 'MATCH (n) RETURN count(n) AS c' "$1" 2>/dev/null | tail -1 | tr -d '\r'; }

# Loading a multi-GB dump takes a while, so skip a database that's already
# online with data - same "check what's already present" rule as every other
# step. --force always reloads; a db that exists but is offline/empty also
# gets reloaded, since neo4j-admin load --overwrite-destination handles that.
NEED_LOAD=()
for db in tbep optimus; do
  cnt=""
  # `|| true`: same set -e/pipefail trap as db_status - a transient failure on
  # this specific call must fall through to "needs reload", not kill the script.
  [ "$FORCE" -eq 0 ] && [ "$(db_status "$db")" = online ] && cnt="$(db_node_count "$db")" || true
  if [[ "$cnt" =~ ^[0-9]+$ ]] && [ "$cnt" -gt 0 ]; then
    skip "$db already has $cnt nodes online - not reloading (use --force to reload)"
  else
    NEED_LOAD+=("$db")
  fi
done

if [ "${#NEED_LOAD[@]}" -eq 0 ]; then
  ok "tbep and optimus already loaded"
else
  # `neo4j-admin database load` while the server is running only reliably
  # works via `STOP DATABASE` for a clean, small database (this worked for
  # tbep) - for a bigger one, or one already in a failed/inconsistent state,
  # cypher can report the stop as done while the server still holds the store
  # directory, and the load fails with "database is in use" (seen live on
  # optimus) or worse, corrupts the store files it partially overwrote. Fully
  # stopping the container removes that race: `docker compose run` starts a
  # one-off container on the same volumes with no server process running at
  # all, so nothing can hold a lock during the load.
  info "stopping neo4j to load dumps (avoids 'database in use' races with the live server)..."
  docker compose down neo4j >/dev/null 2>&1 || true
  for db in "${NEED_LOAD[@]}"; do
    info "loading $db..."
    docker compose run --rm --no-deps neo4j neo4j-admin database load --overwrite-destination \
      --from-path=/var/lib/neo4j/import/ "$db" || die "neo4j-admin database load $db failed"
    ok "loaded dump for $db"
  done

  info "starting the neo4j container back up..."
  docker compose up -d --no-deps neo4j >/dev/null || die "could not restart neo4j after loading the dumps"
  wait_for "neo4j bolt" 300 cypher 'RETURN 1'

  for db in "${NEED_LOAD[@]}"; do
    cypher "CREATE DATABASE $db IF NOT EXISTS" >/dev/null 2>&1 || true
    cypher "START DATABASE $db" >/dev/null 2>&1 || true
  done
  for db in "${NEED_LOAD[@]}"; do
    wait_for "database $db online" 300 db_online "$db"
  done
fi
}

# =============================================================================
step_containers() {
step "Starting the remaining containers"
# =============================================================================
compute_services
# --no-deps + an explicit list, so nestjs's depends_on cannot drag
# tooluniverse-mcp back in when it was skipped.
REST=()
for s in "${SERVICES[@]}"; do [ "$s" != neo4j ] && REST+=("$s"); done
if ! docker compose up -d --no-deps "${REST[@]}"; then
  [ "${#CONFLICTS[@]}" -gt 0 ] && printf '%s\n' "${CONFLICTS[@]}" | while read -r l; do warn "likely cause: $l"; done
  die "docker compose up failed"
fi
ok "containers started: ${REST[*]}"
}

# =============================================================================
step_clickhouse_wait() {
step "Waiting for nestjs to create the ClickHouse schema"
# =============================================================================
ch() { docker exec clickhouse clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1"; }
ch_ready()      { [ "$(ch 'SELECT 1' 2>/dev/null)" = "1" ]; }
migrations_done() { [ "$(ch 'SELECT max(toUInt32(version)) FROM migrations' 2>/dev/null)" = "10" ]; }

wait_for "clickhouse" 180 ch_ready
# nestjs runs backend/src/clickhouse/migrations on boot; 010 is the last one.
wait_for "clickhouse migrations (run by nestjs)" 300 migrations_done
}

# =============================================================================
step_clickhouse_ingest() {
step "Ingesting ClickHouse data"
# =============================================================================
# The ingest itself lives in scripts/data/backup/load-clickhouse.sh, which is
# the same file setup.ps1 runs - compose mounts that directory at /backup inside
# the clickhouse container, so both host scripts share one copy of the logic.
[ -f scripts/data/backup/load-clickhouse.sh ] || die "scripts/data/backup/load-clickhouse.sh is missing"
docker exec -e CH_USER="$CLICKHOUSE_USER" -e CH_PASS="$CLICKHOUSE_PASSWORD" \
  clickhouse bash /backup/load-clickhouse.sh || die "clickhouse ingest failed"
ok "clickhouse data ingested"
}

# =============================================================================
step_verify() {
step "Verifying"
# =============================================================================
exec bash ./verify.sh
}

# =============================================================================
# Dispatch - prereqs/env always run; steps 3-10 run unless --only narrowed them.
# =============================================================================
step_prereqs
step_env

for slug in data build neo4j-start neo4j-dumps containers clickhouse-wait clickhouse-ingest verify; do
  if step_selected "$slug"; then
    case "$slug" in
      data)             step_data ;;
      build)            step_build ;;
      neo4j-start)      step_neo4j_start ;;
      neo4j-dumps)      step_neo4j_dumps ;;
      containers)       step_containers ;;
      clickhouse-wait)  step_clickhouse_wait ;;
      clickhouse-ingest) step_clickhouse_ingest ;;
      verify)           step_verify ;;
    esac
  else
    skip "step '$slug' (not selected via --only)"
  fi
done
