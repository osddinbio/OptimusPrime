# Research workflows

[Architecture guide](README.md) · [Projects](projects.md) · [Data and state](data-and-state.md) · [Requirements](requirements.md)

## W1. Construct and investigate a gene interaction network

**Goal:** move from a disease or seed-gene hypothesis to an annotated interaction network.

**Preconditions:** the default gene graph and the relevant ClickHouse datasets have been loaded. Disease selection provides annotation and association context; the interaction network itself is selected by seed genes, interaction sources, expansion order, and minimum interaction score.

```mermaid
flowchart TD
    A[Choose disease context] --> B{How are seeds supplied?}
    B -->|Manual| C[Type genes or import a text list]
    B -->|Disease ranking| D[Populate top associated genes]
    C --> E[Verify gene identities and review matches]
    D --> E
    E --> F{Usable seed set?}
    F -->|No| C
    F -->|Yes| G[Choose interaction sources, score threshold, and expansion order]
    G --> H[Save local investigation configuration]
    H --> I[Retrieve network and open workspace]
    I --> J[Inspect annotations, filter, compare, and analyze]
    J --> K[Select genes for pathway enrichment]
    J --> L[Export results or revise investigation]
```

The UI verifies symbols/identifiers against the gene catalogue and presents the matched genes before graph generation. Disease-based autofill ranks genes by overall association score. Larger seed sets trigger warnings or limits depending on expansion order.

The backend builds or reuses a named graph projection, obtains interactions, combines duplicate edge information, and returns graph data with summary information. Zero-order retrieval connects the seeds; first-order retrieval includes seed neighbors; the second-order path first derives first-order genes and then retrieves interactions among that expanded set. These are the implemented traversal choices, not a guarantee that every node within an arbitrary two-hop radius is returned.

The workspace obtains biological properties as needed, rather than requesting every annotation before displaying the network. Researchers can compare tissue expression, differential expression, pathways, druggability, prioritization factors, and target–disease associations. Filters and visual encodings operate on the working graph; they do not edit curated biological records.

**Result:** an inspectable network and associated tables. A network configuration/history entry is stored locally; the backend projection has its own temporary lifecycle.

Evidence: [search and verification UI](../../frontend/components/explore/SearchTab.tsx), [graph loading](../../frontend/components/graph/LoadGraph.tsx), [gene network orchestration](../../backend/src/graphql/graphql.service.ts), [interaction queries](../../backend/src/neo4j/neo4j.constants.ts), [annotation access](../../backend/src/graphql/clickhouse.resolver.ts).

## W2. Enrich a selected gene set

**Trigger:** the selected gene set changes in the gene-network workspace. This is currently automatic for nonempty selections, rather than a separate analysis-job submission.

```mermaid
sequenceDiagram
    actor Researcher
    participant Browser as Gene-network workspace
    participant Enrichment as Enrichment service
    participant Sets as Local pathway collections
    Researcher->>Browser: Select genes
    Browser->>Enrichment: Submit selected gene symbols
    Enrichment->>Sets: Evaluate KEGG and Reactome gene sets
    Sets-->>Enrichment: Enrichment results
    Enrichment-->>Browser: Pathways ranked by p-value and supporting genes
    Browser-->>Researcher: Show selection details and enrichment table
```

**Result:** pathway-level statistics for the submitted selection. This workflow does not call the application backend or query the live Optimus graph. Its result depends on the bundled gene-set versions. The UI tracks loading, but the inspected selection handler does not establish cancellation or protection against results from an older selection arriving late.

Evidence: [selection panel](../../frontend/components/right-panel/NetworkInfo.tsx), [enrichment implementation](../../gsea/app.py).

## W3. Import and investigate a user-supplied graph

**Goal:** explore a researcher's own network without requiring it to become part of a curated dataset.

```mermaid
flowchart TD
    A[Choose a graph file] --> B[Detect and validate browser format]
    A --> S[Attempt server ingestion in parallel]
    B --> C{Graph category}
    C -->|Typed knowledge graph| D[Parse graph and metadata]
    C -->|Gene network| E[Extract gene inputs and verify catalogue matches]
    D --> F[Store graph in browser workspace]
    E --> G[Review matches and store original file]
    F --> H[Open knowledge-graph workspace]
    G --> I[Open gene-network workspace]
    S --> T{Compatible CSV and server available?}
    T -->|Yes| U[Create independent database and import graph]
    T -->|No| V[Continue with browser visualization]
    U --> W[Return server database identifier]
```

The browser parser supports JSON, CSV, GraphML, GEXF, and ZIP-based CSV import. A separate importer component also supports node/edge CSV pairs; the primary upload form supplies a single selected file. Format support in a parser should not be treated as proof that every upload control exposes the same combinations.

Server ingestion accepts only CSV with `source_id`, `source_type`, `source_name`, `target_id`, `target_type`, `target_name`, and `edge_score`. The browser's broader formats are therefore not equivalent server imports. On ingestion failure, the UI reports that it is continuing with local visualization.

**Results:** a locally stored working graph, and possibly an independent server database. The gene-network branch can carry the database name to `/network`. The knowledge-graph branch opens `/knowledge-graph` without that name, so database-backed assistance for that imported graph is not an established end-to-end contract.

**Alternate outcomes:** invalid browser files stop graph creation; gene-network uploads require usable gene matches; server rejection need not prevent a valid local graph from opening. There is no observed promotion/review step for merging user uploads into the curated data.

Evidence: [primary uploader](../../frontend/components/explore/UploadTab.tsx), [general parser](../../frontend/lib/graph/parse-upload.ts), [additional importer](../../frontend/components/explore/KnowledgeGraphTab.tsx), [server ingestion](../../backend/src/graphbackend/app.py), [uploaded graph loading](../../frontend/components/knowledge-graph/LoadKnowledgeGraph.tsx).

## W4. Explore the curated Optimus knowledge graph

**Goal:** investigate connections among biomedical entities in the preloaded Optimus database.

1. Open `/knowledge-graph-optimus`, through the feature-controlled entry point when available.
2. Search for an entity, resolve identifiers/names, or request a random starting entity.
3. Retrieve a bounded neighborhood and display it as the working graph.
4. Inspect node details, expand selected nodes, or request a path between two entities.
5. Merge retrieved graph data into the workspace, highlight relevant entities/paths, and preserve the resulting graph locally.
6. Run local graph analysis or ask the graph assistant about the current investigation.

Retrieval accepts bounds such as radius/hops, maximum nodes, and degree limits. The API additionally supports node/relationship type filters. These constraints control the graph returned to the researcher; absence from a displayed graph is not evidence that an entity or relationship is absent from the full database. A shortest-path request can return `found: false` within its constraints.

**Result:** an evolving subset of the curated knowledge graph. Graph expansion changes the workspace, not the authoritative source dataset.

Evidence: [Optimus API](../../backend/src/optimuskg/optimuskg.controller.ts), [retrieval implementation](../../backend/src/optimuskg/optimuskg.service.ts), [browser retrieval and merge operations](../../frontend/lib/optimuskg.ts), [workspace](../../frontend/components/knowledge-graph-optimus/KGSigmaContainer.tsx).

## W5. Turn a biomedical answer into an explorable network

**Goal:** bridge a conversational research question into a graph-based investigation.

```mermaid
sequenceDiagram
    actor Researcher
    participant Browser as Explore assistant
    participant API as Application backend
    participant Model as Model provider
    participant KG as Optimus database
    participant State as Redis
    Researcher->>Browser: Ask a biomedical question
    Browser->>API: Request exploration answer
    API->>Model: Generate answer and structured biomedical entities
    Model-->>API: Answer and extraction, or fallback text
    API-->>Browser: Answer content
    Browser->>API: Prepare network from question and answer
    API->>Model: Extract or recover structured entities if needed
    API->>KG: Resolve and rank candidate entities
    API->>State: Store prepared seeds and investigation intent
    API-->>Browser: Preparation identifier and seed readiness
    opt Preparation has usable seeds
        Browser->>API: Build prepared network
        API->>State: Load preparation
        API->>KG: Retrieve bounded network around accepted seeds
        API->>State: Save initial conversation graph state
        API-->>Browser: Graph, evidence, actions, and state
        Browser-->>Researcher: Offer or open graph investigation
    end
```

The answer alone is model-generated; graph preparation is a separate grounding step. It extracts entities/concepts, resolves candidates against the curated graph, selects primary seeds and related candidates, and records rejected/unresolved items. Network construction favors the investigation intent and validates the resulting graph. It does not create new biomedical facts in Neo4j from the answer text.

The current route uses `chat-optimus/ExploreKGChat`. Once preparation is ready, that component can prefetch the build before the researcher opens the network. Opening clears the previous persisted graph, saves a conversation handoff containing graph actions, and opens the Optimus workspace in a new tab. The destination restores the messages and applies the graph actions. Thus the user-visible open action is distinct from the time the backend network was built. Other Explore chat components implement similar but separate handoff behavior.

**Alternate outcomes:** text can be returned without a usable structured extraction; preparation can fail or find no seeds; preparation can expire before a build; graph construction can yield no usable graph. These outcomes should remain distinguishable from an empty answer.

Evidence: [active explore assistant](../../frontend/components/chat-optimus/ExploreKGChat.tsx), [answer generation](../../backend/src/llm/llm.service.ts), [network preparation/build](../../backend/src/graph-agent/explore-answer-network.service.ts), [handoff storage](../../frontend/lib/graph-agent-handoff.ts).

## W6. Ask a graph-grounded question in Optimus

**Goal:** explain or analyze biomedical connections using the current selection, visible graph, and retrievable graph evidence.

```mermaid
sequenceDiagram
    actor Researcher
    participant Browser as Optimus workspace
    participant Agent as Backend graph assistant
    participant State as Conversation state
    participant Model as Model provider
    participant Graph as Retrieval and analysis services
    Researcher->>Browser: Ask about selected entities or network
    Browser->>Agent: Messages, selection, visible graph context, session
    Agent->>State: Load prior investigation context
    Agent->>Model: Classify question and provide scoped tool choices
    loop Bounded tool-calling rounds as needed
        Model-->>Agent: Request graph operation
        Agent->>Graph: Resolve, retrieve, expand, find paths, or analyze
        Graph-->>Agent: Evidence, warnings, and graph actions
        Agent-->>Model: Tool results
    end
    Model-->>Agent: Answer based on returned results
    Agent-->>Browser: Stream answer, evidence, graph actions, and state snapshot
    Browser-->>Researcher: Show answer and apply supported graph updates
```

Available tools cover entity resolution, node details, statistics, neighborhood retrieval, expansion, connecting paths, shared entities, and communities. A guarded query tool is exposed for appropriate routed categories. Graph operations materialize the relevant subset rather than assuming the assistant can directly see the canvas. The tool loop is bounded and forces a text response on its last round.

Scope matters: a selection, visible network, retrieved subset, and full curated database are different evidence scopes. Graph action payloads can load/merge data or identify items for highlighting; they are workspace instructions, not mutations to curated biology.

**Continuity limitation:** this route loads Redis state and emits a state snapshot, but its inspected completion path does not save an updated conversation state. The answer-to-network build does save state. The existence of a memory service therefore does not establish complete follow-up memory across all graph chat turns.

Evidence: [browser graph chat](../../frontend/components/chat-optimus/KGChat.tsx), [active backend loop](../../backend/src/graph-agent/graph-agent-tool-calling.service.ts), [tools](../../backend/src/graph-agent/graph-agent-tools.service.ts), [graph materialization](../../backend/src/graph-agent/graph-materialization.service.ts), [query guard](../../backend/src/graph-agent/cypher-agent.service.ts).

## W7. Use general and uploaded-graph chat

These routes have different contracts from W6 and are best described without another diagram:

| Mode | Observed behavior | Boundary |
| --- | --- | --- |
| General chat (`/llm/chat`) | Sends conversation and supplied disease/network/selection context to a model and streams an explanation | The active method does not attach retrieval tools; context does not imply fresh database evidence |
| Planned KG chat (`/llm/kg-plan`, then `/llm/kg-chat`) | Generates a plan and executes supported graph tools, including browser-side tools, with optional literature search | Final chat removes direct database-query execution from its tool set |
| Fast KG chat (`/llm/kg-fast`) | Skips the explicit plan and exposes a reduced backend tool set | Despite the controller's “no-tool” comment, implementation includes database query and optional literature tools |

Browser-side tools operate on the loaded workspace and return results to the conversation. Model provider choice and credentials affect availability. The lower-level KG query tool describes itself as read-only, but its inspected implementation does not apply the explicit query validation used by W6; uniform query restrictions across modes are unresolved.

Evidence: [chat controllers](../../backend/src/llm/llm.controller.ts), [general response generation](../../backend/src/llm/llm.service.ts), [planned and fast generation](../../backend/src/llm/generation.ts), [server tools](../../backend/src/llm/tools.ts), [browser tool execution](../../frontend/components/chat/KGChat.tsx).
