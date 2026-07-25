import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { GRAPH_AGENT_REPLANNING_SYSTEM_PROMPT } from '@/llm/system-prompts';
import type {
  ConversationGraphState,
  ExtractedQuery,
  GraphContextResult,
  GraphEvidenceBundle,
  GraphValidationSummary,
  QueryIntentClassification,
  ResolvedEntity,
  RetrievalPlanStep,
} from './graph-agent.types';
import { createStepId } from './graph-agent.utils';
import { GraphAgentLlmService } from './graph-agent-llm.service';

const REPLAN_OPERATION_VALUES = [
  'find-shared-pathways',
  'find-shared-diseases',
  'find-common-neighbors',
  'shared-entity-analysis',
  'dwpc-analysis',
  'get-related-drugs',
  'retrieve-neighborhood',
] as const;

const REPLAN_DECISION_SCHEMA = z.object({
  steps: z.array(z.enum(REPLAN_OPERATION_VALUES)).max(2),
});

@Injectable()
export class ReplanningAgentService {
  constructor(private readonly graphAgentLlmService: GraphAgentLlmService) {}

  async replan(params: {
    query: string;
    intent: QueryIntentClassification;
    graphContext: GraphContextResult;
    extractedQuery: ExtractedQuery;
    resolvedEntities: ResolvedEntity[];
    state: ConversationGraphState;
    plan: RetrievalPlanStep[];
    evidence: GraphEvidenceBundle;
    graphValidation?: GraphValidationSummary;
  }): Promise<RetrievalPlanStep[]> {
    const { query, intent, graphContext, extractedQuery, resolvedEntities, state, plan, evidence, graphValidation } =
      params;
    if (!evidence.assessment.needsReplan && graphValidation?.passed !== false) {
      return [];
    }

    const attempted = new Set(plan.map((step) => step.operation));
    const anchorIds = this.pickAnchorIds(resolvedEntities, graphContext, state);
    const queryLower = query.toLowerCase();
    const nextSteps: RetrievalPlanStep[] = [];

    if (
      (intent.operation === 'path-search' ||
        intent.operation === 'graph-connections' ||
        intent.primary === 'relationship-analysis') &&
      anchorIds.length >= 2
    ) {
      if (!attempted.has('find-shared-pathways')) {
        nextSteps.push({
          id: createStepId('replan-shared-pathways'),
          intent: 'pathway-search',
          operation: 'find-shared-pathways',
          executor: 'graph-analysis',
          tool: 'findSharedPathways',
          description: 'Replan: look for shared pathways across the active anchors.',
          params: {
            nodeIds: anchorIds.slice(0, 8),
            minSupport: Math.max(2, Math.min(anchorIds.length, 3)),
            limit: 12,
          },
        });
      }

      if (!attempted.has('find-shared-diseases')) {
        nextSteps.push({
          id: createStepId('replan-shared-diseases'),
          intent: 'relationship-analysis',
          operation: 'find-shared-diseases',
          executor: 'graph-analysis',
          tool: 'findSharedDiseases',
          description: 'Replan: look for shared diseases across the active anchors.',
          params: {
            nodeIds: anchorIds.slice(0, 8),
            minSupport: Math.max(2, Math.min(anchorIds.length, 3)),
            limit: 12,
          },
        });
      }

      if (!attempted.has('find-common-neighbors')) {
        nextSteps.push({
          id: createStepId('replan-common-neighbors'),
          intent: 'relationship-analysis',
          operation: 'find-common-neighbors',
          executor: 'graph-analysis',
          tool: 'findCommonNeighbors',
          description: 'Replan: look for common neighbors across the active anchors.',
          params: {
            nodeIds: anchorIds.slice(0, 8),
            targetTypes: intent.requestedEntityTypes,
            minSupport: Math.max(2, Math.min(anchorIds.length, 3)),
            limit: 12,
          },
        });
      }
    }

    if (intent.operation === 'pathway-search' && anchorIds.length >= 2 && !attempted.has('find-shared-pathways')) {
      nextSteps.push({
        id: createStepId('replan-pathways'),
        intent: 'pathway-search',
        operation: 'find-shared-pathways',
        executor: 'graph-analysis',
        tool: 'findSharedPathways',
        description: 'Replan: search for shared pathways across the active anchors.',
        params: {
          nodeIds: anchorIds.slice(0, 8),
          minSupport: Math.max(2, Math.min(anchorIds.length, 3)),
          limit: 16,
        },
      });
    }

    if (
      graphValidation?.requestedTypeCoverage !== undefined &&
      graphValidation.requestedTypeCoverage < 0.5 &&
      intent.requestedEntityTypes.includes('Pathway') &&
      !attempted.has('shared-entity-analysis')
    ) {
      nextSteps.push({
        id: createStepId('replan-requested-pathways'),
        intent: 'pathway-search',
        operation: 'shared-entity-analysis',
        executor: 'graph-analysis',
        tool: 'sharedEntityAnalysis',
        description: 'Replan: recover pathway coverage across the active anchors.',
        params: {
          nodeIds: anchorIds.slice(0, 8),
          targetTypes: ['Pathway'],
          minSupport: Math.max(1, Math.min(anchorIds.length, 2)),
          limit: 16,
          title: 'Recovered shared pathways',
          operationFamily: 'Shared Entity Analysis',
        },
      });
    }

    if (
      graphValidation?.requestedTypeCoverage !== undefined &&
      graphValidation.requestedTypeCoverage < 0.5 &&
      intent.requestedEntityTypes.includes('Drug') &&
      !attempted.has('dwpc-analysis')
    ) {
      nextSteps.push({
        id: createStepId('replan-requested-drugs'),
        intent: 'drug-discovery',
        operation: 'dwpc-analysis',
        executor: 'graph-analysis',
        tool: 'runDwpcAnalysis',
        description: 'Replan: rank drug candidates after requested drug coverage was too low.',
        params: {
          nodeIds: anchorIds.slice(0, 8),
          targetTypes: ['Drug'],
          maxHops: 4,
          limit: 10,
          title: 'Recovered DWPC-ranked drug candidates',
          operationFamily: 'DWPC Analysis',
        },
      });
    }

    if (intent.operation === 'drug-search' && anchorIds.length >= 2 && !attempted.has('get-related-drugs')) {
      nextSteps.push({
        id: createStepId('replan-drugs'),
        intent: 'drug-search',
        operation: 'get-related-drugs',
        executor: 'retrieval-operations',
        tool: 'getRelatedEntities',
        description: 'Replan: retrieve drugs linked across the active anchors.',
        params: {
          nodeIds: anchorIds.slice(0, 8),
          aggregateMode:
            queryLower.includes('shared') || extractedQuery.operatorSignals.includes('shared') ? 'shared' : 'union',
          minSupport: Math.max(1, Math.min(anchorIds.length, 2)),
          relationshipTypes: [],
          limit: 16,
        },
      });
    }

    if (
      (intent.primary === 'disease-genes' ||
        intent.operation === 'entity-search' ||
        graphValidation?.seedRetention === false) &&
      anchorIds.length >= 1 &&
      !attempted.has('retrieve-neighborhood')
    ) {
      nextSteps.push({
        id: createStepId('replan-neighborhood'),
        intent: 'neighborhood',
        operation: 'retrieve-neighborhood',
        executor: 'retrieval-operations',
        tool: 'retrieveSubgraph',
        description: 'Replan: load a bounded neighborhood around the primary anchor.',
        params: {
          nodeId: anchorIds[0],
          radius: 1,
          maxNodes: 60,
          degreeLimit: 10,
          nodeTypes: ['Gene', 'Protein', 'Disease', 'Pathway'],
          relationshipTypes: [],
        },
      });
    }

    if (nextSteps.length <= 1) {
      return nextSteps.slice(0, 2);
    }

    // LLM-first: the deterministic guards above already decided which operations are eligible;
    // the LLM only picks which of those eligible operations to prioritize, never invents new ones.
    // generateStructuredObject resolves undefined on any failure/unavailability, never throws.
    const decision = await this.graphAgentLlmService.generateStructuredObject({
      schema: REPLAN_DECISION_SCHEMA,
      reasoningLevel: 'low',
      functionId: 'graph-agent-replanning',
      temperature: 0,
      maxOutputTokens: 200,
      system: GRAPH_AGENT_REPLANNING_SYSTEM_PROMPT,
      prompt: [
        `Query: ${query}`,
        `Intent: primary=${intent.primary}, operation=${intent.operation}`,
        `Validation reasons: ${graphValidation?.reasons?.join('; ') || 'none'}`,
        `Requested type coverage: ${graphValidation?.requestedTypeCoverage ?? 'unknown'}`,
        `Seed retention: ${graphValidation?.seedRetention ?? 'unknown'}`,
        `Already attempted operations: ${[...attempted].join(', ') || 'none'}`,
        `Eligible repair operations: ${nextSteps.map((step) => step.operation).join(', ')}`,
      ].join('\n'),
    });

    const chosenOperations =
      decision?.steps.filter((operation) => nextSteps.some((step) => step.operation === operation)) ?? [];
    if (chosenOperations.length === 0) {
      return nextSteps.slice(0, 2);
    }

    return chosenOperations
      .map((operation) => nextSteps.find((step) => step.operation === operation))
      .filter((step): step is RetrievalPlanStep => step !== undefined)
      .slice(0, 2);
  }

  private pickAnchorIds(
    resolvedEntities: ResolvedEntity[],
    graphContext: GraphContextResult,
    state: ConversationGraphState,
  ) {
    const selectedIds = graphContext.activeAnchors.map((node) => node.id).filter((nodeId) => nodeId.length > 0);
    const resolvedIds = resolvedEntities.map((entity) => entity.id).filter((nodeId) => nodeId.length > 0);
    const activeIds = state.activeEntities.map((entity) => entity.id).filter((nodeId) => nodeId.length > 0);

    return Array.from(new Set([...selectedIds, ...resolvedIds, ...activeIds])).slice(0, 8);
  }
}
