#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Read-only health check of the tbep stack: containers, neo4j databases,
  clickhouse tables and row counts, and the HTTP endpoints.

.DESCRIPTION
  Changes nothing. Exits 0 if everything passes, 1 otherwise.
  Run on its own at any time, or let setup.ps1 call it as its last step.

.EXAMPLE
  .\verify.ps1
#>
[CmdletBinding()]
param()

Set-Location $PSScriptRoot
$script:failed = 0

function Section($m) { Write-Host "`n--- $m ---" -ForegroundColor Cyan }
function Pass($m)    { Write-Host "  PASS  $m" -ForegroundColor Green }
function Fail($m)    { Write-Host "  FAIL  $m" -ForegroundColor Red; $script:failed++ }
function Info($m)    { Write-Host "        $m" -ForegroundColor DarkGray }

# --- credentials from the root .env -----------------------------------------
$env_ = @{}
if (-not (Test-Path .env)) { Fail 'no .env file'; exit 1 }
Get-Content .env | Where-Object { $_ -match '^\s*[^#\s].*=' } | ForEach-Object {
    $k, $v = $_ -split '=', 2
    $env_[$k.Trim()] = ($v -split '#')[0].Trim()
}
$NEO4J_USER = $env_['NEO4J_USERNAME']; $NEO4J_PASS = $env_['NEO4J_PASSWORD']
$CH_USER = $env_['CLICKHOUSE_USER'];   $CH_PASS = $env_['CLICKHOUSE_PASSWORD']
$REDIS_PASS = $env_['REDIS_PASSWORD']

function Invoke-Cypher {
    param([string]$Query, [string]$Database)
    $a = @('exec', 'neo4j', 'cypher-shell', '--format', 'plain', '-u', $NEO4J_USER, '-p', $NEO4J_PASS)
    if ($Database) { $a += @('-d', $Database) }
    $a += $Query
    return (& docker @a 2>&1 | Out-String).Trim()
}
function Invoke-ClickHouse([string]$Query) {
    return (& docker exec clickhouse clickhouse-client --user $CH_USER --password $CH_PASS --query $Query 2>&1 | Out-String).Trim()
}

# =============================================================================
Section 'Containers'
# =============================================================================
$expected = 'neo4j', 'clickhouse', 'redis', 'nestjs', 'frontend', 'gsea', 'graphbackend'
$running = @{}
docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}' | ForEach-Object {
    $n, $s, $st = $_ -split '\|', 3
    $running[$n] = @{ State = $s; Status = $st }
}
foreach ($c in $expected) {
    if (-not $running.ContainsKey($c)) { Fail "$c : not created" }
    elseif ($running[$c].State -ne 'running') { Fail "$c : $($running[$c].Status)" }
    else { Pass "$c : $($running[$c].Status)" }
}
# optional: the backend connects to it lazily and degrades to a warning
$hasToolUniverse = $running.ContainsKey('tooluniverse-mcp') -and $running['tooluniverse-mcp'].State -eq 'running'
if ($hasToolUniverse) { Pass "tooluniverse-mcp : $($running['tooluniverse-mcp'].Status)" }
else { Info 'tooluniverse-mcp : not running (optional - LLM chat loses its external MCP tools)' }

# =============================================================================
Section 'Neo4j'
# =============================================================================
$dbs = Invoke-Cypher 'SHOW DATABASES YIELD name, currentStatus RETURN name, currentStatus'
Info ($dbs -replace "`r?`n", ' | ')
foreach ($db in 'tbep', 'optimus') {
    if ($dbs -match "(?m)^`"?$db`"?,\s*`"?online`"?") { Pass "database '$db' is online" }
    else { Fail "database '$db' is not online" }
}
foreach ($db in 'tbep', 'optimus') {
    $nodes = (Invoke-Cypher 'MATCH (n) RETURN count(n) AS c' -Database $db) -split "`r?`n" | Select-Object -Last 1
    $rels  = (Invoke-Cypher 'MATCH ()-[r]->() RETURN count(r) AS c' -Database $db) -split "`r?`n" | Select-Object -Last 1
    if (($nodes -as [long]) -gt 0) { Pass "$db : $nodes nodes, $rels relationships" }
    else { Fail "$db : node count is '$nodes' (expected > 0)" }
}
$labels = Invoke-Cypher 'CALL db.labels() YIELD label RETURN label' -Database 'tbep'
Info "tbep labels: $(($labels -split "`r?`n" | Select-Object -Skip 1) -join ', ')"
$olabels = Invoke-Cypher 'CALL db.labels() YIELD label RETURN label' -Database 'optimus'
Info "optimus labels: $(($olabels -split "`r?`n" | Select-Object -Skip 1) -join ', ')"

# =============================================================================
Section 'ClickHouse'
# =============================================================================
$expectedTables = @(
    'overall_association_score', 'datasource_association_score',
    'target_prioritization_factors', 'differential_expression',
    'genetics', 'pathway', 'druggability', 'tissue_specificity',
    'mv_datasource_association_score_overall_association_score'
)
$existing = (Invoke-ClickHouse "SELECT name FROM system.tables WHERE database = currentDatabase()") -split "`r?`n"
foreach ($t in $expectedTables) {
    if ($existing -notcontains $t) { Fail "table '$t' does not exist"; continue }
    $n = Invoke-ClickHouse "SELECT count() FROM ``$t``"
    if (($n -as [long]) -gt 0) { Pass ("{0,-56} {1,14:N0} rows" -f $t, [long]$n) }
    else { Fail "$t : 0 rows" }
}
$mig = Invoke-ClickHouse 'SELECT max(toUInt32(version)) FROM migrations'
if ($mig -eq '10') { Pass "migrations applied up to version $mig" } else { Fail "last applied migration is '$mig' (expected 10)" }

# =============================================================================
Section 'Redis'
# =============================================================================
$pong = (& docker exec redis redis-cli -a $REDIS_PASS --no-auth-warning ping 2>&1 | Out-String).Trim()
if ($pong -match 'PONG') { Pass 'redis responds to PING' } else { Fail "redis PING -> $pong" }

# =============================================================================
Section 'HTTP endpoints'
# =============================================================================
function Test-Http {
    param([string]$Name, [string]$Url, [string]$Method = 'GET', $Body = $null, [int[]]$Ok = @(200))
    try {
        $p = @{ Uri = $Url; Method = $Method; TimeoutSec = 20; UseBasicParsing = $true; ErrorAction = 'Stop' }
        if ($Body) { $p.Body = $Body; $p.ContentType = 'application/json' }
        $r = Invoke-WebRequest @p
        if ($Ok -contains $r.StatusCode) { Pass "$Name ($Url) -> $($r.StatusCode)"; return $r }
        Fail "$Name ($Url) -> $($r.StatusCode)"
    } catch {
        $code = $_.Exception.Response.StatusCode.value__
        if ($code -and $Ok -contains $code) { Pass "$Name ($Url) -> $code"; return }
        Fail "$Name ($Url) -> $($_.Exception.Message)"
    }
    return $null
}

Test-Http 'frontend'     'http://localhost:3000/'            -Ok 200, 401 | Out-Null
Test-Http 'neo4j http'   'http://localhost:7474/'            | Out-Null
Test-Http 'clickhouse'   'http://localhost:8123/ping'        | Out-Null
Test-Http 'gsea'         'http://localhost:5000/'            -Ok 200, 404, 405 | Out-Null
Test-Http 'graphbackend' 'http://localhost:8001/'            -Ok 200, 404, 405 | Out-Null
if ($hasToolUniverse) { Test-Http 'tooluniverse' 'http://localhost:8000/mcp' -Ok 200, 400, 404, 405, 406 | Out-Null }

$gql = Test-Http 'nestjs graphql' 'http://localhost:4000/graphql' -Method POST -Body '{"query":"{ __typename }"}'
if ($gql -and $gql.Content -match '__typename') { Pass 'graphql schema responds' }
elseif ($gql) { Fail "graphql returned unexpected body: $($gql.Content.Substring(0, [Math]::Min(200, $gql.Content.Length)))" }

# the explore page's disease dropdown is fed by this one
try {
    $d = Invoke-RestMethod -Uri 'http://localhost:4000/diseases' -TimeoutSec 60
    if ($d.Count -gt 0) { Pass "/diseases returns $($d.Count) diseases" }
    else { Fail '/diseases returned no diseases (explore page dropdown will be empty)' }
} catch {
    Fail "/diseases failed: $($_.Exception.Message)"
}

# =============================================================================
Section 'Result'
# =============================================================================
if ($script:failed -eq 0) {
    Write-Host "  ALL CHECKS PASSED" -ForegroundColor Green
    Write-Host "  frontend:3000  nestjs:4000  graphbackend:8001  gsea:5000  clickhouse:8123  neo4j:7474  redis:6379$(if ($hasToolUniverse) { '  tooluniverse:8000' })`n"
    exit 0
}
Write-Host "  $script:failed CHECK(S) FAILED" -ForegroundColor Red
Write-Host "  logs:  docker compose logs --tail 100 <service>`n"
exit 1
