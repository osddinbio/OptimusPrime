# Execution Flow

```text
User query
  -> QueryRouterService.route()            (CYPHER_QUERY / GRAPH_QUERY / MIXED_QUERY / ENTITY_QUERY gate)
  -> GraphContextAgentService.build()      (assembles selected/visible graph scope, no LLM)
  -> GraphAgentToolCallingService          (one streamText call, tools attached)
       repeat up to 6 steps:
         model decides whether to call a tool, and which one
         -> GraphAgentToolsService tool execute()
         -> GraphRetrieverService.executePlan([step])
         -> GraphMaterializationService / GraphAlgorithmsService / RetrievalOperationsService / CypherAgentService
         -> evidence items + graph actions returned to the model
  -> model synthesizes the final answer from whatever tool results it gathered
  -> EvidenceAgentService.buildBundle()    (packages accumulated evidence for the frontend)
```

## Notes

- There is no separate planning/classification/validation/replanning stage. The model itself
  decides which tool to call, with what arguments, and how many rounds (bounded by
  `stopWhen: steps.length >= 6`), purely from each tool's description and zod schema - see
  `graph-agent-tools.service.ts`.
- `QueryRouterService` is the one remaining coarse gate: it only decides whether `runGuardedCypher`
  is offered to the model as a tool (`allowCypher`), not which analysis to run.
- Deterministic algorithm results are still Redis-cacheable through the unchanged
  `GraphAlgorithmsService` / `GraphMaterializationService` layer.
- The Activity Timeline reports one debug step per tool call (`stage: 'tool-call'`) instead of one
  step per pipeline stage.
