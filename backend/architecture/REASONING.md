# Reasoning

## Removed (Phase 5)

`ReasoningAgentService` (a dedicated final-synthesis stage receiving an evidence bundle, graph
interpretation, graph validation summary, and semantic memory) is gone - see `PLAN.md` Phase 5.

There is no separate reasoning stage anymore. The same `streamText` call that calls tools
(`GraphAgentToolCallingService`) also produces the final answer, in its last step, directly from
the tool results it gathered during the conversation. The rules that used to live in
`GRAPH_AGENT_REASONING_SYSTEM_PROMPT` now live in `GRAPH_AGENT_TOOL_CALLING_SYSTEM_PROMPT`
(`backend/src/llm/system-prompts.ts`).

## Output Rules (still enforced, via the tool-calling system prompt)

- only reference a node ID actually returned by a tool call this turn - never invent, guess, or
  normalize an ID
- if a tool returns no results, say so plainly instead of filling the gap with outside knowledge
- do not invent biomedical facts, entities, mechanisms, or relationships beyond tool results
- keep the answer concise, grounded, and specific to the question

## What this gives up, for now

Graph interpretation labeling (network-type/theme summary heading) and explicit confidence
calibration from evidence coverage are not currently reproduced - `GraphInterpretationService` was
removed with the rest of the pipeline. Revisit if the product still needs a labeled summary heading.
