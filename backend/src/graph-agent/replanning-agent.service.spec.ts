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

const service = new ReplanningAgentService();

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

test('replanner adds shared pathway recovery when validation says pathway coverage is missing', () => {
  const intent: QueryIntentClassification = {
    primary: 'pathway-search',
    operation: 'pathway-search',
    requestedEntityTypes: ['Pathway'],
    allowContextFallback: true,
  };

  const plan = service.replan({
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
