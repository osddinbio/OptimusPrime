import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMetaPathSequences, scoreGraphEvidence } from './graph-reasoning.utils';

test('scoreGraphEvidence rewards stronger supported evidence', () => {
  const weak = scoreGraphEvidence({
    supportCount: 1,
    graphConnectivity: 0.25,
    provenanceCount: 1,
    evidenceCount: 1,
    relationshipConfidence: 0.2,
  });
  const strong = scoreGraphEvidence({
    supportCount: 4,
    graphConnectivity: 1,
    provenanceCount: 8,
    evidenceCount: 6,
    relationshipConfidence: 0.9,
    graphCentrality: 0.5,
  });

  assert.ok(strong > weak);
  assert.ok(strong <= 0.99);
});

test('scoreGraphEvidence favors support and connectivity over sparse score/provenance signals', () => {
  const supportDriven = scoreGraphEvidence({
    supportCount: 3,
    graphConnectivity: 1,
    provenanceCount: 1,
    evidenceCount: 4,
    relationshipConfidence: 0,
  });
  const metadataDriven = scoreGraphEvidence({
    supportCount: 1,
    graphConnectivity: 0.34,
    provenanceCount: 4,
    evidenceCount: 1,
    relationshipConfidence: 1,
  });

  assert.ok(supportDriven > metadataDriven);
});

test('buildMetaPathSequences expands pathway and drug intents into reusable metapaths', () => {
  const sequences = buildMetaPathSequences({
    query: 'Find druggable pathways and therapeutic mechanisms for ALS',
    requestedEntityTypes: ['Drug', 'Pathway'],
    seedTypes: ['Disease'],
  });

  assert.ok(sequences.some((sequence) => sequence.join('>') === 'Gene>Drug'));
  assert.ok(sequences.some((sequence) => sequence.join('>') === 'Gene>Pathway'));
  assert.ok(sequences.some((sequence) => sequence.join('>') === 'Protein>BiologicalProcess>Drug'));
});
