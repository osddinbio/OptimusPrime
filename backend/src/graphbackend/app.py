import os
import time
import tempfile
import uuid
import pandas as pd
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from neo4j import GraphDatabase

# from dotenv import load_dotenv

# load_dotenv()

# URI = os.environ["NEO4J_URI_chat"]
# USERNAME = os.environ["NEO4J_USERNAME"]
# PASSWORD = os.environ["NEO4J_PASSWORD"]

URI = "bolt://localhost:7687";
USERNAME = "neo4j";
PASSWORD = "password123";
app = FastAPI()

# --------------------------------------------------------
# Middleware Configuration
# --------------------------------------------------------
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)



driver = GraphDatabase.driver(URI, auth=(USERNAME, PASSWORD))


def wait_until_online(db_name: str):
    """Polls the system database until the new session database is fully online."""
    while True:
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

            if result and result["currentStatus"] == "online":
                return

        time.sleep(0.5)


# --------------------------------------------------------
# Endpoints
# --------------------------------------------------------

@app.get("/")
def home():
    return FileResponse("a.html")


@app.post("/upload")
async def upload(file: UploadFile = File(...)):
    if not file.filename.endswith(".csv"):
        raise HTTPException(400, "Only CSV files are supported.")

    # --------------------------------
    # 1. Save & Read CSV Safely
    # --------------------------------
    temp = tempfile.NamedTemporaryFile(delete=False, suffix=".csv")
    try:
        contents = await file.read()
        temp.write(contents)
        temp.close()

        try:
            df = pd.read_csv(temp.name, encoding="utf-8")
        except UnicodeDecodeError:
            try:
                df = pd.read_csv(temp.name, encoding="latin-1")
            except Exception as e:
                raise HTTPException(
                    400, f"Failed to parse CSV file due to encoding issues: {str(e)}"
                )
    finally:
        if os.path.exists(temp.name):
            os.unlink(temp.name)

    # Validate the new schema
    required = {
        "source_id", "source_type", "source_name", 
        "target_id", "target_type", "target_name", "edge_score"
    }
    
    # Fill NaN values to ensure Cypher processing doesn't crash on null strings/scores
    df = df.fillna({
        "source_type": "Entity",
        "target_type": "Entity",
        "source_name": "",
        "target_name": "",
        "edge_score": 0.0
    })

    if not required.issubset(df.columns):
        raise HTTPException(
            400, f"CSV must contain all required columns: {', '.join(required)}"
        )

    # --------------------------------
    # 2. Dynamic Database Setup
    # --------------------------------
    database = f"session-{uuid.uuid4().hex}"

    with driver.session(database="system") as session:
        session.run(f"CREATE DATABASE `{database}`")

    wait_until_online(database)

    # --------------------------------
    # 3. Batch Import via APOC
    # --------------------------------
    # Convert data safely (ensure edge_score is numeric)
    df["edge_score"] = pd.to_numeric(df["edge_score"], errors="coerce").fillna(0.0)
    rows = df.to_dict("records")

    with driver.session(database=database) as session:
        session.run(
            """
            UNWIND $rows AS row

            // Dynamically merge source node with dynamic label, unique ID, and name
            CALL apoc.merge.node([row.source_type], { id: toString(row.source_id) }, { name: row.source_name }, {}) 
            YIELD node AS s
            
            // Dynamically merge target node with dynamic label, unique ID, and name
            CALL apoc.merge.node([row.target_type], { id: toString(row.target_id) }, { name: row.target_name }, {}) 
            YIELD node AS t

            // Create relationship with the score property
            CALL apoc.create.relationship(s, "RELATED_TO", { score: toFloat(row.edge_score) }, t) 
            YIELD rel
            RETURN count(rel)
            """,
            rows=rows,
        )

    # --------------------------------
    # 4. Metadata Tracking Stats
    # --------------------------------
    unique_nodes = len(set(df["source_id"]).union(set(df["target_id"])))

    return {
        "status": "success",
        "database": database,
        "nodes": unique_nodes,
        "relationships": len(df),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8001,
    )