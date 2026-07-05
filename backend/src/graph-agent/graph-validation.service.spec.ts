import test from 'node:test';
import assert from 'node:assert/strict';
import { GraphValidationService } from './graph-validation.service';
import type { GraphAction, GraphEvidenceBundle, QueryIntentClassification, ResolvedEntity } from './graph-agent.types';

const service = new GraphValidationService();

const baseIntent: QueryIntentClassification = {
  primary: 'pathway-search',
  operation: 'pathway-search',
  requestedEntityTypes: ['Pathway'],
  allowContextFallback: true,
};

const baseResolved: ResolvedEntity[] = [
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

const baseEvidence: GraphEvidenceBundle = {
  query: 'Which pathways are related to ALS?',
  resolvedEntities: baseResolved,
  plan: [],
  items: [],
  insufficientEvidence: false,
  warnings: [],
  confidence: 0.8,
  confidenceLabel: 'high',
  provenanceHighlights: [],
  assessment: {
    confidence: 0.8,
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

function graphAction(nodes: Array<{ id: string; type: string }>, edges: Array<{ id: string; source: string; target: string }>): GraphAction {
  return {
    id: 'g1',
    type: 'load-subgraph',
    mode: 'merge',
    graph: {
      attributes: {},
      options: {
        type: 'mixed',
        multi: true,
        allowSelfLoops: true,
      },
      nodes: nodes.map((node) => ({
        key: node.id,
        attributes: {
          nodeType: node.type,
          typeName: node.type,
        },
      })),
      edges: edges.map((edge) => ({
        key: edge.id,
        source: edge.source,
        target: edge.target,
        attributes: {},
      })),
    },
    highlightNodeIds: nodes.map((node) => node.id),
  };
}

test('graph validation passes when seed and requested types are present', () => {
  const result = service.validate({
    evidence: baseEvidence,
    graphActions: [
      graphAction(
        [
          { id: 'als', type: 'Disease' },
          { id: 'p1', type: 'Pathway' },
        ],
        [{ id: 'e1', source: 'als', target: 'p1' }],
      ),
    ],
    resolvedEntities: baseResolved,
    intent: baseIntent,
  });

  assert.equal(result.passed, true);
  assert.equal(result.seedRetention, true);
  assert.equal(result.requestedTypeCoverage, 1);
});

test('graph validation fails when requested type coverage and seed retention are poor', () => {
  const result = service.validate({
    evidence: baseEvidence,
    graphActions: [
      graphAction(
        [
          { id: 'g1', type: 'Gene' },
          { id: 'g2', type: 'Gene' },
          { id: 'g3', type: 'Gene' },
          { id: 'g4', type: 'Gene' },
          { id: 'g5', type: 'Gene' },
          { id: 'g6', type: 'Gene' },
        ],
        [{ id: 'e1', source: 'g1', target: 'g2' }],
      ),
    ],
    resolvedEntities: baseResolved,
    intent: baseIntent,
  });

  assert.equal(result.passed, false);
  assert.equal(result.seedRetention, false);
  assert.equal(result.requestedTypeCoverage, 0);
  assert.ok(result.reasons.length >= 1);
});
