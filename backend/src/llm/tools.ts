import { tool } from 'ai';
import { z } from 'zod';
import { Driver } from 'neo4j-driver';
import { tavily } from '@tavily/core';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';
import { PromptDto } from './model.constants';
import { formatNeo4jData } from './helper';

export interface KGToolFactoryDeps {
  neo4jDriver: Driver;
  tavilyClient: ReturnType<typeof tavily> | null;
  performanceLoggerService: PerformanceLoggerService;
  promptDto: PromptDto;
  requestId?: string;
}

export function createKGTools({
  neo4jDriver,
  tavilyClient,
  performanceLoggerService,
  promptDto,
  requestId,
}: KGToolFactoryDeps) {
  const kgTools: Record<string, any> = {};
  const targetDatabase = (promptDto as any).database || 'neo4j';

  kgTools.runCypherQuery = tool({
    description: `Execute a strict read-only Cypher statement against database (${targetDatabase}).`,
    inputSchema: z.object({ query: z.string() }),
    execute: async ({ query }) => {
      const startedAt = Date.now();
      const session = neo4jDriver.session({ database: targetDatabase });
      try {
        const result = await session.run(query);
        const records = formatNeo4jData(result.records.map((r) => r.toObject()));
        performanceLoggerService.neo4jQuery(requestId, {
          queryName: 'runCypherQuery',
          durationMs: Date.now() - startedAt,
          rowsReturned: result.records.length,
          success: true,
          cypher: query,
        });
        return { success: true, database: targetDatabase, records };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        performanceLoggerService.neo4jQuery(requestId, {
          queryName: 'runCypherQuery',
          durationMs: Date.now() - startedAt,
          success: false,
          error: message,
          cypher: query,
        });
        return { success: false, database: targetDatabase, error: message };
      } finally {
        await session.close();
      }
    },
  });

  if (tavilyClient) {
    kgTools.searchBiomedicalContext = tool({
      description: 'Search biomedical literature.',
      inputSchema: z.object({
        query: z.string(),
        includeAnswer: z.string().optional().default('true'),
        maxResults: z.string().optional().default('5'),
      }),
      execute: async ({ query, includeAnswer, maxResults }) => {
        const startedAt = Date.now();
        try {
          const res = await tavilyClient.search(query, {
            searchDepth: 'advanced',
            topic: 'general',
            includeAnswer: includeAnswer === 'true',
            maxResults: Number(maxResults),
            includeDomains: ['pubmed.ncbi.nlm.nih.gov', 'www.ncbi.nlm.nih.gov', 'www.uniprot.org'],
          });
          performanceLoggerService.externalCall(requestId, {
            service: 'Tavily/PubMed',
            durationMs: Date.now() - startedAt,
            success: true,
          });
          return {
            answer: res.answer,
            query: res.query,
            results: res.results.map((r: any) => ({ title: r.title, url: r.url, content: r.content })),
          };
        } catch (e) {
          const message = e instanceof Error ? e.message : 'Search failed';
          performanceLoggerService.externalCall(requestId, {
            service: 'Tavily/PubMed',
            durationMs: Date.now() - startedAt,
            success: false,
            error: message,
          });
          return { error: message };
        }
      },
    });
  }

  kgTools.searchNodes = tool({
    description: 'Search for nodes by label using fuzzy matching. Only returns visible nodes.',
    inputSchema: z.object({
      query: z.string().describe('Search query for node labels'),
      nodeType: z.string().optional().describe('Filter by specific node type'),
      limit: z.string().optional().default('50').describe('Maximum results to return (numeric string)'),
    }),
  });

  kgTools.findSimplePaths = tool({
    description:
      'Find simple paths between two nodes using graphology-simple-path. Returns shortest paths first. Excludes paths through hidden nodes.',
    inputSchema: z.object({
      sourceLabelOrId: z.string().describe('Source node label or ID'),
      targetLabelOrId: z.string().describe('Target node label or ID'),
      maxLength: z.string().optional().default('5').describe('Maximum path length (numeric string)'),
      maxPaths: z.string().optional().default('100').describe('Maximum paths to find (numeric string)'),
    }),
  });

  kgTools.getNeighborhood = tool({
    description: 'Get immediate neighbors of node(s). Excludes hidden neighbors.',
    inputSchema: z.object({
      nodeLabelsOrIds: z.array(z.string()).describe('Center node labels or IDs'),
      hops: z.string().optional().default('1').describe('Number of hops (numeric string)'),
    }),
  });

  kgTools.highlightNodes = tool({
    description: 'Highlight nodes and zoom camera to them.',
    inputSchema: z.object({
      nodeLabelsOrIds: z.array(z.string()).describe('Nodes to highlight'),
      color: z
        .string()
        .optional()
        .describe("Don't use this unless highlight color is specified by the user (hex or css name)"),
    }),
  });

  kgTools.computeCentrality = tool({
    description:
      'Calculate centrality metrics (degree, betweenness, closeness, eigenvector). Only computes for visible nodes.',
    inputSchema: z.object({
      metric: z.enum(['degree', 'betweenness', 'closeness', 'eigenvector']).describe('Centrality metric to compute'),
      nodeIds: z
        .array(z.string())
        .optional()
        .describe('Specific nodes to compute (optional, computes all if omitted)'),
    }),
  });

  kgTools.computeNetworkStatistics = tool({
    description: 'Compute overall graph metrics. Only computes for visible nodes/edges.',
    inputSchema: z.object({}),
  });

  return kgTools;
}