import test from 'node:test';
import assert from 'node:assert/strict';
import { GraphAgentToolsService } from './graph-agent-tools.service';
import type { GraphToolResult, RetrievalPlanStep } from './graph-agent.types';

function buildService(lastStep: { value?: RetrievalPlanStep }) {
  const graphRetrieverService = {
    executePlan: async (plan: RetrievalPlanStep[]) => {
      lastStep.value = plan[0];
      const result: GraphToolResult = {
        evidence: [
          {
            id: 'centrality-metrics-1',
            kind: 'query',
            title: 'Centrality metrics',
            summary: 'Central nodes are FooNode (degree=12), BarNode (degree=9).',
            score: 0.82,
            nodeIds: ['foo-node', 'bar-node'],
            edgeIds: [],
          },
        ],
        graphActions: [],
        citations: [],
        confidence: 0.82,
        truncated: false,
        warnings: [],
      };
      return result;
    },
  };
  const cypherAgentService = { executeGuardedCypher: async () => ({ rows: [], cost: 'low' as const }) };
  return new GraphAgentToolsService(graphRetrieverService as any, cypherAgentService as any);
}

test('computeNetworkStatistics(metric: "centrality") routes to compute-centrality-metrics - the reported bug', async () => {
  const lastStep: { value?: RetrievalPlanStep } = {};
  const service = buildService(lastStep);
  const tools = service.buildTools({
    scope: { nodeIds: ['n1', 'n2'], edgeIds: ['e1'] },
    allowCypher: false,
    onResult: () => {},
  });

  const result = await tools.computeNetworkStatistics.execute({ metric: 'centrality' });

  assert.equal(lastStep.value?.operation, 'compute-centrality-metrics');
  assert.equal(lastStep.value?.tool, 'computeCentralityMetrics');
  assert.equal(lastStep.value?.executor, 'graph-analysis');
  assert.deepEqual(lastStep.value?.params, { nodeIds: ['n1', 'n2'], edgeIds: ['e1'] });
  assert.equal(result.items[0]?.id, 'centrality-metrics-1');
  assert.equal(result.items[0]?.nodeIds[0], 'foo-node');
});

test('resolveEntities routes to find-candidate-entities', async () => {
  const lastStep: { value?: RetrievalPlanStep } = {};
  const service = buildService(lastStep);
  const tools = service.buildTools({ scope: { nodeIds: [], edgeIds: [] }, allowCypher: false, onResult: () => {} });

  await tools.resolveEntities.execute({ query: 'TP53' });

  assert.equal(lastStep.value?.operation, 'find-candidate-entities');
  assert.equal(lastStep.value?.executor, 'retrieval-operations');
  assert.equal(lastStep.value?.tool, 'findCandidateEntities');
});

test('getNodeDetails routes to load-node-details', async () => {
  const lastStep: { value?: RetrievalPlanStep } = {};
  const service = buildService(lastStep);
  const tools = service.buildTools({ scope: { nodeIds: [], edgeIds: [] }, allowCypher: false, onResult: () => {} });

  await tools.getNodeDetails.execute({ nodeIds: ['tp53-node'] });

  assert.equal(lastStep.value?.operation, 'load-node-details');
  assert.equal(lastStep.value?.executor, 'retrieval-operations');
  assert.equal(lastStep.value?.tool, 'getNodeDetails');
  assert.deepEqual(lastStep.value?.params, { nodeIds: ['tp53-node'] });
});

test('runGuardedCypher tool is only registered when allowCypher is true', () => {
  const lastStep: { value?: RetrievalPlanStep } = {};
  const service = buildService(lastStep);

  const withoutCypher = service.buildTools({
    scope: { nodeIds: [], edgeIds: [] },
    allowCypher: false,
    onResult: () => {},
  });
  const withCypher = service.buildTools({ scope: { nodeIds: [], edgeIds: [] }, allowCypher: true, onResult: () => {} });

  assert.equal(withoutCypher.runGuardedCypher, undefined);
  assert.ok(withCypher.runGuardedCypher);
});
