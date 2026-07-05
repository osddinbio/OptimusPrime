# Memory

## Phase 3

- `ConversationGraphState`
  - now stores semantic memory in addition to node IDs

## Stored Semantic Memory

- current investigation query
- last intent
- active diseases
- active genes
- active proteins
- active drugs
- active pathways
- topical concepts

## Usage

- semantic memory is passed into answer reasoning
- semantic memory is passed into follow-up suggestion generation
- graph-first priority still applies:
  - selected graph
  - visible graph
  - session graph
  - broader OptimusKG retrieval only when needed
