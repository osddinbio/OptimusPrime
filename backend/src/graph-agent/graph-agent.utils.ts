import neo4j, { type Node as Neo4jNode, type Relationship as Neo4jRelationship } from 'neo4j-driver';
import type { ExtractedMention, GraphAgentUIMessage, QueryCategory, QueryIntentClassification } from './graph-agent.types';
import type { SerializedGraphPayload } from '@/optimuskg/optimuskg.service';

// Operations that only ever analyze the already-selected/visible graph scope
// (retrieval-planning-agent.service.ts's schema-analysis / graph-relationship-analysis /
// network-statistics / community-detection branches) - never a resolved entity anchor -
// and only when the route is a plain GRAPH_QUERY, not MIXED_QUERY where resolved
// entities can still feed the analysis scope.
const GRAPH_WIDE_OPERATIONS = new Set<QueryIntentClassification['operation']>([
  'schema-analysis',
  'graph-relationship-analysis',
  'network-statistics',
  'community-detection',
]);

export function shouldSkipResolutionForGraphWideOperation(
  queryCategory: QueryCategory,
  operation: QueryIntentClassification['operation'],
): boolean {
  return queryCategory === 'GRAPH_QUERY' && GRAPH_WIDE_OPERATIONS.has(operation);
}

/**
 * Mentions without their own type hints (extraction couldn't tell what kind of entity they
 * are) fall back to the classified intent's requestedEntityTypes, so resolution's candidate
 * ranking (matchesType below) has something to work with instead of matching on text alone.
 */
export function applyIntentTypeHints(mentions: ExtractedMention[], requestedEntityTypes: string[]): ExtractedMention[] {
  if (requestedEntityTypes.length === 0) {
    return mentions;
  }
  return mentions.map((mention) =>
    mention.typeHints.length > 0 ? mention : { ...mention, typeHints: requestedEntityTypes },
  );
}

export function toNumber(value: unknown): number {
  if (neo4j.isInt(value)) {
    return value.toNumber();
  }

  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function parseJsonRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function compactRecord(record: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

export function serializeGraphFromRecords(
  nodes: Neo4jNode[],
  relationships: Neo4jRelationship[],
  attributes: Record<string, unknown> = {},
): SerializedGraphPayload {
  const uniqueNodes = new Map<string, Neo4jNode>();
  for (const node of nodes) {
    uniqueNodes.set(String(node.properties.id), node);
  }

  const uniqueRelationships = new Map<string, Neo4jRelationship>();
  for (const relationship of relationships) {
    const edgeId = String(relationship.properties.edgeKey ?? relationship.elementId);
    uniqueRelationships.set(edgeId, relationship);
  }

  return {
    attributes: {
      source: 'OptimusKG',
      generatedAt: new Date().toISOString(),
      ...attributes,
    },
    options: {
      type: 'mixed',
      multi: true,
      allowSelfLoops: true,
    },
    nodes: [...uniqueNodes.values()].map((node) => {
      const props = node.properties as Record<string, unknown>;
      return {
        key: String(props.id),
        attributes: compactRecord({
          ID: String(props.id),
          label: String(props.displayName ?? props.name ?? props.symbol ?? props.id),
          nodeType: String(props.typeName ?? props.typeCode ?? 'Entity'),
          typeCode: typeof props.typeCode === 'string' ? props.typeCode : undefined,
          description: typeof props.description === 'string' ? props.description : undefined,
          symbol: typeof props.symbol === 'string' ? props.symbol : undefined,
          aliases: parseStringArray(props.searchTerms),
          extra: parseJsonRecord(props.extraJson),
          ...props,
        }),
      };
    }),
    edges: [...uniqueRelationships.values()].map((relationship) => {
      const props = relationship.properties as Record<string, unknown>;
      return {
        key: String(props.edgeKey ?? relationship.elementId),
        source: String(props.fromId),
        target: String(props.toId),
        undirected: Boolean(props.undirected),
        attributes: compactRecord({
          relation: relationship.type,
          label: relationship.type,
          edgeType: relationship.type,
          labelCode: typeof props.labelCode === 'string' ? props.labelCode : undefined,
          sourceDirect: parseStringArray(props.sourceDirect),
          sourceIndirect: parseStringArray(props.sourceIndirect),
          details: parseJsonRecord(props.propertiesJson),
          ...props,
        }),
      };
    }),
  };
}

/** Sort [label, count] entries by count desc, then label asc - the tie-break used everywhere counts get ranked. */
export function compareCountEntriesDesc([labelA, countA]: [string, number], [labelB, countB]: [string, number]) {
  return countB - countA || labelA.localeCompare(labelB);
}

/**
 * The richest per-node biological text (e.g. UniProt/OpenTargets function summaries) lives in the
 * raw `extra` JSON blob, not the flat properties most callers read - surface it in one shared place
 * so every consumer (evidence summaries, graph-analysis narration, LLM prompts) can use it.
 */
export function extractFunctionDescription(properties: Record<string, unknown>): string {
  const extra = properties.extra;
  if (!extra || typeof extra !== 'object') {
    return '';
  }
  const descriptions = (extra as Record<string, unknown>).function_descriptions;
  if (!Array.isArray(descriptions)) {
    return '';
  }
  return descriptions.find((value): value is string => typeof value === 'string' && value.trim().length > 0) ?? '';
}

export function normalizeNodeType(value: string) {
  return value.trim().toLowerCase();
}

export function matchesType(typeName: string, hints: string[]) {
  if (hints.length === 0) {
    return true;
  }

  const normalized = normalizeNodeType(typeName);
  return hints.some((hint) => normalized.includes(normalizeNodeType(hint)));
}

export function extractLatestUserText(messages: GraphAgentUIMessage[] | undefined) {
  if (!messages?.length) {
    return '';
  }

  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  if (!lastUserMessage) {
    return '';
  }

  return lastUserMessage.parts
    .filter((part): part is Extract<(typeof lastUserMessage.parts)[number], { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

export function createStepId(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}
