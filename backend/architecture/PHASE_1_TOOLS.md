# Phase 1 Graph Reasoning Tools

These are backend retrieval/analysis operations. `sharedEntityAnalysis` is exposed to the
tool-calling model as the `findSharedEntities` tool (see `TOOLS.md`); `setAnalysis` and
`meta-path-analysis` are not yet wrapped as model-facing tools, though the backend methods below
still work and can be called directly or wrapped later the same way `findSharedEntities` was.

## `sharedEntityAnalysis`

- Purpose: generic overlap analysis for diseases, genes, pathways, drugs, or any typed neighbor class
- Inputs: `nodeIds`, `targetTypes`, `minSupport`, `limit`, `title`
- Output: ranked shared-entity evidence items with support, provenance, and confidence metadata
- Backend: `GraphAnalysisService.sharedEntityAnalysis()`

## `setAnalysis`

- Purpose: reusable set algebra over graph neighborhoods
- Inputs: `nodeIds`, `targetTypes`, `operation` (`intersection`, `union`, `difference`), `minSupport`, `limit`, `title`
- Output: ranked evidence items plus induced graph slice
- Backend: `GraphAnalysisService.setAnalysis()`

## `meta-path-analysis`

- Purpose: reusable typed traversal, callable directly with explicit type sequences instead of
  hardcoded retrieval chains
- Inputs: `startId`, `typeSequences`, `limit`
- Output: ranked typed paths
- Backend: `RetrievalOperationsService.traverseTypedPaths()`

## Ranking

- Purpose: normalize overlap-style evidence scoring across shared/set operations
- Backend: `graph-reasoning.utils.ts`
- Calibration:
  - bounded Neo4j sampling showed sparse `rel.score` values and mostly single-source provenance
  - support and graph connectivity therefore dominate rank
  - provenance and edge score are retained as tie-breakers only
- Signals:
  - support count
  - graph connectivity
  - provenance count
  - evidence count
  - relationship confidence
