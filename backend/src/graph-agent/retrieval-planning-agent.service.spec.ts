import test from 'node:test';
import assert from 'node:assert/strict';
import { RetrievalPlanningAgentService } from './retrieval-planning-agent.service';
import type {
  ConversationGraphState,
  ExtractedQuery,
  GraphContextResult,
  QueryIntentClassification,
  QueryRoute,
  ResolvedEntity,
} from './graph-agent.types';

function buildService(llmResult: unknown) {
  const graphAgentLlmService = { generateStructuredObject: async () => llmResult };
  return new RetrievalPlanningAgentService(graphAgentLlmService as any);
}

const service = buildService(undefined);

function baseRoute(category: QueryRoute['category']): QueryRoute {
  return {
    category,
    intent: 'unknown',
    requiresEntityExtraction: false,
    requiresEntityResolution: false,
    requiresGraphContext: category !== 'ENTITY_QUERY',
    preferredExecutor: category === 'ENTITY_QUERY' ? 'retrieval' : 'graph_analysis',
    reasons: [],
    signals: {
      hasGraphReference: category !== 'ENTITY_QUERY',
      hasExplicitEntitySignal: category === 'ENTITY_QUERY',
      hasCypherSignal: false,
      hasSelectionContext: category !== 'ENTITY_QUERY',
      hasDiscoveryTrigger: false,
    },
  };
}

const baseGraphContext: GraphContextResult = {
  activeAnchors: [],
  selectedNodes: [],
  selectedEdges: [],
  visibleNodes: [],
  visibleNodeIds: [],
  visibleEdgeIds: [],
  graphScope: {
    mode: 'none',
    selectedNodeCount: 0,
    selectedEdgeCount: 0,
    visibleNodeCount: 0,
    visibleEdgeCount: 0,
  },
  graphReferences: {
    referencesSelection: false,
    referencesNodes: false,
    referencesEdges: false,
    referencesVisibleGraph: false,
    referencesSessionGraph: false,
  },
  selectedNodeTypes: [],
  selectedEdgeTypes: [],
};

const baseExtractedQuery: ExtractedQuery = {
  query: '',
  mentions: [],
  concepts: [],
  selectionReferences: [],
  operatorSignals: [],
  constraints: [],
  requestedOutputs: [],
  semanticOperations: [],
};

const baseState: ConversationGraphState = {
  sessionId: 's1',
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
  updatedAt: new Date(0).toISOString(),
};

test('planner uses sharedEntityAnalysis for graph commonality questions', () => {
  const resolvedEntities: ResolvedEntity[] = [
    {
      id: 'als',
      query: 'ALS',
      displayName: 'ALS',
      typeCode: 'Disease',
      typeName: 'Disease',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'selected',
    },
    {
      id: 'ftd',
      query: 'FTD',
      displayName: 'FTD',
      typeCode: 'Disease',
      typeName: 'Disease',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'selected',
    },
  ];
  const graphContext: GraphContextResult = {
    ...baseGraphContext,
    activeAnchors: resolvedEntities.map((entity) => ({
      id: entity.id,
      label: entity.displayName,
      nodeType: entity.typeName,
    })),
    selectedNodes: resolvedEntities.map((entity) => ({
      id: entity.id,
      label: entity.displayName,
      nodeType: entity.typeName,
    })),
    graphScope: {
      mode: 'selection',
      selectedNodeCount: 2,
      selectedEdgeCount: 0,
      visibleNodeCount: 2,
      visibleEdgeCount: 0,
    },
  };
  const intent: QueryIntentClassification = {
    primary: 'graph-commonality',
    operation: 'graph-commonality',
    requestedEntityTypes: ['Pathway'],
    allowContextFallback: false,
  };
  const plan = service.plan({
    query: 'Share all the ALS and FTD related pathways in this graph',
    queryRoute: baseRoute('GRAPH_QUERY'),
    graphContext,
    intent,
    extractedQuery: {
      ...baseExtractedQuery,
      operatorSignals: ['shared'],
      selectionReferences: ['this graph'],
    },
    resolvedEntities,
    state: {
      ...baseState,
      activeEntities: resolvedEntities,
      selectedNodeIds: resolvedEntities.map((entity) => entity.id),
    },
  });

  assert.equal(plan[0]?.operation, 'shared-entity-analysis');
  assert.equal(plan[0]?.tool, 'sharedEntityAnalysis');
});

test('planner uses meta-path-analysis for single-anchor pathway search', () => {
  const resolvedEntities: ResolvedEntity[] = [
    {
      id: 'als',
      query: 'ALS',
      displayName: 'ALS',
      typeCode: 'Disease',
      typeName: 'Disease',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'query',
    },
  ];
  const intent: QueryIntentClassification = {
    primary: 'pathway-search',
    operation: 'pathway-search',
    requestedEntityTypes: ['Pathway'],
    allowContextFallback: true,
  };
  const plan = service.plan({
    query: 'Which pathways are related to ALS?',
    queryRoute: baseRoute('ENTITY_QUERY'),
    graphContext: baseGraphContext,
    intent,
    extractedQuery: baseExtractedQuery,
    resolvedEntities,
    state: baseState,
  });

  assert.equal(plan[1]?.operation, 'meta-path-analysis');
  assert.equal(plan[1]?.tool, 'traverseTypedPaths');
});

test('planner uses community-analysis for graph community detection', () => {
  const resolvedEntities: ResolvedEntity[] = [
    {
      id: 'n1',
      query: 'ALS',
      displayName: 'ALS',
      typeCode: 'Disease',
      typeName: 'Disease',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'selected',
    },
    {
      id: 'n2',
      query: 'MAPT',
      displayName: 'MAPT',
      typeCode: 'Gene',
      typeName: 'Gene',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'selected',
    },
  ];
  const graphContext: GraphContextResult = {
    ...baseGraphContext,
    activeAnchors: resolvedEntities.map((entity) => ({
      id: entity.id,
      label: entity.displayName,
      nodeType: entity.typeName,
    })),
    selectedNodes: [
      { id: 'n1', label: 'ALS', nodeType: 'Disease' },
      { id: 'n2', label: 'MAPT', nodeType: 'Gene' },
    ],
    graphScope: {
      mode: 'selection',
      selectedNodeCount: 2,
      selectedEdgeCount: 1,
      visibleNodeCount: 2,
      visibleEdgeCount: 1,
    },
  };
  const intent: QueryIntentClassification = {
    primary: 'community-detection',
    operation: 'community-detection',
    requestedEntityTypes: ['Disease'],
    allowContextFallback: false,
  };
  const plan = service.plan({
    query: 'Detect disease communities in this graph',
    queryRoute: baseRoute('GRAPH_QUERY'),
    graphContext,
    intent,
    extractedQuery: {
      ...baseExtractedQuery,
      selectionReferences: ['this graph'],
    },
    resolvedEntities,
    state: {
      ...baseState,
      activeEntities: resolvedEntities,
      selectedNodeIds: resolvedEntities.map((entity) => entity.id),
    },
  });

  assert.equal(plan[0]?.operation, 'community-analysis');
  assert.equal(plan[0]?.tool, 'runCommunityAnalysis');
});

test('planner uses visible graph genes as fallback seeds for graph expansion', () => {
  const graphContext: GraphContextResult = {
    ...baseGraphContext,
    visibleNodes: [
      { id: 'drug-1', label: 'SULFACETAMIDE', nodeType: 'Drug' },
      { id: 'gene-1', label: 'GENE1', nodeType: 'Gene' },
      { id: 'gene-2', label: 'GENE2', nodeType: 'Gene' },
    ],
    visibleNodeIds: ['drug-1', 'gene-1', 'gene-2'],
    graphScope: {
      mode: 'visible-subgraph',
      selectedNodeCount: 0,
      selectedEdgeCount: 0,
      visibleNodeCount: 3,
      visibleEdgeCount: 0,
    },
    graphReferences: {
      ...baseGraphContext.graphReferences,
      referencesVisibleGraph: true,
    },
  };
  const intent: QueryIntentClassification = {
    primary: 'graph-expansion',
    operation: 'graph-expansion',
    requestedEntityTypes: ['Gene'],
    allowContextFallback: true,
  };

  const plan = service.plan({
    query: 'expand this graph around any gene present in this graph',
    queryRoute: baseRoute('GRAPH_QUERY'),
    graphContext,
    intent,
    extractedQuery: {
      ...baseExtractedQuery,
      concepts: [
        {
          text: 'gene',
          span: { start: 29, end: 33 },
          category: 'entity-class',
          source: 'query',
        },
      ],
    },
    resolvedEntities: [],
    state: {
      ...baseState,
      visibleNodeIds: graphContext.visibleNodeIds,
    },
  });

  assert.equal(plan[0]?.operation, 'expand-network');
  assert.equal(plan[0]?.tool, 'expandSubgraph');
  assert.deepEqual([...(plan[0]?.params.nodeIds as string[])].sort(), ['gene-1', 'gene-2']);
  assert.deepEqual([...(plan[0]?.params.seedNodeIds as string[])].sort(), ['gene-1', 'gene-2']);
});

test('planner samples visible gene protein nodes for drug target expansion', () => {
  const graphContext: GraphContextResult = {
    ...baseGraphContext,
    visibleNodes: [
      { id: 'drug-1', label: 'Drug 1', nodeType: 'Drug' },
      { id: 'gene-1', label: 'GENE1', nodeType: 'Gene' },
      { id: 'protein-1', label: 'PROTEIN1', nodeType: 'Protein' },
      { id: 'disease-1', label: 'Disease 1', nodeType: 'Disease' },
    ],
    visibleNodeIds: ['drug-1', 'gene-1', 'protein-1', 'disease-1'],
    graphScope: {
      mode: 'visible-subgraph',
      selectedNodeCount: 0,
      selectedEdgeCount: 0,
      visibleNodeCount: 4,
      visibleEdgeCount: 0,
    },
    graphReferences: {
      ...baseGraphContext.graphReferences,
      referencesVisibleGraph: true,
    },
  };
  const intent: QueryIntentClassification = {
    primary: 'graph-expansion',
    operation: 'graph-expansion',
    requestedEntityTypes: [],
    allowContextFallback: true,
  };

  const plan = service.plan({
    query: 'expand around a drug target in this graph',
    queryRoute: baseRoute('GRAPH_QUERY'),
    graphContext,
    intent,
    extractedQuery: {
      ...baseExtractedQuery,
      concepts: [
        {
          text: 'target',
          span: { start: 21, end: 27 },
          category: 'entity-class',
          source: 'query',
        },
      ],
    },
    resolvedEntities: [],
    state: {
      ...baseState,
      sessionId: 'drug-target-session',
      visibleNodeIds: graphContext.visibleNodeIds,
    },
  });

  assert.equal(plan[0]?.operation, 'expand-network');
  assert.equal(plan[0]?.tool, 'expandSubgraph');
  assert.deepEqual([...(plan[0]?.params.seedNodeIds as string[])].sort(), ['gene-1', 'protein-1']);
  assert.deepEqual([...(plan[0]?.params.nodeIds as string[])].sort(), ['gene-1', 'protein-1']);
});

test('planner uses path-analysis for two-entity path search', () => {
  const resolvedEntities: ResolvedEntity[] = [
    {
      id: 'apoe',
      query: 'APOE',
      displayName: 'APOE',
      typeCode: 'Gene',
      typeName: 'Gene',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'query',
    },
    {
      id: 'mapt',
      query: 'MAPT',
      displayName: 'MAPT',
      typeCode: 'Gene',
      typeName: 'Gene',
      confidence: 0.95,
      matchedOn: ['displayName:exact'],
      source: 'query',
    },
  ];
  const intent: QueryIntentClassification = {
    primary: 'graph-connections',
    operation: 'path-search',
    requestedEntityTypes: [],
    allowContextFallback: false,
  };
  const plan = service.plan({
    query: 'Explain the strongest path between APOE and MAPT',
    queryRoute: baseRoute('ENTITY_QUERY'),
    graphContext: baseGraphContext,
    intent,
    extractedQuery: baseExtractedQuery,
    resolvedEntities,
    state: baseState,
  });

  assert.equal(plan[2]?.operation, 'path-analysis');
  assert.equal(plan[2]?.tool, 'runPathAnalysis');
});

function networkStatisticsParams() {
  const graphContext: GraphContextResult = {
    ...baseGraphContext,
    visibleNodes: [
      { id: 'n1', label: 'Node 1', nodeType: 'Entity' },
      { id: 'n2', label: 'Node 2', nodeType: 'Entity' },
    ],
    visibleNodeIds: ['n1', 'n2'],
    graphScope: {
      mode: 'visible-subgraph',
      selectedNodeCount: 0,
      selectedEdgeCount: 0,
      visibleNodeCount: 2,
      visibleEdgeCount: 1,
    },
    graphReferences: {
      ...baseGraphContext.graphReferences,
      referencesVisibleGraph: true,
    },
  };
  const intent: QueryIntentClassification = {
    primary: 'network-statistics',
    operation: 'network-statistics',
    requestedEntityTypes: ['Gene'],
    allowContextFallback: false,
  };

  return {
    query: 'What are the top genes in this network according to the no of connections they had',
    queryRoute: baseRoute('GRAPH_QUERY'),
    graphContext,
    intent,
    extractedQuery: baseExtractedQuery,
    resolvedEntities: [] as ResolvedEntity[],
    state: { ...baseState, visibleNodeIds: graphContext.visibleNodeIds },
  };
}

test('reported failure case: LLM refinement picks compute-centrality-metrics for a "top by connections" query', async () => {
  const llmService = buildService({ operations: ['compute-centrality-metrics'] });
  const params = networkStatisticsParams();
  const deterministicPlan = llmService.plan(params);
  const refinedPlan = await llmService.refinePlanWithLlm({
    query: params.query,
    intent: params.intent,
    plan: deterministicPlan,
  });

  assert.equal(refinedPlan.length, 1);
  assert.equal(refinedPlan[0]?.operation, 'compute-centrality-metrics');
  assert.equal(refinedPlan[0]?.tool, 'computeCentralityMetrics');
});

test('network-statistics refinement falls back to the deterministic plan when the LLM is unavailable', async () => {
  const fallbackService = buildService(undefined);
  const params = networkStatisticsParams();
  const deterministicPlan = fallbackService.plan(params);
  const refinedPlan = await fallbackService.refinePlanWithLlm({
    query: params.query,
    intent: params.intent,
    plan: deterministicPlan,
  });

  assert.deepEqual(refinedPlan, deterministicPlan);
});
