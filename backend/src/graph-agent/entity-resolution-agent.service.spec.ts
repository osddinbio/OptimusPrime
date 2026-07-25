import test from 'node:test';
import assert from 'node:assert/strict';
import { EntityResolutionAgentService } from './entity-resolution-agent.service';
import type { OptimusResolutionCandidate } from '@/optimuskg/optimuskg.service';
import type { ExtractedMention } from './graph-agent.types';

const tiedCandidates: OptimusResolutionCandidate[] = [
  {
    id: 'gene-a',
    typeCode: 'Gene',
    typeName: 'Gene',
    displayName: 'FooGene',
    matchedOn: ['displayName:contains'],
    score: 95,
    aliases: [],
    sourceIds: [],
    sourceNames: [],
  },
  {
    id: 'gene-b',
    typeCode: 'Gene',
    typeName: 'Gene',
    displayName: 'FooGeneAlt',
    matchedOn: ['displayName:contains'],
    score: 90,
    aliases: [],
    sourceIds: [],
    sourceNames: [],
  },
];

const mention: ExtractedMention = {
  text: 'FooGene',
  span: { start: 0, end: 7 },
  typeHints: [],
  source: 'query',
};

function buildService(llmResult: unknown) {
  const optimusKgService = {
    resolveNodes: async () => tiedCandidates,
  };
  const graphAgentLlmService = {
    generateStructuredObject: async () => llmResult,
  };
  return new EntityResolutionAgentService(optimusKgService as any, graphAgentLlmService as any);
}

test('tie-break: LLM disambiguation picks the id it returns', async () => {
  const service = buildService({ selectedCandidateId: 'gene-b', confidence: 'high' });
  const resolved = await service.resolveEntities([mention], []);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.id, 'gene-b');
});

test('tie-break: LLM unavailable leaves the mention unresolved, matching prior behavior', async () => {
  const service = buildService(undefined);
  const resolved = await service.resolveEntities([mention], []);
  assert.equal(resolved.length, 0);
});
