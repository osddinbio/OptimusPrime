# Product foundation for the restructure

Status: initial proposal for discussion. These are inferred product needs, not approved scope or an architecture decision.

The [current-system guide](../architecture/README.md) records the existing implementation. This document starts a separate specification for a greenfield redesign. Existing services, endpoints, databases, and chat modes are evidence of capabilities, not constraints on the new design.

## Product purpose

Help a researcher turn a biomedical question into an evidence-supported investigation of entities and their relationships, so they can identify candidates for further research.

“Candidate” means something worth investigating; the system's graph and analysis results do not by themselves validate a therapeutic target or biomarker.

## Basic researcher workflow

**Start with a question or data → establish an investigation → explore connections → evaluate candidates → retain the findings.**

| Step | Basic need | Successful outcome |
| --- | --- | --- |
| 1. Start | Supply a disease, genes/entities, a question, or personal graph data. | The intended subject and usable inputs are clear; unresolved inputs are visible. |
| 2. Establish | Obtain a relevant network from available data. | A working set of entities and relationships is available, with its source and scope identifiable. |
| 3. Explore | Search, inspect, expand, connect, and narrow the working network. | The researcher can follow relationships relevant to the investigation. |
| 4. Evaluate | Compare biological evidence and run relevant analyses. | Candidate entities or groups can be assessed using annotations, associations, network patterns, and applicable pathway enrichment. |
| 5. Retain | Export findings and enough context to interpret them. | Results can be used outside the immediate workspace. Saved/resumable projects require a separate scope decision. |

These are successive activities in one investigation. They do not imply five applications, five servers, or separate workspaces for every input type.

## Three entry scenarios

| Scenario | Trigger | Main path | Outcome |
| --- | --- | --- | --- |
| Known subject | “I have these genes, this disease, or this entity.” | Resolve inputs → retrieve relevant connections → inspect and analyze. | A focused investigation using curated data. |
| Personal data | “I want to investigate my own network.” | Validate/import → establish the working graph → inspect and analyze supported content. | An investigation whose personal-data origin remains clear. |
| Open question | “What entities or relationships should I investigate?” | Interpret question → identify resolvable entities → retrieve evidence → establish or refine a network. | An explained starting point that can be examined in the workspace. |

The input sources can share investigation concepts without pretending they all have the same annotations or evidence available.

## Assistance within the workflow

AI can help interpret the starting question, suggest relevant entities, retrieve information, invoke supported analyses, and explain results. It is a proposed interaction method spanning the workflow, rather than a requirement to preserve today's general/planned/fast/graph-agent modes as separate products.

The researcher needs to distinguish what comes from a dataset, a computed analysis, external reference material, and model-generated interpretation. Missing evidence and unresolved entities must remain visible. Which assistant capabilities belong in the first release is still open.

## Basic data-operator workflow

**Acquire data → normalize identities and relationships → validate → make a coherent dataset available → refresh or retire it.**

The researcher depends on usable, discoverable data. Dataset preparation is a separate actor workflow; its publication/refresh guarantees need specification. The existing repository supports parts of this workflow, but does not establish a complete versioned publication process for every dataset.

## Essential concepts to define next

| Concept | Working definition |
| --- | --- |
| Entity | A biological item with an identity, type, and descriptive attributes. A gene is one entity type. |
| Relationship | A connection between entities, with its meaning and available supporting information. |
| Dataset | A source collection of entities, relationships, or annotations. |
| Investigation | The research question/context together with the current working graph, selections, and results. This does not yet imply durable storage. |
| Analysis result | A computation over an identified input set and scope, with the settings needed to interpret it. |
| Evidence | Source information or analysis output supporting a finding, with its origin distinguishable from interpretation. |

## Scope decisions still open

1. Primary product: gene target/biomarker discovery, broader biomedical graph investigation, or both?
2. Initial entry scenarios: curated data, personal uploads, natural-language questions—which are required at launch?
3. Initial evaluation tools: which annotations and analyses are essential to a useful first release?
4. Continuity: export only, saved investigations, cross-device access, or collaboration?
5. Data ownership: what curated datasets must be supplied, and who maintains them?

## Specification sequence

1. Agree on purpose, primary researcher, and initial entry scenarios.
2. Specify one complete investigation journey, including empty/error outcomes and acceptance criteria.
3. Define the data/evidence contracts and required analyses for that journey.
4. Decide persistence, access, scale, and operational requirements.
5. Choose application/service boundaries and repository structure from those requirements.
6. Plan migration from the current system after the new specification is coherent.

Only this initial foundation has been proposed. No service split, database replacement, framework choice, or repository migration has been approved.
