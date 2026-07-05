# Graph Algorithms

## Phase 2

- `GraphAlgorithmsService`
  - backend execution layer for reusable graph algorithms
  - delegates graph slicing to `GraphMaterializationService`
  - delegates projected Leiden to existing `AlgorithmService`
  - runs bounded Louvain, DWPC, and path finding on materialized graph slices

## Shared Algorithm Sources

- `shared/graph-algorithms/leiden/index.mjs`
  - deterministic Louvain community mapping logic
- `shared/graph-algorithms/dwpc/index.mjs`
  - deterministic DWPC scoring logic
- `shared/graph-algorithms/path-finding/index.mjs`
  - deterministic path enumeration and metapath traversal logic

## Selection Strategy

- projected graph name present
  - use Neo4j GDS Leiden
- bounded serialized subgraph present
  - materialize into graphology and run Louvain / DWPC / path-finding
- no graph present
  - build a bounded graph slice first; never materialize full OptimusKG
