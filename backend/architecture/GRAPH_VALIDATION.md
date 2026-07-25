# Graph Validation

## Removed (Phase 5)

`GraphValidationService` and `ReplanningAgentService` were removed along with the rest of the
deterministic pipeline - see `PLAN.md` Phase 5.

There is no longer a separate validate-then-repair stage. Instead, the tool-calling model sees each
tool's result as it happens (up to 6 tool-call steps) and decides for itself whether to call another
tool - e.g. if `getNeighborhood` comes back empty, the model can call `expandNetwork` or
`resolveEntities` again in its next step, the same way a human would retry with a different
approach. If every tool call returns no evidence, the model is instructed (see
`GRAPH_AGENT_TOOL_CALLING_SYSTEM_PROMPT`) to say so plainly instead of filling the gap with outside
knowledge.

## What this gives up, for now

The old checks (seed retention, requested node-type coverage, connected-node coverage,
unrelated-region dominance) are not re-implemented as an explicit post-hoc check. There is currently
no structural guarantee that the model's final answer only references node IDs that a tool actually
returned this turn - that grounding check was scoped in the tool-calling design but not yet built.
This is a reasonable next increment if grounding drift shows up in practice.
