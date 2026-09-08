/**
 * Knowledge Graph metadata store.
 *
 * The Sigma graph used to be the canonical home for node metadata: the backend's serializeGraph()
 * spreads `...node.properties` straight into graphology node attributes, so every node object
 * carried its aliases, source arrays and `extra` blob (transcripts, exons, function descriptions).
 * Sigma shallow-copies the whole attribute object per node on every indexation and retains it in
 * nodeDataCache, and graph.export() deep-copies it again on every IndexedDB write.
 *
 * This module moves the heavy fields into a plain store map that no render path touches, while
 * `getNodeMetadata` / `getEdgeMetadata` keep returning the complete record - so the tool layer,
 * the details panels, search and export lose nothing.
 */

import type Graph from 'graphology';
import { useKGStore } from '../hooks/use-kg-store';
import type { EdgeAttributes, NodeAttributes } from '../interface';
import type { SerializedGraphPayload } from '../optimuskg';

export type NodeMetadata = Record<string, unknown>;
export type EdgeMetadata = Record<string, unknown>;

/**
 * Node attribute keys relocated out of the graph.
 *
 * Deliberately a denylist of the known-heavy fields rather than an allowlist of render keys:
 * every scalar a component might read off the graph today (symbol, name, typeName, degree, ...)
 * keeps working untouched, and these seven are where essentially all of the bytes live.
 */
export const HEAVY_NODE_KEYS = [
  'aliases',
  'sourceIds',
  'sourceNames',
  'sourceDirect',
  'sourceIndirect',
  'searchTerms',
  'extra',
] as const;

/** Edge attribute keys relocated out of the graph. See HEAVY_NODE_KEYS. */
export const HEAVY_EDGE_KEYS = ['sourceDirect', 'sourceIndirect', 'details'] as const;

function extractHeavy(
  attributes: Record<string, unknown>,
  heavyKeys: readonly string[],
): { light: Record<string, unknown>; heavy: Record<string, unknown> | null } {
  let heavy: Record<string, unknown> | null = null;
  let light = attributes;

  for (const key of heavyKeys) {
    if (!(key in attributes) || attributes[key] === undefined) continue;
    if (heavy === null) {
      heavy = {};
      light = { ...attributes };
    }
    heavy[key] = attributes[key];
    delete light[key];
  }

  return { light, heavy };
}

/**
 * Split a backend payload into a lean render payload plus the metadata maps.
 * The metadata record keeps the *full* set of properties (heavy fields and the scalars that stay
 * on the graph), so it is a complete canonical record on its own.
 */
export function splitGraphPayload(payload: SerializedGraphPayload): {
  renderPayload: SerializedGraphPayload;
  nodeMetadata: Record<string, NodeMetadata>;
  edgeMetadata: Record<string, EdgeMetadata>;
} {
  const nodeMetadata: Record<string, NodeMetadata> = {};
  const edgeMetadata: Record<string, EdgeMetadata> = {};

  const nodes = payload.nodes.map(node => {
    const { light, heavy } = extractHeavy(node.attributes, HEAVY_NODE_KEYS);
    if (heavy) nodeMetadata[node.key] = { ...node.attributes };
    return heavy ? { ...node, attributes: light } : node;
  });

  const edges = payload.edges.map(edge => {
    const { light, heavy } = extractHeavy(edge.attributes, HEAVY_EDGE_KEYS);
    if (heavy) edgeMetadata[edge.key] = { ...edge.attributes };
    return heavy ? { ...edge, attributes: light } : edge;
  });

  return { renderPayload: { ...payload, nodes, edges }, nodeMetadata, edgeMetadata };
}

/** Merge freshly split metadata into the store (used by both replace and merge loads). */
export function mergeMetadata(
  nodeMetadata: Record<string, NodeMetadata>,
  edgeMetadata: Record<string, EdgeMetadata>,
): void {
  useKGStore.setState(state => ({
    nodeMetadata: { ...state.nodeMetadata, ...nodeMetadata },
    edgeMetadata: { ...state.edgeMetadata, ...edgeMetadata },
  }));
}

/**
 * The complete record for a node: store metadata layered over whatever is still on the graph.
 *
 * The graph fallback is what makes this safe to adopt incrementally - a graph loaded from an
 * older IndexedDB record, or from a code path that has not been migrated, still resolves every
 * field, just from the graph instead of the store.
 */
export function getNodeMetadata(
  nodeId: string,
  graph?: Graph<NodeAttributes, EdgeAttributes> | null,
): NodeMetadata | undefined {
  const stored = useKGStore.getState().nodeMetadata[nodeId];
  const attributes = graph?.hasNode(nodeId) ? graph.getNodeAttributes(nodeId) : undefined;

  if (!stored) return attributes ? { ...attributes } : undefined;
  return { ...attributes, ...stored };
}

/** Edge equivalent of getNodeMetadata. */
export function getEdgeMetadata(
  edgeId: string,
  graph?: Graph<NodeAttributes, EdgeAttributes> | null,
): EdgeMetadata | undefined {
  const stored = useKGStore.getState().edgeMetadata[edgeId];
  const attributes = graph?.hasEdge(edgeId) ? graph.getEdgeAttributes(edgeId) : undefined;

  if (!stored) return attributes ? { ...attributes } : undefined;
  return { ...attributes, ...stored };
}
