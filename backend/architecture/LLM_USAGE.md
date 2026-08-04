# LLM Usage

## Phase 5 (current)

- `ModelProviderService`
  - centralized model selection and provider registry
  - reads `LOW_REASONING_MODEL` and `HIGH_REASONING_MODEL` from `.env`
  - keeps low/high model policy out of individual services
- `QueryRouterService`
  - low LLM usage
  - deterministic-first routing remains intact
  - lightweight semantic refinement only for ambiguous graph-vs-entity queries
  - only decides `allowCypher` for the tool-calling model, nothing else
- `GraphAgentLlmService.streamWithTools`
  - the one substantial LLM call in the pipeline
  - native tool-calling `streamText`: the model reads the query, the graph context, and each
    tool's description/schema, then decides which tools to call, with what arguments, in what
    order, and when it has enough evidence to answer - all in one call, up to 6 steps
  - this single call now covers what used to be four separate classification/reasoning stages
    (intent classification, entity extraction, retrieval planning, final reasoning)
- `GraphContextAgentService` / `EvidenceAgentService`
  - no LLM usage
  - context assembly and evidence-bundle packaging only

## Removed (Phase 5)

`QueryDecompositionAgentService`, `EntityExtractionService`, `IntentAgentService`,
`EntityResolutionAgentService`, `GraphValidationService`, `ReplanningAgentService`,
`ReasoningAgentService`, `FollowUpSuggestionService` are gone - see `PLAN.md` Phase 5. Their
per-stage LLM calls (each with its own fallback regex/enum path) are replaced by the single
tool-calling call above.

## Boundaries

- LLMs do not generate Cypher (`runGuardedCypher` still goes through `CypherAgentService`'s
  read-only guardrails).
- LLMs do not resolve entities directly - `resolveEntities` is a tool that calls into
  `RetrievalOperationsService.findCandidateEntities` against OptimusKG, same as before.
- LLMs do not replace Neo4j retrieval or graph algorithms.
- Neo4j, retrieval services, and graph algorithms remain deterministic sources of truth; the model
  only decides which of them to call.

## Model Policy

- `LOW_REASONING_MODEL`
  - router refinement
  - graph-agent tool-calling + final answer synthesis (`reasoningLevel: 'low'` in
    `graph-agent-tool-calling.service.ts` - revisit if answer quality needs the high-reasoning model)
- `HIGH_REASONING_MODEL`
  - explore-answer-network biomedical answer generation

## Latency: where the sequential NVIDIA round-trips are

NVIDIA-hosted inference is the slow part of every request here (multi-second per call, sometimes
worse under load) - most of it wall-clock time the user is looking at a spinner. All are calls
through `ModelProviderService` in `model-provider.service.ts`.

- **Graph-agent chat is two calls end-to-end, not one, before the user sees any answer text.**
  `QueryRouterService.route()` (`generateObject`, low-reasoning) runs to completion *before*
  `GraphAgentLlmService.streamWithTools()` even starts (`graph-agent-tool-calling.service.ts`),
  because the router's `allowCypher` decision gates which tools the model is offered. These cannot
  run in parallel - the router's output shapes the second call's tool list - but the router call
  itself is cheap (250 output tokens) and is the one already worth shrinking further if it shows up
  in traces, since it fully blocks the expensive call behind it.
- **The tool-calling call is up to 6 sequential model round-trips, not one.** Each `stopWhen` step
  is: model decides on a tool -> tool runs (Neo4j/retrieval, no LLM) -> result goes back to the
  model -> next step. Nothing textual streams to the user until the model stops calling tools, so a
  query that takes the full 6 steps means 6 sequential NVIDIA round-trips before the first token of
  the answer appears, not one.
- **`streamWithTools` has no timeout at all** (`graph-agent-llm.service.ts`), unlike
  `generateStructuredObject`'s explicit `LLM_CALL_TIMEOUT_MS` (10s) + circuit breaker. A slow or
  hanging NVIDIA response on this path - the most expensive call in the pipeline - has nothing
  bounding it, and a failure here never opens the circuit breaker either, so a subsequent request's
  `route()` call still pays for a full LLM attempt instead of failing fast.
- **`explore-answer-network.prepare()` can be two sequential LLM calls**, both blocking the same
  HTTP response: the HIGH-reasoning biomedical-answer extraction, then - only when the extraction
  looks too thin (`extractionPassed` false) - a second LOW-reasoning recovery extraction. The
  recovery path exists specifically because the first call is asked to do two jobs at once
  (structure the answer *and* pull out every entity); it cannot be skipped without weakening
  extraction quality, but it is on the critical path for however many answers trip the thinness
  check.
- **Some tool-calling steps hide a second, nested LLM call.** `GraphAnalysisService.inferBiologicalInterpretation()`
  (`graph-analysis.service.ts:1700`) is itself LLM-first (falls back to a heuristic only if the
  model is unavailable/fails) and runs inside community-analysis, path-analysis, and network-summary
  computations - i.e. inside `detectCommunities`/`findPath`/`computeNetworkStatistics` tool
  execution in `graph-agent-tools.service.ts`. From the tool-calling loop's perspective this looks
  like one deterministic tool step, but it can actually be **two sequential NVIDIA calls**: the
  tool-calling model deciding to call the tool, then the tool itself blocking on a second
  `generateObject` call before returning. This is invisible in the "6 steps = 6 round-trips" mental
  model above and is the one most likely to surprise someone profiling this pipeline.
- **Candidate resolution and Neo4j reads are not the bottleneck** - `prepareCandidateGroups()`
  already parallelizes its `resolveNodes()` calls per item with `Promise.all`, and
  `build-network`'s `expandSubgraph` retry (when the first pass returns too few nodes) is a Neo4j
  round-trip, not an LLM one.

### If NVIDIA latency needs to come down further
- Router call: consider merging into the tool-calling call's system prompt (an `allowCypher`-style
  decision the model itself makes on step 1) instead of a dedicated upstream call, if trace data
  shows it adds meaningfully to time-to-first-token.
- Tool-calling steps: `MAX_TOOL_CALL_STEPS = 6` is already the tightest bound that still lets the
  model chain `resolveEntities -> getNodeDetails -> ...`; lowering it trades latency for answer
  completeness on multi-hop questions.
- `streamWithTools`: add an `abortSignal: AbortSignal.timeout(...)` the same way
  `generateStructuredObject` already does, so a hang degrades to the "NVIDIA Servers are Busy"
  message instead of the request hanging open indefinitely.
