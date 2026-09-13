# TBEP V2 — Deployment Guide

## Target & Biomarker Exploration Portal

This document provides the complete procedure for deploying the **Target & Biomarker Exploration Portal (TBEP V2)** on a Linux server.

It is intended for system administrators, developers, and deployment teams who need to install and operate TBEP on their own server.

> **Current deployment scope:** This guide covers the `tbep` Neo4j database and the current development deployment. The `optimus` database is intentionally excluded from this guide.

---

# 1. Overview

TBEP is a web-based bioinformatics platform designed to support the exploration of therapeutic targets and biomarkers for drug discovery.

The application integrates:

* Human genetics data
* Multi-omics data
* Protein-protein interaction (PPI) networks
* Disease and gene associations
* Target prioritization data
* Differential expression data
* Pathway information
* Druggability information
* Tissue-specificity information
* Neo4j graph data
* ClickHouse analytical data
* Redis caching
* LLM-based biological exploration
* Graph-based exploration services

The application is deployed as a collection of Docker containers.

---

# 2. Deployment Architecture

The current deployment consists of the following services:

```text
                         Internet
                            |
                            v
                    +---------------+
                    |     Nginx     |
                    |  HTTP / HTTPS |
                    +-------+-------+
                            |
             +--------------+--------------+
             |                             |
             v                             v
       Frontend :3000               NestJS :4000
                                          |
                 +------------------------+----------------------+
                 |              |             |                 |
                 v              v             v                 v
              Neo4j          Redis       ClickHouse           GSEA
             :7687           :6379         :8123              :5000
                 |
                 v
             tbep DB

                 |
                 v
          Graph Backend :8001

                 |
                 v
        ToolUniverse MCP :8000
```

Docker Compose provides the internal network between these services.

---

# 3. Docker Services

| Service          | Container          |      Host Port | Purpose                              |
| ---------------- | ------------------ | -------------: | ------------------------------------ |
| Frontend         | `frontend`         |         `3000` | Web application                      |
| NestJS           | `nestjs`           |         `4000` | Main backend / GraphQL API           |
| Graph Backend    | `graphbackend`     |         `8001` | Graph processing service             |
| GSEA             | `gsea`             |         `5000` | Gene Set Enrichment Analysis service |
| ToolUniverse MCP | `tooluniverse-mcp` |         `8000` | External LLM tools                   |
| Neo4j            | `neo4j`            | `7474`, `7687` | Graph database                       |
| Redis            | `redis`            |         `6379` | Cache / temporary data               |
| ClickHouse       | `clickhouse`       | `8123`, `9000` | Analytical database                  |

### ToolUniverse MCP

`tooluniverse-mcp` is optional.

If it is not running, the core application can continue to operate, but LLM chat will not have access to its external MCP tools.

For the complete feature set, it is recommended to deploy it.

---

# 4. Server Requirements

The deployment should be performed on a Linux server.

## Recommended operating system

```text
Ubuntu 22.04 LTS
or
Ubuntu 24.04 LTS
```

## Recommended hardware

Because TBEP processes large biological datasets and graph data, the following is recommended:

| Resource | Recommended                |
| -------- | -------------------------- |
| CPU      | 8+ cores                   |
| RAM      | 32 GB minimum              |
| Storage  | 200 GB+ SSD                |
| Network  | Stable high-speed Internet |
| OS       | Ubuntu 22.04 / 24.04 LTS   |

For large production datasets, additional RAM and storage may be required.

> Hardware requirements can vary depending on the size of the datasets loaded into Neo4j and ClickHouse.

---

# 5. Required Software

The server must have:

* Git
* Docker
* Docker Compose
* Python 3
* `curl`
* `unzip`
* `sudo`

Docker must be running before the TBEP setup script is executed.

Check the installation:

```bash
docker --version
```

```bash
docker compose version
```

```bash
python3 --version
```

```bash
git --version
```

Check that Docker is running:

```bash
sudo systemctl status docker
```

If Docker is not running:

```bash
sudo systemctl start docker
```

Enable Docker to start automatically:

```bash
sudo systemctl enable docker
```

---

# 6. Install Basic Packages

On Ubuntu:

```bash
sudo apt update
sudo apt install -y \
    git \
    curl \
    unzip \
    python3 \
    python3-pip \
    ca-certificates
```

---

# 7. Install Docker

If Docker is not already installed, use Docker's official repository.

### Remove conflicting packages if necessary

```bash
sudo apt remove -y docker.io docker-doc docker-compose podman-docker containerd runc
```

### Install prerequisites

```bash
sudo apt update

sudo apt install -y \
    ca-certificates \
    curl
```

### Add Docker's GPG key

```bash
sudo install -m 0755 -d /etc/apt/keyrings

sudo curl -fsSL \
    https://download.docker.com/linux/ubuntu/gpg \
    -o /etc/apt/keyrings/docker.asc

sudo chmod a+r /etc/apt/keyrings/docker.asc
```

### Add Docker repository

```bash
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
  https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
```

### Install Docker

```bash
sudo apt update

sudo apt install -y \
    docker-ce \
    docker-ce-cli \
    containerd.io \
    docker-buildx-plugin \
    docker-compose-plugin
```

### Verify

```bash
docker --version
docker compose version
```

### Allow the current user to run Docker

```bash
sudo usermod -aG docker $USER
```

Apply the group change:

```bash
newgrp docker
```

Test:

```bash
docker run hello-world
```

---

# 8. Clone the TBEP Repository

Clone the repository provided by the TBEP development team.

```bash
git clone https://github.com/23abdul23/tbep.git
```

Enter the project directory:

```bash
cd tbep
```

Verify:

```bash
ls
```

The repository should contain files/directories similar to:

```text
tbep/
├── backend/
├── frontend/
├── gsea/
├── scripts/
├── tooluniverse-mcp/
├── compose.yml
├── compose.dev.yml
├── setup.sh
├── verify.sh
├── .env.example
└── ...
```

---

# 9. Make the Setup Script Executable

Run:

```bash
chmod +x setup.sh
```

Also make the verification script executable:

```bash
chmod +x verify.sh
```

Check the available setup options:

```bash
./setup.sh --help
```

---

# 10. Environment Configuration

TBEP uses three environment files:

```text
.env
backend/.env
frontend/.env
```

The setup script can automatically create these files from their corresponding example files when they do not already exist.

However, the deployment team should review and configure them before starting the application.

---

# 11. Root `.env`

Create the root environment file:

```bash
cp .env.example .env
```

Edit it:

```bash
nano .env
```

Required values:

```env
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=<STRONG_NEO4J_PASSWORD>

REDIS_PASSWORD=<STRONG_REDIS_PASSWORD>

CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=<STRONG_CLICKHOUSE_PASSWORD>
```

### Example

```env
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=change-this-password

REDIS_PASSWORD=change-this-password

CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=change-this-password
```

> Do not use the example passwords in a real deployment.

The root `.env` must not be committed to Git.

---

# 12. Frontend Environment

Create the frontend environment file:

```bash
cp frontend/.env.example frontend/.env
```

Edit:

```bash
nano frontend/.env
```

The frontend needs URLs for communicating with the backend services.

The important values are:

```env
NEXT_PUBLIC_BACKEND_URL=
NEXT_PUBLIC_LLM_BACKEND_URL=
NEXT_PUBLIC_PYTHON_BACKEND_URL=
NEXT_PUBLIC_SITE_URL=
NEXT_PUBLIC_GOOGLE_ANALYTICS_ID=
AUTH_MAP=
NEXT_GRAPH_UPLOAD_URL=
NEXT_PUBLIC_GRAPH_AGENT_DEBUG=true
```

---

## 12.1 Backend URL

Set:

```env
NEXT_PUBLIC_BACKEND_URL=<BACKEND_URL>
```

For example, if the backend is exposed through:

```text
https://tbep.example.org
```

the value may be:

```env
NEXT_PUBLIC_BACKEND_URL=https://tbep.example.org
```

The exact URL should match the Nginx/domain configuration used by the deployment.

---

## 12.2 LLM Backend URL

Configure:

```env
NEXT_PUBLIC_LLM_BACKEND_URL=<LLM_BACKEND_URL>
```

If the LLM functionality is served through the same backend/domain, use the URL expected by the frontend configuration.

---

## 12.3 Python Backend URL

Configure:

```env
NEXT_PUBLIC_PYTHON_BACKEND_URL=<PYTHON_BACKEND_URL>
```

This should point to the GSEA/Python backend endpoint exposed to the frontend.

---

## 12.4 Site URL

Set:

```env
NEXT_PUBLIC_SITE_URL=https://<YOUR_DOMAIN>
```

Example:

```env
NEXT_PUBLIC_SITE_URL=https://tbep.example.org
```

---

## 12.5 Authentication Map

The frontend currently supports:

```env
AUTH_MAP="user1=password1;user2=password2"
```

Replace this with the credentials supplied by the TBEP team.

Example:

```env
AUTH_MAP="researcher=<PASSWORD>;admin=<PASSWORD>"
```

Do not commit credentials to Git.

---

# 13. Backend Environment

Create the backend environment file:

```bash
cp backend/.env.example backend/.env
```

Edit:

```bash
nano backend/.env
```

The setup script automatically adjusts several internal service addresses for Docker networking.

The important Docker service addresses are:

```env
NEO4J_HOST=neo4j
NEO4J_PORT=7687

REDIS_HOST=redis
REDIS_PORT=6379

CLICKHOUSE_URL=http://clickhouse:8123
```

---

# 14. Neo4j Configuration

For the current deployment, TBEP uses:

```text
Neo4j service: neo4j
Neo4j Bolt:   7687
Neo4j HTTP:   7474
Database:     tbep
```

Backend configuration:

```env
NEO4J_URI_chat=bolt://neo4j:7687
NEO4J_DATABASE=tbep
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=<same-password-as-root-.env>
```

The Neo4j username/password must match the credentials configured in the root `.env`.

---

# 15. Redis Configuration

Redis runs as:

```text
Service: redis
Port:    6379
```

Backend configuration:

```env
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=<REDIS_PASSWORD>
```

The password must match:

```env
REDIS_PASSWORD=
```

in the root `.env`.

Redis uses a persistent Docker volume:

```text
redis-cache
```

---

# 16. ClickHouse Configuration

ClickHouse runs as:

```text
Service: clickhouse
HTTP:    8123
Native:  9000
```

For communication from the NestJS container, use:

```env
CLICKHOUSE_URL=http://clickhouse:8123
```

Do not use:

```env
CLICKHOUSE_URL=http://localhost:8123
```

inside the Dockerized NestJS backend.

`localhost` inside the NestJS container refers to the NestJS container itself, not the ClickHouse container.

ClickHouse data is persisted in:

```text
clickhouse-data
```

and backup files are mounted at:

```text
/backup
```

inside the ClickHouse container.

---

# 17. LLM Configuration

The backend supports OpenAI-compatible LLM endpoints.

Configure:

```env
OPENAI_API_KEY=<API_KEY>
OPENAI_BASE_URL=https://api.openai.com/v1
```

The current model configuration includes:

```env
LOW_REASONING_MODEL=openai:gpt-4.1-mini
HIGH_REASONING_MODEL=openai:gpt-5-mini
```

If an alternative OpenAI-compatible provider is used, configure its appropriate base URL and credentials.

For example, the environment file also contains:

```env
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
```

LLM configuration should be supplied by the TBEP development team according to the intended deployment.

---

# 18. Backend Server Port

NestJS runs on:

```env
PORT=4000
```

The Docker Compose configuration maps:

```text
Host 4000 → Container 4000
```

Therefore the GraphQL API is available at:

```text
http://SERVER_IP:4000/graphql
```

before Nginx is configured.

---

# 19. Graph Configuration

The backend currently defines:

```env
NODES_LIMIT=5000
EDGES_LIMIT=10000
```

These limits control the maximum graph result size.

The OptimusKG-specific configuration is not part of the current deployment scope.

---

# 20. Docker Compose Services

The TBEP stack is defined in `compose.yml`.

The main services are:

```text
neo4j
redis
clickhouse
nestjs
frontend
gsea
graphbackend
tooluniverse-mcp
```

Docker Compose creates the required containers and networks.

---

# 21. Persistent Data

Two Docker named volumes are defined:

```text
redis-cache
clickhouse-data
```

Neo4j uses a host-mounted directory:

```text
../neo4j/data
```

The Neo4j directory is outside the TBEP repository.

The setup script creates the directory if necessary.

The effective structure is:

```text
parent-directory/
├── tbep/
│   ├── backend/
│   ├── frontend/
│   ├── scripts/
│   ├── setup.sh
│   └── ...
│
└── neo4j/
    └── data/
```

> Do not arbitrarily change the location of `../neo4j/data` without also updating the Docker Compose configuration and deployment process.

---

# 22. Database Backups

TBEP requires database data to be restored before the application can be considered fully operational.

The expected Neo4j backup is:

```text
scripts/tbep.dump
```

ClickHouse backups are stored under:

```text
scripts/data/backup/clickhouse/
```

The setup script can download the required backup files automatically.

---

# 23. Automatic Data Download

The standard setup process checks whether the required backup data already exists.

If data is missing, the setup script downloads it from the configured Google Drive sources.

The Neo4j backup files are:

```text
scripts/tbep.dump
```

and:

```text
scripts/optimus.dump
```

For the current deployment, only:

```text
scripts/tbep.dump
```

is required.

ClickHouse backup files are downloaded into:

```text
scripts/data/backup/clickhouse/
```

---

# 24. Google Drive Access

The deployment script uses `gdown` to download data from configured Google Drive resources.

If automatic downloading is required, Python and `gdown` must be available.

The setup process installs the required Python package when necessary.

If the server does not have Internet access to Google Drive, obtain the required backup files separately and place them in the expected directories.

---

# 25. Manual Data Placement

If the backup files are provided separately, place the Neo4j dump at:

```text
scripts/tbep.dump
```

ClickHouse backups should be placed at:

```text
scripts/data/backup/clickhouse/
```

Verify:

```bash
ls -lh scripts/tbep.dump
```

and:

```bash
ls -lh scripts/data/backup/clickhouse/
```

---

# 26. First-Time Deployment

Once the server, Docker, repository, environment variables, and data are ready:

```bash
cd tbep
```

Make the scripts executable:

```bash
chmod +x setup.sh verify.sh
```

Then run:

```bash
./setup.sh
```

This is the recommended deployment command.

---

# 27. What `setup.sh` Does

The setup script automates the deployment process.

The approximate sequence is:

```text
1. Check prerequisites
        ↓
2. Prepare environment files
        ↓
3. Configure Docker service addresses
        ↓
4. Prepare Neo4j storage
        ↓
5. Check required backup files
        ↓
6. Download missing data
        ↓
7. Build Docker images
        ↓
8. Start Neo4j
        ↓
9. Load tbep Neo4j database
        ↓
10. Restart Neo4j
        ↓
11. Start remaining services
        ↓
12. Wait for ClickHouse migrations
        ↓
13. Load ClickHouse backup
        ↓
14. Run verify.sh
```

The script is designed to avoid repeating completed setup work unnecessarily.

---

# 28. Standard Setup

Run:

```bash
./setup.sh
```

Use this for a normal installation.

---

# 29. Force Rebuild

To force data downloads and rebuild Docker images without using the Docker build cache:

```bash
./setup.sh --force
```

Use this when:

* Docker images need to be rebuilt
* A previous build was corrupted
* Updated source code must be incorporated into images
* Backup data needs to be downloaded again

---

# 30. Recreate Deployment

To remove existing containers and named volumes before setup:

```bash
./setup.sh --recreate
```

Use this carefully.

This may remove persistent Docker volumes associated with the application.

Do not use it on an existing deployment without confirming that required persistent data has been backed up.

---

# 31. Skip Data Download

If the required data has already been manually placed on the server:

```bash
./setup.sh --skip-download
```

This prevents the setup process from downloading the datasets.

Before using this option, verify that the required files exist.

---

# 32. Skip ToolUniverse

If ToolUniverse MCP is intentionally not required:

```bash
./setup.sh --skip-tooluniverse
```

The application can operate without it, but LLM chat will not have the external MCP tools provided by ToolUniverse.

---

# 33. Neo4j Data Warning

The setup script provides a Neo4j wipe option.

```bash
./setup.sh --wipe-neo4j-data
```

> **WARNING: DESTRUCTIVE OPERATION**

This removes Neo4j database data.

Do not run this command on a server containing important data unless a complete backup has been made and the deletion is intentional.

For normal deployment, **do not use this option**.

---

# 34. Neo4j Database Restoration

For the current TBEP deployment, the required database is:

```text
tbep
```

The database is restored from:

```text
scripts/tbep.dump
```

The setup process handles the Neo4j startup and restoration sequence.

Do not manually load the database during a standard installation unless troubleshooting or performing a manual recovery.

---

# 35. ClickHouse Data Restoration

ClickHouse backup data is stored under:

```text
scripts/data/backup/clickhouse/
```

The application creates the required database tables through its migration process.

The deployment waits until the required migrations are applied.

The expected migration version is:

```text
10
```

Only after the database schema is ready should the backup data be loaded.

---

# 36. ClickHouse Backup Formats

The deployment supports backup data in:

```text
.tsv
```

or:

```text
.native
```

formats.

The backup files must match the schema expected by the application.

---

# 37. Required ClickHouse Tables

The verification script checks the following tables:

```text
overall_association_score
datasource_association_score
target_prioritization_factors
differential_expression
genetics
pathway
druggability
tissue_specificity
mv_datasource_association_score_overall_association_score
```

Each table must exist and contain data.

The verification process also checks:

```text
migrations
```

and expects migration version:

```text
10
```

---

# 38. Starting the Application Manually

If the stack needs to be started without running the complete setup process:

```bash
docker compose up -d
```

Check:

```bash
docker compose ps
```

---

# 39. Stop the Application

To stop the containers:

```bash
docker compose stop
```

This stops services without removing containers or persistent volumes.

---

# 40. Start Existing Containers

```bash
docker compose start
```

---

# 41. Restart the Application

```bash
docker compose restart
```

To restart an individual service:

```bash
docker compose restart nestjs
```

For example:

```bash
docker compose restart frontend
```

---

# 42. Stop and Remove Containers

```bash
docker compose down
```

This removes the containers and network but does not normally remove named volumes unless explicitly requested.

---

# 43. Logs

View all service logs:

```bash
docker compose logs
```

Follow logs:

```bash
docker compose logs -f
```

View a specific service:

```bash
docker compose logs -f nestjs
```

Other examples:

```bash
docker compose logs -f frontend
```

```bash
docker compose logs -f neo4j
```

```bash
docker compose logs -f clickhouse
```

```bash
docker compose logs -f graphbackend
```

View the latest 100 lines:

```bash
docker compose logs --tail 100 nestjs
```

---

# 44. Deployment Verification

After setup completes, run:

```bash
./verify.sh
```

The verification script is read-only and does not modify the application.

It checks:

1. Docker containers
2. Neo4j
3. Neo4j `tbep` database
4. Neo4j node/relationship counts
5. ClickHouse tables
6. ClickHouse row counts
7. ClickHouse migrations
8. Redis
9. Frontend HTTP endpoint
10. Neo4j HTTP endpoint
11. ClickHouse HTTP endpoint
12. GSEA
13. Graph Backend
14. ToolUniverse MCP, if running
15. NestJS GraphQL
16. `/diseases` API

---

# 45. Expected Verification Result

A successful deployment should finish with:

```text
ALL CHECKS PASSED
```

The output will include the service ports, for example:

```text
frontend:3000
nestjs:4000
graphbackend:8001
gsea:5000
clickhouse:8123
neo4j:7474
redis:6379
```

If ToolUniverse is running, it will also report:

```text
tooluniverse:8000
```

---

# 46. Container Verification

Check containers manually:

```bash
docker ps
```

Expected containers include:

```text
neo4j
clickhouse
redis
nestjs
frontend
gsea
graphbackend
tooluniverse-mcp
```

All required services should have status:

```text
Up
```

---

# 47. Neo4j Verification

Check Neo4j:

```bash
docker exec neo4j cypher-shell \
  -u "$NEO4J_USERNAME" \
  -p "$NEO4J_PASSWORD" \
  "SHOW DATABASES"
```

The `tbep` database should be:

```text
online
```

The verification script also checks that the database contains nodes and relationships.

---

# 48. Neo4j Browser

Neo4j's HTTP interface is available at:

```text
http://SERVER_IP:7474
```

The Bolt endpoint is:

```text
bolt://SERVER_IP:7687
```

For security reasons, these ports should preferably not be publicly exposed in a production environment unless required.

---

# 49. Redis Verification

Run:

```bash
docker exec redis redis-cli \
  -a "$REDIS_PASSWORD" \
  --no-auth-warning ping
```

Expected:

```text
PONG
```

---

# 50. ClickHouse Verification

Check ClickHouse:

```bash
docker exec clickhouse clickhouse-client \
  --user "$CLICKHOUSE_USER" \
  --password "$CLICKHOUSE_PASSWORD" \
  --query "SELECT version()"
```

Check migrations:

```bash
docker exec clickhouse clickhouse-client \
  --user "$CLICKHOUSE_USER" \
  --password "$CLICKHOUSE_PASSWORD" \
  --query "SELECT max(toUInt32(version)) FROM migrations"
```

Expected:

```text
10
```

---

# 51. Frontend Verification

Without Nginx:

```text
http://SERVER_IP:3000
```

The frontend should load the TBEP application.

---

# 52. Backend Verification

GraphQL endpoint:

```text
http://SERVER_IP:4000/graphql
```

The verification script sends a GraphQL query:

```graphql
{
  __typename
}
```

A successful response confirms that the GraphQL server is responding.

---

# 53. Disease API Verification

The deployment also verifies:

```text
http://SERVER_IP:4000/diseases
```

This endpoint must return disease records.

This check is important because the application's Explore page uses this endpoint to populate the disease dropdown.

If this endpoint returns no diseases, the Explore page will not function correctly.

---

# 54. GSEA Verification

GSEA is exposed on:

```text
http://SERVER_IP:5000
```

The health check accepts HTTP responses:

```text
200
404
405
```

because the root endpoint may not expose a standard web page.

---

# 55. Graph Backend Verification

Graph Backend:

```text
http://SERVER_IP:8001
```

The verification script accepts:

```text
200
404
405
```

depending on the service's root endpoint behavior.

---

# 56. ToolUniverse Verification

ToolUniverse MCP:

```text
http://SERVER_IP:8000/mcp
```

It is optional.

If it is running, the verification script checks the endpoint.

If it is not running, the deployment continues with a warning.

---

# 57. Nginx Reverse Proxy

For an Internet-facing deployment, Nginx should be used as the public entry point.

Recommended architecture:

```text
                    Internet
                       |
                       v
                +-------------+
                |    Nginx    |
                |  :80 / :443 |
                +------+------+
                       |
              +--------+--------+
              |                 |
              v                 v
       Frontend :3000      NestJS :4000
```

Internal services should preferably remain inaccessible directly from the Internet.

---

# 58. Install Nginx

```bash
sudo apt update
sudo apt install -y nginx
```

Enable it:

```bash
sudo systemctl enable nginx
```

Start it:

```bash
sudo systemctl start nginx
```

Check:

```bash
sudo systemctl status nginx
```

---

# 59. Configure Firewall

If UFW is enabled:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
```

Check:

```bash
sudo ufw status
```

For production, avoid opening unnecessary application/database ports publicly.

---

# 60. Nginx Configuration

Create a server configuration:

```bash
sudo nano /etc/nginx/conf.d/tbep.conf
```

A basic frontend configuration is:

```nginx
server {
    listen 80;
    server_name <YOUR_DOMAIN>;

    location / {
        proxy_pass http://127.0.0.1:3000;

        proxy_http_version 1.1;

        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_cache_bypass $http_upgrade;
    }
}
```

Replace:

```text
<YOUR_DOMAIN>
```

with the actual deployment domain.

---

# 61. Backend/API Reverse Proxy

If the frontend and backend use separate domains, configure another Nginx server block.

Example:

```nginx
server {
    listen 80;
    server_name api.<YOUR_DOMAIN>;

    location / {
        proxy_pass http://127.0.0.1:4000;

        proxy_http_version 1.1;

        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

The frontend environment should then use:

```env
NEXT_PUBLIC_BACKEND_URL=https://api.<YOUR_DOMAIN>
```

The exact routing should match the frontend's expected API paths.

---

# 62. Test Nginx Configuration

Before reloading:

```bash
sudo nginx -t
```

Expected:

```text
syntax is ok
test is successful
```

Reload:

```bash
sudo systemctl reload nginx
```

---

# 63. SSL / HTTPS

For an Internet-facing deployment, HTTPS is recommended.

Install Certbot:

```bash
sudo apt update
sudo apt install -y certbot python3-certbot-nginx
```

Request the certificate:

```bash
sudo certbot --nginx -d <YOUR_DOMAIN>
```

For an API subdomain:

```bash
sudo certbot --nginx -d api.<YOUR_DOMAIN>
```

Verify renewal:

```bash
sudo certbot renew --dry-run
```

---

# 64. Production Frontend Configuration

After the domain is configured, update:

```env
NEXT_PUBLIC_SITE_URL=https://<YOUR_DOMAIN>
```

and:

```env
NEXT_PUBLIC_BACKEND_URL=https://api.<YOUR_DOMAIN>
```

Configure the other public URLs according to the actual deployment architecture.

After changing frontend environment variables, rebuild the frontend:

```bash
docker compose build frontend
```

Then:

```bash
docker compose up -d frontend
```

---

# 65. Updating TBEP

Before updating an existing installation, create appropriate backups.

Then:

```bash
cd tbep
```

Pull the latest code:

```bash
git pull
```

Rebuild and restart:

```bash
docker compose up -d --build
```

For a complete automated rebuild:

```bash
./setup.sh --force
```

After updating, always run:

```bash
./verify.sh
```

---

# 66. Updating a Single Service

If only one service has changed:

```bash
docker compose up -d --build nestjs
```

For frontend:

```bash
docker compose up -d --build frontend
```

For graph backend:

```bash
docker compose up -d --build graphbackend
```

---

# 67. Neo4j Backup

Neo4j databases should be stopped before performing database dumps.

Stop the database:

```bash
docker exec neo4j cypher-shell \
  -u "$NEO4J_USERNAME" \
  -p "$NEO4J_PASSWORD" \
  "STOP DATABASE tbep;"
```

Create a backup directory:

```bash
mkdir -p scripts/data/backup
```

Dump the database:

```bash
docker exec neo4j neo4j-admin database dump \
  --overwrite-destination \
  --to-path=/var/lib/neo4j/import/data/backup \
  tbep
```

The resulting dump can be transferred to another server.

---

# 68. Transferring Database Backups

From another machine:

```bash
scp -P <PORT> \
    scripts/tbep.dump \
    <USERNAME>@<SERVER_IP>:<DESTINATION>
```

For an entire backup directory:

```bash
scp -P <PORT> -r \
    scripts/data/backup \
    <USERNAME>@<SERVER_IP>:<DESTINATION>
```

Replace:

```text
<PORT>
<USERNAME>
<SERVER_IP>
<DESTINATION>
```

with the appropriate values.

---

# 69. Neo4j Restore

Before restoring, ensure the target database is offline.

```bash
docker exec neo4j cypher-shell \
  -u "$NEO4J_USERNAME" \
  -p "$NEO4J_PASSWORD" \
  "STOP DATABASE tbep;"
```

Then load the dump using the Neo4j administrative command.

For normal deployments, prefer the automated restoration performed by:

```bash
./setup.sh
```

Manual restoration should primarily be used for disaster recovery or migration.

---

# 70. ClickHouse Backup

ClickHouse data can be exported as TSV files.

Example:

```bash
docker exec clickhouse bash -c '
mkdir -p /backup/clickhouse

for t in $(clickhouse-client --query="SHOW TABLES" --format=TabSeparated); do
    clickhouse-client \
        --query="SELECT * FROM $t FORMAT TabSeparated" \
        > /backup/clickhouse/${t}.tsv

    echo "Exported $t"
done
'
```

The resulting files are stored under the host-mounted backup directory:

```text
scripts/data/backup/clickhouse/
```

---

# 71. ClickHouse Restore

Ensure the ClickHouse service is running:

```bash
docker compose up -d clickhouse
```

Then load the backup data using the project's ClickHouse backup loader:

```text
scripts/data/backup/load-clickhouse.sh
```

The standard setup script handles this operation automatically.

---

# 72. Docker Storage

Inspect Docker volumes:

```bash
docker volume ls
```

TBEP currently uses:

```text
redis-cache
clickhouse-data
```

Do not delete these volumes casually.

Removing a persistent volume may result in data loss.

---

# 73. Troubleshooting — Containers Not Running

Check:

```bash
docker compose ps
```

Then inspect the failing service:

```bash
docker compose logs --tail 100 <service>
```

Examples:

```bash
docker compose logs --tail 100 neo4j
```

```bash
docker compose logs --tail 100 nestjs
```

```bash
docker compose logs --tail 100 clickhouse
```

---

# 74. Troubleshooting — Port Already in Use

The application requires the following host ports:

```text
3000
4000
5000
8000
8001
6379
7474
7687
8123
9000
```

Check whether a port is occupied:

```bash
sudo lsof -i :3000
```

For example:

```bash
sudo lsof -i :4000
```

If a required port is already being used, stop the conflicting service or change the corresponding Docker port mapping.

---

# 75. Troubleshooting — Neo4j

Check:

```bash
docker logs neo4j --tail 100
```

Check whether Neo4j is running:

```bash
docker ps --filter name=neo4j
```

Check databases:

```bash
docker exec neo4j cypher-shell \
  -u "$NEO4J_USERNAME" \
  -p "$NEO4J_PASSWORD" \
  "SHOW DATABASES"
```

If `tbep` is not online, inspect the Neo4j logs before attempting another restore.

---

# 76. Troubleshooting — ClickHouse

Check:

```bash
docker logs clickhouse --tail 100
```

Check connectivity:

```bash
curl http://localhost:8123/ping
```

Expected:

```text
Ok.
```

Check migration:

```bash
docker exec clickhouse clickhouse-client \
  --user "$CLICKHOUSE_USER" \
  --password "$CLICKHOUSE_PASSWORD" \
  --query "SELECT max(toUInt32(version)) FROM migrations"
```

Expected:

```text
10
```

---

# 77. Troubleshooting — Redis

Check:

```bash
docker logs redis --tail 100
```

Test:

```bash
docker exec redis redis-cli \
  -a "$REDIS_PASSWORD" \
  --no-auth-warning ping
```

Expected:

```text
PONG
```

---

# 78. Troubleshooting — NestJS

Check:

```bash
docker compose logs --tail 200 nestjs
```

Common areas to inspect:

* Neo4j connection
* Redis connection
* ClickHouse connection
* LLM configuration
* Environment variables
* GraphQL startup
* Database migrations

The NestJS container should be able to resolve:

```text
neo4j
redis
clickhouse
tooluniverse-mcp
```

using Docker's internal DNS.

---

# 79. Troubleshooting — Frontend

Check:

```bash
docker compose logs --tail 200 frontend
```

If the frontend loads but API calls fail, verify:

```env
NEXT_PUBLIC_BACKEND_URL
```

and ensure that the URL is reachable from the user's browser.

Remember that `NEXT_PUBLIC_*` variables are frontend/public configuration and should point to publicly reachable URLs where required.

---

# 80. Troubleshooting — Graph Backend

Check:

```bash
docker compose logs --tail 200 graphbackend
```

Verify:

```text
Neo4j is running
```

and that the graph backend can communicate with:

```text
neo4j:7687
```

---

# 81. Troubleshooting — GSEA

Check:

```bash
docker compose logs --tail 200 gsea
```

Verify:

```bash
curl http://localhost:5000/
```

---

# 82. Troubleshooting — ToolUniverse

Check:

```bash
docker compose logs --tail 200 tooluniverse-mcp
```

Verify:

```bash
curl http://localhost:8000/mcp
```

ToolUniverse is optional, so failure of this service does not necessarily indicate that the core TBEP deployment has failed.

---

# 83. Troubleshooting — `verify.sh` Reports Failure

Run:

```bash
./verify.sh
```

The script will identify the failed component.

For example:

```text
FAIL neo4j : ...
```

or:

```text
FAIL table 'genetics' : 0 rows
```

or:

```text
FAIL nestjs graphql ...
```

Use the reported component to inspect its logs:

```bash
docker compose logs --tail 100 <service>
```

---

# 84. Full Health Check

The recommended post-deployment procedure is:

```bash
./verify.sh
```

If all checks pass:

```text
ALL CHECKS PASSED
```

the deployment can be considered operational.

---

# 85. Security Recommendations

For an Internet-facing deployment:

### Use strong credentials

Change:

```text
NEO4J_PASSWORD
REDIS_PASSWORD
CLICKHOUSE_PASSWORD
```

from any example values.

### Use HTTPS

Configure Nginx and SSL.

### Do not expose databases unnecessarily

The following ports should generally not be publicly accessible:

```text
6379  Redis
7474  Neo4j HTTP
7687  Neo4j Bolt
8123  ClickHouse HTTP
9000  ClickHouse Native
```

### Restrict SSH

Use SSH keys where possible and disable password authentication if appropriate for the server environment.

### Protect environment files

```bash
chmod 600 .env
chmod 600 backend/.env
chmod 600 frontend/.env
```

Never commit these files to Git.

---

# 86. Recommended Production Network Layout

For production, the preferred architecture is:

```text
                  Internet
                     |
                     v
              +-------------+
              |    Nginx    |
              |    :443     |
              +------+------+
                     |
            +--------+--------+
            |                 |
            v                 v
       Frontend           NestJS API
         :3000              :4000
                              |
             +----------------+----------------+
             |          |          |           |
             v          v          v           v
           Neo4j      Redis    ClickHouse     GSEA
             |
             v
           Graph
```

Only the necessary public endpoints should be exposed.

---

# 87. Deployment Checklist

Before declaring the server ready, verify:

### Server

* [x] Ubuntu installed
* [ ] Docker installed
* [ ] Docker Compose installed
* [ ] Docker daemon running
* [ ] Git installed
* [ ] Python installed
* [ ] Required disk space available
* [ ] Required RAM available

### Repository

* [ ] Repository cloned
* [ ] `setup.sh` available
* [ ] `verify.sh` available
* [ ] `compose.yml` available

### Environment

* [ ] `.env` configured
* [ ] `backend/.env` configured
* [ ] `frontend/.env` configured
* [ ] Neo4j password configured
* [ ] Redis password configured
* [ ] ClickHouse password configured
* [ ] LLM API configuration completed
* [ ] Frontend URLs configured

### Data

* [ ] `scripts/tbep.dump` available
* [ ] ClickHouse backup files available
* [ ] Neo4j data directory available

### Deployment

* [ ] `./setup.sh` completed
* [ ] Neo4j `tbep` database online
* [ ] ClickHouse migrations reached version 10
* [ ] ClickHouse tables contain data
* [ ] Redis responds with `PONG`
* [ ] Frontend running
* [ ] NestJS running
* [ ] GSEA running
* [ ] Graph Backend running
* [ ] ToolUniverse running if required

### Verification

* [ ] `./verify.sh` executed
* [ ] `ALL CHECKS PASSED` received

### Networking

* [ ] Domain configured
* [ ] Nginx configured
* [ ] HTTPS configured
* [ ] Frontend URL updated
* [ ] Backend URL updated
* [ ] Firewall configured
* [ ] Database ports restricted

---

# 88. Quick Deployment Reference

For an experienced administrator, the complete initial deployment is approximately:

```bash
# Clone
git clone https://github.com/23abdul23/tbep.git
cd tbep

# Make scripts executable
chmod +x setup.sh verify.sh

# Configure environment
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env

# Edit configuration
nano .env
nano backend/.env
nano frontend/.env

# Run deployment
./setup.sh

# Verify
./verify.sh
```

Expected final result:

```text
ALL CHECKS PASSED
```

---

# 89. Useful Daily Commands

### Check containers

```bash
docker compose ps
```

### View logs

```bash
docker compose logs --tail 100 <service>
```

### Follow logs

```bash
docker compose logs -f <service>
```

### Restart everything

```bash
docker compose restart
```

### Restart one service

```bash
docker compose restart nestjs
```

### Rebuild one service

```bash
docker compose up -d --build nestjs
```

### Stop stack

```bash
docker compose stop
```

### Start stack

```bash
docker compose start
```

### Verify deployment

```bash
./verify.sh
```

---

# 90. Recommended Deployment Procedure for ILS

For the ILS deployment team, the recommended workflow is:

```text
1. Provision Ubuntu server
          ↓
2. Install Docker + Docker Compose
          ↓
3. Clone TBEP repository
          ↓
4. Configure .env files
          ↓
5. Confirm server has sufficient storage/RAM
          ↓
6. Run ./setup.sh
          ↓
7. Wait for database restoration
          ↓
8. Wait for ClickHouse migration + data ingestion
          ↓
9. Run ./verify.sh
          ↓
10. Configure Nginx
          ↓
11. Configure domain
          ↓
12. Configure HTTPS
          ↓
13. Update public frontend/backend URLs
          ↓
14. Rebuild frontend if required
          ↓
15. Run ./verify.sh again
          ↓
16. Handover server
```

---

# 91. Final Handover Criteria

The TBEP deployment is considered ready for use when:

```text
✓ Docker services are running
✓ Neo4j tbep database is online
✓ Neo4j contains the expected data
✓ ClickHouse migrations are complete
✓ ClickHouse tables contain data
✓ Redis responds successfully
✓ NestJS GraphQL responds
✓ /diseases returns data
✓ Frontend loads successfully
✓ Graph Backend responds
✓ GSEA responds
✓ ToolUniverse is available if required
✓ Nginx routes traffic correctly
✓ HTTPS is enabled
✓ verify.sh reports ALL CHECKS PASSED
```

---

# 92. Support Information

If deployment fails, provide the TBEP development team with:

```bash
docker compose ps
```

and:

```bash
./verify.sh
```

along with logs for the failing service:

```bash
docker compose logs --tail 200 <service>
```

For example:

```bash
docker compose logs --tail 200 nestjs
```

Do **not** send:

```text
.env
backend/.env
frontend/.env
```

or any file containing passwords, API keys, JWT secrets, or other credentials.

---

# 93. Current Deployment Scope

This deployment guide intentionally focuses on the current TBEP development architecture.

The following database is currently included:

```text
Neo4j
└── tbep
```

The following database is **not included in the current deployment procedure**:

```text
optimus
```

Optimus-related deployment steps should be added separately when that component is ready for deployment.

---

# 94. Reference

TBEP:

**Target & Biomarker Exploration Portal**

Zenodo DOI:

`10.5281/zenodo.16742136`

The application combines multi-omics information, human genetics, experimentally validated PPI networks, graph-based exploration, and LLM-assisted biological analysis to support therapeutic target and biomarker discovery.
