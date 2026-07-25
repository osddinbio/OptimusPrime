# Graph-Agent Tools

## LLM-Facing Tools (Phase 5)

`GraphAgentToolsService.buildTools()` is what the model actually sees - each is a native
`tool()` with a zod `inputSchema` and a plain-English `description`; the model picks which to call,
not a planner:

- `resolveEntities` -> `find-candidate-entities` (`RetrievalOperationsService.findCandidateEntities`)
- `getNodeDetails` -> `load-node-details` (`RetrievalOperationsService.getNodeDetails`, per-ID lookup
  via `OptimusKgService.nodeDetails` - description, aliases, symbol, source refs, degree)
- `computeNetworkStatistics` (metric enum) -> `compute-graph-metrics` / `compute-node-type-distribution`
  / `compute-relationship-distribution` / `compute-centrality-metrics` / `compute-density-metrics` /
  `compute-component-statistics` (`GraphAnalysisService`)
- `getNeighborhood` -> `retrieve-neighborhood` (`RetrievalOperationsService.retrieveSubgraph`)
- `expandNetwork` -> `expand-network` (`RetrievalOperationsService.expandSubgraph`)
- `findPath` -> `path-analysis` (`GraphAnalysisService.runPathAnalysis`)
- `findSharedEntities` -> `shared-entity-analysis` (`GraphAnalysisService.sharedEntityAnalysis`)
- `detectCommunities` -> `community-analysis` (`GraphAnalysisService.runCommunityAnalysis`;
  projected Leiden when `graphName` exists, otherwise bounded Louvain)
- `runGuardedCypher` -> only registered when `QueryRouterService` marks the query
  `CYPHER_QUERY`/`MIXED_QUERY` (`allowCypher`); goes through `CypherAgentService`'s read-only
  guardrails unchanged

Each tool builds one `RetrievalPlanStep` and runs it through
`GraphRetrieverService.executePlan([step])` - the same execution path and evidence/graphAction
shape the old deterministic pipeline used. What changed is *who* decides to call it.

## Retriever Operations Not Yet Wrapped As Tools

`GraphRetrieverService`'s dispatch table still has operations no tool currently exposes to the
model - notably `dwpc-analysis` (`GraphAlgorithmsService.runDwpcAnalysis`) and the
enrichment/drug-discovery/ontology sub-operations. Add a tool wrapper in
`graph-agent-tools.service.ts` when a query needs one of these; the dispatch/execution side already
supports it.

## Existing Reused Building Blocks

- `AlgorithmService.leiden(...)`
  - reused as the GDS community backend
- `OptimusKgService.expandSubgraph(...)`
  - reused for bounded graph construction
- `RetrievalOperationsService.getRelatedEntities(...)`
  - still used for candidate generation before DWPC ranking

## Removed (Phase 5)

`GraphValidationService.validate(...)` and `FollowUpSuggestionService.generate(...)` are gone - see
`GRAPH_VALIDATION.md` and `PLAN.md` Phase 5.
