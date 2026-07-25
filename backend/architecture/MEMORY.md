# Memory

## Current state (Phase 5)

- `ConversationGraphState` (Redis-backed, `ConversationGraphStateService`) still stores both node
  IDs and a `memory` block (current investigation, last intent, active diseases/genes/proteins/
  drugs/pathways, topical concepts) - the type and storage were not removed.
- `GraphAgentToolCallingService` reads `previousState` for `selectedNodeIds`/`visibleNodeIds` only
  (used by `EvidenceAgentService.buildBundle`). It does not read or write the `memory` block.

## Gap left by Phase 5

The semantic `memory` block was previously populated and consumed by `ReasoningAgentService` and
`FollowUpSuggestionService`, both removed. Nothing currently writes to it, so it stays empty for the
tool-calling pipeline - dead weight in the state shape rather than a wired feature. Wiring it back
in (e.g. having the tool-calling orchestrator update it in `onFinish` from the accumulated evidence)
is a reasonable next increment if multi-turn topical continuity becomes a problem; not done in this
pass to keep the diff focused on removing the old pipeline.

## Still applies

- graph-first priority:
  - selected graph
  - visible graph
  - session graph
  - broader OptimusKG retrieval only when needed
