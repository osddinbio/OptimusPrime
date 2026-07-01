# Reasoning

## Phase 3

- `ReasoningAgentService`
  - now receives:
    - evidence bundle
    - graph interpretation
    - graph validation summary
    - conversation semantic memory
  - task:
    - fuse retrieval evidence, graph algorithm outputs, and interpretation
    - explain biology only when supported by graph-grounded evidence
    - calibrate certainty from evidence coverage and validation

## Output Rules

- direct relations are preferred over weak neighborhoods
- graph paths are used when they materially explain the question
- medium or low confidence must be stated explicitly
- unsupported biomedical claims are not allowed
