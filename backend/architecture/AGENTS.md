# Graph-Agent Boundaries

- `GraphAgentToolCallingService`
  - the whole chat pipeline: one native tool-calling `streamText` call
  - the model chooses which tool to call and when to stop (no separate planner/classifier)
- `GraphAgentToolsService`
  - builds the tool catalogue (`resolveEntities`, `computeNetworkStatistics`, `getNeighborhood`,
    `expandNetwork`, `findPath`, `findSharedEntities`, `detectCommunities`, conditionally
    `runGuardedCypher`)
  - each tool is a thin wrapper that builds one `RetrievalPlanStep` and runs it through
    `GraphRetrieverService.executePlan`
- `GraphRetrieverService`
  - dispatches typed algorithm operations to the executors below
- `GraphMaterializationService`
  - builds bounded graphology-ready graph slices
- `GraphAlgorithmsService`
  - runs reusable algorithms only
  - no LLM calls
  - no text generation
- `QueryRouterService`
  - the one remaining coarse gate: decides whether `runGuardedCypher` is offered to the model
- `EvidenceAgentService`
  - packages accumulated tool results into the evidence bundle sent to the frontend
  - no LLM calls

## Removed

Deterministic classification/validation stages (`ClarificationAgentService`,
`QueryDecompositionAgentService`, `IntentAgentService`, `EntityExtractionService`,
`EntityResolutionAgentService`, `RetrievalPlanningAgentService`, `ReplanningAgentService`,
`GraphValidationService`, `GraphInterpretationService`, `ReasoningAgentService`,
`FollowUpSuggestionService`) were removed - see `PLAN.md` Phase 5. The model's own tool-calling loop
now covers what those stages used to do by classifying text.
