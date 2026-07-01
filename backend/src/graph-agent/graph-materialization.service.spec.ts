import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GraphMaterializationService } from './graph-materialization.service';

describe('GraphMaterializationService', () => {
  it('materializes serialized graphs into graphology graphs', () => {
    const service = new GraphMaterializationService({} as never, {} as never);
    const graph = service.materializeGraph({
      attributes: {},
      options: { type: 'mixed', multi: true, allowSelfLoops: true },
      nodes: [
        { key: 'A', attributes: { label: 'Node A', nodeType: 'Gene' } },
        { key: 'B', attributes: { label: 'Node B', nodeType: 'Pathway' } },
      ],
      edges: [
        {
          key: 'A-B',
          source: 'A',
          target: 'B',
          attributes: { relation: 'ASSOCIATED_WITH' },
        },
      ],
    });

    assert.equal(graph.order, 2);
    assert.equal(graph.size, 1);
    assert.equal(graph.getNodeAttribute('A', 'label'), 'Node A');
  });
});
