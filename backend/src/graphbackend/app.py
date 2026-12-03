import os
import time
import tempfile
import uuid
import logging
import traceback
import pandas as pd
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from neo4j import GraphDatabase

# --------------------------------------------------------
# Logging Configuration
# --------------------------------------------------------
logging.basicConfig(
    level=logging.DEBUG,
    format="%(asctime)s [%(levelname)s] [%(name)s:%(lineno)d] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("neo4j-uploader")

# --------------------------------------------------------
# Environment & Setup
# --------------------------------------------------------
URI = os.environ.get("NEO4J_URI_chat", "bolt://localhost:7687")
USERNAME = os.environ.get("NEO4J_USERNAME", "neo4j")
PASSWORD = os.environ.get("NEO4J_PASSWORD", "password123")


URI = os.environ.get("NEO4J_URI_chat", "bolt://localhost:7687")
USERNAME = os.environ.get("NEO4J_USERNAME", "neo4j")
PASSWORD = os.environ.get("NEO4J_PASSWORD", "password123")
logger.debug("Initializing Neo4j driver for URI: %s (User: %s)", URI, USERNAME)
driver = GraphDatabase.driver(URI, auth=(USERNAME, PASSWORD))

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def wait_until_online(db_name: str, timeout: int = 60):
    """Polls the system database until the new session database is fully online."""
    logger.info("Polling Neo4j system db for status of database: '%s'...", db_name)
    start_time = time.time()

    while True:
        try:
            with driver.session(database="system") as session:
                result = session.run(
                    """
                    SHOW DATABASES
                    YIELD name, currentStatus
                    WHERE name = $db
                    RETURN currentStatus
                    """,
                    db=db_name,
                ).single()

                status = result["currentStatus"] if result else "NOT FOUND"
                logger.debug("Database '%s' current status: %s", db_name, status)

                if status == "online":
                    logger.info("Database '%s' reached 'online' state.", db_name)
                    return

        except Exception as e:
            logger.warning("Error encountered while checking database status: %s", e)

        if time.time() - start_time > timeout:
            logger.error("Timed out waiting for database '%s' to become online.", db_name)
            raise TimeoutError(f"Database '{db_name}' failed to come online within {timeout}s.")

        time.sleep(0.5)


# --------------------------------------------------------
# Endpoints
# --------------------------------------------------------

@app.get("/")
def home():
    logger.debug("Received GET request at '/'")
    return FileResponse("a.html")


@app.post("/upload")
async def upload(file: UploadFile = File(...)):
    req_id = uuid.uuid4().hex[:8]
    logger.info("[%s] Upload request received for filename: %s", req_id, file.filename)

    if not file.filename.endswith(".csv"):
        logger.warning("[%s] Rejected non-CSV upload: %s", req_id, file.filename)
        raise HTTPException(400, "Only CSV files are supported.")

    # --------------------------------
    # 1. Save & Read CSV Safely
    # --------------------------------
    temp = tempfile.NamedTemporaryFile(delete=False, suffix=".csv")
    temp_path = temp.name
    logger.debug("[%s] Writing payload to temporary file: %s", req_id, temp_path)

    try:
        contents = await file.read()
        logger.debug("[%s] Read %d bytes from upload stream.", req_id, len(contents))
        temp.write(contents)
        temp.close()

        logger.debug("[%s] Attempting to parse CSV with utf-8...", req_id)
        try:
            df = pd.read_csv(temp_path, encoding="utf-8")
            logger.debug("[%s] Successfully read CSV with utf-8 encoding.", req_id)
        except UnicodeDecodeError:
            logger.warning("[%s] UTF-8 decoding failed. Falling back to latin-1...", req_id)
            try:
                df = pd.read_csv(temp_path, encoding="latin-1")
                logger.debug("[%s] Successfully read CSV with latin-1 encoding.", req_id)
            except Exception as e:
                logger.exception("[%s] Latin-1 decode also failed: %s", req_id, e)
                raise HTTPException(400, f"Failed to parse CSV encoding: {str(e)}")
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
            logger.debug("[%s] Temporary file deleted: %s", req_id, temp_path)

    # --------------------------------
    # 2. Validate Schema & Clean Data
    # --------------------------------
    required = {
        "source_id", "source_type", "source_name",
        "target_id", "target_type", "target_name", "edge_score"
    }

    missing_cols = required - set(df.columns)
    if missing_cols:
        logger.error("[%s] Schema validation failed. Missing: %s", req_id, missing_cols)
        raise HTTPException(400, f"CSV missing required columns: {', '.join(missing_cols)}")

    logger.debug("[%s] Cleaning NaN values and casting columns...", req_id)
    df = df.fillna({
        "source_type": "Entity",
        "target_type": "Entity",
        "source_name": "",
        "target_name": "",
        "edge_score": 0.0,
    })

    df["edge_score"] = pd.to_numeric(df["edge_score"], errors="coerce").fillna(0.0)
    logger.info("[%s] CSV parsed: %d rows ready for ingestion.", req_id, len(df))

    # --------------------------------
    # 3. Dynamic Database Setup
    # --------------------------------
    database = f"session-{uuid.uuid4().hex}"
    logger.info("[%s] Provisioning dynamic database: '%s'", req_id, database)

    try:
        with driver.session(database="system") as session:
            session.run(f"CREATE DATABASE `{database}`")
            logger.debug("[%s] Sent 'CREATE DATABASE `%s`' to system database.", req_id, database)

        wait_until_online(database)
    except Exception as e:
        logger.exception("[%s] Database provisioning failed: %s", req_id, e)
        raise HTTPException(500, f"Database provisioning failed: {str(e)}")

    # --------------------------------
    # 4. Batch Import via APOC
    # --------------------------------
    rows = df.to_dict("records")
    logger.info("[%s] Ingesting %d records into database '%s'...", req_id, len(rows), database)

    cypher_query = """
    UNWIND $rows AS row

    CALL apoc.merge.node([row.source_type], { id: toString(row.source_id) }, { name: row.source_name }, {}) 
    YIELD node AS s
    
    CALL apoc.merge.node([row.target_type], { id: toString(row.target_id) }, { name: row.target_name }, {}) 
    YIELD node AS t

    CALL apoc.create.relationship(s, "RELATED_TO", { score: toFloat(row.edge_score) }, t) 
    YIELD rel
    RETURN count(rel) AS created_edges
    """

    t_start = time.time()
    try:
        with driver.session(database=database) as session:
            result = session.run(cypher_query, rows=rows)
            summary = result.single()
            created_edges = summary["created_edges"] if summary else 0
            logger.info(
                "[%s] APOC ingestion finished in %.2fs. Created edges: %s",
                req_id,
                time.time() - t_start,
                created_edges,
            )
    except Exception as e:
        logger.exception("[%s] Neo4j APOC Cypher execution failed: %s", req_id, e)
        raise HTTPException(500, f"Database import query failed: {str(e)}")

    # --------------------------------
    # 5. Metadata Tracking Stats & Response
    # --------------------------------
    try:
        logger.debug("[%s] Calculating node/edge statistics...", req_id)
        unique_nodes = len(set(df["source_id"]).union(set(df["target_id"])))
        total_rels = len(df)

        response_payload = {
            "status": "success",
            "database": database,
            "nodes": unique_nodes,
            "relationships": total_rels,
        }
        logger.info("[%s] Upload handled successfully: %s", req_id, response_payload)
        return response_payload

    except Exception as e:
        logger.exception("[%s] Failed during final response aggregation: %s", req_id, e)
        raise HTTPException(500, f"Error building response payload: {str(e)}")


if __name__ == "__main__":
    import uvicorn

    logger.info("Starting Uvicorn server on port 8001...")
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8001,
    )