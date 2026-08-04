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

## Explore -> Answer Network flow (two-phase, `explore-answer-network.service.ts`)

Runs after the Normal-KG chat answer, not part of the graph-agent chat flow above.

```text
POST /graph-agent/explore/prepare-network   (fired automatically once the assistant answer lands,
                                              in the background - see ExploreKGChat.tsx)
  -> extractAnswerPreparation()
       -> runBiomedicalAnswerGeneration()      generateObject, HIGH_REASONING_MODEL, up to 1800 tokens
       -> [only if entity/concept extraction looks too thin] runBiomedicalRecoveryExtraction()
                                                 generateObject, LOW_REASONING_MODEL, sequential retry
  -> prepareCandidateGroups()                  Promise.all over extracted items, 2 parallel
                                                 resolveNodes() calls per item (already parallelized)
  -> Redis: store preparation, TTL 1h

POST /graph-agent/explore/build-network      (fired when the user clicks "Build network")
  -> buildIntentAwareGraph()
       -> expandSubgraph()                     Neo4j, sized for the seed count
       -> ensureAnchorNodesInGraph()
       -> [only if the graph came back too small] expandSubgraph() again at wider limits, sequential
       -> ensureAnchorNodesInGraph() again
  -> Redis: store updated preparation
  -> ConversationGraphStateService get + save   two sequential Redis round-trips
```

- `prepare-network` is fire-and-forget from the chat's perspective (its own loading state, doesn't
  block the chat stream), but it is still a synchronous HTTP request under the hood: the caller
  waits on the HIGH-reasoning `generateObject` call and, on thin extractions, a second sequential
  LOW-reasoning call before the response returns.
- `build-network` is the one the user actively waits on (opens a new tab afterward) - it has no LLM
  call, but the too-small-graph retry doubles the Neo4j round-trip for that request.
