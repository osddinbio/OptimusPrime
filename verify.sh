#!/usr/bin/env bash
# Read-only health check of the tbep stack: containers, neo4j databases,
# clickhouse tables and row counts, and the HTTP endpoints. Shell equivalent of
# verify.ps1. Changes nothing. Exits 0 if everything passes, 1 otherwise.
#
# Usage: ./verify.sh
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Git Bash / MSYS rewrites arguments that look like unix paths into Windows
# paths, which would turn `docker exec ... /backup/load-clickhouse.sh` into
# C:/Program Files/Git/backup/... Harmless no-ops on Linux and macOS.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

FAILED=0

if [ -t 1 ]; then C='\033[36m'; G='\033[32m'; R='\033[31m'; D='\033[90m'; N='\033[0m'
else C=''; G=''; R=''; D=''; N=''; fi
section() { printf "\n${C}--- %s ---${N}\n" "$1"; }
pass()    { printf "  ${G}PASS  %s${N}\n" "$1"; }
fail()    { printf "  ${R}FAIL  %s${N}\n" "$1"; FAILED=$(( FAILED + 1 )); }
info()    { printf "        ${D}%s${N}\n" "$1"; }

[ -f .env ] || { fail "no .env file"; exit 1; }
set -a; . ./.env; set +a

cypher() {  # cypher <query> [database]
  if [ -n "${2:-}" ]; then
    docker exec neo4j cypher-shell --format plain -u "$NEO4J_USERNAME" -p "$NEO4J_PASSWORD" -d "$2" "$1" 2>&1
  else
    docker exec neo4j cypher-shell --format plain -u "$NEO4J_USERNAME" -p "$NEO4J_PASSWORD" "$1" 2>&1
  fi
}
ch() { docker exec clickhouse clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "$1" 2>&1; }

# =============================================================================
section "Containers"
# =============================================================================
states="$(docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}')"
for c in neo4j clickhouse redis nestjs frontend gsea graphbackend; do
  line="$(grep "^$c|" <<<"$states" || true)"
  if   [ -z "$line" ];                              then fail "$c : not created"
  elif [ "$(cut -d'|' -f2 <<<"$line")" != running ]; then fail "$c : $(cut -d'|' -f3 <<<"$line")"
  else pass "$c : $(cut -d'|' -f3 <<<"$line")"; fi
done
# optional: the backend connects to it lazily and degrades to a warning
tu_line="$(grep '^tooluniverse-mcp|' <<<"$states" || true)"
if [ -n "$tu_line" ] && [ "$(cut -d'|' -f2 <<<"$tu_line")" = running ]; then
  HAS_TOOLUNIVERSE=1; pass "tooluniverse-mcp : $(cut -d'|' -f3 <<<"$tu_line")"
else
  HAS_TOOLUNIVERSE=0
  info "tooluniverse-mcp : not running (optional - LLM chat loses its external MCP tools)"
fi

# =============================================================================
section "Neo4j"
# =============================================================================
dbs="$(cypher 'SHOW DATABASES YIELD name, currentStatus RETURN name, currentStatus')"
info "$(tr '\n' '|' <<<"$dbs")"
for db in tbep optimus; do
  if grep -Eq "^\"?$db\"?, *\"?online\"?" <<<"$dbs"; then pass "database '$db' is online"
  else fail "database '$db' is not online"; fi
done
for db in tbep optimus; do
  nodes="$(cypher 'MATCH (n) RETURN count(n) AS c' "$db" | tail -1 | tr -d '\r')"
  rels="$(cypher 'MATCH ()-[r]->() RETURN count(r) AS c' "$db" | tail -1 | tr -d '\r')"
  if [[ "$nodes" =~ ^[0-9]+$ ]] && [ "$nodes" -gt 0 ]; then
    pass "$db : $nodes nodes, $rels relationships"
  else
    fail "$db : node count is '$nodes' (expected > 0)"
  fi
done
info "tbep labels: $(cypher 'CALL db.labels() YIELD label RETURN label' tbep | tail -n +2 | tr '\n' ' ')"
info "optimus labels: $(cypher 'CALL db.labels() YIELD label RETURN label' optimus | tail -n +2 | tr '\n' ' ')"

# =============================================================================
section "ClickHouse"
# =============================================================================
existing="$(ch 'SELECT name FROM system.tables WHERE database = currentDatabase()')"
for t in overall_association_score datasource_association_score target_prioritization_factors \
         differential_expression genetics pathway druggability tissue_specificity \
         mv_datasource_association_score_overall_association_score; do
  if ! grep -qx "$t" <<<"$existing"; then fail "table '$t' does not exist"; continue; fi
  n="$(ch "SELECT count() FROM \`$t\`")"
  if [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -gt 0 ]; then
    printf "  ${G}PASS  %-56s %14s rows${N}\n" "$t" "$(printf "%'d" "$n" 2>/dev/null || echo "$n")"
  else
    fail "$t : 0 rows"
  fi
done
mig="$(ch 'SELECT max(toUInt32(version)) FROM migrations')"
if [ "$mig" = "10" ]; then pass "migrations applied up to version $mig"
else fail "last applied migration is '$mig' (expected 10)"; fi

# =============================================================================
section "Redis"
# =============================================================================
pong="$(docker exec redis redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping 2>&1)"
if grep -q PONG <<<"$pong"; then pass "redis responds to PING"; else fail "redis PING -> $pong"; fi

# =============================================================================
section "HTTP endpoints"
# =============================================================================
check_http() {  # check_http <name> <url> <accepted-codes-regex> [curl-args...]
  local name="$1" url="$2" accept="$3"; shift 3
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$url" 2>/dev/null)"
  if [[ "$code" =~ $accept ]]; then pass "$name ($url) -> $code"; return 0; fi
  fail "$name ($url) -> ${code:-no response}"; return 1
}

check_http "frontend"     "http://localhost:3000/"     '^(200|401)$'
check_http "neo4j http"   "http://localhost:7474/"     '^200$'
check_http "clickhouse"   "http://localhost:8123/ping" '^200$'
check_http "gsea"         "http://localhost:5000/"     '^(200|404|405)$'
check_http "graphbackend" "http://localhost:8001/"     '^(200|404|405)$'
[ "$HAS_TOOLUNIVERSE" -eq 1 ] && check_http "tooluniverse" "http://localhost:8000/mcp" '^(200|400|404|405|406)$'

check_http "nestjs graphql" "http://localhost:4000/graphql" '^200$' \
  -X POST -H 'Content-Type: application/json' -d '{"query":"{ __typename }"}'
gql="$(curl -s --max-time 20 -X POST -H 'Content-Type: application/json' \
  -d '{"query":"{ __typename }"}' http://localhost:4000/graphql 2>/dev/null)"
if grep -q '__typename' <<<"$gql"; then pass "graphql schema responds"
else fail "graphql returned unexpected body: ${gql:0:200}"; fi

# the explore page's disease dropdown is fed by this one
diseases="$(curl -s --max-time 30 http://localhost:4000/diseases 2>/dev/null | head -c 2000000)"
count="$(grep -o '"ID"' <<<"$diseases" | wc -l | tr -d ' ')"
if [ "${count:-0}" -gt 0 ]; then pass "/diseases returns $count diseases"
else fail "/diseases returned no diseases (explore page dropdown will be empty)"; fi

# =============================================================================
section "Result"
# =============================================================================
if [ "$FAILED" -eq 0 ]; then
  printf "  ${G}ALL CHECKS PASSED${N}\n"
  printf "  frontend:3000  nestjs:4000  graphbackend:8001  gsea:5000  clickhouse:8123  neo4j:7474  redis:6379"
  [ "$HAS_TOOLUNIVERSE" -eq 1 ] && printf "  tooluniverse:8000"
  printf "\n\n"
  exit 0
fi
printf "  ${R}%s CHECK(S) FAILED${N}\n" "$FAILED"
printf "  logs:  docker compose logs --tail 100 <service>\n\n"
exit 1
