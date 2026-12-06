# Project responsibilities

[Architecture guide](README.md) · [Workflows](workflows.md) · [Data and state](data-and-state.md) · [Requirements](requirements.md)

## Project inventory

| Project | Responsibility | Main inputs → outputs | Runtime role |
| --- | --- | --- | --- |
| `frontend/` | Research workspace, graph visualization, interaction, analysis controls, chat, exports, and help | Researcher selections, files, API results → interactive graph, tables, and explanations | Static application served to the browser; graph operations run in the browser |
| `backend/` | Application orchestration and access to biological data and AI | Gene lists, disease context, entity searches, graph questions → graph subsets, annotations, evidence, and responses | Main application server |
| `backend/src/graphbackend/` | Copy compatible uploaded networks into independent graph databases | Typed edge-list CSV → database name and ingestion counts | Separate upload server despite its nested location |
| `gsea/` | Pathway enrichment for selected genes | Gene symbols → ranked pathway results | Independent analysis server |
| `scripts/` | Prepare, load, verify, and remove curated biological data | Reference files and upstream downloads → Neo4j and ClickHouse data | Operator-run commands and automation scripts |
| `tooluniverse-mcp/` | Package an upstream biomedical tool server | Biomedical tool requests → external source results | Optional service; current base deployment disables it |
| `shared/graph-algorithms/` | Reusable graph analysis implementations | Graph and analysis settings → communities or path results | Library code, not a server |
| Root setup, compose, verify, and CI files | Install, compose, verify, and deploy the system | Environment configuration and dataset backups → running services and readiness reports | Operational workflows |

The root [.gitmodules](../../.gitmodules) records frontend and backend as component repositories. This guide describes their checked-out source together; it does not assume independently deployed versions are identical.

## Frontend research workspace

The actual `/explore` route combines gene search and graph upload, with a feature-controlled Optimus entry point and assistant. When `NEXT_PUBLIC_SHOW_OPTIMUS_KG` is enabled, the desktop experience shows the Optimus exploration assistant; otherwise it shows general chat. The smaller-screen branch uses general chat. This matters when reconstructing the user journey: a similarly named standalone `ExplorePage` component is not the route definition.

The workspace coordinates four activities:

1. **Prepare an investigation:** choose disease context, type or upload seed genes, optionally populate genes from disease association rankings, and verify identifiers.
2. **Establish a graph:** retrieve a gene network, parse an uploaded graph, open a curated Optimus neighborhood, or build a network from an assistant answer.
3. **Investigate:** select entities, inspect metadata, filter and style the graph, inspect statistics, run community/path analyses, and compare biological properties.
4. **Carry results forward:** export supported graph/table results and preserve selected workspace data in browser storage. Assistant-to-graph handoff carries conversation and evidence into the Optimus workspace.

The browser owns the interactive working graph. A server database or graph projection is a distinct object. Browser storage enables local continuity and tab handoff; it does not establish account-based, cross-device project storage.

Evidence: [explore route](../../frontend/app/(navbar)/(sidebar)/explore/page.tsx), [gene search](../../frontend/components/explore/SearchTab.tsx), [upload](../../frontend/components/explore/UploadTab.tsx), [Optimus graph operations](../../frontend/lib/optimuskg.ts), [graph export](../../frontend/lib/graph/kg-export.tsx), [browser graph tools](../../frontend/lib/kg-tools.ts).

## Application backend

| Capability area | Workflow responsibility | Primary dependencies |
| --- | --- | --- |
| Gene discovery and interactions | Resolve gene inputs, discover annotation categories, construct interaction networks, and associate temporary graph projections with browser sessions | Default Neo4j database and Redis |
| Biological annotation and ranking | Return disease-associated top genes, per-gene properties, and sortable/paginated target–disease association tables | ClickHouse; graph metadata supplies annotation descriptions |
| Optimus exploration | Search and resolve entities, fetch details and graph summaries, retrieve bounded neighborhoods, expand networks, and find connecting paths | Optimus Neo4j database; selected results cached in Redis |
| Graph analysis | Analyze graph subsets and expose server-side community analysis of named projections | Neo4j and in-memory working graphs |
| General and uploaded-KG assistance | Explain the supplied context; provide planning and graph tools for supported KG chat modes | Model provider, browser tool execution, optional database access and literature search |
| Optimus graph assistance | Route a question, assemble graph scope, retrieve/analyze graph evidence, and return an answer plus graph actions | Optimus services, model provider, Redis conversation context |
| Answer-to-network preparation | Resolve entities mentioned in an answer, choose graph seeds, construct a bounded network, and initialize its investigation state | Model provider, Optimus database, Redis |
| Operational support | Rate limits, request performance logs, and optional model tracing | Redis and configured telemetry services |

The graph-agent route currently uses a bounded model tool-calling loop. Internal service names and older architecture documents should not be interpreted as proof of an additional autonomous multi-agent pipeline executing on every request.

Evidence: [module composition](../../backend/src/app.module.ts), [gene resolver](../../backend/src/graphql/graphql.resolver.ts), [annotation resolver](../../backend/src/graphql/clickhouse.resolver.ts), [Optimus routes](../../backend/src/optimuskg/optimuskg.controller.ts), [algorithm routes](../../backend/src/algorithm/algorithm.controller.ts), [AI routes](../../backend/src/llm/llm.controller.ts), [graph-agent entry point](../../backend/src/graph-agent/graph-agent.controller.ts).

## Graph upload service

This service accepts a CSV containing source/target identifiers, types, names, and an edge score. It validates required columns, normalizes missing descriptive values and scores, provisions a uniquely named Neo4j database, waits for it to become available, imports entities and scored relationships, and returns a database name plus counts.

It creates a server copy for database-backed investigation. It neither produces the browser's rendered graph nor loads data into the curated Optimus database. The current importer stores each relationship as `RELATED_TO`, so a richer browser graph is not necessarily preserved with the same relationship semantics on the server. The service also serves a simple upload page.

The browser can continue with local visualization if this server is unavailable or rejects the file. No database retention/deletion workflow is defined in the upload service. The knowledge-graph upload branch receives the database name but does not forward it to its destination page; the gene-network branch can pass it in the URL. Successful ingestion therefore does not imply all destination chat modes use that database.

Evidence: [upload service](../../backend/src/graphbackend/app.py), [browser upload and handoff](../../frontend/components/explore/UploadTab.tsx).

## Enrichment service

The service receives a list of gene symbols, evaluates enrichment against local KEGG and Reactome gene-set files, ranks results by p-value, and returns pathway names, overlap/statistical results, and contributing genes. It is called directly by the gene-network selection panel.

Although the project and UI use the name “GSEA,” the inspected operation accepts an unranked gene list and calls `enrich`; this guide treats the functional requirement as **gene-list pathway enrichment**, without inferring a ranked-expression analysis workflow. There is no job submission, progress polling, or stored analysis history in this service.

Evidence: [service](../../gsea/app.py), [selection trigger](../../frontend/components/right-panel/NetworkInfo.tsx), [KEGG collection](../../gsea/pathway_kegg_gsea.gmt), [Reactome collection](../../gsea/pathway_reactome_gsea.gmt).

## Data preparation project

The operator workflow establishes gene identities and aliases, imports scored interactions, prepares annotation/association files, loads numerical values into ClickHouse, and registers property and disease metadata in Neo4j. Upstream automation includes OpenTargets, BioGRID, and IntAct preparation. It runs outside user research requests.

The current CLI groups are `network`, `universal`, and `test`, with additional top-level example and verification commands. Some historical README/automation examples reference commands that are not defined by this CLI; use the actual command definitions when reconstructing capabilities. The system supports a preparation pipeline, but this is not evidence of one fully automatic refresh process for all datasets.

Evidence: [CLI](../../scripts/cli.py), [automation scripts](../../scripts/automation), [data lifecycle](data-and-state.md#curated-data-preparation).

## Optional biomedical tools and shared analysis

The ToolUniverse image runs an upstream tool server. The backend bridge selects tools for literature, proteins, trials, drug safety, drug–gene interactions, mutation frequency, compounds, phenotypes, disease-associated targets, and genetics information. The bridge returns an empty tool set when unavailable. However, the inspected runtime chat tool factories do not call this bridge; registration and prompt references alone do not establish active integration.

The shared directory contains community detection, degree-weighted path counting (DWPC), and path-finding implementations, loaded by the backend graph-algorithm service. Browser and backend analysis also contain their own implementations/adapters. The architectural requirement is to provide comparable analysis capabilities across scopes; a single shared algorithm implementation across every execution path is not established by the current imports.

Evidence: [ToolUniverse packaging](../../tooluniverse-mcp/Dockerfile), [backend bridge](../../backend/src/llm/tooluniverse-mcp.service.ts), [KG tool factory](../../backend/src/llm/tools.ts), [shared library](../../shared/graph-algorithms), [backend algorithms](../../backend/src/graph-agent/graph-algorithms.service.ts), [browser algorithms](../../frontend/lib/graph/algorithms).
