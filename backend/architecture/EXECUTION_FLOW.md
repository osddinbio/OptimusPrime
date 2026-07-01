# Execution Flow

```text
Planner
  -> typed retrieval operation
  -> GraphRetrieverService
  -> GraphMaterializationService
  -> GraphAlgorithmsService
  -> Evidence items + graph actions
  -> GraphValidationService
  -> optional replanning
  -> Reasoning
```

## Notes

- planners emit operations, not implementation details
- graph materialization is bounded and parameterized
- deterministic algorithm results are Redis-cacheable
- reasoning now receives semantic memory plus graph validation
