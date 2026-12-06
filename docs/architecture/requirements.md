# Reconstructed requirements and open decisions

[Architecture guide](README.md) · [Projects](projects.md) · [Workflows](workflows.md) · [Data and state](data-and-state.md)

These are **candidate requirements inferred from observed workflows**, not an approved specification. They describe the research capability suggested by the implementation. The evidence column links back to the detailed source-backed workflow or project description. An observed partial implementation should not silently become a stronger product guarantee.

## Actors and outcomes

| Actor | Desired outcome |
| --- | --- |
| Researcher | Identify and investigate plausible therapeutic targets, biomarkers, and biomedical relationships |
| Data operator | Publish coherent biological data and metadata for researcher discovery |
| System operator | Make the relevant services and datasets available and diagnose unavailable capabilities |

The inspected flows do not establish distinct authenticated permission roles for these actors. They represent responsibilities, not an implemented account model.

## Functional requirements

| ID | Candidate requirement | Evidence and current boundary |
| --- | --- | --- |
| R01 | Researchers can begin an investigation from disease context and manually supplied or disease-ranked seed genes. | [W1](workflows.md#w1-construct-and-investigate-a-gene-interaction-network); ranking requires association data |
| R02 | Researchers can resolve input genes into known identities and review usable matches before constructing a network. | W1; invalid/unmatched inputs must remain distinguishable from recognized genes |
| R03 | Researchers can control interaction sources, confidence threshold, and network expansion scope. | W1; expansion order has specific implemented semantics and UI size constraints |
| R04 | Researchers can inspect gene properties and disease associations alongside network structure. | W1; availability depends on category metadata and loaded numerical datasets |
| R05 | Researchers can narrow and compare a working graph using selections, property filters, visual encodings, statistics, and community/path analysis. | [Frontend workspace](projects.md#frontend-research-workspace); capabilities differ among graph contexts |
| R06 | A selected gene set can be evaluated for enriched pathways and shown with statistical results and contributing genes. | [W2](workflows.md#w2-enrich-a-selected-gene-set); unranked gene-list enrichment against bundled collections |
| R07 | Researchers can import supported personal graph formats and inspect the resulting graph locally. | [W3](workflows.md#w3-import-and-investigate-a-user-supplied-graph); parser and upload-control format support differ |
| R08 | Compatible uploaded CSVs can be copied to a separate server graph without modifying curated datasets. | W3; visualization can succeed without ingestion, and database handoff is incomplete for one branch |
| R09 | Researchers can search curated biomedical entities, inspect details, retrieve neighborhoods, expand a graph, and investigate connecting paths. | [W4](workflows.md#w4-explore-the-curated-optimus-knowledge-graph); access is feature/configuration dependent |
| R10 | Researchers can ask biomedical questions and convert resolvable answer entities into an explorable network. | [W5](workflows.md#w5-turn-a-biomedical-answer-into-an-explorable-network); answer, resolution, and network readiness are separate outcomes |
| R11 | Graph assistance can use selection and network context to retrieve evidence and perform bounded analysis before presenting an answer. | [W6](workflows.md#w6-ask-a-graph-grounded-question-in-optimus); not every chat mode retrieves evidence |
| R12 | Researchers can see supporting graph evidence, warnings, and graph changes associated with an assistant response. | W6; graph actions update the workspace rather than curated records |
| R13 | An investigation can carry its graph and conversation context from an exploration answer into the graph workspace. | W5; browser handoff and temporary server state, not cross-device project storage |
| R14 | Researchers can export supported graph and tabular analysis results for later work. | [Frontend workspace](projects.md#frontend-research-workspace); available export types depend on the workspace |
| R15 | Data operators can normalize and load reference genes, interactions, annotations, associations, and descriptive metadata. | [Data preparation](data-and-state.md#curated-data-preparation); Optimus construction is not fully specified here |
| R16 | Data operators can inspect availability and manage selected curated annotations independently of research requests. | [Data preparation project](projects.md#data-preparation-project); tools are operator-run |

## Quality and lifecycle requirements suggested by the design

| ID | Inferred need | What is established / what remains open |
| --- | --- | --- |
| Q01 | Interactive research remains manageable on large source graphs. | Bounded graph retrieval, local analysis, caches, and incremental loading exist; no measured response-time or scale target is established by this review |
| Q02 | A failure in an auxiliary capability has a clear outcome. | Upload ingestion can fall back to local visualization; preparation, model, and graph errors are separate. A uniform degradation contract is not defined |
| Q03 | Temporary analysis resources have explicit retention and recovery behavior. | Redis state and graph projection expiry exist; upload database cleanup and complete chat-memory updates remain unresolved |
| Q04 | Analytical results identify the scope and evidence used. | Graph evidence/scope structures exist; a uniform user-visible scope statement and versioned reproducibility record are not established |
| Q05 | User exploration does not unintentionally change curated knowledge. | Most research paths retrieve/analyze data and update local views; explicit query guards exist in the Optimus graph-agent path but are not uniformly applied across KG chat modes |
| Q06 | Numerical annotations and discoverable metadata describe the same published dataset. | Separate ingestion stages exist; no atomic publication or cross-store consistency guarantee is established |
| Q07 | Operators can trace slow or failed AI investigations. | Performance logging and optional tracing exist; service-level objectives and durable audit retention are not specified |
| Q08 | Expensive AI operations are bounded and availability is understandable. | Rate limiting, a bounded graph-agent tool loop, model selection, and provider error handling exist; cost budgets and consistent credential behavior across every phase are not established |

## Decisions that require product or data-owner confirmation

| Question | Why the answer changes the requirements |
| --- | --- |
| Is the primary product a gene-target portal, a general biomedical graph explorer, or an intentionally combined workspace? | Determines the default journey and which graph contexts must offer equivalent capabilities |
| Which graph contexts must support which analyses, enrichment options, and assistant modes? | Current capability differences should not accidentally become a permanent product contract |
| What makes an entity resolution acceptable, and how should ambiguity/unmatched concepts be presented? | Determines whether answer-to-network preparation may choose seeds automatically or requires researcher review |
| What qualifies an assistant answer as graph-supported, and what should happen when evidence is missing? | Prevents model knowledge, literature context, and graph observations from being treated as equivalent evidence |
| Should all follow-up graph chat turns persist updated investigation memory? | The current active route reads state without saving a new state on completion |
| Are personal uploads private temporary datasets, reusable projects, or candidates for curated publication? | Determines ownership, authorization, retention, review, and collaboration requirements |
| How long should upload-created databases live, and how are they listed or deleted? | The upload service provisions databases without a corresponding lifecycle workflow |
| Should every successful server import remain accessible to its destination assistant? | Current knowledge-graph handoff drops the database identifier |
| Are saved investigations expected to survive browser/device changes or support collaboration? | Current storage is primarily browser-local plus expiring server state |
| Which versions and provenance must be recorded for genes, associations, pathways, the Optimus graph, and model outputs? | Determines reproducibility and refresh requirements absent from a temporary workspace model |
| Who owns the upstream Optimus graph build and refresh process? | The API consumes a separate curated database, but this repository does not establish the full construction pipeline |
| Must all AI database operations enforce the same query restrictions? | Existing graph-agent guards and lower-level KG query execution have different contracts |
| Is ToolUniverse intended to be an active research dependency? | It is packaged and registered but disabled in base compose and not attached by the inspected runtime tool factories |
| What dataset sizes, concurrent users, and response-time targets define acceptable performance? | Existing bounds and caches express intent, not validated capacity requirements |

## How to use this as a specification starting point

Use R01–R16 as a capability backlog, with W1–W7 as concrete scenarios. Confirm the unresolved product decisions before assigning stronger acceptance criteria. For each capability, define the relevant graph context, required data, evidence scope, success outcome, and distinct failure/empty states. Retain source links as traceability to the current behavior, while keeping approved future requirements separate from this reverse-engineered baseline.
