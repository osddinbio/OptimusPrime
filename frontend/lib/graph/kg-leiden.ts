import { toUndirected } from 'graphology-operators';
import type { AbstractGraph } from 'graphology-types';
import { toast } from 'sonner';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';
import { runLouvainCommunityDetection } from '../../../shared/graph-algorithms/leiden/index.mjs';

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
