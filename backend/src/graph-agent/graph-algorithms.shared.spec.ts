import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Graph from 'graphology';
import { allSimplePaths } from 'graphology-simple-path';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const sharedRoot = resolve(process.cwd(), '..', 'shared', 'graph-algorithms');

describe('shared graph algorithms', () => {
  it('runs shared path finding', async () => {
    const graph = new Graph({ multi: true, type: 'mixed', allowSelfLoops: true });
    graph.addNode('A', { label: 'A', nodeType: 'Gene' });
    graph.addNode('B', { label: 'B', nodeType: 'Protein' });
    graph.addNode('C', { label: 'C', nodeType: 'Pathway' });
    graph.addDirectedEdgeWithKey('A-B', 'A', 'B', { relation: 'REL' });
    graph.addDirectedEdgeWithKey('B-C', 'B', 'C', { relation: 'REL' });

    const { findAllPathsWithProvider } = await import(pathToFileURL(resolve(sharedRoot, 'path-finding', 'index.mjs')).href);
    const results = findAllPathsWithProvider(graph, 'A', 'C', { maxDepth: 3, maxPaths: 5, allSimplePaths }) as Array<{
      path: string[];
      length: number;
    }>;

    assert.equal(results.length, 1);
    assert.deepEqual(results[0]?.path, ['A', 'B', 'C']);
    assert.equal(results[0]?.length, 2);
  });

  it('runs shared DWPC', async () => {
    const graph = new Graph({ multi: true, type: 'mixed', allowSelfLoops: true });
    graph.addNode('A', { label: 'A', nodeType: 'Gene' });
    graph.addNode('B', { label: 'B', nodeType: 'Protein' });
    graph.addNode('C', { label: 'C', nodeType: 'Drug' });
    graph.addDirectedEdgeWithKey('A-B', 'A', 'B', { relation: 'REL', score: 0 });
    graph.addDirectedEdgeWithKey('B-C', 'B', 'C', { relation: 'REL', score: 0 });

    const { computeDWPCWithProvider } = await import(pathToFileURL(resolve(sharedRoot, 'dwpc', 'index.mjs')).href);
    const result = computeDWPCWithProvider(
      graph,
      { source: 'A', target: 'C', maxHops: 3, maxPaths: 10, timeout: 1000 },
      { allSimplePaths },
    ) as { pathCount: number; dwpcScore: number };

    assert.equal(result.pathCount, 1);
    assert.ok(result.dwpcScore > 0);
  });
});
