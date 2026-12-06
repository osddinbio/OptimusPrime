# System architecture and research workflows

This guide reverse engineers the checked-out repository as of 2026-12-06. It describes responsibilities, user journeys, information flows, and candidate requirements. It is based on source inspection; services and production datasets were not run or inspected. Configuration can change which features are available.

## Reading guide

For the proposed greenfield product scope, start with the separate [restructure product foundation](../restructure/01-product-foundation.md). The documents below describe the existing system.

| Document | Purpose |
| --- | --- |
| [Project responsibilities](projects.md) | What each project owns and how its workflows connect |
| [Research workflows](workflows.md) | User journeys, decisions, and cross-service sequences |
| [Data and state](data-and-state.md) | The biological information model, data preparation, and session lifecycles |
| [Requirements reconstruction](requirements.md) | Candidate requirements traced to observed behavior, plus questions for stakeholders |

Throughout this guide, **observed** means supported by an executable source path, **inferred requirement** means a product need reconstructed from that behavior, and **unresolved** means the repository does not establish a complete contract. Observed does not imply successfully tested in a deployed environment. Existing architecture notes, prompts, and UI labels are supporting context; the route and service implementations take precedence when they disagree.

## System purpose

The Target & Biomarker Exploration Portal (TBEP), with an Optimus Prime knowledge graph experience, helps researchers investigate candidate therapeutic targets and biomarkers. A researcher can start with disease-associated genes, their own network data, a known biomedical entity, or a natural-language question. The system produces networks, biological annotations, ranked associations, enrichment results, and conversational explanations for further investigation.

The main architectural split is between the **research workspace in the browser**, the **application API**, and **specialized data/analysis services**. This is not one server per biological feature: most orchestration lives in the backend, while much interactive graph analysis runs in the browser.

```mermaid
flowchart LR
    R[Researcher] --> UI[Browser research workspace]
    WEB[Frontend static hosting] -->|Application and help content| UI
    UI -->|Gene queries, graph exploration, AI requests| API[Application backend]
    UI -->|Selected gene list| ENR[Enrichment service]
    UI -->|Optional CSV ingestion attempt| UP[Graph upload service]
    UI <--> LOCAL[(Browser workspace storage)]
    API <--> NEO[(Neo4j: gene network and Optimus databases)]
    API <--> CH[(ClickHouse: biological scores and annotations)]
    API <--> REDIS[(Redis: temporary state and caches)]
    API --> MODEL[External model providers]
    API -. Optional literature search in KG chat .-> SEARCH[Biomedical web search]
    ENR --> GMT[Bundled KEGG and Reactome gene sets]
    UP -->|Creates a database per accepted upload| NEO
    OPS[Data preparation tools] --> NEO
    OPS --> CH
```

The optional ToolUniverse service is inventoried in [projects.md](projects.md); it is omitted from the runtime diagram because the inspected chat execution paths do not attach its tools.

## Three graph contexts

| Context | Research question | Source and working scope |
| --- | --- | --- |
| Gene interaction network | Which genes interact with my seed genes, and how do their biological properties compare? | Curated gene interactions in the default Neo4j database, joined at the application level with ClickHouse annotations; displayed at `/network` |
| Curated Optimus knowledge graph | How are biomedical entities connected, and what graph evidence supports a question? | A separate Neo4j database, default name `optimus`; bounded subsets displayed at `/knowledge-graph-optimus` |
| User-supplied graph | What patterns exist in my own network? | Files parsed into a browser workspace at `/network` or `/knowledge-graph`; a compatible CSV may also be copied into a new server database |

These contexts have different identifiers, schemas, persistence, and AI execution paths. An uploaded graph is not automatically incorporated into the curated Optimus graph.

## System boundaries

- The frontend container serves a static application. The browser calls backend, enrichment, and upload endpoints directly; the frontend host is not the universal request gateway.
- The backend supplies gene discovery, annotations, curated graph retrieval, graph algorithms, and AI orchestration through GraphQL and HTTP endpoints.
- Neo4j holds relationships and descriptive metadata. ClickHouse holds large biological score/annotation tables. Redis holds temporary coordination state rather than the authoritative biological datasets.
- The enrichment service independently evaluates selected genes against bundled pathway collections.
- Upload ingestion is a separate service with a narrower accepted format than the browser's graph importer.
- Data maintenance is an operator workflow. No continuously running ingestion scheduler is established by the inspected application code.

## Deployment shape

The base [compose.yml](../../compose.yml) defines frontend hosting, application backend (`nestjs`), graph upload (`graphbackend`), enrichment (`gsea`), Neo4j, ClickHouse, and Redis. ToolUniverse is commented out. The backend declares startup dependencies on the three databases; that declaration does not establish dataset readiness. [compose.main.yml](../../compose.main.yml) defines an additional frontend deployment, not another full application stack. [compose.dev.yml](../../compose.dev.yml) adds database port mappings.

The root CI workflow builds the frontend for pull requests to `dev`. The deployment workflow rebuilds the application backend and frontend after a merge to `dev`; it does not describe refreshing biological datasets or rebuilding every auxiliary service. Installation, data restore, and verification are handled by the root setup/verify tools and the operator guidance in [DEPLOYMENT.md](../../DEPLOYMENT.md).

Evidence: [application composition](../../backend/src/app.module.ts), [frontend export configuration](../../frontend/next.config.ts), [frontend hosting](../../frontend/Dockerfile), [CI](../../.github/workflows/ci.yml), [deployment workflow](../../.github/workflows/cd.yml).
