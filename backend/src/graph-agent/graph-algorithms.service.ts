import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { allSimplePaths } from 'graphology-simple-path';
import louvain from 'graphology-communities-louvain';
import { toUndirected } from 'graphology-operators';
import { AlgorithmService } from '@/algorithm/algorithm.service';
import { RedisService } from '@/redis/redis.service';
import type { SerializedGraphPayload } from '@/optimuskg/optimuskg.service';
import type { GraphAction, GraphEvidenceItem } from './graph-agent.types';
import { GraphMaterializationService } from './graph-materialization.service';
import { compareCountEntriesDesc } from './graph-agent.utils';

interface GraphAlgorithmResult {
  items: GraphEvidenceItem[];
  graph?: SerializedGraphPayload;
  highlightNodeIds?: string[];
  graphActions?: GraphAction[];
  warnings?: string[];
}

interface CommunityRecord {
  communityId: string;
  name: string;
  color: string;
  nodeIds: string[];
  size: number;
}

const CACHE_TTL_SECONDS = 300;
const MAX_DWPC_CANDIDATES = 40;

@Injectable()
export class GraphAlgorithmsService {
  constructor(
    private readonly graphMaterializationService: GraphMaterializationService,
    private readonly algorithmService: AlgorithmService,
    private readonly redisService: RedisService,
  ) {}

  async runCommunityAnalysis(
    params: Record<string, unknown>,
    currentGraph?: SerializedGraphPayload,
  ): Promise<GraphAlgorithmResult> {
    const cacheKey = this.buildCacheKey('community-analysis', params, currentGraph);
    const cached = await this.readCache(cacheKey);
    if (cached) {
      return cached;
    }

    const title = String(params.title ?? 'Detected communities');
    const focusTypes = ((params.focusTypes as string[] | undefined) ?? []).map((value) => value.toLowerCase());
    const graphName = typeof params.graphName === 'string' ? params.graphName : undefined;

    if (graphName) {
      const gdsResult = await this.algorithmService.leiden(
        graphName,
        Number(params.resolution ?? 1),
        Boolean(params.weighted ?? false),
        Number(params.minCommunitySize ?? 5),
      );

      if (!gdsResult) {
        return { items: [], warnings: [`Projected graph "${graphName}" is not available for Leiden.`] };
      }

      const communities = Object.entries(gdsResult.communities ?? {}).map(([communityId, value]) => ({
        communityId,
        name: String((value as { name?: string }).name ?? communityId),
        color: String((value as { color?: string }).color ?? '#888888'),
        nodeIds: ((value as { genes?: string[] }).genes ?? []).slice(0, 200),
        size: ((value as { genes?: string[] }).genes ?? []).length,
      }));

      const result: GraphAlgorithmResult = {
        items: [
          {
            id: `community-analysis-${Date.now()}`,
            kind: 'query',
            title,
            summary: `Detected ${communities.length} projected communities with modularity ${gdsResult.modularity}.`,
            score: 0.9,
            nodeIds: communities.flatMap((community) => community.nodeIds).slice(0, 200),
            edgeIds: [],
            metadata: {
              algorithm: 'neo4j-gds-leiden',
              graphName,
              modularity: Number(gdsResult.modularity),
              communities: communities.slice(0, 12),
            },
          },
        ],
        highlightNodeIds: communities.flatMap((community) => community.nodeIds.slice(0, 2)).slice(0, 24),
      };
      await this.writeCache(cacheKey, result);
      return result;
    }

    const serializedGraph = await this.graphMaterializationService.resolveSerializedGraph({
      graph: currentGraph ?? (params.graph as SerializedGraphPayload | undefined),
      nodeIds: (params.nodeIds as string[] | undefined) ?? [],
      edgeIds: (params.edgeIds as string[] | undefined) ?? [],
      seedNodeIds: (params.nodeIds as string[] | undefined) ?? [],
      hops: Number(params.hops ?? 2),
      maxNodes: Number(params.maxNodes ?? 220),
      degreeLimit: Number(params.degreeLimit ?? 18),
    });

    if (!serializedGraph || serializedGraph.nodes.length === 0) {
      return { items: [], warnings: ['No bounded graph slice was available for community analysis.'] };
    }

    const graph = this.graphMaterializationService.materializeGraph(serializedGraph);
    const { runLouvainCommunityDetection } = await this.loadSharedModule('leiden/index.mjs');
    const algorithmResult = runLouvainCommunityDetection(
      graph,
      {
        resolution: Number(params.resolution ?? 1),
        weighted: Boolean(params.weighted ?? false),
        minCommunitySize: Number(params.minCommunitySize ?? 3),
      },
      {
        toUndirected,
        runDetailedLouvain: (undirectedGraph: unknown, options: Record<string, unknown>) =>
          louvain.detailed(undirectedGraph as never, options),
      },
    ) as { modularity: number; communities: CommunityRecord[] };

    const communities = algorithmResult.communities
      .map((community) => ({
        ...community,
        dominantTypes: this.computeDominantTypes(graph, community.nodeIds),
        labels: community.nodeIds
          .slice(0, 6)
          .map((nodeId) => String(graph.getNodeAttribute(nodeId, 'label') ?? nodeId)),
      }))
      .filter(
        (community) => focusTypes.length === 0 || community.dominantTypes.some((type) => focusTypes.includes(type.toLowerCase())),
      );

    const result: GraphAlgorithmResult =
      communities.length === 0
        ? {
            items: [],
            graph: serializedGraph,
            warnings: ['No communities matched the requested type focus.'],
          }
        : {
            items: [
              {
                id: `community-analysis-${Date.now()}`,
                kind: 'query',
                title,
                summary: `Detected ${communities.length} bounded communities with modularity ${algorithmResult.modularity.toFixed(3)}.`,
                score: 0.85,
                nodeIds: serializedGraph.nodes.map((node) => node.key),
                edgeIds: serializedGraph.edges.map((edge) => edge.key),
                metadata: {
                  algorithm: 'graphology-louvain',
                  modularity: Number(algorithmResult.modularity.toFixed(4)),
                  communities: communities.slice(0, 12),
                },
              },
              ...communities.slice(0, 8).map((community, index) => ({
                id: `community-analysis-detail-${index}`,
                kind: 'query' as const,
                title: community.name,
                summary: `${community.name} contains ${community.size} nodes dominated by ${community.dominantTypes.join(', ') || 'mixed types'}. Example nodes: ${community.labels.join(', ') || 'none available'}.`,
                score: 0.76,
                nodeIds: community.nodeIds.slice(0, 60),
                edgeIds: serializedGraph.edges
                  .filter((edge) => community.nodeIds.includes(edge.source) && community.nodeIds.includes(edge.target))
                  .slice(0, 80)
                  .map((edge) => edge.key),
                metadata: {
                  algorithm: 'graphology-louvain',
                  color: community.color,
                  size: community.size,
                  dominantTypes: community.dominantTypes,
                },
              })),
            ],
            graph: serializedGraph,
            highlightNodeIds: communities.flatMap((community) => community.nodeIds.slice(0, 2)).slice(0, 24),
            graphActions: communities.length
              ? [
                  {
                    id: `community-analysis-focus-${Date.now()}`,
                    type: 'focus-nodes',
                    nodeIds: communities[0]?.nodeIds.slice(0, 32) ?? [],
                  },
                ]
              : [],
          };

    await this.writeCache(cacheKey, result);
    return result;
  }

  async runDwpcAnalysis(
    params: Record<string, unknown>,
    currentGraph?: SerializedGraphPayload,
  ): Promise<GraphAlgorithmResult> {
    const cacheKey = this.buildCacheKey('dwpc-analysis', params, currentGraph);
    const cached = await this.readCache(cacheKey);
    if (cached) {
      return cached;
    }

    const serializedGraph = await this.graphMaterializationService.resolveSerializedGraph({
      graph: currentGraph ?? (params.graph as SerializedGraphPayload | undefined),
      nodeIds: (params.nodeIds as string[] | undefined) ?? [],
      seedNodeIds: (params.nodeIds as string[] | undefined) ?? [],
      hops: Number(params.hops ?? 2),
      maxNodes: Number(params.maxNodes ?? 180),
      degreeLimit: Number(params.degreeLimit ?? 18),
      nodeTypes: (params.targetTypes as string[] | undefined) ?? [],
    });

    if (!serializedGraph || serializedGraph.nodes.length === 0) {
      return { items: [], warnings: ['No bounded graph slice was available for DWPC analysis.'] };
    }

    const graph = this.graphMaterializationService.materializeGraph(serializedGraph);
    const { computeDWPCWithProvider } = await this.loadSharedModule('dwpc/index.mjs');
    const anchorIds = this.uniqueIds((params.nodeIds as string[] | undefined) ?? []);
    const targetTypes = ((params.targetTypes as string[] | undefined) ?? []).map((value) => value.toLowerCase());
    const candidateLimit = Number(params.limit ?? 10);
    const title = String(params.title ?? 'DWPC ranking');

    if (anchorIds.length === 1 && typeof params.targetId === 'string') {
      const dwpc = computeDWPCWithProvider(
        graph,
        {
          source: anchorIds[0],
          target: params.targetId,
          maxHops: Number(params.maxHops ?? 4),
          damping: Number(params.damping ?? 0.4),
          maxPaths: Number(params.maxPaths ?? 2000),
          timeout: Number(params.timeout ?? 1200),
        },
        { allSimplePaths },
      ) as {
        dwpcScore: number;
        pathCount: number;
        paths: Array<{ nodes: string[]; labels: string[]; weight: number; nodeTypes: string[] }>;
        allMetapaths: string[][];
        timedOut: boolean;
      };

      const result: GraphAlgorithmResult = {
        items: [
          {
            id: `dwpc-direct-${Date.now()}`,
            kind: 'path',
            title,
            summary: `DWPC score between the anchor pair is ${dwpc.dwpcScore.toFixed(4)} across ${dwpc.pathCount} path(s).`,
            score: Math.min(0.95, 0.55 + Math.min(0.35, dwpc.dwpcScore)),
            nodeIds: [anchorIds[0], String(params.targetId)],
            edgeIds: [],
            metadata: {
              algorithm: 'dwpc',
              dwpcScore: Number(dwpc.dwpcScore.toFixed(6)),
              pathCount: dwpc.pathCount,
              metapaths: dwpc.allMetapaths.slice(0, 8),
              timedOut: dwpc.timedOut,
            },
          },
        ],
        graph: serializedGraph,
        highlightNodeIds: [anchorIds[0], String(params.targetId)],
      };
      await this.writeCache(cacheKey, result);
      return result;
    }

    const candidates = serializedGraph.nodes
      .filter((node) => !anchorIds.includes(node.key))
      .filter((node) =>
        targetTypes.length === 0
          ? true
          : targetTypes.includes(String(node.attributes.nodeType ?? node.attributes.typeCode ?? 'Entity').toLowerCase()),
      )
      .slice(0, MAX_DWPC_CANDIDATES);

    const ranked = candidates
      .map((candidate) => {
        const scores = anchorIds.map((anchorId) =>
          computeDWPCWithProvider(
            graph,
            {
              source: anchorId,
              target: candidate.key,
              maxHops: Number(params.maxHops ?? 4),
              damping: Number(params.damping ?? 0.4),
              maxPaths: Number(params.maxPaths ?? 2000),
              timeout: Number(params.timeout ?? 1200),
            },
            { allSimplePaths },
          ) as {
            dwpcScore: number;
            pathCount: number;
            paths: Array<{ nodes: string[]; labels: string[]; weight: number; nodeTypes: string[] }>;
            allMetapaths: string[][];
            timedOut: boolean;
          },
        );

        const positiveScores = scores.filter((entry) => entry.pathCount > 0);
        const aggregateScore = positiveScores.reduce((sum, entry) => sum + entry.dwpcScore, 0);
        return {
          candidate,
          aggregateScore,
          support: positiveScores.length,
          totalPaths: positiveScores.reduce((sum, entry) => sum + entry.pathCount, 0),
          metapaths: positiveScores.flatMap((entry) => entry.allMetapaths.map((metapath) => metapath.join(' -> '))).slice(0, 8),
          timedOut: scores.some((entry) => entry.timedOut),
        };
      })
      .filter((entry) => entry.aggregateScore > 0)
      .sort((a, b) => b.aggregateScore - a.aggregateScore || b.support - a.support || a.candidate.key.localeCompare(b.candidate.key))
      .slice(0, candidateLimit);

    const result: GraphAlgorithmResult = {
      items: ranked.map((entry, index) => ({
        id: `dwpc-ranking-${index}-${entry.candidate.key}`,
        kind: 'entity',
        title: `${title}: ${String(entry.candidate.attributes.label ?? entry.candidate.key)}`,
        summary: `${String(entry.candidate.attributes.label ?? entry.candidate.key)} is supported by ${entry.support} anchor(s) with aggregate DWPC ${entry.aggregateScore.toFixed(4)} across ${entry.totalPaths} path(s).`,
        score: Math.min(0.96, 0.52 + Math.min(0.36, entry.aggregateScore) + entry.support * 0.04),
        nodeIds: [...anchorIds, entry.candidate.key],
        edgeIds: [],
        metadata: {
          algorithm: 'dwpc',
          aggregateDwpcScore: Number(entry.aggregateScore.toFixed(6)),
          support: entry.support,
          totalPaths: entry.totalPaths,
          metapaths: entry.metapaths,
          timedOut: entry.timedOut,
          candidateType: String(entry.candidate.attributes.nodeType ?? entry.candidate.attributes.typeCode ?? 'Entity'),
        },
      })),
      graph: serializedGraph,
      highlightNodeIds: [...anchorIds, ...ranked.map((entry) => entry.candidate.key)].slice(0, 24),
      warnings: ranked.length === 0 ? ['DWPC did not find any positively scored candidates in the bounded graph slice.'] : [],
    };

    await this.writeCache(cacheKey, result);
    return result;
  }

  async runPathAnalysis(
    params: Record<string, unknown>,
    currentGraph?: SerializedGraphPayload,
  ): Promise<GraphAlgorithmResult> {
    const cacheKey = this.buildCacheKey('path-analysis', params, currentGraph);
    const cached = await this.readCache(cacheKey);
    if (cached) {
      return cached;
    }

    const sourceId = String(params.sourceId ?? '');
    const targetId = String(params.targetId ?? '');
    if (!sourceId || !targetId) {
      return { items: [], warnings: ['Path analysis requires both sourceId and targetId.'] };
    }

    const serializedGraph = await this.graphMaterializationService.resolveSerializedGraph({
      graph: currentGraph ?? (params.graph as SerializedGraphPayload | undefined),
      seedNodeIds: [sourceId, targetId],
      hops: Number(params.hops ?? 2),
      maxNodes: Number(params.maxNodes ?? 200),
      degreeLimit: Number(params.degreeLimit ?? 18),
    });

    if (!serializedGraph || serializedGraph.nodes.length === 0) {
      return { items: [], warnings: ['No bounded graph slice was available for path analysis.'] };
    }

    const graph = this.graphMaterializationService.materializeGraph(serializedGraph);
    const { findAllPathsWithProvider, findPathWithMetapath } = await this.loadSharedModule('path-finding/index.mjs');
    const metapath = (params.metapath as string[] | undefined) ?? (params.typeSequence as string[] | undefined);
    const pathResults = Array.isArray(metapath) && metapath.length > 1
      ? (findPathWithMetapath(graph, sourceId, targetId, metapath, {
          maxPaths: Number(params.maxPaths ?? 10),
        }) as Array<{ path: string[]; labels: string[]; length: number; nodeTypes: string[]; exists: boolean }>)
      : (findAllPathsWithProvider(graph, sourceId, targetId, {
          maxDepth: Number(params.maxDepth ?? 5),
          maxPaths: Number(params.maxPaths ?? 8),
          allSimplePaths,
        }) as Array<{ path: string[]; labels: string[]; length: number; nodeTypes: string[]; exists: boolean }>);

    const limited = pathResults.slice(0, Number(params.limit ?? params.maxPaths ?? 8));
    const highlightNodeIds = limited.flatMap((path) => path.path).filter((value, index, array) => array.indexOf(value) === index).slice(0, 24);

    const graphActions: GraphAction[] = limited.length
      ? [
          {
            id: `path-analysis-focus-${Date.now()}`,
            type: 'highlight-path',
            nodeIds: limited[0]?.path ?? [],
            edgeIds: this.findEdgeIdsForPath(serializedGraph, limited[0]?.path ?? []),
          },
        ]
      : [];

    const result: GraphAlgorithmResult = {
      items: limited.map((path, index) => ({
        id: `path-analysis-${index}`,
        kind: 'path',
        title: path.labels.join(' -> '),
        summary: `Found a ${metapath ? 'metapath-constrained' : 'ranked'} path with ${path.length} hop(s). Node types: ${path.nodeTypes.join(' -> ')}.`,
        score: Math.max(0.62, 0.92 - path.length * 0.06 - index * 0.03),
        nodeIds: path.path,
        edgeIds: this.findEdgeIdsForPath(serializedGraph, path.path),
        metadata: {
          algorithm: metapath ? 'metapath-path-finding' : 'path-finding',
          length: path.length,
          nodeTypes: path.nodeTypes,
          metapath,
        },
      })),
      graph: serializedGraph,
      highlightNodeIds,
      graphActions,
      warnings: limited.length === 0 ? ['No bounded paths were found for the requested source and target.'] : [],
    };

    await this.writeCache(cacheKey, result);
    return result;
  }

  private computeDominantTypes(graph: ReturnType<GraphMaterializationService['materializeGraph']>, nodeIds: string[]) {
    const counts = new Map<string, number>();
    for (const nodeId of nodeIds) {
      const type = String(graph.getNodeAttribute(nodeId, 'nodeType') ?? 'Entity');
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(compareCountEntriesDesc)
      .slice(0, 4)
      .map(([type]) => type);
  }

  private findEdgeIdsForPath(graph: SerializedGraphPayload, path: string[]) {
    const edgeIds: string[] = [];
    for (let index = 0; index < path.length - 1; index++) {
      const source = path[index];
      const target = path[index + 1];
      const edge = graph.edges.find(
        (candidate) =>
          (candidate.source === source && candidate.target === target) ||
          (candidate.undirected && candidate.source === target && candidate.target === source),
      );
      if (edge) {
        edgeIds.push(edge.key);
      }
    }
    return edgeIds;
  }

  private buildCacheKey(operation: string, params: Record<string, unknown>, graph?: SerializedGraphPayload) {
    const digest = createHash('sha1')
      .update(
        JSON.stringify({
          operation,
          params,
          graphAttributes: graph?.attributes,
          nodeKeys: graph?.nodes.map((node) => node.key).slice(0, 120),
          edgeKeys: graph?.edges.map((edge) => edge.key).slice(0, 240),
        }),
      )
      .digest('hex');
    return `graph-agent:algorithms:${operation}:${digest}`;
  }

  private async loadSharedModule(relativePath: string) {
    const modulePath = pathToFileURL(resolve(__dirname, '..', '..', '..', 'shared', 'graph-algorithms', relativePath)).href;
    return import(modulePath);
  }

  private uniqueIds(ids: string[]) {
    return [...new Set(ids.map((value) => value.trim()).filter((value) => value.length > 0))];
  }

  private async readCache(cacheKey: string) {
    try {
      const cached = await this.redisService.redisClient.get(cacheKey);
      return cached ? (JSON.parse(cached) as GraphAlgorithmResult) : null;
    } catch {
      return null;
    }
  }

  private async writeCache(cacheKey: string, value: GraphAlgorithmResult) {
    try {
      await this.redisService.redisClient.set(cacheKey, JSON.stringify(value), 'EX', CACHE_TTL_SECONDS);
    } catch {
      return;
    }
  }
}
