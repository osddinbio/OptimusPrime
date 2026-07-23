import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntentTypeHints, shouldSkipResolutionForGraphWideOperation } from './graph-agent.utils';
import type { ExtractedMention } from './graph-agent.types';

test('shouldSkipResolutionForGraphWideOperation skips graph-wide ops on a plain GRAPH_QUERY', () => {
  assert.equal(shouldSkipResolutionForGraphWideOperation('GRAPH_QUERY', 'schema-analysis'), true);
  assert.equal(shouldSkipResolutionForGraphWideOperation('GRAPH_QUERY', 'network-statistics'), true);
  assert.equal(shouldSkipResolutionForGraphWideOperation('GRAPH_QUERY', 'community-detection'), true);
  assert.equal(shouldSkipResolutionForGraphWideOperation('GRAPH_QUERY', 'graph-relationship-analysis'), true);
});

test('shouldSkipResolutionForGraphWideOperation never skips for an entity-seeking operation', () => {
  assert.equal(shouldSkipResolutionForGraphWideOperation('GRAPH_QUERY', 'entity-search'), false);
  assert.equal(shouldSkipResolutionForGraphWideOperation('ENTITY_QUERY', 'entity-search'), false);
});

test('shouldSkipResolutionForGraphWideOperation never skips on MIXED_QUERY (resolved entities can feed the scope)', () => {
  assert.equal(shouldSkipResolutionForGraphWideOperation('MIXED_QUERY', 'schema-analysis'), false);
});

const mention = (text: string, typeHints: string[] = []): ExtractedMention => ({
  text,
  span: { start: 0, end: text.length },
  typeHints,
  source: 'query',
});

test('applyIntentTypeHints fills only mentions with no type hints of their own', () => {
  const mentions = [mention('BRCA1'), mention('lung cancer', ['Disease'])];
  const result = applyIntentTypeHints(mentions, ['Gene']);
  assert.deepEqual(result[0].typeHints, ['Gene']);
  assert.deepEqual(result[1].typeHints, ['Disease']);
});

test('applyIntentTypeHints is a no-op when the intent requested no entity types', () => {
  const mentions = [mention('BRCA1')];
  const result = applyIntentTypeHints(mentions, []);
  assert.equal(result, mentions);
});
