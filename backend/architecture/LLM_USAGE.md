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
