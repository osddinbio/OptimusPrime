import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { ModelId } from '@/llm/model.constants';
import type {
  GraphNetworkContext,
  GraphSelectionEdgeContext,
  GraphSelectionNodeContext,
  PreferredQueryExecutor,
  QueryRoute,
  QueryRouteIntent,
} from './graph-agent.types';
import { GraphAgentLlmService } from './graph-agent-llm.service';

const CYPHER_PATTERNS = [/^\s*(match|optional match|with|call|return|unwind)\b/i, /```cypher/i];

const QUERY_ROUTE_INTENT_VALUES = [
  'graph-discovery',
  'graph-summary',
  'schema-analysis',
  'graph-relationship-analysis',
  'ontology-analysis',
  'enrichment-analysis',
  'network-statistics',
  'community-detection',
  'exposure-analysis',
  'drug-discovery',
  'graph-explanation',
  'graph-comparison',
  'graph-commonality',
  'graph-connections',
  'relationship-analysis',
  'path-search',
  'entity-search',
  'drug-search',
  'drug-indications',
  'pathway-search',
  'guideline-search',
  'graph-expansion',
  'neighborhood',
  'comparison',
  'network-summary',
  'guarded-cypher',
  'resolve-explicit-mentions',
  'unknown',
] as const satisfies readonly QueryRouteIntent[];

const FULL_ROUTE_SCHEMA = z.object({
  category: z.enum(['GRAPH_DISCOVERY_QUERY', 'ENTITY_QUERY', 'GRAPH_QUERY', 'MIXED_QUERY', 'UNKNOWN']),
  intent: z.enum(QUERY_ROUTE_INTENT_VALUES),
  requiresEntityExtraction: z.boolean(),
  requiresEntityResolution: z.boolean(),
  requiresGraphContext: z.boolean(),
  preferredExecutor: z.enum(['graph_analysis', 'retrieval', 'mixed']),
  referencesEdges: z.boolean(),
  referencesSessionGraph: z.boolean(),
});

const FULL_ROUTE_SYSTEM_PROMPT = `You are the query router for a biomedical knowledge-graph chat agent. Classify the user's query into a route.

category:
- GRAPH_QUERY: the query is about the graph/network already visible or selected in the UI (summarize, analyze, list node types, find hubs, community detection, relationship patterns) - no new entity lookup needed.
- ENTITY_QUERY: the query mainly needs resolving a biomedical entity (gene/disease/drug/pathway/...) not already grounded in the current graph.
- MIXED_QUERY: needs both - resolving an entity AND relating it to the current graph context.
- GRAPH_DISCOVERY_QUERY: there is no active graph context at all (nothing selected/visible) and the query wants to build a graph from scratch around some entity or topic.
- UNKNOWN: ambiguous, use best judgment for the rest of the fields.

preferredExecutor: graph_analysis (pure graph-context queries), retrieval (pure entity/relationship lookups), or mixed (both).

requiresEntityExtraction/requiresEntityResolution: true if the query names or implies a specific biomedical entity that needs to be found/resolved. requiresGraphContext: true if the answer depends on the currently visible/selected graph.

referencesEdges: true if the query is specifically about edges/relationships/highlighted connections rather than nodes. referencesSessionGraph: true if the query refers to a previous/prior/earlier graph from this conversation rather than what's currently on screen.`;

@Injectable()
export class QueryRouterService {
  constructor(private readonly graphAgentLlmService: GraphAgentLlmService) {}

  async route(params: {
    query: string;
    selectedNodeContext?: GraphSelectionNodeContext[];
    selectedEdgeContext?: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
    model?: ModelId;
    apiKey?: string;
  }): Promise<QueryRoute> {
    const query = params.query.trim();
    const selectedNodeCount = params.selectedNodeContext?.length ?? 0;
    const selectedEdgeCount = params.selectedEdgeContext?.length ?? 0;
    const hasSelectionContext = selectedNodeCount > 0 || selectedEdgeCount > 0;
    const hasVisibleGraphContext =
      (params.networkContext?.totalNodes ?? 0) > 0 ||
      (params.networkContext?.visibleNodeIds?.length ?? 0) > 0 ||
      (params.networkContext?.visibleEdgeIds?.length ?? 0) > 0;

    // Cypher detection stays a hard deterministic gate rather than an LLM judgment call: routing
    // literal Cypher syntax to the guarded-cypher path needs to be reliable, not probabilistic.
    if (CYPHER_PATTERNS.some((pattern) => pattern.test(query))) {
      return this.createRoute({
        category: 'CYPHER_QUERY',
        intent: 'guarded-cypher',
        requiresEntityExtraction: false,
        requiresEntityResolution: false,
        requiresGraphContext: false,
        preferredExecutor: 'cypher',
        reasons: ['query-matches-cypher-pattern'],
        hasGraphReference: false,
        hasExplicitEntitySignal: false,
        hasCypherSignal: true,
        hasSelectionContext,
        hasDiscoveryTrigger: false,
        referencesEdges: false,
        referencesSessionGraph: false,
      });
    }

    const fallback = this.buildFallbackRoute({ hasSelectionContext, hasVisibleGraphContext });

    // LLM-first for everything else: always attempt full route classification (generateStructuredObject
    // resolves undefined on any failure/unavailability, never throws), fall back to the static
    // non-classifying route above only if the model is unavailable or returns nothing usable.
    const hasGraphContext = hasSelectionContext || hasVisibleGraphContext;

    const llmRoute = this.graphAgentLlmService.isAvailable()
      ? await this.classifyRouteViaLlm(params, hasGraphContext)
      : undefined;

    return llmRoute ?? fallback;
  }

  private async classifyRouteViaLlm(
    params: {
      query: string;
      selectedNodeContext?: GraphSelectionNodeContext[];
      networkContext?: GraphNetworkContext;
      model?: ModelId;
      apiKey?: string;
    },
    hasGraphContext: boolean,
  ): Promise<QueryRoute | undefined> {
    const result = await this.graphAgentLlmService.generateStructuredObject({
      schema: FULL_ROUTE_SCHEMA,
      model: params.model,
      apiKey: params.apiKey,
      reasoningLevel: 'low',
      functionId: 'graph-agent-query-routing',
      temperature: 0,
      maxOutputTokens: 250,
      system: FULL_ROUTE_SYSTEM_PROMPT,
      prompt: [
        `Query: ${params.query}`,
        `Has graph context: ${hasGraphContext}`,
        `Selected node count: ${params.selectedNodeContext?.length ?? 0}`,
        `Visible node count: ${params.networkContext?.totalNodes ?? 0}`,
        `Top visible node types: ${params.networkContext?.topNodeTypes?.map((entry) => `${entry.type} (${entry.count})`).join(', ') || 'none'}`,
      ].join('\n'),
    });

    if (!result) {
      return undefined;
    }

    return {
      category: result.category,
      intent: result.intent,
      requiresEntityExtraction: result.requiresEntityExtraction,
      requiresEntityResolution: result.requiresEntityResolution,
      requiresGraphContext: result.requiresGraphContext,
      preferredExecutor: result.preferredExecutor,
      reasons: ['llm-full-route-classification'],
      llmAssisted: true,
      signals: {
        hasGraphReference: result.requiresGraphContext,
        hasExplicitEntitySignal: result.requiresEntityResolution,
        hasCypherSignal: false,
        hasSelectionContext: (params.selectedNodeContext?.length ?? 0) > 0,
        hasDiscoveryTrigger: result.category === 'GRAPH_DISCOVERY_QUERY',
        referencesEdges: result.referencesEdges,
        referencesSessionGraph: result.referencesSessionGraph,
      },
    };
  }

  // Static, non-classifying route returned only when the LLM route call is unavailable/fails.
  // Deliberately never GRAPH_DISCOVERY_QUERY/MIXED_QUERY/CYPHER_QUERY here: those categories widen
  // what a request is allowed to do (e.g. MIXED_QUERY gates access to the guarded-Cypher tool in
  // graph-agent-tool-calling.service.ts), and a down LLM must never silently grant that - it must
  // only ever narrow to the safest default for whatever structural context the request carries.
  private buildFallbackRoute(params: { hasSelectionContext: boolean; hasVisibleGraphContext: boolean }): QueryRoute {
    const hasGraphContext = params.hasSelectionContext || params.hasVisibleGraphContext;

    return this.createRoute({
      category: hasGraphContext ? 'GRAPH_QUERY' : 'UNKNOWN',
      intent: 'unknown',
      requiresEntityExtraction: true,
      requiresEntityResolution: true,
      requiresGraphContext: hasGraphContext,
      preferredExecutor: hasGraphContext ? 'graph_analysis' : 'retrieval',
      reasons: ['llm-route-unavailable-safe-default'],
      hasGraphReference: false,
      hasExplicitEntitySignal: false,
      hasCypherSignal: false,
      hasSelectionContext: params.hasSelectionContext,
      hasDiscoveryTrigger: !hasGraphContext,
      referencesEdges: false,
      referencesSessionGraph: false,
    });
  }

  private createRoute(params: {
    category: QueryRoute['category'];
    intent: QueryRouteIntent;
    requiresEntityExtraction: boolean;
    requiresEntityResolution: boolean;
    requiresGraphContext: boolean;
    preferredExecutor: PreferredQueryExecutor;
    reasons: string[];
    hasGraphReference: boolean;
    hasExplicitEntitySignal: boolean;
    hasCypherSignal: boolean;
    hasSelectionContext: boolean;
    hasDiscoveryTrigger: boolean;
    referencesEdges: boolean;
    referencesSessionGraph: boolean;
  }): QueryRoute {
    return {
      category: params.category,
      intent: params.intent,
      requiresEntityExtraction: params.requiresEntityExtraction,
      requiresEntityResolution: params.requiresEntityResolution,
      requiresGraphContext: params.requiresGraphContext,
      preferredExecutor: params.preferredExecutor,
      reasons: params.reasons,
      llmAssisted: false,
      signals: {
        hasGraphReference: params.hasGraphReference,
        hasExplicitEntitySignal: params.hasExplicitEntitySignal,
        hasCypherSignal: params.hasCypherSignal,
        hasSelectionContext: params.hasSelectionContext,
        hasDiscoveryTrigger: params.hasDiscoveryTrigger,
        referencesEdges: params.referencesEdges,
        referencesSessionGraph: params.referencesSessionGraph,
      },
    };
  }
}
