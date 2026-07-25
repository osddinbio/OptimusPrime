# OptimusKG Planner Upgrade Plan

## Phase 1

- Status: complete
- Scope:
  - planner emits reusable graph reasoning operations for shared-entity analysis, set analysis, and meta-path analysis
  - specialized shared-pathway/shared-gene/shared-disease behavior remains backward compatible as aliases
  - ranking is centralized for overlap-style evidence
  - ranking weights were calibrated from bounded Optimus Neo4j samples rather than guessed
  - tests cover planner routing and reasoning helpers

## New Phase 1 Operations

- `shared-entity-analysis`
  - generic overlap analysis over a target node type
  - planner fills `targetTypes`, `minSupport`, and scope
- `set-intersection`
  - generic set overlap across anchor neighborhoods
- `set-union`
  - generic ranked union across anchor neighborhoods
- `set-difference`
  - generic first-anchor minus remaining-anchor neighborhood difference
- `meta-path-analysis`
  - generic typed traversal using planner-generated type sequences

## Compatibility

- Existing operations such as `find-shared-pathways`, `find-shared-genes`, `find-shared-diseases`, and `traverse-typed-paths` still work.
- Planner now prefers generic operations when the query shape matches them.

## Ranking Calibration Notes

- Sampled Optimus graph observations:
  - node-type skew is large (`Gene`, `Disease`, and `BiologicalProcess` dominate)
  - on bounded seeded edge samples, `rel.score` was usually `0`
  - provenance count was usually `1`
- Result:
  - Phase 1 ranking now prioritizes support count, anchor connectivity, and evidence multiplicity
  - raw edge score and provenance only act as weak tie-breakers

## Next Phase

- Phase 2 adds the dedicated algorithms layer.
- Phase 2 must reuse the audited existing implementations in `ALGORITHM_REUSE_AUDIT.md` instead of introducing fresh versions of Leiden, DWPC, or path finding.
- Phase 2 now routes typed planner operations through `GraphAlgorithmsService` with bounded graph materialization and Redis-cacheable deterministic outputs.

## Phase 3

- Status: in progress
- Completed in this slice:
  - graph validation runs after retrieval batches
  - replanning can react to graph-quality failures, not only low evidence
  - conversation state now stores semantic biomedical memory
  - backend follow-up suggestions can be LLM-generated and grounded in current evidence
  - reasoning now receives graph validation plus semantic memory
- Still intentionally unchanged:
  - no new query-specific retrieval tools
  - no Cypher generation by the LLM
  - Neo4j retrieval and graph algorithms remain deterministic

## Phase 4

- Status: complete
- Motivation: entity resolution ran unconditionally for every query that had extractable
  mentions/concepts, even for graph-wide operations (schema, relationship-type, network-statistics,
  community-detection analyses) that only ever consume the already-selected/visible graph scope and
  never a resolved entity anchor - wasted Neo4j candidate-search calls on every such query.
- Completed in this slice:
  - intent classification now runs before entity extraction (classify() never depended on
    extractedQuery for the actual decision, only for merging constraints/requestedOutputs, so this
    is free ordering slack that lets the classified operation gate what happens next)
  - entity resolution is skipped entirely for `GRAPH_QUERY`-routed queries whose classified
    operation is schema-analysis / graph-relationship-analysis / network-statistics /
    community-detection (`GRAPH_WIDE_OPERATIONS` in graph-agent.service.ts) - these operations only
    ever consumed graphAnalysisScope in retrieval-planning-agent.service.ts, never resolvedEntities
  - mentions without their own type hints from extraction now fall back to the classified intent's
    requestedEntityTypes before resolution, so candidate ranking has a type signal instead of
    matching on text alone (previously computed but unused by resolution)
- Explicitly not done (evaluated and deferred - see below):
  - a full split of `RetrievalPlanningAgentService.plan()` into a pre-resolution "abstract plan"
    (unresolved-mention-based) and a post-resolution "bind" pass was scoped and then dropped:
    `plan()` is 2200+ lines with resolvedEntities-derived facts threaded through nearly every
    operation branch, not just param-filling at the end - rewriting it to work off unresolved
    mentions would be a full redesign of the core retrieval planner with high regression risk
    across dozens of operation types, for benefit already captured more cheaply above
  - `ReplanningAgentService` is untouched - it already hand-builds its own plan steps from
    resolvedEntities/anchors independent of `.plan()`, strictly after the first resolution pass

## Phase 5

- Status: complete
- Motivation: Phase 4's classification-stage tweaks did not fix the underlying class of bug -
  every stage (routing, intent, retrieval-planning) had its own LLM-first call with its own regex/
  enum fallback, and each fallback's vocabulary was independently incomplete. A query could route
  wrong at any stage whenever that stage's LLM call didn't land, and no amount of patching
  individual fallback vocabularies closes that off for good. The fix removes the fallback trees
  instead of extending them, mirroring the simpler Normal-KG pipeline (`backend/src/llm/a.ts`):
  one native tool-calling `streamText` call where the model itself picks which tool to run from
  each tool's description/schema.
- Completed in this slice:
  - added `GraphAgentToolsService` (the tool catalogue, thin wrappers over the same
    `GraphRetrieverService.executePlan` execution path the old pipeline used) and
    `GraphAgentToolCallingService` (the orchestrator) behind a `pipelineMode` flag, validated
    against the previously-failing query
  - once validated, removed `graph-agent.service.ts` (the old orchestrator) and every service that
    existed solely to serve it: `ClarificationAgentService`, `QueryDecompositionAgentService`,
    `IntentAgentService`, `EntityExtractionService`, `EntityResolutionAgentService`,
    `RetrievalPlanningAgentService`, `ReplanningAgentService`, `GraphValidationService`,
    `GraphInterpretationService`, `ReasoningAgentService`, `FollowUpSuggestionService`, plus their
    spec files and the `pipelineMode` flag/branch (the tool-calling path is now the only path)
  - removed the system prompts and two small `graph-agent.utils.ts` helpers
    (`shouldSkipResolutionForGraphWideOperation`, `applyIntentTypeHints`) that only backed the
    removed stages
- Kept unchanged: the tool catalogue's execution targets (`GraphRetrieverService`,
  `GraphAnalysisService`, `RetrievalOperationsService`, `CypherAgentService`,
  `GraphAlgorithmsService`, `GraphMaterializationService`), the Activity Timeline debug-step
  mechanism, and the grounded-entity-ID evidence bundle (`EvidenceAgentService`)
- Explicitly not done this slice (see `GRAPH_VALIDATION.md`, `REASONING.md`, `MEMORY.md`):
  - no post-hoc grounding check that every node ID in the final answer came from a tool call this
    turn (was scoped, not built)
  - no graph-interpretation label (network-type/theme heading) or explicit confidence calibration
  - `ConversationGraphState.memory` (semantic memory) is no longer written to by anything
  - `dwpc-analysis` and the enrichment/drug-discovery/ontology operations are not yet exposed as
    tools, though `GraphRetrieverService` can still execute them
