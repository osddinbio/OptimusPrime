import type Graph from 'graphology';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';

export interface GraphSelection {
  nodeIds: string[];
  edgeIds: string[];
}

export function normalizeGraphSelection(
  graph: Graph<NodeAttributes, EdgeAttributes>,
  selection: Partial<GraphSelection>,
): GraphSelection {
  const nodeIds = Array.from(new Set(selection.nodeIds ?? [])).filter(
    (nodeId) => graph.hasNode(nodeId) && graph.getNodeAttribute(nodeId, 'hidden') !== true,
  );
  const edgeIds = Array.from(new Set(selection.edgeIds ?? [])).filter(
    (edgeId) => graph.hasEdge(edgeId) && graph.getEdgeAttribute(edgeId, 'hidden') !== true,
  );

  return { nodeIds, edgeIds };
}
