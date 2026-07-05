# Graph-Agent Boundaries

- `RetrievalPlanningAgentService`
  - selects `community-analysis`, `dwpc-analysis`, or `path-analysis`
- `GraphRetrieverService`
  - dispatches typed algorithm operations
- `GraphMaterializationService`
  - builds bounded graphology-ready graph slices
- `GraphAlgorithmsService`
  - runs reusable algorithms only
  - no LLM calls
  - no text generation
- `GraphValidationService`
  - validates bounded graph quality after retrieval
  - can trigger deterministic replanning
- `FollowUpSuggestionService`
  - generates grounded follow-up questions from evidence and semantic memory
