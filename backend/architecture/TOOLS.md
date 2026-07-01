# Graph-Agent Tools

## New Phase 2 Operations

- `community-analysis`
  - tool: `runCommunityAnalysis`
  - execution: projected Leiden when `graphName` exists, otherwise bounded Louvain
- `dwpc-analysis`
  - tool: `runDwpcAnalysis`
  - execution: bounded graphology DWPC on retrieved slices
- `path-analysis`
  - tool: `runPathAnalysis`
  - execution: bounded graphology path search on retrieved slices

## Existing Reused Tools

- `AlgorithmService.leiden(...)`
  - reused as the GDS community backend
- `OptimusKgService.expandSubgraph(...)`
  - reused for bounded graph construction
- `RetrievalOperationsService.getRelatedEntities(...)`
  - still used for candidate generation before DWPC ranking

## Phase 3 Orchestration Helpers

- `GraphValidationService.validate(...)`
  - validates bounded graph quality
  - not a planner-facing retrieval tool
- `FollowUpSuggestionService.generate(...)`
  - generates grounded follow-up questions
  - not a retrieval tool
