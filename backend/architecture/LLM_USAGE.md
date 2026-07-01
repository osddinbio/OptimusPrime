# LLM Usage

## Phase 3

- `ModelProviderService`
  - centralized model selection and provider registry
  - reads `LOW_REASONING_MODEL` and `HIGH_REASONING_MODEL` from `.env`
  - keeps low/high model policy out of individual services

- `QueryRouterService`
  - low LLM usage
  - deterministic-first routing remains intact
  - lightweight semantic refinement only for ambiguous graph-vs-entity queries
- `QueryDecompositionAgentService`
  - medium LLM usage
  - only for complex biomedical multi-step questions
  - emits workflow structure, never Cypher
- `EntityExtractionService`
  - medium LLM usage
  - refines explicit spans, constraints, requested outputs, and semantic operations
- `IntentAgentService`
  - medium LLM usage
  - classifies only into typed planner operations
- `EntityResolutionAgentService`
  - no LLM usage
  - OptimusKG metadata remains the source of truth
- `GraphValidationService`
  - no LLM usage
  - deterministic graph quality checks only
- `ReplanningAgentService`
  - no direct LLM usage
  - reacts to evidence gaps and graph validation failures
- `ReasoningAgentService`
  - high LLM usage
  - synthesizes graph-grounded evidence into biomedical explanations
- `FollowUpSuggestionService`
  - low LLM usage
  - generates grounded follow-up questions from evidence and semantic memory

## Boundaries

- LLMs do not generate Cypher.
- LLMs do not resolve entities.
- LLMs do not replace Neo4j retrieval or graph algorithms.
- Neo4j, retrieval services, and graph algorithms remain deterministic sources of truth.

## Model Policy

- `LOW_REASONING_MODEL`
  - router refinement
  - query decomposition
  - entity extraction
  - intent refinement
  - clarification selection
  - follow-up generation
- `HIGH_REASONING_MODEL`
  - graph-agent final reasoning
  - explore-answer-network biomedical answer generation
