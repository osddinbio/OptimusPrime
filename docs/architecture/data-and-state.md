# Data and state lifecycles

[Architecture guide](README.md) · [Projects](projects.md) · [Workflows](workflows.md) · [Requirements](requirements.md)

## Biological information model

| Concept | Meaning in the research workflow | Main location |
| --- | --- | --- |
| Gene identity and alias | Normalize a researcher's input into a catalogue gene and recognizable name | Default Neo4j database |
| Gene interaction | Scored connection from selected interaction sources | Default Neo4j database |
| Disease | Stable identifier and descriptive metadata for disease context | Neo4j; disease identifiers also index score tables |
| Property definition | Category, name, description, and disease linkage of an annotation | Neo4j |
| Gene property value | Expression, pathway, druggability, differential expression, or prioritization data | ClickHouse |
| Target–disease association | Overall or datasource-specific association evidence used to rank candidate genes | ClickHouse |
| Optimus entity and relationship | Typed biomedical entity and connections in the curated knowledge graph | Separate Optimus Neo4j database |
| Uploaded entity and edge | Researcher-supplied graph content | Browser storage; compatible CSVs can also produce independent Neo4j databases |
| Working graph | The subset being displayed, selected, filtered, and analyzed | Browser memory and selected browser persistence |
| Evidence bundle | Results, supporting graph items, warnings, and scope associated with an assistant response | Response stream; some evidence is retained in temporary investigation state |

This is a conceptual model, not a physical schema. Gene identifiers, Optimus entity identifiers, upload identifiers, a temporary graph projection name, and a conversation session identifier serve different purposes and should not be treated as interchangeable.

Evidence: [gene models](../../backend/src/graphql/models), [interaction and metadata queries](../../backend/src/neo4j/neo4j.constants.ts), [annotation service](../../backend/src/clickhouse/clickhouse.service.ts), [Optimus service](../../backend/src/optimuskg/optimuskg.service.ts), [graph-agent contracts](../../backend/src/graph-agent/graph-agent.types.ts).

## Curated data preparation

**Actor:** data operator. **Outcome:** consistent, discoverable biological relationships and annotations for research requests.

```mermaid
flowchart TD
    A[Acquire reference and upstream datasets] --> B[Normalize identifiers, columns, and source-specific values]
    B --> C[Establish gene catalogue and aliases]
    C --> D[Load scored interaction sources into Neo4j]
    B --> E[Map dense or sparse annotation records]
    E --> F[Load biological values and associations into ClickHouse]
    F --> G[Register common and disease-specific property metadata in Neo4j]
    D --> H[Update disease and property descriptions]
    G --> H
    H --> I[Verify database connectivity and data availability]
    I --> J[Enable researcher discovery and analysis]
```

The universal importer maps matrix-style columns or sparse records into category-specific tables. Some association imports require a gene mapping file and disease information. It writes annotation values to ClickHouse and then registers property metadata in Neo4j, allowing the frontend to discover which properties can be requested.

These writes are separate stages across two stores. The importer can continue after an individual table insertion failure; the source does not provide an all-or-nothing publication transaction across the stores. “Import finished” is therefore not a complete guarantee that every intended dataset and its metadata are consistent.

Reference identities must exist before interaction loading can match the endpoints. The operator can separately update disease metadata and property descriptions, verify datasets, and delete selected annotation data. The CLI and preprocessing scripts establish supported preparation operations; they do not establish automatic freshness, dataset approval, or version promotion.

The inspected preparation CLI targets the gene/annotation model. It does not define a complete source-to-curated-Optimus build pipeline. The Optimus API expects that separate database to be present; its upstream provenance and refresh process remain unresolved.

Evidence: [operator CLI](../../scripts/cli.py), [preprocessing automation](../../scripts/automation), [database migrations](../../backend/src/clickhouse/migrations), [setup and restore guidance](../../DEPLOYMENT.md).

## Persistence and ownership

| State | Owner/location | Lifetime and continuity |
| --- | --- | --- |
| Curated gene graph and Optimus graph | Neo4j | Database lifecycle; not erased by browser filters or normal chat |
| Biological annotation/association values | ClickHouse | Data maintenance lifecycle |
| Bundled pathway collections | Enrichment project files | Change when the deployed collections change |
| Search configuration and history | Browser local storage | Local to the browser until replaced/cleared; not an account project history |
| Uploaded files and persisted working graphs | Browser IndexedDB | Local workspace continuity; records can be replaced by later imports/builds |
| Interactive selection, layout, and analysis state | Browser memory, with selected persisted fields | Varies by workspace; complete reload recovery of every UI setting is not established |
| User-to-projection association | Browser cookie plus Redis | Expiring anonymous session; not evidence of an authenticated account |
| Named gene-network projection | Neo4j graph analysis catalogue, coordinated by Redis | Temporary; reused while available and dropped through expiration/change handling |
| Answer-to-network preparation | Redis | One hour in current implementation; building refreshes its stored preparation |
| Conversation graph state | Redis | Twelve hours after save, with bounded retained entities, evidence, and prior queries |
| Assistant-to-graph handoff | Browser local storage | Transfers the investigation snapshot between routes; not a durable collaboration record |
| Upload-created server database | Neo4j | No expiration or deletion policy defined by the upload service |

Redis also supports annotation/Optimus caches and request throttling. These are different from authoritative datasets and different from browser persistence.

Evidence: [browser storage utilities](../../frontend/lib/utils.ts), [Optimus persistence](../../frontend/lib/optimuskg.ts), [handoff](../../frontend/lib/graph-agent-handoff.ts), [user cookie](../../backend/src/graphql/graphql.resolver.ts), [projection lifecycle](../../backend/src/neo4j/neo4j.service.ts), [conversation state](../../backend/src/graph-agent/conversation-graph-state.service.ts), [network preparation](../../backend/src/graph-agent/explore-answer-network.service.ts).

## Temporary gene-network projections

A gene interaction request derives or accepts a graph name, checks whether the graph projection already exists, and creates one when needed. It associates the projection with an anonymous browser user through Redis. Switching a user's graph decreases the prior graph's reference count and can drop an unused projection. Expiration notifications also trigger projection cleanup.

This coordination is a resource-management mechanism. It does not delete the underlying gene interaction dataset, create a durable saved research project, or establish that every repeated request extends the full session lifetime. Browser graph analysis can continue independently of a server projection's lifetime; server analysis requiring that projection may need it recreated. A renewal endpoint exists, while the inspected browser renewal code is commented out.

## Evidence and reproducibility boundaries

- Browser filters can change the visible analysis scope without changing the source graph. Server graph analysis can materialize a subset from supplied identifiers. Results need their scope to be interpretable.
- Neighborhoods and paths are bounded retrieval results. Returned counts and “not found” outcomes must be interpreted within those bounds.
- A model-generated exploration answer precedes graph grounding. Entity resolution and graph evidence are separate outputs and can fail independently.
- Metadata definitions and numerical values live in different stores. Their shared identifiers are an integration contract.
- The source establishes local continuity and temporary server state, but not durable, versioned experiments with pinned dataset/model versions.

These boundaries motivate the candidate requirements and open decisions in [requirements.md](requirements.md).
