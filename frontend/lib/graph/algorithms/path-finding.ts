import type Graph from 'graphology';
import { allSimplePaths } from 'graphology-simple-path';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';
import {
  findAllPathsWithProvider,
  findPathWithMetapath as findPathWithMetapathShared,
} from '../../../../shared/graph-algorithms/path-finding/index.mjs';

/**
 * Path Finding Utilities for Knowledge Graphs
 * Uses graphology-simple-path for finding all simple paths
 */

export interface PathResult {
  path: string[];
  labels: string[];
  length: number;
  nodeTypes: string[];
  exists: boolean;
}

/**
 * Find all simple paths between two nodes using graphology-simple-path
 * Returns paths sorted by length (shortest first)
 */
export function findAllPaths(
  graph: Graph<NodeAttributes, EdgeAttributes>,
  source: string,
  target: string,
  maxDepth = 5,
  maxPaths = 1000,
): PathResult[] {
  return findAllPathsWithProvider(graph, source, target, { maxDepth, maxPaths, allSimplePaths }) as PathResult[];
}

/**
 * Find path with specific node type constraints (metapath matching)
 */
export function findPathWithMetapath(
  graph: Graph<NodeAttributes, EdgeAttributes>,
  source: string,
  target: string,
  metapath: string[],
  maxPaths = 10,
): PathResult[] {
  return findPathWithMetapathShared(graph, source, target, metapath, { maxPaths }) as PathResult[];
}
