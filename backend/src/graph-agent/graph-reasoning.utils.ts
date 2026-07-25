export type GraphSetOperation = 'intersection' | 'union' | 'difference';

export function scoreGraphEvidence(params: {
  supportCount?: number;
  graphConnectivity?: number;
  provenanceCount?: number;
  evidenceCount?: number;
  relationshipConfidence?: number;
  pathwayFrequency?: number;
  diseaseFrequency?: number;
  drugEvidence?: number;
  graphCentrality?: number;
  publicationScore?: number;
}) {
  const supportCount = Math.max(0, params.supportCount ?? 0);
  const graphConnectivity = clampUnit(params.graphConnectivity ?? 0);
  const provenanceCount = Math.max(0, params.provenanceCount ?? 0);
  const evidenceCount = Math.max(0, params.evidenceCount ?? 0);
  const relationshipConfidence = clampUnit(params.relationshipConfidence ?? 0);
  const pathwayFrequency = clampUnit(params.pathwayFrequency ?? 0);
  const diseaseFrequency = clampUnit(params.diseaseFrequency ?? 0);
  const drugEvidence = clampUnit(params.drugEvidence ?? 0);
  const graphCentrality = clampUnit(params.graphCentrality ?? 0);
  const publicationScore = clampUnit(params.publicationScore ?? 0);
  const supportStrength = Math.min(1, supportCount / 3);
  const evidenceStrength = Math.min(1, evidenceCount / 6);
  // ponytail: calibrated from sampled Optimus edges; rel.score is usually 0 and provenance usually 1,
  // so both only help as tie-breakers until the graph carries denser edge evidence.
  const provenanceStrength = Math.min(1, Math.max(0, provenanceCount - 1) / 3);
  const confidenceStrength = relationshipConfidence > 0 ? relationshipConfidence : 0;

  const weighted =
    supportStrength * 0.34 +
    graphConnectivity * 0.28 +
    evidenceStrength * 0.14 +
    provenanceStrength * 0.06 +
    confidenceStrength * 0.06 +
    pathwayFrequency * 0.05 +
    diseaseFrequency * 0.05 +
    drugEvidence * 0.04 +
    graphCentrality * 0.04 +
    publicationScore * 0.02;

  return Number(Math.min(0.99, 0.32 + weighted * 0.62).toFixed(4));
}

function clampUnit(value: number) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, value));
}
