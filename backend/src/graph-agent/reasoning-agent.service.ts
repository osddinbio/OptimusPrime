import { Injectable, Logger } from '@nestjs/common';
import { streamText } from 'ai';
import type { ModelId } from '@/llm/model.constants';
import { ModelProviderService } from '@/llm/model-provider.service';
import { GRAPH_AGENT_REASONING_SYSTEM_PROMPT } from '@/llm/system-prompts';
import type {
  ConversationSemanticMemory,
  GraphAction,
  GraphContextResult,
  GraphEvidenceBundle,
  GraphInterpretation,
  GraphValidationSummary,
  ResolvedEntity,
} from './graph-agent.types';

@Injectable()
export class ReasoningAgentService {
  private readonly logger = new Logger(ReasoningAgentService.name);

  constructor(private readonly modelProviderService: ModelProviderService) {}

  streamAnswer(params: {
    model?: ModelId;
    query: string;
    evidence: GraphEvidenceBundle;
    resolvedEntities: ResolvedEntity[];
    graphContext: GraphContextResult;
    graphActions: GraphAction[];
    graphInterpretation?: GraphInterpretation;
    graphValidation?: GraphValidationSummary;
    memory?: ConversationSemanticMemory;
  }) {
    const modelRegistry = this.modelProviderService.getRegistry();
    if (!modelRegistry) {
      return null;
    }

    const resolvedModel = this.modelProviderService.resolveModel(params.model, 'high');
    this.logger.log(
      `[OptimusKGAgent] llm.stream ${JSON.stringify({
        functionId: 'graph-agent-reasoning-agent',
        requestedModel: params.model ?? null,
        resolvedModel,
        reasoningLevel: 'high',
        evidenceCount: params.evidence.items.length,
      })}`,
    );

    return streamText({
      model: (modelRegistry as any).languageModel(resolvedModel),
      system: GRAPH_AGENT_REASONING_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            `User question: ${params.query}`,
            `Resolved entities: ${this.serializeResolvedEntities(params.resolvedEntities)}`,
            `Graph context: ${this.serializeGraphContext(params.graphContext)}`,
            `Graph interpretation: ${this.serializeGraphInterpretation(params.graphInterpretation)}`,
            `Graph validation: ${this.serializeGraphValidation(params.graphValidation)}`,
            `Conversation memory: ${this.serializeConversationMemory(params.memory)}`,
            `Plan: ${params.evidence.plan.map((step) => `${step.operation}: ${step.description}`).join(' | ') || 'none'}`,
            `Evidence assessment: ${params.evidence.assessment.rationale}`,
            `Provenance highlights: ${params.evidence.provenanceHighlights.join(' | ') || 'none'}`,
            `Graph actions: ${params.graphActions.map((action) => action.type).join(' | ') || 'none'}`,
            `Evidence summary:\n${this.serializeEvidence(params.evidence)}`,
            `Warnings: ${params.evidence.warnings.join(' | ') || 'none'}`,
          ].join('\n\n'),
        },
      ],
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 1200,
      // Generous bound (this streams the final answer, unlike the quick structured-object calls
      // elsewhere) but still bounded - a degraded provider hanging here used to mean minutes of
      // silence before the existing onError fallback (createFallbackAnswer) ever kicked in.
      abortSignal: AbortSignal.timeout(45_000),
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'graph-agent-reasoning-agent',
      },
    });
  }

  createFallbackAnswer(query: string, evidence: GraphEvidenceBundle) {
    const confidenceFrame = `${evidence.confidenceLabel.toUpperCase()} confidence (${(evidence.confidence * 100).toFixed(0)}%).`;

    if (evidence.items.length === 0) {
      return `${confidenceFrame} I could not find enough graph-grounded evidence in OptimusKG to answer "${query}" confidently. ${evidence.warnings.join(' ')}`.trim();
    }

    const isGraphSummary = evidence.plan.some((step) =>
      ['summarize-selected-nodes', 'summarize-visible-subgraph'].includes(step.operation),
    );
    const graphSummaryItem = evidence.items.find(
      (item) =>
        item.kind === 'query' &&
        typeof item.metadata?.graphShape === 'string' &&
        typeof item.summary === 'string' &&
        item.summary.includes('Graph Overview:'),
    );
    if (isGraphSummary && graphSummaryItem) {
      const warningText = evidence.warnings.length > 0 ? `\n\nWarnings: ${evidence.warnings.join(' ')}` : '';
      const provenanceText =
        evidence.provenanceHighlights.length > 0
          ? `\n\nProvenance: ${evidence.provenanceHighlights.slice(0, 4).join(', ')}.`
          : '';
      return `${graphSummaryItem.summary}\n\nConfidence: ${confidenceFrame}.${provenanceText}${warningText}`.trim();
    }

    const relations = evidence.items.filter((item) => item.kind === 'relation').slice(0, 2);
    const paths = evidence.items.filter((item) => item.kind === 'path').slice(0, 1);
    const entities = evidence.items.filter((item) => item.kind === 'entity').slice(0, 2);
    const detail = [...relations, ...paths, ...entities]
      .slice(0, 4)
      .map((item) => item.summary)
      .join(' ');
    const lead =
      relations.length > 0
        ? relations.map((item) => item.title).join('; ')
        : paths.length > 0
          ? paths.map((item) => item.title).join('; ')
          : evidence.items
              .slice(0, 3)
              .map((item) => item.title)
              .join(', ');
    const provenanceText =
      evidence.provenanceHighlights.length > 0
        ? ` Provenance: ${evidence.provenanceHighlights.slice(0, 4).join(', ')}.`
        : '';
    const warningText = evidence.warnings.length > 0 ? ` Warnings: ${evidence.warnings.join(' ')}` : '';
    return `${confidenceFrame} Graph-grounded summary for "${query}": ${lead}. ${detail}${provenanceText}${warningText}`.trim();
  }

  private serializeResolvedEntities(resolvedEntities: ResolvedEntity[]) {
    if (resolvedEntities.length === 0) {
      return 'none';
    }

    return resolvedEntities
      .map((entity) => {
        const matchSummary = entity.matchedOn.slice(0, 3).join(', ');
        const stage = entity.resolutionStage ?? 'unknown';
        return `${entity.displayName} [${entity.typeName}] confidence=${entity.confidence.toFixed(2)} stage=${stage} matchedOn=${matchSummary || 'n/a'}`;
      })
      .join(' | ');
  }

  private serializeGraphContext(graphContext: GraphContextResult) {
    return [
      `scope=${graphContext.graphScope.mode}`,
      `selectedNodes=${graphContext.graphScope.selectedNodeCount}`,
      `selectedEdges=${graphContext.graphScope.selectedEdgeCount}`,
      `selectedNodeTypes=${graphContext.selectedNodeTypes.join(', ') || 'none'}`,
      `selectedEdgeTypes=${graphContext.selectedEdgeTypes.join(', ') || 'none'}`,
    ].join(' | ');
  }

  private serializeEvidence(evidence: GraphEvidenceBundle) {
    if (evidence.items.length === 0) {
      return 'No evidence items were retrieved.';
    }

    return evidence.items
      .slice(0, 8)
      .map((item, index) => {
        const metadata = this.serializeMetadata(item.metadata);
        return [
          `${index + 1}. [${item.kind}] ${item.title}`,
          `Summary: ${item.summary}`,
          metadata ? `Metadata: ${metadata}` : '',
        ]
          .filter((line) => line.length > 0)
          .join('\n');
      })
      .join('\n\n');
  }

  private serializeGraphInterpretation(graphInterpretation: GraphInterpretation | undefined) {
    if (!graphInterpretation) {
      return 'none';
    }

    return [
      `theme=${graphInterpretation.theme}`,
      `networkType=${graphInterpretation.networkType}`,
      `dominantConcepts=${graphInterpretation.dominantConcepts.join(', ') || 'none'}`,
      `dominantRelationships=${graphInterpretation.dominantRelationships.join(', ') || 'none'}`,
      `summary=${graphInterpretation.summary}`,
    ].join(' | ');
  }

  /** string/number/boolean, or an array of them joined - the two shapes worth putting in a prompt line. */
  private flattenMetadataValue(value: unknown): string | undefined {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (Array.isArray(value)) {
      const primitives = value.filter(
        (entry): entry is string | number | boolean =>
          typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean',
      );
      return primitives.length > 0 ? primitives.slice(0, 5).map(String).join(', ') : undefined;
    }
    return undefined;
  }

  private serializeMetadata(metadata: Record<string, unknown> | undefined) {
    if (!metadata) {
      return '';
    }

    const entries: string[] = [];
    for (const [key, value] of Object.entries(metadata)) {
      const flat = this.flattenMetadataValue(value);
      if (flat !== undefined) {
        entries.push(`${key}=${flat}`);
        continue;
      }
      // One level of flattening for nested blobs (e.g. edge `details.evidence_score`,
      // node `extra.function_descriptions`) - otherwise this data is silently dropped
      // right before the LLM prompt even though every upstream step already carries it.
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
          const nestedFlat = this.flattenMetadataValue(nestedValue);
          if (nestedFlat !== undefined) {
            entries.push(`${key}.${nestedKey}=${nestedFlat}`);
          }
        }
      }
    }

    return entries.slice(0, 10).join('; ');
  }

  private serializeGraphValidation(graphValidation: GraphValidationSummary | undefined) {
    if (!graphValidation) {
      return 'none';
    }

    return [
      `passed=${graphValidation.passed}`,
      `seedRetention=${graphValidation.seedRetention}`,
      `requestedTypeCoverage=${graphValidation.requestedTypeCoverage.toFixed(2)}`,
      `connectedNodeCoverage=${graphValidation.connectedNodeCoverage.toFixed(2)}`,
      `unrelatedNodeRatio=${graphValidation.unrelatedNodeRatio.toFixed(2)}`,
      `reasons=${graphValidation.reasons.join(', ') || 'none'}`,
    ].join(' | ');
  }

  private serializeConversationMemory(memory: ConversationSemanticMemory | undefined) {
    if (!memory) {
      return 'none';
    }

    return [
      `investigation=${memory.currentInvestigation ?? 'none'}`,
      `lastIntent=${memory.lastIntent ?? 'none'}`,
      `diseases=${memory.activeDiseases.join(', ') || 'none'}`,
      `genes=${memory.activeGenes.join(', ') || 'none'}`,
      `proteins=${memory.activeProteins.join(', ') || 'none'}`,
      `drugs=${memory.activeDrugs.join(', ') || 'none'}`,
      `pathways=${memory.activePathways.join(', ') || 'none'}`,
      `concepts=${memory.topicalConcepts.join(', ') || 'none'}`,
    ].join(' | ');
  }
}
