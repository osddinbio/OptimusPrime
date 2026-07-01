import type Graph from 'graphology';
import { allSimplePaths } from 'graphology-simple-path';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';
import {
  computeDWPCWithProvider,
  estimatePathCount as estimatePathCountShared,
} from '../../../../shared/graph-algorithms/dwpc/index.mjs';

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

/**
 * Compute DWPC between source and target nodes by discovering metapaths
 */
export function computeDWPC(graph: Graph<NodeAttributes, EdgeAttributes>, options: DWPCOptions): DWPCResult {
  return computeDWPCWithProvider(graph, options, { allSimplePaths }) as DWPCResult;
}

/**
 * Estimate the number of paths (used for optimization decisions)
 */
export function estimatePathCount(graph: Graph<NodeAttributes, EdgeAttributes>, metapath: string[]): number {
  return estimatePathCountShared(graph, metapath);
}
