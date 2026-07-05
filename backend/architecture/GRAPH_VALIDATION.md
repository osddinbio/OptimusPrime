# Graph Validation

## Phase 3

- `GraphValidationService`
  - runs after each retrieval batch
  - validates the returned graph before final answer synthesis

## Current Checks

- seed retention
- requested node-type coverage
- connected-node coverage
- unrelated-region dominance

## Repair Strategy

- failed validation feeds `ReplanningAgentService`
- replanning can:
  - recover missing pathway coverage
  - recover missing drug coverage with DWPC
  - reload a bounded seed neighborhood when original anchors disappear

## Constraint

- validation operates on the returned bounded graph only
- it does not trigger graph-wide scans
