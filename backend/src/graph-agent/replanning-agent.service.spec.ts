import test from 'node:test';
import assert from 'node:assert/strict';
import { ReplanningAgentService } from './replanning-agent.service';
import type {
  ConversationGraphState,
  ExtractedQuery,
  GraphContextResult,
  GraphEvidenceBundle,
  QueryIntentClassification,
  ResolvedEntity,
} from './graph-agent.types';

function buildService(llmResult: unknown) {
  const graphAgentLlmService = { generateStructuredObject: async () => llmResult };
  return new ReplanningAgentService(graphAgentLlmService as any);
}

const service = buildService(undefined);

const graphContext: GraphContextResult = {
  activeAnchors: [{ id: 'als', label: 'ALS', nodeType: 'Disease' }],
  selectedNodes: [],
  selectedEdges: [],
  visibleNodes: [],
  visibleNodeIds: [],
  visibleEdgeIds: [],
  graphScope: {
    mode: 'selection',
    selectedNodeCount: 1,
    selectedEdgeCount: 0,
    visibleNodeCount: 0,
    visibleEdgeCount: 0,
  },
  graphReferences: {
    referencesSelection: true,
    referencesNodes: true,
    referencesEdges: false,
    referencesVisibleGraph: false,
    referencesSessionGraph: false,
  },
  selectedNodeTypes: ['Disease'],
  selectedEdgeTypes: [],
};

const extractedQuery: ExtractedQuery = {
  query: 'Which pathways are related to ALS?',
  mentions: [],
  concepts: [],
  selectionReferences: [],
  operatorSignals: [],
  constraints: [],
  requestedOutputs: ['pathways'],
  semanticOperations: [],
};

const resolvedEntities: ResolvedEntity[] = [
  {
    id: 'als',
    query: 'ALS',
    displayName: 'ALS',
    typeCode: 'Disease',
    typeName: 'Disease',
    confidence: 0.98,
    matchedOn: ['displayName:exact'],
    source: 'query',
  },
];

const state: ConversationGraphState = {
  sessionId: 's1',
  activeEntities: resolvedEntities,
  resolvedNodeIds: ['als'],
  frontierNodeIds: [],
  retrievedNodeIds: [],
  evidenceCache: [],
  priorQueries: [],
  lastPlan: [],
  selectedNodeIds: ['als'],
  selectedEdgeIds: [],
  visibleNodeIds: [],
  visibleEdgeIds: [],
  updatedAt: new Date(0).toISOString(),
};

const evidence: GraphEvidenceBundle = {
  query: 'Which pathways are related to ALS?',
  resolvedEntities,
  plan: [],
  items: [],
  insufficientEvidence: true,
  warnings: [],
  confidence: 0.3,
  confidenceLabel: 'low',
  provenanceHighlights: [],
  assessment: {
    confidence: 0.3,
    confidenceLabel: 'low',
    isInsufficient: true,
    needsReplan: false,
    rationale: '',
    analyticalCoverage: 0,
    provenanceCoverage: 0,
    matchedOperations: [],
    replanAttempts: 0,
  },
};

test('replanner adds shared pathway recovery when validation says pathway coverage is missing', async () => {
  const intent: QueryIntentClassification = {
    primary: 'pathway-search',
    operation: 'pathway-search',
    requestedEntityTypes: ['Pathway'],
    allowContextFallback: true,
  };

  const plan = await service.replan({
    query: evidence.query,
    intent,
    graphContext,
    extractedQuery,
    resolvedEntities,
    state,
    plan: [],
    evidence,
    graphValidation: {
      passed: false,
      seedRetention: true,
      requestedTypeCoverage: 0,
      connectedNodeCoverage: 1,
      unrelatedNodeRatio: 0,
      reasons: ['Requested biomedical node types are underrepresented in the returned graph.'],
      repairHints: ['expand-requested-types'],
    },
  });

  assert.equal(plan[0]?.operation, 'shared-entity-analysis');
  assert.equal(plan[0]?.tool, 'sharedEntityAnalysis');
});

const twoAnchorGraphContext: GraphContextResult = {
  ...graphContext,
  activeAnchors: [
    { id: 'als', label: 'ALS', nodeType: 'Disease' },
    { id: 'sod1', label: 'SOD1', nodeType: 'Gene' },
  ],
};

const twoAnchorResolvedEntities: ResolvedEntity[] = [
  ...resolvedEntities,
  {
    id: 'sod1',
    query: 'SOD1',
    displayName: 'SOD1',
    typeCode: 'Gene',
    typeName: 'Gene',
    confidence: 0.98,
    matchedOn: ['displayName:exact'],
    source: 'query',
  },
];

function relationshipAnalysisParams() {
  const intent: QueryIntentClassification = {
    primary: 'relationship-analysis',
    operation: 'path-search',
    requestedEntityTypes: [],
    allowContextFallback: true,
  };

  return {
    query: 'How is ALS connected to SOD1?',
    intent,
    graphContext: twoAnchorGraphContext,
    extractedQuery,
    resolvedEntities: twoAnchorResolvedEntities,
    state,
    plan: [],
    evidence,
    graphValidation: {
      passed: false,
      seedRetention: false,
      requestedTypeCoverage: 1,
      connectedNodeCoverage: 1,
      unrelatedNodeRatio: 0,
      reasons: ['Resolved seed entities were not retained in the returned graph evidence.'],
      repairHints: ['retry-from-seeds'],
    },
  };
}

test('replanner uses the LLM pick to prioritize among eligible repair operations', async () => {
  const llmService = buildService({ steps: ['find-common-neighbors'] });
  const plan = await llmService.replan(relationshipAnalysisParams());

  assert.equal(plan.length, 1);
  assert.equal(plan[0]?.operation, 'find-common-neighbors');
});

test('replanner falls back to the deterministic order when the LLM is unavailable', async () => {
  const fallbackService = buildService(undefined);
  const plan = await fallbackService.replan(relationshipAnalysisParams());

  assert.equal(plan.length, 2);
  assert.equal(plan[0]?.operation, 'find-shared-pathways');
  assert.equal(plan[1]?.operation, 'find-shared-diseases');
});
