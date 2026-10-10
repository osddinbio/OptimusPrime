# TBEP Deployment Guide

Install the Target & Biomarker Exploration Portal (TBEP) on a Linux server (Ubuntu 22.04 / 24.04 recommended; 8+ CPU cores, 32 GB RAM, 200 GB+ SSD). The whole stack runs as Docker containers, and `setup.sh` installs it end to end. On Windows, use `setup.ps1` / `verify.ps1` instead.

**Contents:** [1. Prerequisites](#1-prerequisites) · [2. Env files](#2-env-files) · [3. Install and verify](#3-install-and-verify) · [4. Troubleshooting](#4-troubleshooting)

## 1. Prerequisites

Run these once on a fresh server.

```bash
# Base packages
sudo apt update
sudo apt install -y git curl unzip python3 python3-pip ca-certificates

# Docker (official repository)
sudo apt remove -y docker.io docker-doc docker-compose podman-docker containerd runc
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker

# Run docker without sudo, then check it
sudo usermod -aG docker $USER
newgrp docker
docker run hello-world

# Get the code
git clone https://github.com/23abdul23/tbep.git && cd tbep
chmod +x setup.sh verify.sh
```

- `git`, `curl`, `unzip`: fetch the code and the data downloads.
- `python3`: `setup.sh` uses it to install `gdown`, which downloads the Neo4j dumps and ClickHouse backups from Google Drive. It is not needed with `--skip-download`.
- Docker with the Compose plugin: builds and runs every service (ports are listed under [Port already in use](#port-already-in-use)).

## 2. Env files

Create the three env files from their examples:

```bash
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Edit each file (`nano <file>`) and change only the variables below. Keep the rest at their defaults. Never commit these files or send them to anyone.

### `.env` (repo root)

Compose reads this file. `setup.sh` stops if `NEO4J_USERNAME`, `NEO4J_PASSWORD`, `REDIS_PASSWORD`, `CLICKHOUSE_USER` or `CLICKHOUSE_PASSWORD` is empty.

| Variable | Set to |
| --- | --- |
| `NEO4J_USERNAME`, `NEO4J_PASSWORD` | Neo4j login. Choose a strong password. |
| `REDIS_PASSWORD` | Redis password. |
| `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | ClickHouse login (user defaults to `default`). Choose a strong password. |

### `backend/.env`

The NestJS backend reads this file. `setup.sh` rewrites `NEO4J_HOST`, `REDIS_HOST`, `CLICKHOUSE_URL` and `NEO4J_URI_chat` to the Docker service names (saving the original as `backend/.env.bak`), so leave those alone.

| Variable | Set to |
| --- | --- |
| `NEO4J_PASSWORD`, `REDIS_PASSWORD`, `CLICKHOUSE_PASSWORD` | Must equal the values in the root `.env`. The example values (`optimus-password`, `test1234`) will not work. |
| `JWT_SECRET` | A long random string. |
| `OPENAI_API_KEY` | Your key (and `OPENAI_BASE_URL` if you use another OpenAI-compatible provider). Needed for LLM chat. |

### `frontend/.env`

The Next.js frontend reads this file at build time. After changing it, rebuild with `docker compose build frontend && docker compose up -d frontend`.

| Variable | Set to |
| --- | --- |
| `NEXT_PUBLIC_BACKEND_URL`, `NEXT_PUBLIC_LLM_BACKEND_URL` | Public URL of the NestJS backend, as the user's browser reaches it (for example `https://api.example.org`, or `http://SERVER_IP:4000` before Nginx). |
| `NEXT_PUBLIC_PYTHON_BACKEND_URL` | Public URL of the GSEA / Python service. |
| `NEXT_PUBLIC_SITE_URL` | Public URL of the site (for example `https://tbep.example.org`). |
| `AUTH_MAP` | Login accounts in the form `"user1=password1;user2=password2"`. Replace the defaults. |

## 3. Install and verify

1. Run the installer. It checks what already exists, so it is safe to re-run:

   ```bash
   ./setup.sh
   ```

   It downloads the data, builds the images, starts Neo4j, loads the `tbep` and `optimus` dumps, starts the remaining containers, waits for the ClickHouse migrations (version 10), loads the ClickHouse data and then runs `verify.sh`. Options: `--force` (re-download, rebuild with no cache), `--recreate` (`docker compose down -v` first), `--skip-download`, `--skip-tooluniverse`, `--skip-gsea`, `--wipe-neo4j-data` (**destroys all Neo4j databases**), `--list`, `--only "<steps>"`.

2. Check the result. This is read-only and can be run at any time:

   ```bash
   ./verify.sh
   ```

   Success ends with `ALL CHECKS PASSED`. The app is at `http://SERVER_IP:3000` and the GraphQL API at `http://SERVER_IP:4000/graphql`.

If something fails, see [Troubleshooting](#4-troubleshooting).

## 4. Troubleshooting

Several subsections below hold the manual steps that `setup.sh` automates. Load the env first for commands that use `$NEO4J_PASSWORD` and similar: `set -a; . ./.env; set +a`.

- [504 Gateway Timeout after building the frontend and loading data](#504-gateway-timeout-after-building-the-frontend-and-loading-data)
- [Containers, logs and everyday commands](#containers-logs-and-everyday-commands)
- [Port already in use](#port-already-in-use)
- [verify.sh reports a failure](#verifysh-reports-a-failure)
- [Neo4j](#neo4j) · [Manual: load Neo4j data](#manual-load-neo4j-data) · [Manual: export and import Neo4j dumps](#manual-export-and-import-neo4j-dumps)
- [ClickHouse](#clickhouse) · [Manual: load ClickHouse data](#manual-load-clickhouse-data) · [Manual: export and import ClickHouse data](#manual-export-and-import-clickhouse-data)
- [Redis](#redis) · [NestJS](#nestjs) · [Frontend](#frontend) · [Graph Backend](#graph-backend) · [GSEA](#gsea) · [ToolUniverse](#tooluniverse)
- [Manual: developer setup](#manual-developer-setup)
- [Manual: Nginx reverse proxy and HTTPS](#manual-nginx-reverse-proxy-and-https)
- [Updating and backups](#updating-and-backups)

### 504 Gateway Timeout after building the frontend and loading data

**Symptom:** the site returns `504 Gateway Timeout` after the frontend has been built and the data has been loaded, although `./verify.sh` passes and `http://SERVER_IP:3000` works directly.

**Fix:** restart the gateway. `compose.yml` has no `api-gateway` service. The gateway is the Nginx installed on the host (see [Manual: Nginx reverse proxy and HTTPS](#manual-nginx-reverse-proxy-and-https)), so restart that:

```bash
sudo nginx -t
sudo systemctl restart nginx
```

If your deployment fronts the stack with an `api-gateway` container, the equivalent is `docker compose restart api-gateway`.

### Containers, logs and everyday commands

```bash
docker compose ps
docker ps
docker compose logs --tail 100 <service>
docker compose logs -f <service>
docker compose logs
docker compose logs -f
docker compose logs --tail 100 nestjs
```

`<service>` is one of `neo4j`, `redis`, `clickhouse`, `nestjs`, `frontend`, `gsea`, `graphbackend`, `tooluniverse-mcp`.

```bash
docker compose up -d        # start the stack without running setup.sh
docker compose stop         # stop, keep containers and volumes
docker compose start
docker compose restart
docker compose restart nestjs
docker compose restart frontend
docker compose down         # remove containers and network, keep named volumes
docker compose up -d --build nestjs
docker compose up -d --build frontend
docker compose up -d --build graphbackend
docker volume ls            # redis-cache and clickhouse-data hold data; do not delete casually
```

### Port already in use

| Port | Service |
| --- | --- |
| 3000 | frontend |
| 4000 | nestjs |
| 5000 | gsea |
| 8000 | tooluniverse-mcp |
| 8001 | graphbackend |
| 6379 | redis |
| 7474, 7687 | neo4j |
| 8123, 9500 | clickhouse |

```bash
sudo lsof -i :3000
sudo lsof -i :4000
```

Stop the conflicting process, or change the port mapping in `compose.yml`. Do not expose the Redis, Neo4j and ClickHouse ports publicly.

### verify.sh reports a failure

```bash
./verify.sh
docker compose logs --tail 100 <service>
```

The `FAIL` line names the component (for example `FAIL neo4j`, `FAIL table 'genetics' : 0 rows`, `FAIL nestjs graphql`). Check that service's logs. When asking for help, send the output of `docker compose ps`, `./verify.sh` and `docker compose logs --tail 200 <service>`. Never send the `.env` files.

### Neo4j

```bash
docker logs neo4j --tail 100
docker ps --filter name=neo4j
docker exec neo4j cypher-shell \
  -u "$NEO4J_USERNAME" \
  -p "$NEO4J_PASSWORD" \
  "SHOW DATABASES"
```

`tbep` must be `online`. If it is not, read the logs before trying another restore. The Neo4j browser is at `http://SERVER_IP:7474` (Bolt: `bolt://SERVER_IP:7687`).

### Manual: load Neo4j data

Use this if `setup.sh` could not load the dumps. Keep the dumps (`tbep.dump`, `optimus.dump`) in the [scripts](scripts) folder, which is mounted into the container at `/var/lib/neo4j/import/`.

```bash
# Transfer files to the server, if the server doesn't have the dump data
scp -r <source-path> <username>@<server-ip>:<destination-path>
```

```bash
# For development, use
# docker compose up -d --build --profile dev
# For production, use
docker compose up -d --build
docker exec -it neo4j neo4j-admin database load --from-path=/var/lib/neo4j/import/ tbep
docker exec -it neo4j neo4j-admin database load --from-path=/var/lib/neo4j/import/ optimus
# Change the username (default username is neo4j) and password
docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "CREATE DATABASE tbep; START DATABASE tbep;"
docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "CREATE DATABASE optimus; START DATABASE optimus;"
```

Once the data is seeded and the databases are online, restart Neo4j:

```bash
docker compose restart neo4j
```

To dump the databases for data migration:

```bash
# First, stop the database
docker compose exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "STOP DATABASE tbep;"
docker compose exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "STOP DATABASE optimus;"
# Dump the databases
docker exec -it neo4j neo4j-admin database dump tbep --to-path=/var/lib/neo4j/import/backups
docker exec -it neo4j neo4j-admin database dump optimus --to-path=/var/lib/neo4j/import/backups
```

### Manual: export and import Neo4j dumps

1. Export the databases:

   ```bash
   # Dump tbep
   docker exec -it neo4j neo4j-admin database dump --overwrite-destination --to-path=/var/lib/neo4j/import/data/backup tbep
   # Dump optimus
   docker exec -it neo4j neo4j-admin database dump --overwrite-destination --to-path=/var/lib/neo4j/import/data/backup optimus
   ```

   The dump lands in [scripts/data/backup](./scripts/data/backup) and overwrites any existing dump there, so rename the old one first.

2. Import the dumps into another instance (this overwrites the existing databases):

   ```bash
   # First, make the databases offline
   docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "STOP DATABASE tbep;"
   docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "STOP DATABASE optimus;"
   # Now, you can import the database dumps
   docker exec -it neo4j neo4j-admin database load --overwrite-destination --from-path=/var/lib/neo4j/import/data/backup tbep
   docker exec -it neo4j neo4j-admin database load --overwrite-destination --from-path=/var/lib/neo4j/import/data/backup optimus
   # Now, restart the container
   docker compose down neo4j && docker compose up -d neo4j
   # Now, you can start the databases
   docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "CREATE DATABASE tbep IF NOT EXISTS; START DATABASE tbep;"
   docker exec -it neo4j cypher-shell -u neo4j -p $NEO4J_PASSWORD "CREATE DATABASE optimus IF NOT EXISTS; START DATABASE optimus;"
   ```

   To keep the existing database, import into a new database name and switch to it.

3. To ingest data from scratch, see the [Scripts Usage Documentation](./scripts/README.md).

### ClickHouse

```bash
docker logs clickhouse --tail 100
curl http://localhost:8123/ping
docker exec clickhouse clickhouse-client \
  --user "$CLICKHOUSE_USER" \
  --password "$CLICKHOUSE_PASSWORD" \
  --query "SELECT max(toUInt32(version)) FROM migrations"
```

`/ping` returns `Ok.` and the migration query must return `10`. NestJS creates the tables on startup, so if the migration version is wrong, check `docker compose logs --tail 200 nestjs`.

### Manual: load ClickHouse data

Use this if the automatic ingest failed. Get the `.tsv` files from this [gdrive folder](https://drive.google.com/drive/u/2/folders/1hoTWkPy0De9uevtK4YMxGSCmUwijY29y), unzip them and place them in [`scripts/data/backup/clickhouse`](./scripts/data/backup/clickhouse/). All services (including ClickHouse) must be running, because the tables are created by the application. The files must match the expected schema.

If tables are in TSV format:

```bash
docker exec -it clickhouse bash -c '
   set -e
   for f in /backup/clickhouse/*.tsv /backup/clickhouse/*.tsv.gz; do
      table_name=$(sed -E "s/\.tsv(\.gz)?$//" <<< "$(basename $f)")
      if [[ $table_name == "*" ]]; then
      continue
      fi
      clickhouse-client --query="TRUNCATE TABLE $table_name"
      if [[ $f == *.gz ]]; then
      gunzip -c "$f" | clickhouse-client --query="INSERT INTO $table_name FORMAT TabSeparatedWithNames"
      else
      clickhouse-client --query="INSERT INTO $table_name FORMAT TabSeparatedWithNames" < "$f"
      fi
      echo "Loaded $table_name from $f"
   done
'
```

If tables are in Native format:

```bash
docker exec -it clickhouse bash -c '
   set -e
   for f in /backup/clickhouse/*.native; do
      table_name=$(sed -E "s/\.native$//" <<< "$(basename $f)")
      clickhouse-client --query="TRUNCATE TABLE $table_name"
      clickhouse-client --query="INSERT INTO $table_name FORMAT Native" < "$f"
      echo "Loaded $table_name from $f"
   done
'
```

If the materialized view table was not created, create it manually:

```bash
docker exec -it clickhouse clickhouse-client --query "DROP TABLE IF EXISTS mv_datasource_association_score_overall_association_score;"

docker exec -it clickhouse clickhouse-client --query "CREATE MATERIALIZED VIEW IF NOT EXISTS mv_datasource_association_score_overall_association_score
ENGINE = MergeTree()
ORDER BY (disease_id, gene_id)
POPULATE
AS
SELECT
  das.gene_id,
  das.gene_name,
  das.disease_id,
  das.datasource_id,
  das.score AS datasource_score,
  oas.score AS overall_score
FROM datasource_association_score das
JOIN overall_association_score oas
  ON das.gene_id = oas.gene_id AND das.disease_id = oas.disease_id;"
```

### Manual: export and import ClickHouse data

**Export** all tables as `.tsv` (one file per table). Run on the server:

```bash
docker exec -it clickhouse bash -c '
  mkdir -p /backup/clickhouse
  for t in $(clickhouse-client --query="SHOW TABLES" --format=TabSeparated); do
    clickhouse-client --query="SELECT * FROM $t FORMAT TabSeparated" > /backup/clickhouse/${t}.tsv
    echo "Exported $t to /backup/clickhouse/${t}.tsv"
  done
'
```

The files appear in `scripts/data/backup/clickhouse` (mounted as `/backup/clickhouse` in the container). To export in `.native` format instead:

```bash
docker exec -it clickhouse bash -c '
  mkdir -p /backup/clickhouse
  for t in $(clickhouse-client --query="SHOW TABLES" --format=TabSeparated); do
    clickhouse-client --query="SELECT * FROM $t FORMAT Native" > /backup/clickhouse/${t}.native
    echo "Exported $t to /backup/clickhouse/${t}.native"
  done
'
```

Copy the files to your local machine (run locally; replace `<port>`, `<username>`, `<server-ip>`):

```bash
scp -P <port> -r <username>@<server-ip>:/path/to/server/scripts/data/backup/clickhouse/*.tsv /path/to/local/backup/
```

**Import** on another server:

1. Copy the files to the server (run locally; adjust the destination path to your server):

   ```bash
   scp -P <port> -r /path/to/local/backup/*.tsv <username>@<server-ip>:/path/to/server/scripts/data/backup/clickhouse/
   ```

2. Check that `compose.yml` mounts the backup directory into the ClickHouse service:

   ```yaml
   services:
     clickhouse:
       ...
       volumes:
         - clickhouse-data:/var/lib/clickhouse
         - ./scripts/data/backup:/backup
   ```

3. Start all services (the app creates the tables):

   ```bash
   docker compose up -d
   ```

4. Load the tables. For `.tsv` files:

   ```bash
   docker exec -it clickhouse bash -c '
     for f in /backup/clickhouse/*.tsv; do
       t=$(basename "$f" .tsv)
       clickhouse-client --query="INSERT INTO $t FORMAT TabSeparated" < "$f"
       echo "Loaded $t from $f"
     done
   '
   ```

   For `.native` files:

   ```bash
   docker exec -it clickhouse bash -c '
     for f in /backup/clickhouse/*.native; do
       t=$(basename "$f" .native)
       clickhouse-client --query="INSERT INTO $t FORMAT Native" < "$f"
       echo "Loaded $t from $f"
     done
   '
   ```

If you change the backup path, update the volume mount and the import command to match.

### Redis

```bash
docker logs redis --tail 100
docker exec redis redis-cli \
  -a "$REDIS_PASSWORD" \
  --no-auth-warning ping
```

Expected: `PONG`.

### NestJS

```bash
docker compose logs --tail 200 nestjs
```

Check the Neo4j, Redis and ClickHouse connections, the LLM settings and the migrations. The container must resolve `neo4j`, `redis`, `clickhouse` and `tooluniverse-mcp`. Inside the container, use `http://clickhouse:8123`, never `localhost`. The GraphQL API is at `http://SERVER_IP:4000/graphql`, and `http://SERVER_IP:4000/diseases` must return diseases (the Explore page needs it).

### Frontend

```bash
docker compose logs --tail 200 frontend
```

If the page loads but API calls fail, check that `NEXT_PUBLIC_BACKEND_URL` is reachable from the user's browser, then rebuild:

```bash
docker compose build frontend
docker compose up -d frontend
```

### Graph Backend

```bash
docker compose logs --tail 200 graphbackend
```

It must be able to reach `neo4j:7687`.

### GSEA

```bash
docker compose logs --tail 200 gsea
curl http://localhost:5000/
```

### ToolUniverse

```bash
docker compose logs --tail 200 tooluniverse-mcp
curl http://localhost:8000/mcp
```

Optional service. If it is down, the core app works but LLM chat loses its external MCP tools.

### Manual: developer setup

Only needed when developing the application. For production, pull the images and skip this.

Download the video files from the [gdrive folder](https://drive.google.com/drive/folders/1lPA_F8oyIHQddTmsTEK1VU92WnYp-YD7?usp=sharing) and place them in [`frontend/public/video/`](https://github.com/mizzoudbl/tbep-frontend/tree/main/public/video). They are not in the repository or in `git lfs`.

Because of a CSS issue when building the frontend container, build the frontend before running docker compose up in development (`dev` profile). This is not required for deployment.

```bash
cd frontend
pnpm install # or npm install
pnpm build # or npm run build
```

Run the services in development mode with [compose.dev.yml](./compose.dev.yml), so code changes show up without restarting:

```bash
docker compose -f compose.yml -f compose.dev.yml up -d --build
```

Before starting the services, make sure the image tag of the `frontend` service matches your domain. For more on the backend and frontend, see their READMEs: [backend](https://github.com/mizzoudbl/tbep-backend/blob/main/README.md), [frontend](https://github.com/mizzoudbl/tbep-frontend/blob/main/README.md).

### Manual: Nginx reverse proxy and HTTPS

For an Internet-facing server, put Nginx in front of the frontend (`:3000`) and NestJS (`:4000`). It runs on the host, not in Docker.

```bash
# Install essential packages & open firewall ports
sudo apt update -y
sudo apt install -y git nginx
sudo systemctl enable nginx
sudo systemctl start nginx

# Open firewall ports
sudo ufw enable
sudo ufw allow 'Nginx Full' 'Nginx Full(v6)' 'OpenSSH' 'OpenSSH (v6)'
```

Create one server block per domain (change the filename as required):

```bash
# Frontend configuration
sudo vim /etc/nginx/conf.d/<domain-name>.conf
```

```nginx
server {
    listen 80;
    # Can change the hosting link accordingly
    server_name <domain-name>;

    location / {
        # Change the port as per requirement
        proxy_pass http://localhost:5000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

```bash
# Backend configuration (change filename as per your requirement)
sudo vim /etc/nginx/conf.d/<domain-name>.conf
```

```nginx
server {
    listen 80;
    # Can change the hosting link accordingly
    server_name <domain-name>;

    location / {
        # Change the port as per requirement
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

> The `proxy_pass` ports above are carried over unchanged from the original guide. In this `compose.yml` the frontend is published on `3000` and NestJS on `4000`, so set each `proxy_pass` to match.

```bash
# Test nginx configuration
sudo nginx -t

# Reload nginx
sudo systemctl reload nginx
```

Then enable HTTPS:

```bash
# Install certbot
sudo apt-get update
sudo apt-get install certbot python3-certbot-nginx

# Obtain SSL certificate
# Make sure to change the domain name as per requirement
sudo certbot --nginx -d <domain-name>
sudo certbot renew --dry-run
```

After the domain is live, update `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_BACKEND_URL` in `frontend/.env` and rebuild the frontend (see [Frontend](#frontend)).

### Updating and backups

```bash
git pull
docker compose up -d --build
./setup.sh --force
./verify.sh
```

Back up first. Dump Neo4j with the commands in [Manual: export and import Neo4j dumps](#manual-export-and-import-neo4j-dumps), and ClickHouse with [Manual: export and import ClickHouse data](#manual-export-and-import-clickhouse-data). Restrict the env files with:

```bash
chmod 600 .env
chmod 600 backend/.env
chmod 600 frontend/.env
```
