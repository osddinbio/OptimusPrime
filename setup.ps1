#!/usr/bin/env pwsh
<#
.SYNOPSIS
  End-to-end setup of the tbep stack on Windows + Docker Desktop.

.DESCRIPTION
  Windows equivalent of the bash setup script. Every step checks what is already
  present before doing anything, so the script is safe to re-run and will only
  do the work that is actually missing:

    prereqs -> env files -> data download -> build -> neo4j alone -> neo4j
            dumps -> remaining containers -> clickhouse ingest -> verify.ps1

  The neo4j dumps go in before the rest of the stack exists, per README
  "Importing/Exporting Neo4j Data Dump", so nothing queries a database that is
  stopped mid-load.

.EXAMPLE
  .\setup.ps1
  .\setup.ps1 -Force              # re-download data, rebuild images with --no-cache
  .\setup.ps1 -Recreate           # docker compose down -v first, then full setup
  .\setup.ps1 -SkipDownload       # never touch Google Drive
  .\setup.ps1 -SkipToolUniverse   # skip the optional tooluniverse-mcp service
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [switch]$Recreate,
    [switch]$WipeNeo4jData,
    [switch]$SkipDownload,
    # tooluniverse-mcp pulls ~1GB of wheels and is optional: the backend
    # connects to it lazily and just logs a warning when it is not there,
    # losing only the 10 external MCP tools in the LLM chat.
    [switch]$SkipToolUniverse
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# --- Google Drive file ids (see DATA.txt / README) ---------------------------
$OPTIMUS_DUMP_ID   = '1_WDrT6Yu1-cR33-hkGsfs9xllhIdJT5g'
$TBEP_DUMP_ID      = '1oWPsAqvJutOO4V7iHKdJxMf1WlkPUiCO'
$CLICKHOUSE_ZIP_ID = '1GyoPD44Z8RUBBGou_ILk32DgfbwztTQq'

$CH_BACKUP_DIR = 'scripts/data/backup/clickhouse'
$NEO4J_DATA_DIR = Join-Path (Split-Path $PSScriptRoot -Parent) 'neo4j/data'

# --- output helpers ----------------------------------------------------------
function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "    [ok]   $m" -ForegroundColor Green }
function Skip($m) { Write-Host "    [skip] $m" -ForegroundColor DarkGray }
function Warn($m) { Write-Host "    [warn] $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "    [fail] $m" -ForegroundColor Red; exit 1 }

# Runs a native command and dies with its output if the exit code is non-zero.
function Invoke-Checked {
    param([string]$What, [scriptblock]$Cmd, [switch]$AllowFail)
    $out = & $Cmd 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -and -not $AllowFail) {
        Write-Host $out.Trim() -ForegroundColor DarkRed
        Die $What
    }
    return $out.Trim()
}

# A downloaded artifact only counts as present if it is non-trivially large;
# gdown writes an HTML error page (a few KB) when a download fails.
function Test-Artifact($Path, $MinMB) {
    if (-not (Test-Path $Path)) { return $false }
    return ((Get-Item $Path).Length -gt ($MinMB * 1MB))
}

# =============================================================================
Step 'Checking prerequisites'
# =============================================================================
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Die 'docker not found. Install Docker Desktop and make sure it is on PATH.'
}
Invoke-Checked 'Docker Desktop is not running (could not reach the daemon).' { docker info --format '{{.ServerVersion}}' } | Out-Null
Ok "docker $(docker version --format '{{.Server.Version}}')"

Invoke-Checked 'docker compose plugin is required.' { docker compose version } | Out-Null
Ok "$(docker compose version)"

$python = $null
foreach ($c in 'python', 'py', 'python3') {
    if (Get-Command $c -ErrorAction SilentlyContinue) { $python = $c; break }
}
if (-not $python -and -not $SkipDownload) {
    Die 'python not found; required to install gdown. Install Python or pass -SkipDownload.'
}
if ($python) { Ok "python -> $((Get-Command $python).Source)" }

# =============================================================================
Step 'Preparing env files'
# =============================================================================
foreach ($pair in @(@('.env', '.env.example'), @('backend/.env', 'backend/.env.example'), @('frontend/.env', 'frontend/.env.example'))) {
    if (Test-Path $pair[0]) {
        Skip "$($pair[0]) already exists"
    } elseif (Test-Path $pair[1]) {
        Copy-Item $pair[1] $pair[0]
        Ok "created $($pair[0]) from $($pair[1])"
    } else {
        Die "neither $($pair[0]) nor $($pair[1]) exists"
    }
}

# Root .env drives compose variable substitution.
$rootEnv = @{}
Get-Content .env | Where-Object { $_ -match '^\s*[^#\s].*=' } | ForEach-Object {
    $k, $v = $_ -split '=', 2
    $rootEnv[$k.Trim()] = ($v -split '#')[0].Trim()
}
foreach ($k in 'NEO4J_USERNAME', 'NEO4J_PASSWORD', 'REDIS_PASSWORD', 'CLICKHOUSE_USER', 'CLICKHOUSE_PASSWORD') {
    if (-not $rootEnv[$k]) { Die "set $k in .env" }
}
$NEO4J_USER = $rootEnv['NEO4J_USERNAME']
$NEO4J_PASS = $rootEnv['NEO4J_PASSWORD']
$CH_USER    = $rootEnv['CLICKHOUSE_USER']
$CH_PASS    = $rootEnv['CLICKHOUSE_PASSWORD']
Ok 'root .env has all required credentials'

# backend/.env is shared between "nest runs on the host" and "nest runs in
# compose". Inside compose, localhost is the nestjs container itself, so the
# service hostnames have to win. Patch in place (keeping a .bak) rather than
# clobbering the file, because it also holds API keys.
$beRaw = Get-Content backend/.env -Raw
$bePatched = $beRaw `
    -replace '(?m)^\s*NEO4J_HOST\s*=.*$',      'NEO4J_HOST=neo4j' `
    -replace '(?m)^\s*REDIS_HOST\s*=.*$',      'REDIS_HOST=redis' `
    -replace '(?m)^\s*CLICKHOUSE_URL\s*=.*$',  'CLICKHOUSE_URL=http://clickhouse:8123' `
    -replace '(?m)^\s*NEO4J_URI_chat\s*=.*$',  'NEO4J_URI_chat=bolt://neo4j:7687'
if ($bePatched -notmatch '(?m)^NEO4J_URI_chat=') { $bePatched += "`nNEO4J_URI_chat=bolt://neo4j:7687`n" }
if ($bePatched -ne $beRaw) {
    # Never overwrite an existing backup: a second patch would replace the
    # pristine original with an already-patched copy.
    if (-not (Test-Path backend/.env.bak)) { Copy-Item backend/.env backend/.env.bak }
    [IO.File]::WriteAllText((Resolve-Path backend/.env), $bePatched)
    Ok 'patched backend/.env to use compose service hostnames (backup: backend/.env.bak)'
} else {
    Skip 'backend/.env already points at compose service hostnames'
}

# compose bind-mounts ../neo4j/data; docker would create it as root-owned junk.
if (-not (Test-Path $NEO4J_DATA_DIR)) {
    New-Item -ItemType Directory -Force -Path $NEO4J_DATA_DIR | Out-Null
    Ok "created $NEO4J_DATA_DIR"
} else {
    Skip "$NEO4J_DATA_DIR exists"
}

# =============================================================================
Step 'Checking data files'
# =============================================================================
$needTbep    = $Force -or -not (Test-Artifact 'scripts/tbep.dump' 10)
$needOptimus = $Force -or -not (Test-Artifact 'scripts/optimus.dump' 10)
$chFiles     = @(Get-ChildItem $CH_BACKUP_DIR -File -ErrorAction SilentlyContinue |
                 Where-Object { $_.Name -match '\.(native|tsv|tsv\.gz)$' -and $_.Length -gt 1KB })
$needCh      = $Force -or ($chFiles.Count -eq 0)

if (-not $needTbep)    { Ok "scripts/tbep.dump present ($([math]::Round((Get-Item scripts/tbep.dump).Length/1MB))MB)" }
if (-not $needOptimus) { Ok "scripts/optimus.dump present ($([math]::Round((Get-Item scripts/optimus.dump).Length/1MB))MB)" }
if (-not $needCh)      { Ok "$($chFiles.Count) clickhouse backup file(s) present" }

if (($needTbep -or $needOptimus -or $needCh) -and $SkipDownload) {
    Die 'data files are missing but -SkipDownload was passed'
}

if ($needTbep -or $needOptimus -or $needCh) {
    Step 'Downloading data from Google Drive'

    & $python -c 'import gdown' 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host '    installing gdown...' -ForegroundColor DarkGray
        Invoke-Checked 'pip install gdown failed' { & $python -m pip install --quiet --user gdown } | Out-Null
    }
    Ok 'gdown available'

    function Get-Drive($Id, $Dest) {
        Write-Host "    downloading -> $Dest" -ForegroundColor DarkGray
        Invoke-Checked "download of $Dest failed" { & $python -m gdown "https://drive.google.com/uc?id=$Id" -O $Dest } | Out-Null
    }

    New-Item -ItemType Directory -Force -Path $CH_BACKUP_DIR | Out-Null
    $tmp = Join-Path ([IO.Path]::GetTempPath()) "tbep-setup-$PID"
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        if ($needTbep)    { Get-Drive $TBEP_DUMP_ID    'scripts/tbep.dump' }
        if ($needOptimus) { Get-Drive $OPTIMUS_DUMP_ID 'scripts/optimus.dump' }
        if ($needCh) {
            $zip = Join-Path $tmp 'clickhouse.zip'
            Get-Drive $CLICKHOUSE_ZIP_ID $zip
            Expand-Archive -Path $zip -DestinationPath $CH_BACKUP_DIR -Force
            # the zip may contain a top-level folder; flatten it
            Get-ChildItem $CH_BACKUP_DIR -Recurse -File |
                Where-Object { $_.DirectoryName -ne (Resolve-Path $CH_BACKUP_DIR).Path } |
                ForEach-Object { Move-Item $_.FullName $CH_BACKUP_DIR -Force }
            Ok "unzipped clickhouse backup into $CH_BACKUP_DIR"
        }
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    if (-not (Test-Artifact 'scripts/tbep.dump' 10))    { Die 'scripts/tbep.dump is missing or too small after download' }
    if (-not (Test-Artifact 'scripts/optimus.dump' 10)) { Die 'scripts/optimus.dump is missing or too small after download' }
}

# =============================================================================
Step 'Preparing the docker stack'
# =============================================================================
if ($Recreate) {
    Warn 'tearing down existing stack (-Recreate): containers + named volumes'
    docker compose down -v --remove-orphans 2>&1 | Out-String | Write-Host
    Ok 'containers and named volumes removed'
}
# ../neo4j/data is a bind mount that may hold databases beyond tbep/optimus,
# so it survives -Recreate; the dumps are loaded with --overwrite-destination.
if ($WipeNeo4jData -and (Test-Path $NEO4J_DATA_DIR)) {
    Warn 'wiping ../neo4j/data (-WipeNeo4jData): ALL neo4j databases will be lost'
    docker compose down 2>&1 | Out-Null
    Remove-Item (Join-Path $NEO4J_DATA_DIR '*') -Recurse -Force -ErrorAction SilentlyContinue
    Ok 'cleared ../neo4j/data'
}

# Published ports have to be free before `up`, otherwise compose fails halfway
# through with half the stack running. Ports already held by our own containers
# are fine - those get replaced.
$ourContainers = (docker ps --format '{{.Names}}') -split "`r?`n"
$portOwners = @{
    3000 = 'frontend'; 4000 = 'nestjs'; 5000 = 'gsea'; 8000 = 'tooluniverse-mcp'
    8001 = 'graphbackend'; 8123 = 'clickhouse'; 9000 = 'clickhouse'
    6379 = 'redis'; 7474 = 'neo4j'; 7687 = 'neo4j'
}
$conflicts = @()
foreach ($port in $portOwners.Keys | Sort-Object) {
    if ($SkipToolUniverse -and $portOwners[$port] -eq 'tooluniverse-mcp') { continue }
    if ($ourContainers -contains $portOwners[$port]) { continue }
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $conn) { continue }
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    $conflicts += "port $port (needed by $($portOwners[$port])) is held by PID $($conn.OwningProcess) $($proc.ProcessName)"
}
# Not fatal on its own: Windows lets two sockets share a port in some cases, so
# docker may still bind fine. `up` below is the real arbiter - it just gets to
# blame the right process when it fails.
if ($conflicts) { $conflicts | ForEach-Object { Warn $_ } }
else { Ok 'all published ports are free' }

$services = 'neo4j', 'redis', 'clickhouse', 'nestjs', 'frontend', 'gsea', 'graphbackend', 'tooluniverse-mcp'
if ($SkipToolUniverse) {
    $services = $services | Where-Object { $_ -ne 'tooluniverse-mcp' }
    Warn 'skipping tooluniverse-mcp (-SkipToolUniverse); LLM chat loses its external MCP tools'
    docker compose rm -sf tooluniverse-mcp 2>&1 | Out-Null
}

$buildArgs = @('compose', 'build')
if ($Force) { $buildArgs += '--no-cache' }
$buildArgs += $services
Write-Host '    building images (first run pulls + compiles, this takes a while)...' -ForegroundColor DarkGray
# The python images pull ~1GB of wheels from PyPI; on a flaky link that times
# out. The Dockerfiles keep a BuildKit pip cache, so a retry resumes cheaply.
for ($attempt = 1; $attempt -le 3; $attempt++) {
    & docker @buildArgs
    if ($LASTEXITCODE -eq 0) { break }
    if ($attempt -eq 3) { Die 'docker compose build failed after 3 attempts' }
    Warn "build attempt $attempt failed (usually a PyPI/registry timeout) - retrying"
}
Ok 'images built'

# --- wait helper -------------------------------------------------------------
function Wait-For {
    param([string]$What, [int]$TimeoutSec, [scriptblock]$Test)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        try { if (& $Test) { Ok "$What ready"; return } } catch { }
        Start-Sleep -Seconds 3
    }
    Die "timed out after ${TimeoutSec}s waiting for $What"
}

function Invoke-Cypher {
    param([string]$Query, [string]$Database)
    $a = @('exec', 'neo4j', 'cypher-shell', '-u', $NEO4J_USER, '-p', $NEO4J_PASS)
    if ($Database) { $a += @('-d', $Database) }
    $a += $Query
    return (& docker @a 2>&1 | Out-String)
}

# =============================================================================
Step 'Starting neo4j on its own'
# =============================================================================
# The dumps go in before anything else exists, so nestjs is not hammering a
# database that is stopped mid-load. --no-deps keeps compose from pulling the
# rest of the stack in on its own.
& docker compose up -d --no-deps neo4j
if ($LASTEXITCODE -ne 0) {
    if ($conflicts) { $conflicts | ForEach-Object { Warn "likely cause: $_" } }
    Die 'docker compose up neo4j failed'
}
Wait-For 'neo4j bolt' 300 { (Invoke-Cypher 'RETURN 1' | Out-Null); $LASTEXITCODE -eq 0 }

# =============================================================================
Step 'Loading neo4j dumps'
# =============================================================================
# Follows README "Importing/Exporting Neo4j Data Dump" step 2: stop both
# databases, load both dumps, recreate the container, and only then
# CREATE/START - the DBMS has to restart before it sees the new store files.
foreach ($db in 'tbep', 'optimus') {
    # a started database holds a lock on its store files
    Invoke-Cypher "STOP DATABASE $db" | Out-Null
}
foreach ($db in 'tbep', 'optimus') {
    Write-Host "    loading $db..." -ForegroundColor DarkGray
    $out = & docker exec neo4j neo4j-admin database load --overwrite-destination --from-path=/var/lib/neo4j/import/ $db 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
        Write-Host $out.Trim() -ForegroundColor DarkRed
        Die "neo4j-admin database load $db failed"
    }
    Ok "loaded dump for $db"
}

Write-Host '    recreating the neo4j container...' -ForegroundColor DarkGray
& docker compose down neo4j 2>&1 | Out-Null
& docker compose up -d --no-deps neo4j 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Die 'could not restart neo4j after loading the dumps' }
Wait-For 'neo4j bolt' 300 { (Invoke-Cypher 'RETURN 1' | Out-Null); $LASTEXITCODE -eq 0 }

foreach ($db in 'tbep', 'optimus') {
    Invoke-Cypher "CREATE DATABASE $db IF NOT EXISTS" | Out-Null
    Invoke-Cypher "START DATABASE $db" | Out-Null
}
foreach ($db in 'tbep', 'optimus') {
    Wait-For "database $db online" 300 { (Invoke-Cypher 'RETURN 1' -Database $db) -notmatch 'not up to date|unavailable|DatabaseUnavailable' -and $LASTEXITCODE -eq 0 }
}

# =============================================================================
Step 'Starting the remaining containers'
# =============================================================================
# --no-deps + an explicit list, so nestjs's depends_on cannot drag
# tooluniverse-mcp back in when it was skipped.
$rest = $services | Where-Object { $_ -ne 'neo4j' }
& docker compose up -d --no-deps @rest
if ($LASTEXITCODE -ne 0) {
    if ($conflicts) { $conflicts | ForEach-Object { Warn "likely cause: $_" } }
    Die 'docker compose up failed'
}
Ok "containers started: $($rest -join ', ')"

# =============================================================================
Step 'Waiting for nestjs to create the ClickHouse schema'
# =============================================================================
function Invoke-ClickHouse([string]$Query) {
    return (& docker exec clickhouse clickhouse-client --user $CH_USER --password $CH_PASS --query $Query 2>&1 | Out-String).Trim()
}

Wait-For 'clickhouse' 180 { (Invoke-ClickHouse 'SELECT 1') -eq '1' }

# nestjs runs backend/src/clickhouse/migrations on boot; 010 is the last one.
Wait-For 'clickhouse migrations (run by nestjs)' 300 {
    (Invoke-ClickHouse "SELECT max(toUInt32(version)) FROM migrations") -eq '10'
}

# =============================================================================
Step 'Ingesting ClickHouse data'
# =============================================================================
# The ingest itself lives in scripts/data/backup/load-clickhouse.sh, which is
# the same file setup.sh runs - compose mounts that directory at /backup inside
# the clickhouse container, so both host scripts share one copy of the logic.
if (-not (Test-Path 'scripts/data/backup/load-clickhouse.sh')) {
    Die 'scripts/data/backup/load-clickhouse.sh is missing'
}
& docker exec -e CH_USER=$CH_USER -e CH_PASS=$CH_PASS clickhouse bash /backup/load-clickhouse.sh
if ($LASTEXITCODE -ne 0) { Die 'clickhouse ingest failed' }
Ok 'clickhouse data ingested'

# =============================================================================
Step 'Verifying'
# =============================================================================
& (Join-Path $PSScriptRoot 'verify.ps1')
exit $LASTEXITCODE
