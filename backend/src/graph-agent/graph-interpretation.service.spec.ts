import test from 'node:test';
import assert from 'node:assert/strict';
import { GraphInterpretationService } from './graph-interpretation.service';
import type { GraphContextResult, GraphEvidenceBundle, ResolvedEntity } from './graph-agent.types';

const graphContext: GraphContextResult = {
  activeAnchors: [],
  selectedNodes: [],
  selectedEdges: [],
  visibleNodes: [],
  visibleNodeIds: [],
  visibleEdgeIds: [],
  graphScope: {
    mode: 'visible-subgraph',
    selectedNodeCount: 0,
    selectedEdgeCount: 0,
    visibleNodeCount: 10,
    visibleEdgeCount: 10,
  },
  graphReferences: {
    referencesSelection: false,
    referencesNodes: false,
    referencesEdges: false,
    referencesVisibleGraph: true,
    referencesSessionGraph: false,
  },
  selectedNodeTypes: [],
  selectedEdgeTypes: [],
};

const resolvedEntities: ResolvedEntity[] = [];

const evidence: GraphEvidenceBundle = {
  query: 'What drugs target this pathway?',
  resolvedEntities,
  plan: [
    {
      id: 'step-1',
      intent: 'drug-discovery',
      operation: 'get-related-drugs',
      executor: 'graph-analysis',
      tool: 'getRelatedEntities' as any,
      description: 'Find related drugs',
      params: {},
    },
  ],
  items: [],
  insufficientEvidence: false,
  warnings: [],
  confidence: 0.7,
  confidenceLabel: 'high',
  provenanceHighlights: [],
  assessment: {
    confidence: 0.7,
    confidenceLabel: 'high',
    isInsufficient: false,
    needsReplan: false,
    rationale: '',
    analyticalCoverage: 1,
    provenanceCoverage: 1,
    matchedOperations: [],
    replanAttempts: 0,
  },
};

function buildService(llmResult: unknown) {
  const graphAgentLlmService = { generateStructuredObject: async () => llmResult };
  return new GraphInterpretationService(graphAgentLlmService as any);
}

test('interpretation uses the LLM label when the LLM responds', async () => {
  const service = buildService({ networkType: 'Custom module', theme: 'Custom theme' });
  const interpretation = await service.interpret({ evidence, graphContext, resolvedEntities });

  assert.equal(interpretation.networkType, 'Custom module');
  assert.equal(interpretation.theme, 'Custom theme');
});

test('interpretation falls back to the deterministic label when the LLM is unavailable', async () => {
  const service = buildService(undefined);
  const interpretation = await service.interpret({ evidence, graphContext, resolvedEntities });

  assert.equal(interpretation.networkType, 'Drug-target graph module');
  assert.equal(interpretation.theme, 'Therapeutic mechanism exploration');
});
