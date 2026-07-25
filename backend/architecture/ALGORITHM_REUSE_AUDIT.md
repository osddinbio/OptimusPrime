# Existing Algorithm Reuse Audit

This document records the existing implementations of Leiden, DWPC, and Path Finding so future graph-agent work reuses them instead of silently reimplementing them.

## Summary

- `Leiden`
  - Exists in two places.
  - Backend: real Neo4j GDS entry point for uploaded gene-network graphs.
  - Frontend: local graphology community detection labeled as Leiden, but implemented with Louvain.
- `DWPC`
  - Exists as a pure frontend graphology algorithm plus UI/tool wrappers.
- `Path Finding`
  - Exists as pure frontend graphology utilities plus UI/tool wrappers.
  - Backend already has `shortestPath` and typed traversal helpers, but those are not the same implementation and should not be treated as reuse of the existing path-finding algorithm.

## Leiden

### Backend implementation

- Location:
  - [algorithm.service.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\backend\src\algorithm\algorithm.service.ts)
  - [neo4j.constants.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\backend\src\neo4j\neo4j.constants.ts)
- Execution:
  - server-side
  - runs `CALL gds.leiden.stream(...)` against a pre-projected GDS graph
- Inputs:
  - `graphName`
  - `resolution`
  - `weighted`
  - `minCommunitySize`
- Outputs:
  - `modularity`
  - `communities` keyed by `communityId`, each with color and member gene IDs
- Performance characteristics:
  - optimized for projected gene-network graphs
  - avoids client-side path explosion
  - depends on the graph already being projected into GDS via `renewSession`
- Reuse status:
  - directly reusable for the existing uploaded-graph workflow
  - not directly reusable for OptimusKG graph-agent queries today because the graph-agent does not currently prepare an Optimus-scoped GDS projection

### Frontend implementation

- Location:
  - [kg-leiden.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\graph\kg-leiden.ts)
  - [KGGraphAnalysis.tsx](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\components\knowledge-graph-optimus\KGGraphAnalysis.tsx)
  - [kg-tools.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\kg-tools.ts)
- Execution:
  - client-side
  - runs `graphology-communities-louvain`
- Inputs:
  - graphology graph
  - `resolution`
  - `weighted`
  - `minCommunitySize`
- Outputs:
  - modularity
  - per-community node sets
  - UI side effects: node colors, community labels, toasts, event emissions
- Performance characteristics:
  - fast for visible client graph sizes
  - bounded by visible graph only
  - not suitable as-is for backend graph-agent execution
- Important note:
  - this is labeled Leiden in the UI, but the algorithm is Louvain, not Neo4j GDS Leiden

## DWPC

### Core implementation

- Location:
  - [dwpc.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\graph\algorithms\dwpc.ts)
- Execution:
  - client-side
  - pure graphology algorithm
- Inputs:
  - graphology graph
  - `source`
  - `target`
  - `maxHops`
  - `damping`
  - `maxPaths`
  - `timeout`
- Outputs:
  - `dwpcScore`
  - `pathCount`
  - weighted `paths`
  - `allMetapaths`
  - `timedOut`
  - optional `minHopsNeeded`
- Performance characteristics:
  - uses `graphology-simple-path`
  - path enumeration is expensive and controlled by `maxPaths` and `timeout`
  - precomputes metapath-specific degrees
  - works well on already-materialized visible graphs
- Reuse status:
  - algorithm itself is reusable
  - wrapper code is UI-specific and should not be copied into the backend

### Wrappers

- UI/tool wrapper locations:
  - [kg-tools.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\kg-tools.ts)
  - [use-graph-analysis.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\hooks\use-graph-analysis.ts)
  - [KGGraphAnalysis.tsx](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\components\knowledge-graph-optimus\KGGraphAnalysis.tsx)
- Wrapper behavior:
  - resolves labels to IDs
  - emits algorithm events
  - highlights graph results
  - shows toasts
- Reuse status:
  - not reusable by the backend graph-agent
  - only the pure algorithm file should be extracted

## Path Finding

### Core implementation

- Location:
  - [path-finding.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\graph\algorithms\path-finding.ts)
- Execution:
  - client-side
  - pure graphology utility
- Inputs:
  - graphology graph
  - `source`
  - `target`
  - `maxDepth`
  - `maxPaths`
  - optional `metapath`
- Outputs:
  - sorted `PathResult[]`
  - each result includes node IDs, labels, node types, and path length
- Performance characteristics:
  - `findAllPaths` uses `graphology-simple-path`
  - bounded by `maxDepth` and `maxPaths`
  - metapath mode uses explicit DFS and `maxPaths`
- Reuse status:
  - algorithm itself is reusable
  - wrappers are UI-specific

### Wrappers

- UI/tool wrapper locations:
  - [kg-tools.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\kg-tools.ts)
  - [use-graph-analysis.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\lib\hooks\use-graph-analysis.ts)
  - [KGGraphAnalysis.tsx](C:\Users\Azeem\Desktop\PROJECT\tbepV2\frontend\components\knowledge-graph-optimus\KGGraphAnalysis.tsx)
- Wrapper behavior:
  - resolves labels to IDs
  - emits algorithm result events
  - highlights returned paths
  - fits viewport
- Reuse status:
  - not reusable by the backend graph-agent as-is

## Current Backend Equivalents That Are Not Reuse

- [optimuskg.service.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\backend\src\optimuskg\optimuskg.service.ts)
  - `shortestPath()`
- [retrieval-operations.service.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\backend\src\graph-agent\retrieval-operations.service.ts)
  - `traverseTypedPaths()`
- [graph-analysis.service.ts](C:\Users\Azeem\Desktop\PROJECT\tbepV2\backend\src\graph-agent\graph-analysis.service.ts)
  - `detectCommunities()`

These are useful backend graph operations, but they are not reuse of the existing optimized Leiden / DWPC / Path Finding implementations. `detectCommunities()` is currently a connected-components heuristic, not Leiden.

## What Can Be Reused Safely Today

- Safe now:
  - backend GDS Leiden for uploaded-graph workflows
  - frontend pure DWPC implementation
  - frontend pure path-finding implementation
- Not safe to copy directly:
  - event-emitter wrappers
  - toast/highlighting logic
  - React hooks
  - component-level orchestration

## Refactor Requirement Before Backend Graph-Agent Reuse

To make DWPC and Path Finding callable by the backend graph-agent without duplicating algorithm logic, the clean refactor is:

1. Extract the pure algorithm files into a shared module used by both frontend and backend.
2. Make backend package dependencies explicit for `graphology` and `graphology-simple-path`.
3. Add a backend graph materialization layer that reconstructs a bounded in-memory graph from:
   - visible graph context, or
   - OptimusKG node/edge slices fetched from Neo4j.
4. Wrap those shared algorithms in `GraphAlgorithmsService`.
5. Keep UI highlighting and result rendering outside the algorithm layer.

## Recommendation For Graph-Agent Integration

- `Leiden`
  - retrieval operation: `community-analysis`, exposed to the model as the `detectCommunities` tool
    (see `TOOLS.md`)
  - backend tool target: `GraphAlgorithmsService.runLeiden(...)`
  - only use once the active graph can be projected or materialized appropriately
- `DWPC`
  - retrieval operation: `dwpc-analysis` - dispatched by `GraphRetrieverService` but not yet
    exposed as its own model-facing tool (see `TOOLS.md`)
  - backend tool target: `GraphAlgorithmsService.runDwpc(...)`
  - requires shared pure module extraction and bounded graph materialization
- `Path Finding`
  - retrieval operation: `path-analysis`, exposed to the model as the `findPath` tool
    (see `TOOLS.md`)
  - backend tool target: `GraphAlgorithmsService.findPaths(...)`
  - requires shared pure module extraction and bounded graph materialization

## Immediate Constraint

The backend package does not currently have graphology dependencies available, and the graph-agent request payload does not currently send a materialized visible graph snapshot. Because of that, DWPC and the existing path-finding algorithm cannot be exposed as true backend graph-agent tools yet without a refactor.
