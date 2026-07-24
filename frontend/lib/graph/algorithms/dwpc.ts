import type Graph from 'graphology';
import { allSimplePaths } from 'graphology-simple-path';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';

/**
 * DWPC (Degree-Weighted Path Count) Algorithm
 *
 * Measures connectivity between two nodes by counting paths of a specified metapath type
 * in a heterogeneous network. Each path is weighted by the degrees of intermediate nodes,
 * where degree refers only to edges of the same type as in the metapath.
 *
 * Formula: DWPC(s,t) = Σ paths p [ Π i∈p (d_i)^(-w) ]
 * where d_i is the metapath-specific degree of node i, and w is the damping factor.
 *
 * Reference: https://doi.org/10.1371/journal.pcbi.1004259
 */

export interface DWPCOptions {
  source: string;
  target: string;
  maxHops: number; // Maximum path length to search
  damping?: number; // Default: 0.4
  maxPaths?: number; // Limit paths to prevent explosion (default: 10000)
  timeout?: number; // Milliseconds (default: 30000)
}

export interface DWPCResult {
  dwpcScore: number;
  pathCount: number;
  paths: Array<{
    nodes: string[];
    labels: string[];
    weight: number;
    nodeTypes: string[];
  }>;
  allMetapaths: string[][]; // All unique metapaths found
  damping: number;
  timedOut: boolean;
  minHopsNeeded?: number; // If no paths found within maxHops
}

function computeMetapathDegrees(graph: Graph<NodeAttributes, EdgeAttributes>, metapath: string[]) {
  const degrees = new Map<string, number>();
  const metapathTypes = new Set(metapath);

  graph.forEachNode((node, attributes) => {
    const nodeType = attributes.nodeType;
    if (!nodeType || !metapathTypes.has(nodeType)) {
      degrees.set(node, 0);
      return;
    }

    let degree = 0;
    try {
      const neighbors = graph.neighbors(node);
      for (const neighbor of neighbors) {
        const neighborType = graph.getNodeAttribute(neighbor, 'nodeType');
        if (neighborType && metapathTypes.has(neighborType)) {
          degree++;
        }
      }
    } catch {
      degree = 0;
    }

    degrees.set(node, degree);
  });

  return degrees;
}

function computePathWeight(path: string[], metapathDegrees: Map<string, number>, damping: number) {
  let weight = 1;

  for (let i = 1; i < path.length - 1; i++) {
    const node = path[i];
    const degree = metapathDegrees.get(node) || 1;
    if (degree === 0) {
      return 0;
    }
    weight *= degree ** -damping;
  }

  return weight;
}

/**
 * Compute DWPC between source and target nodes by discovering metapaths
 */
export function computeDWPC(graph: Graph<NodeAttributes, EdgeAttributes>, options: DWPCOptions): DWPCResult {
  const { source, target, maxHops, damping = 0.4, maxPaths = 10000, timeout = 30000 } = options;

  if (!graph.hasNode(source)) {
    throw new Error(`Source node "${source}" not found in graph`);
  }
  if (!graph.hasNode(target)) {
    throw new Error(`Target node "${target}" not found in graph`);
  }
  if (maxHops < 2) {
    throw new Error('Maximum hops must be at least 2');
  }

  const startTime = Date.now();
  let timedOut = false;
  const discoveredPaths = allSimplePaths(graph, source, target, { maxDepth: maxHops });

  if (discoveredPaths.length === 0) {
    let minHopsNeeded = maxHops + 1;
    for (let hops = maxHops + 1; hops <= maxHops + 3; hops++) {
      const testPaths = allSimplePaths(graph, source, target, { maxDepth: hops });
      if (testPaths.length > 0) {
        minHopsNeeded = testPaths[0].length - 1;
        break;
      }
    }

    return {
      dwpcScore: 0,
      pathCount: 0,
      paths: [],
      allMetapaths: [],
      damping,
      timedOut: false,
      minHopsNeeded,
    };
  }

  const metapathSet = new Set<string>();
  const pathsWithMetapaths: Array<{ nodes: string[]; nodeTypes: string[] }> = [];

  for (const path of discoveredPaths.slice(0, maxPaths)) {
    if (Date.now() - startTime > timeout) {
      timedOut = true;
      break;
    }

    const nodeTypes = path.map((node) => graph.getNodeAttribute(node, 'nodeType') || 'Unknown');
    metapathSet.add(nodeTypes.join('|'));
    pathsWithMetapaths.push({ nodes: path, nodeTypes });
  }

  const allMetapaths = Array.from(metapathSet).map((metapath) => metapath.split('|'));
  const primaryMetapath = allMetapaths[0] || [];
  const metapathDegrees = computeMetapathDegrees(graph, primaryMetapath);

  const pathsWithWeights = pathsWithMetapaths.map(({ nodes, nodeTypes }) => ({
    nodes,
    labels: nodes.map((node) => graph.getNodeAttribute(node, 'label') || node),
    nodeTypes,
    weight: computePathWeight(nodes, metapathDegrees, damping),
  }));

  return {
    dwpcScore: pathsWithWeights.reduce((sum, path) => sum + path.weight, 0),
    pathCount: pathsWithWeights.length,
    paths: pathsWithWeights,
    allMetapaths,
    damping,
    timedOut,
  };
}

/**
 * Estimate the number of paths (used for optimization decisions)
 */
export function estimatePathCount(graph: Graph<NodeAttributes, EdgeAttributes>, metapath: string[]): number {
  if (metapath.length < 2) {
    return 0;
  }

  const typeDegrees: Record<string, number[]> = {};

  graph.forEachNode((node, attributes) => {
    const nodeType = attributes.nodeType;
    if (!nodeType || !metapath.includes(nodeType)) {
      return;
    }

    if (!typeDegrees[nodeType]) {
      typeDegrees[nodeType] = [];
    }

    try {
      typeDegrees[nodeType].push(graph.neighbors(node).length);
    } catch {
      typeDegrees[nodeType].push(0);
    }
  });

  let avgDegree = 0;
  let count = 0;

  for (const degrees of Object.values(typeDegrees)) {
    if (degrees.length === 0) {
      continue;
    }
    avgDegree += degrees.reduce((a, b) => a + b, 0) / degrees.length;
    count++;
  }

  if (count === 0) {
    return 0;
  }

  avgDegree /= count;
  return avgDegree ** (metapath.length - 1);
}
