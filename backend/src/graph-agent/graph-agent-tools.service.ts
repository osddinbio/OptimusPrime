import { Injectable } from '@nestjs/common';
import { tool } from 'ai';
import { z } from 'zod';
import { CypherAgentService } from './cypher-agent.service';
import { GraphRetrieverService } from './graph-retriever.service';
import { createStepId } from './graph-agent.utils';
import type { GraphToolResult, RetrievalOperation, RetrievalPlanStep } from './graph-agent.types';

const NETWORK_STATISTICS_OPERATION_BY_METRIC: Record<
  string,
  { operation: RetrievalOperation; tool: RetrievalPlanStep['tool'] }
> = {
  overview: { operation: 'compute-graph-metrics', tool: 'computeGraphMetrics' },
  'node-types': { operation: 'compute-node-type-distribution', tool: 'computeNodeTypeDistribution' },
  'relationship-types': { operation: 'compute-relationship-distribution', tool: 'computeRelationshipDistribution' },
  centrality: { operation: 'compute-centrality-metrics', tool: 'computeCentralityMetrics' },
  density: { operation: 'compute-density-metrics', tool: 'computeDensityMetrics' },
  components: { operation: 'compute-component-statistics', tool: 'computeComponentStatistics' },
};

export interface GraphAgentToolContext {
  scope: { nodeIds: string[]; edgeIds: string[] };
  allowCypher: boolean;
  onResult: (label: string, result: GraphToolResult) => void;
}

// Each tool below constructs one RetrievalPlanStep and runs it through
// GraphRetrieverService.executePlan - the exact same execution path (and evidence/graphAction
// shape) the deterministic pipeline already uses, so nothing about *how* an operation runs
// changes. What changes is *who* decides to call it: the model, from the tool's description,
// instead of a regex/enum classifier deciding upstream.
@Injectable()
export class GraphAgentToolsService {
  constructor(
    private readonly graphRetrieverService: GraphRetrieverService,
    private readonly cypherAgentService: CypherAgentService,
  ) {}

  private async run(ctx: GraphAgentToolContext, label: string, step: RetrievalPlanStep) {
    const result = await this.graphRetrieverService.executePlan([step], []);
    ctx.onResult(label, result);

    return {
      items: result.evidence.map((item) => ({
        id: item.id,
        title: item.title,
        summary: item.summary,
        score: item.score,
        nodeIds: item.nodeIds,
      })),
      warnings: result.warnings,
      // An empty result is not an answer. Say so in the tool output itself - the model weighs
      // what a tool returned far more heavily than a standing system-prompt instruction, and
      // without this it tends to stop and report "the graph has no context" after one miss.
      ...(result.evidence.length === 0 && {
        retry:
          'This call returned nothing. Do not answer yet - make one more attempt with a different approach ' +
          '(a different metric, a different tool, or resolveEntities then getNeighborhood on the resolved ID) ' +
          'before concluding the graph has no context.',
      }),
    };
  }

  buildTools(ctx: GraphAgentToolContext) {
    const tools: Record<string, any> = {
      resolveEntities: tool({
        description:
          'Search the knowledge graph for candidate entities matching free text (a name, symbol, or concept mentioned in the question). Returns real node IDs - use those IDs in later tool calls and when referencing entities in the answer.',
        inputSchema: z.object({
          query: z.string().describe('Text to search for'),
          nodeTypes: z.array(z.string()).optional().describe('Restrict the search to these node types, if known'),
          limit: z.number().int().min(1).max(25).optional(),
        }),
        execute: async ({ query, nodeTypes, limit }) =>
          this.run(ctx, 'resolveEntities', {
            id: createStepId('tool-resolve-entities'),
            intent: 'entity-neighborhood',
            operation: 'find-candidate-entities',
            executor: 'retrieval-operations',
            tool: 'findCandidateEntities',
            description: `Search the graph for entities matching "${query}".`,
            params: { query, nodeTypes: nodeTypes ?? [], limit: limit ?? 8 },
          }),
      }),

      getNodeDetails: tool({
        description:
          'Look up full metadata for one or more real node IDs - description, aliases, symbol, source database references, and degree. Use this after resolveEntities (or with IDs already known from context) whenever the question asks about a specific node/gene/entity by name or wants details about it, not just its neighbors.',
        inputSchema: z.object({
          nodeIds: z.array(z.string()).min(1).max(6).describe('Real node IDs to look up, e.g. from resolveEntities'),
        }),
        execute: async ({ nodeIds }) =>
          this.run(ctx, 'getNodeDetails', {
            id: createStepId('tool-node-details'),
            intent: 'entity-neighborhood',
            operation: 'load-node-details',
            executor: 'retrieval-operations',
            tool: 'getNodeDetails',
            description: `Load metadata for ${nodeIds.join(', ')}.`,
            params: { nodeIds },
          }),
      }),

      computeNetworkStatistics: tool({
        description:
          'Compute graph-wide statistics for the current network scope: "overview" for overall metrics, "node-types"/"relationship-types" for type distributions, "density" for sparsity, "components" for clusters/topology, and "centrality" for degree/centrality ranking - use "centrality" for any "most connected"/"top by connections"/"hub" question, regardless of domain wording.',
        inputSchema: z.object({
          metric: z.enum(['overview', 'node-types', 'relationship-types', 'centrality', 'density', 'components']),
        }),
        execute: async ({ metric }) => {
          const mapped =
            NETWORK_STATISTICS_OPERATION_BY_METRIC[metric] ?? NETWORK_STATISTICS_OPERATION_BY_METRIC.overview!;
          return this.run(ctx, 'computeNetworkStatistics', {
            id: createStepId(`tool-network-statistics-${metric}`),
            intent: 'network-statistics',
            operation: mapped.operation,
            executor: 'graph-analysis',
            tool: mapped.tool,
            description: `Compute ${metric} for the current network scope.`,
            params: { nodeIds: ctx.scope.nodeIds, edgeIds: ctx.scope.edgeIds },
          });
        },
      }),

      getNeighborhood: tool({
        description: 'Load the neighborhood around a node - its direct and nearby connections.',
        inputSchema: z.object({
          nodeId: z.string().describe('A real node ID, e.g. from a prior resolveEntities result'),
          radius: z.number().int().min(1).max(3).optional(),
        }),
        execute: async ({ nodeId, radius }) =>
          this.run(ctx, 'getNeighborhood', {
            id: createStepId('tool-neighborhood'),
            intent: 'neighborhood',
            operation: 'retrieve-neighborhood',
            executor: 'retrieval-operations',
            tool: 'retrieveSubgraph',
            description: `Load a bounded neighborhood around ${nodeId}.`,
            params: {
              nodeId,
              radius: radius ?? 1,
              maxNodes: 60,
              degreeLimit: 10,
              nodeTypes: [],
              relationshipTypes: [],
            },
          }),
      }),

      expandNetwork: tool({
        description: 'Expand the current graph to include nodes connected to the given nodes.',
        inputSchema: z.object({
          nodeIds: z.array(z.string()).min(1).describe('Real node IDs to expand from'),
          hops: z.number().int().min(1).max(3).optional(),
        }),
        execute: async ({ nodeIds, hops }) =>
          this.run(ctx, 'expandNetwork', {
            id: createStepId('tool-expand-network'),
            intent: 'graph-expansion',
            operation: 'expand-network',
            executor: 'retrieval-operations',
            tool: 'expandSubgraph',
            description: 'Expand the current graph from the given nodes.',
            params: {
              nodeIds,
              seedNodeIds: nodeIds,
              hops: hops ?? 1,
              maxNodes: 200,
              degreeLimit: 24,
              nodeTypes: [],
              relationshipTypes: [],
            },
          }),
      }),

      findPath: tool({
        description: 'Find the strongest explanatory path(s) between two nodes.',
        inputSchema: z.object({
          sourceId: z.string().describe('Real source node ID'),
          targetId: z.string().describe('Real target node ID'),
        }),
        execute: async ({ sourceId, targetId }) =>
          this.run(ctx, 'findPath', {
            id: createStepId('tool-find-path'),
            intent: 'relationship-analysis',
            operation: 'path-analysis',
            executor: 'graph-analysis',
            tool: 'runPathAnalysis',
            description: `Find the strongest paths between ${sourceId} and ${targetId}.`,
            params: { sourceId, targetId, maxDepth: 6, maxPaths: 8, operationFamily: 'Path Analysis' },
          }),
      }),

      findSharedEntities: tool({
        description:
          'Find entities shared/connected across two or more given nodes - e.g. shared pathways, common neighbors, or common diseases.',
        inputSchema: z.object({
          nodeIds: z.array(z.string()).min(2).describe('Real node IDs to find shared connections across'),
          targetType: z.string().optional().describe('Restrict results to this entity type, if known'),
        }),
        execute: async ({ nodeIds, targetType }) =>
          this.run(ctx, 'findSharedEntities', {
            id: createStepId('tool-shared-entities'),
            intent: 'relationship-analysis',
            operation: 'shared-entity-analysis',
            executor: 'graph-analysis',
            tool: 'sharedEntityAnalysis',
            description: 'Find entities shared across the given nodes.',
            params: {
              nodeIds,
              targetTypes: targetType ? [targetType] : [],
              minSupport: Math.max(2, Math.min(nodeIds.length, 3)),
              limit: 16,
              title: 'Shared entities',
              operationFamily: 'Shared Entity Analysis',
            },
          }),
      }),

      detectCommunities: tool({
        description: 'Detect densely-connected communities/clusters/modules within the current network scope.',
        inputSchema: z.object({}),
        execute: async () =>
          this.run(ctx, 'detectCommunities', {
            id: createStepId('tool-detect-communities'),
            intent: 'community-detection',
            operation: 'community-analysis',
            executor: 'graph-analysis',
            tool: 'runCommunityAnalysis',
            description: 'Detect communities in the current network scope.',
            params: {
              nodeIds: ctx.scope.nodeIds,
              edgeIds: ctx.scope.edgeIds,
              focusTypes: [],
              title: 'Community detection',
              resolution: 1,
              weighted: false,
              minCommunitySize: 3,
              operationFamily: 'Community Analysis',
            },
          }),
      }),
    };

    if (ctx.allowCypher) {
      tools.runGuardedCypher = tool({
        description:
          'Execute a read-only Cypher query against the knowledge graph for questions the other tools cannot answer. MATCH/OPTIONAL MATCH/WITH/CALL/UNWIND/RETURN only - writes are rejected.',
        inputSchema: z.object({ query: z.string() }),
        execute: async ({ query }) => {
          const result = await this.cypherAgentService.executeGuardedCypher(query, {}, 25);
          return { rows: result.rows, cost: result.cost };
        },
      });
    }

    return tools;
  }
}
