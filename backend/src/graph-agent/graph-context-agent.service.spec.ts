import test from 'node:test';
import assert from 'node:assert/strict';
import { GraphContextAgentService } from './graph-context-agent.service';
import type { ConversationGraphState, QueryRoute } from './graph-agent.types';

function buildState(overrides: Partial<ConversationGraphState> = {}): ConversationGraphState {
  return {
    sessionId: 'session-1',
    activeEntities: [],
    resolvedNodeIds: [],
    frontierNodeIds: [],
    retrievedNodeIds: [],
    evidenceCache: [],
    priorQueries: [],
    lastPlan: [],
    selectedNodeIds: [],
    selectedEdgeIds: [],
    visibleNodeIds: [],
    visibleEdgeIds: [],
    pendingClarification: undefined,
    memory: {
      currentInvestigation: undefined,
      lastIntent: undefined,
      activeDiseases: [],
      activeGenes: [],
      activeProteins: [],
      activeDrugs: [],
      activePathways: [],
      topicalConcepts: [],
    },
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function buildRoute(overrides: Partial<QueryRoute> = {}): QueryRoute {
  return {
    category: 'GRAPH_QUERY',
    intent: 'unknown',
    requiresEntityExtraction: false,
    requiresEntityResolution: false,
    requiresGraphContext: true,
    preferredExecutor: 'graph_analysis',
    reasons: [],
    signals: {
      hasGraphReference: false,
      hasExplicitEntitySignal: false,
      hasCypherSignal: false,
      hasSelectionContext: false,
      hasDiscoveryTrigger: false,
      referencesEdges: false,
      referencesSessionGraph: false,
    },
    ...overrides,
  };
}

test('graph scope defaults to visible-subgraph when a graph is loaded, with no "graph"/"network" keyword needed', () => {
  const service = new GraphContextAgentService();
  const result = service.build({
    queryRoute: buildRoute(),
    selectedNodeContext: [],
    selectedEdgeContext: [],
    networkContext: { totalNodes: 500, totalEdges: 900 },
    state: buildState(),
  });

  assert.equal(result.graphScope.mode, 'visible-subgraph');
});

test('graph scope prefers an explicit selection over the visible graph', () => {
  const service = new GraphContextAgentService();
  const result = service.build({
    queryRoute: buildRoute(),
    selectedNodeContext: [{ id: 'n1', label: 'TP53' }],
    selectedEdgeContext: [],
    networkContext: { totalNodes: 500, totalEdges: 900 },
    state: buildState(),
  });

  assert.equal(result.graphScope.mode, 'selection');
});

test('graph scope is "none" when there is no visible graph and no selection', () => {
  const service = new GraphContextAgentService();
  const result = service.build({
    queryRoute: buildRoute(),
    selectedNodeContext: [],
    selectedEdgeContext: [],
    networkContext: undefined,
    state: buildState(),
  });

  assert.equal(result.graphScope.mode, 'none');
});

test("anchors resolve from the router's LLM-derived signal, not query-text keyword matching", () => {
  const service = new GraphContextAgentService();
  const result = service.build({
    queryRoute: buildRoute({
      category: 'ENTITY_QUERY',
      signals: {
        hasGraphReference: true,
        hasExplicitEntitySignal: false,
        hasCypherSignal: false,
        hasSelectionContext: true,
        hasDiscoveryTrigger: false,
        referencesEdges: false,
        referencesSessionGraph: false,
      },
    }),
    selectedNodeContext: [{ id: 'n1', label: 'TP53' }],
    selectedEdgeContext: [],
    networkContext: undefined,
    state: buildState(),
  });

  assert.equal(result.graphScope.mode, 'selection');
  assert.deepEqual(result.activeAnchors, [{ id: 'n1', label: 'TP53' }]);
});
