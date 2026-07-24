import { toUndirected } from 'graphology-operators';
import type { AbstractGraph } from 'graphology-types';
import { toast } from 'sonner';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';

function hslToHex(h: number, s: number, l: number) {
  l /= 100;
  const a = (s * Math.min(l, 1 - l)) / 100;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function runLouvainCommunityDetection(
  graph: AbstractGraph<NodeAttributes, EdgeAttributes>,
  options: { resolution?: number; weighted?: boolean; minCommunitySize?: number } = {},
  providers: {
    toUndirected: typeof toUndirected;
    runDetailedLouvain: (undirectedGraph: unknown, options: Record<string, unknown>) => {
      modularity: number;
      communities: Record<string, string | number>;
    };
  },
) {
  const { resolution = 1, weighted = false, minCommunitySize = 5 } = options;
  const { toUndirected, runDetailedLouvain } = providers;

  const undirectedGraph = toUndirected(graph, (currentAttr, nextAttr) => {
    if (weighted && currentAttr.score && nextAttr.score) {
      return {
        ...currentAttr,
        score: currentAttr.score + nextAttr.score,
      };
    }
    return currentAttr;
  });

  const result = runDetailedLouvain(undirectedGraph, {
    resolution: +resolution,
    getEdgeWeight: weighted ? 'score' : null,
  });

  const communityMap: Record<
    string,
    { communityId: string; name: string; color: string; nodeIds: string[] }
  > = {};
  let count = 0;

  for (const [nodeId, communityId] of Object.entries(result.communities)) {
    const communityKey = String(communityId);
    if (!communityMap[communityKey]) {
      const colorIndex = count + 1;
      communityMap[communityKey] = {
        communityId: communityKey,
        name: `Community ${colorIndex}`,
        color: hslToHex(colorIndex * 137.508, 75, 50),
        nodeIds: [],
      };
      count++;
    }
    communityMap[communityKey].nodeIds.push(nodeId);
  }

  return {
    modularity: Number(result.modularity),
    communities: Object.values(communityMap).filter((community) => community.nodeIds.length >= +minCommunitySize),
  };
}

/**
 * Apply Leiden clustering to knowledge graph
 * Uses graphology-communities-louvain for local clustering
 */
export async function applyLeidenClustering(
  graph: AbstractGraph<NodeAttributes, EdgeAttributes>,
  resolution = 1.0,
  weighted = false,
  minCommunitySize = 5,
) {
  try {
    const louvain = await import('graphology-communities-louvain').then(lib => lib.default);
    const res = runLouvainCommunityDetection(
      graph,
      { resolution, weighted, minCommunitySize },
      {
        toUndirected,
        runDetailedLouvain: (undirectedGraph: unknown, options: Record<string, unknown>) =>
          louvain.detailed(undirectedGraph as never, options),
      },
    ) as {
      communities: Array<{ communityId: string; name: string; color: string; nodeIds: string[] }>;
      modularity: number;
    };

    const communitiesData: Record<string, string[]> = {};
    for (const community of res.communities) {
      for (const node of community.nodeIds) {
        if (graph.hasNode(node)) {
          graph.setNodeAttribute(node, 'color', community.color);
          graph.setNodeAttribute(node, 'community', community.name);
        }
      }
      communitiesData[community.communityId] = community.nodeIds;
    }

    const filteredCount = res.communities.length;
    if (filteredCount > 100) {
      toast.error('Too many communities detected', {
        description: 'Increase minimum community size or decrease resolution',
        cancel: { label: 'Close', onClick() {} },
      });
    } else {
      toast.success('Leiden clustering completed', {
        description: `${filteredCount} communities (modularity: ${res.modularity.toFixed(3)})`,
      });
    }

    return { communities: communitiesData, modularity: res.modularity };
  } catch (error) {
    console.error('Leiden error:', error);
    toast.error('Failed to run Leiden clustering', {
      description: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
}
