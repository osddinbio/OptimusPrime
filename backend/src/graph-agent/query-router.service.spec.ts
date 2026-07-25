import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryRouterService } from './query-router.service';

function buildServiceWithUnavailableLlm() {
  const graphAgentLlmService = {
    isAvailable: () => false,
    generateStructuredObject: async () => undefined,
  };
  return new QueryRouterService(graphAgentLlmService as any);
}

test('fallback route never opens the guarded-Cypher path for a plain non-Cypher query when the LLM is unavailable', async () => {
  const service = buildServiceWithUnavailableLlm();
  const route = await service.route({ query: 'What are the top highly connected genes in this network?' });

  assert.notEqual(route.category, 'MIXED_QUERY');
  assert.notEqual(route.category, 'CYPHER_QUERY');
});

test('fallback route still detects literal Cypher syntax deterministically when the LLM is unavailable', async () => {
  const service = buildServiceWithUnavailableLlm();
  const route = await service.route({ query: 'MATCH (n) RETURN n LIMIT 5' });

  assert.equal(route.category, 'CYPHER_QUERY');
});

test('fallback route defaults to GRAPH_QUERY when a graph is loaded, UNKNOWN otherwise', async () => {
  const service = buildServiceWithUnavailableLlm();

  const withGraph = await service.route({
    query: 'top connected genes',
    networkContext: { totalNodes: 500, totalEdges: 900 },
  });
  assert.equal(withGraph.category, 'GRAPH_QUERY');

  const withoutGraph = await service.route({ query: 'top connected genes' });
  assert.equal(withoutGraph.category, 'UNKNOWN');
});
