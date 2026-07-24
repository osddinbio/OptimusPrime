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

const GRAPH_REFERENCE_PATTERNS = [
  /\bthis node\b/i,
  /\bthese nodes\b/i,
  /\bthis edge\b/i,
  /\bthese edges\b/i,
  /\bthis relationship\b/i,
  /\bthese relationships\b/i,
  /\bthese genes\b/i,
  /\bthese proteins\b/i,
  /\bthese diseases\b/i,
  /\bthese pathways\b/i,
  /\bthese drugs\b/i,
  /\bselected nodes\b/i,
  /\bselected edges\b/i,
  /\bselected proteins\b/i,
  /\bselected genes\b/i,
  /\bhighlighted nodes\b/i,
  /\bhighlighted edges\b/i,
  /\bselected graph\b/i,
  /\bcurrent graph\b/i,
  /\bcurrent network\b/i,
  /\bthe graph\b/i,
  /\bthe network\b/i,
  /\bthis subgraph\b/i,
];

const GRAPH_OPERATION_PATTERNS = [
  /\bsummariz(?:e|ing)\b/i,
  /\bcompare\b/i,
  /\bexplain\b/i,
  /\banaly[sz]e\b/i,
  /\bdescribe\b/i,
  /\bwhat do\b.*\bhave in common\b/i,
  /\bshared\b/i,
  /\bcommon\b/i,
  /\bcurrent graph\b/i,
  /\bcurrent network\b/i,
  /\bthe graph\b/i,
  /\bthe network\b/i,
  /\bselected graph\b/i,
  /\bsubgraph\b/i,
  /\bnetwork\b/i,
];

const SELECTION_SUBJECT_PATTERNS = [
  /\bthese nodes\b/i,
  /\bthese genes\b/i,
  /\bthese proteins\b/i,
  /\bthese diseases\b/i,
  /\bthese pathways\b/i,
  /\bthese drugs\b/i,
  /\bselected nodes\b/i,
  /\bselected genes\b/i,
  /\bselected proteins\b/i,
  /\bselected diseases\b/i,
  /\bselected pathways\b/i,
  /\bselected drugs\b/i,
  /\bhighlighted nodes\b/i,
  /\bthis graph\b/i,
  /\bthe graph\b/i,
  /\bthe network\b/i,
  /\bcurrent graph\b/i,
  /\bthis subgraph\b/i,
  /\bthem\b/i,
  /\bthose\b/i,
];

const ENTITY_SIGNAL_PATTERNS = [
  /\b[A-Z0-9-]{2,12}\b/,
  /\b[A-Za-z0-9'-]+(?:\s+[A-Za-z0-9'-]+){0,4}\s+(?:disease|syndrome|disorder|dementia|cancer|phenotype|guideline|pathway|mellitus|insipidus)\b/i,
  // Common medical-name suffixes that stand as a disease name on their own (bronchitis, melanoma,
  // leukemia, osteoporosis, neuropathy, neuralgia...) - the multi-word phrase pattern above requires
  // a preceding descriptive word, which these don't need.
  /\b[A-Za-z]{4,}(?:itis|oma|emia|osis|pathy|algia)\b/i,
  /\bamyloid beta\b/i,
];

const GRAPH_ANALYSIS_PATTERNS = [
  /\bschema\b/i,
  /\bnode types?\b/i,
  /\brelationship types?\b/i,
  /\bwhat .* are present\b/i,
  /\bdominant\b.*\brelationships?\b/i,
  /\brelationships?\b.*\bdominat/i,
  /\bhubs?\b/i,
  /\bcentral\b/i,
  /\bclusters?\b/i,
  /\bcomponents?\b/i,
  /\btopology\b/i,
  /\bdensity\b/i,
  /\bmetrics?\b/i,
  /\bstatistics?\b/i,
  /\bcommunities?\b/i,
  /\bmodules?\b/i,
  /\benrich(?:ed|ment)?\b/i,
  /\bover-?represent(?:ed|ation)?\b/i,
  /\bontology\b/i,
  /\bancestor|ancestors|descendant|descendants|parent|parents|child|children|root|roots\b/i,
  /\bmolecular functions?\b/i,
  /\bcellular components?\b/i,
  /\banatom(y|ical)\b/i,
  /\bphenotypes?\b/i,
  /\bbiological processes?\b/i,
  /\bexposures?\b/i,
];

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
});

const FULL_ROUTE_SYSTEM_PROMPT = `You are the query router for a biomedical knowledge-graph chat agent. Classify the user's query into a route.

category:
- GRAPH_QUERY: the query is about the graph/network already visible or selected in the UI (summarize, analyze, list node types, find hubs, community detection, relationship patterns) - no new entity lookup needed.
- ENTITY_QUERY: the query mainly needs resolving a biomedical entity (gene/disease/drug/pathway/...) not already grounded in the current graph.
- MIXED_QUERY: needs both - resolving an entity AND relating it to the current graph context.
- GRAPH_DISCOVERY_QUERY: there is no active graph context at all (nothing selected/visible) and the query wants to build a graph from scratch around some entity or topic.
- UNKNOWN: ambiguous, use best judgment for the rest of the fields.

preferredExecutor: graph_analysis (pure graph-context queries), retrieval (pure entity/relationship lookups), or mixed (both).

requiresEntityExtraction/requiresEntityResolution: true if the query names or implies a specific biomedical entity that needs to be found/resolved. requiresGraphContext: true if the answer depends on the currently visible/selected graph.`;

@Injectable()
export class QueryRouterService {
  constructor(private readonly graphAgentLlmService: GraphAgentLlmService) {}

  async route(params: {
    query: string;
    selectedNodeContext?: GraphSelectionNodeContext[];
    selectedEdgeContext?: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
    model?: ModelId;
  }): Promise<QueryRoute> {
    const deterministic = this.routeDeterministic(params);

    // Cypher detection stays a hard deterministic gate rather than an LLM judgment call: routing
    // literal Cypher syntax to the guarded-cypher path needs to be reliable, not probabilistic.
    if (deterministic.category === 'CYPHER_QUERY') {
      return deterministic;
    }

    // LLM-first for everything else: always attempt full route classification (generateStructuredObject
    // resolves undefined on any failure/unavailability, never throws), fall back to the deterministic
    // regex router below only if the model is unavailable or returns nothing usable.
    const hasGraphContext =
      deterministic.signals.hasSelectionContext ||
      (params.networkContext?.totalNodes !== undefined && params.networkContext.totalNodes > 0) ||
      (params.networkContext?.visibleNodeIds?.length ?? 0) > 0;

    const llmRoute = this.graphAgentLlmService.isAvailable()
      ? await this.classifyRouteViaLlm(params, deterministic, hasGraphContext)
      : undefined;

    return llmRoute ?? deterministic;
  }

  private async classifyRouteViaLlm(
    params: {
      query: string;
      selectedNodeContext?: GraphSelectionNodeContext[];
      networkContext?: GraphNetworkContext;
      model?: ModelId;
    },
    deterministic: QueryRoute,
    hasGraphContext: boolean,
  ): Promise<QueryRoute | undefined> {
    const result = await this.graphAgentLlmService.generateStructuredObject({
      schema: FULL_ROUTE_SCHEMA,
      model: params.model,
      reasoningLevel: 'low',
      functionId: 'graph-agent-query-routing',
      temperature: 0,
      maxOutputTokens: 250,
      system: FULL_ROUTE_SYSTEM_PROMPT,
      prompt: [
        `Query: ${params.query}`,
        `Deterministic route guess: ${deterministic.category} / ${deterministic.intent} / ${deterministic.preferredExecutor}`,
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
      reasons: [...deterministic.reasons, 'llm-full-route-classification'],
      llmAssisted: true,
      signals: deterministic.signals,
    };
  }

  private routeDeterministic(params: {
    query: string;
    selectedNodeContext?: GraphSelectionNodeContext[];
    selectedEdgeContext?: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
  }): QueryRoute {
    const query = params.query.trim();
    const normalized = query.toLowerCase();
    const selectedNodeCount = params.selectedNodeContext?.length ?? 0;
    const selectedEdgeCount = params.selectedEdgeContext?.length ?? 0;
    const hasSelectionContext = selectedNodeCount > 0 || selectedEdgeCount > 0;
    const hasVisibleGraphContext =
      (params.networkContext?.totalNodes ?? 0) > 0 ||
      (params.networkContext?.visibleNodeIds?.length ?? 0) > 0 ||
      (params.networkContext?.visibleEdgeIds?.length ?? 0) > 0;
    const hasDiscoveryTrigger = !hasSelectionContext && !hasVisibleGraphContext;
    const reasons: string[] = [];

    const hasCypherSignal = CYPHER_PATTERNS.some((pattern) => pattern.test(query));
    if (hasCypherSignal) {
      reasons.push('query-matches-cypher-pattern');
      return this.createRoute({
        category: 'CYPHER_QUERY',
        intent: 'guarded-cypher',
        requiresEntityExtraction: false,
        requiresEntityResolution: false,
        requiresGraphContext: false,
        preferredExecutor: 'cypher',
        reasons,
        hasGraphReference: false,
        hasExplicitEntitySignal: false,
        hasCypherSignal: true,
        hasSelectionContext,
        hasDiscoveryTrigger: false,
      });
    }

    const hasGraphReference = GRAPH_REFERENCE_PATTERNS.some((pattern) => pattern.test(query));
    const hasGraphOperationSignal = GRAPH_OPERATION_PATTERNS.some((pattern) => pattern.test(query));
    const hasExplicitEntitySignal = ENTITY_SIGNAL_PATTERNS.some((pattern) => pattern.test(query));
    const hasGraphAnalysisSignal = GRAPH_ANALYSIS_PATTERNS.some((pattern) => pattern.test(query));
    const referencesSelectionSubject = hasSelectionContext && SELECTION_SUBJECT_PATTERNS.some((pattern) => pattern.test(query));
    const routeIntent = this.inferIntent(normalized, hasSelectionContext, hasVisibleGraphContext);

    if (hasGraphReference) {
      reasons.push('query-references-graph-context');
    }
    if (hasGraphOperationSignal) {
      reasons.push('query-uses-graph-operation-verb');
    }
    if (hasGraphAnalysisSignal) {
      reasons.push('query-requests-graph-analysis');
    }
    if (hasSelectionContext) {
      reasons.push('request-carries-selection-context');
    }
    if (hasVisibleGraphContext) {
      reasons.push('request-carries-visible-graph-context');
    }
    if (hasDiscoveryTrigger) {
      reasons.push('request-has-no-active-graph-context');
    }
    if (referencesSelectionSubject) {
      reasons.push('selected-graph-context-is-primary-subject');
    }
    if (hasExplicitEntitySignal) {
      reasons.push('query-contains-entity-like-signal');
    }

    const isGraphSubjectQuery =
      referencesSelectionSubject ||
      ((hasGraphReference || hasGraphOperationSignal) && (hasSelectionContext || hasVisibleGraphContext)) ||
      (hasGraphAnalysisSignal && (hasSelectionContext || hasVisibleGraphContext) && !hasCypherSignal);
    const requiresEntityWork = this.requiresEntityWork(routeIntent, isGraphSubjectQuery, hasExplicitEntitySignal);

    if (isGraphSubjectQuery && requiresEntityWork) {
      return this.createRoute({
        category: 'MIXED_QUERY',
        intent: routeIntent,
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        requiresGraphContext: true,
        preferredExecutor: 'mixed',
        reasons,
        hasGraphReference: true,
        hasExplicitEntitySignal,
        hasCypherSignal: false,
        hasSelectionContext: true,
        hasDiscoveryTrigger: false,
      });
    }

    if (isGraphSubjectQuery) {
      return this.createRoute({
        category: 'GRAPH_QUERY',
        intent: routeIntent,
        requiresEntityExtraction: false,
        requiresEntityResolution: false,
        requiresGraphContext: true,
        preferredExecutor: 'graph_analysis',
        reasons,
        hasGraphReference: true,
        hasExplicitEntitySignal: false,
        hasCypherSignal: false,
        hasSelectionContext: true,
        hasDiscoveryTrigger: false,
      });
    }

    if (hasGraphReference && hasExplicitEntitySignal) {
      return this.createRoute({
        category: 'MIXED_QUERY',
        intent: routeIntent,
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        requiresGraphContext: true,
        preferredExecutor: 'mixed',
        reasons,
        hasGraphReference: true,
        hasExplicitEntitySignal: true,
        hasCypherSignal: false,
        hasSelectionContext,
        hasDiscoveryTrigger: false,
      });
    }

    if (hasDiscoveryTrigger) {
      return this.createRoute({
        category: 'GRAPH_DISCOVERY_QUERY',
        intent: 'graph-discovery',
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        requiresGraphContext: false,
        preferredExecutor: 'mixed',
        reasons,
        hasGraphReference,
        hasExplicitEntitySignal,
        hasCypherSignal: false,
        hasSelectionContext: false,
        hasDiscoveryTrigger: true,
      });
    }

    if (hasExplicitEntitySignal) {
      return this.createRoute({
        category: 'ENTITY_QUERY',
        intent: routeIntent === 'unknown' ? 'neighborhood' : routeIntent,
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        requiresGraphContext: false,
        preferredExecutor: 'retrieval',
        reasons,
        hasGraphReference,
        hasExplicitEntitySignal: true,
        hasCypherSignal: false,
        hasSelectionContext,
        hasDiscoveryTrigger: false,
      });
    }

    if (hasGraphReference || hasGraphOperationSignal) {
      return this.createRoute({
        category: 'GRAPH_QUERY',
        intent: routeIntent,
        requiresEntityExtraction: false,
        requiresEntityResolution: false,
        requiresGraphContext: true,
        preferredExecutor: 'graph_analysis',
        reasons,
        hasGraphReference: true,
        hasExplicitEntitySignal: false,
        hasCypherSignal: false,
        hasSelectionContext,
        hasDiscoveryTrigger: false,
      });
    }

    return this.createRoute({
      category: 'UNKNOWN',
      intent: routeIntent === 'unknown' ? 'neighborhood' : routeIntent,
      requiresEntityExtraction: true,
      requiresEntityResolution: true,
      requiresGraphContext: hasSelectionContext,
      preferredExecutor: hasSelectionContext ? 'mixed' : 'retrieval',
      reasons: reasons.length > 0 ? reasons : ['no-strong-route-signal'],
      hasGraphReference,
      hasExplicitEntitySignal,
      hasCypherSignal: false,
      hasSelectionContext,
      hasDiscoveryTrigger: false,
    });
  }

  private inferIntent(
    normalized: string,
    hasSelectionContext: boolean,
    hasVisibleGraphContext: boolean,
  ): QueryRouteIntent {
    if (
      normalized.includes('how many nodes') ||
      normalized.includes('how many edges') ||
      normalized.includes('node count') ||
      normalized.includes('edge count') ||
      normalized.includes('current network') ||
      normalized.includes('current graph')
    ) {
      return 'network-summary';
    }

    if (
      /\b(ontology|hierarchy|ancestor|ancestors|descendant|descendants|parent|parents|child|children|root|roots)\b/.test(
        normalized,
      )
    ) {
      return 'ontology-analysis';
    }

    if (
      /\benrich(?:ed|ment)?\b/.test(normalized) ||
      /\bover-?represent(?:ed|ation)?\b/.test(normalized) ||
      /\boverrepresented\b/.test(normalized)
    ) {
      return 'enrichment-analysis';
    }

    if (/\bcommunities?\b|\bmodules?\b/.test(normalized)) {
      return 'community-detection';
    }

    if (
      /\brelationship types?\b/.test(normalized) ||
      /\brelationships?\b.*\bdominat/.test(normalized) ||
      /\bdominant\b.*\brelationships?\b/.test(normalized) ||
      (/\bhow are\b.*\bconnected\b/.test(normalized) && (hasSelectionContext || hasVisibleGraphContext))
    ) {
      return 'graph-relationship-analysis';
    }

    if (
      /\bschema\b/.test(normalized) ||
      /\bnode types?\b/.test(normalized) ||
      /\bwhat .* are present\b/.test(normalized) ||
      /\bpresent in (?:the )?(?:graph|network|subgraph)\b/.test(normalized)
    ) {
      return 'schema-analysis';
    }

    if (
      /\bmetrics?\b/.test(normalized) ||
      /\bstatistics?\b/.test(normalized) ||
      /\bhubs?\b/.test(normalized) ||
      /\bcentral\b/.test(normalized) ||
      /\bclusters?\b/.test(normalized) ||
      /\bcomponents?\b/.test(normalized) ||
      /\bdensity\b/.test(normalized) ||
      /\btopology\b/.test(normalized)
    ) {
      return 'network-statistics';
    }

    if (/\bexposures?\b|\benvironmental\b|\btoxicant\b/.test(normalized)) {
      return 'exposure-analysis';
    }

    if (
      /\bdrug targets?\b/.test(normalized) ||
      /\bmechanisms?\b/.test(normalized) ||
      /\bcontraindications?\b/.test(normalized) ||
      /\boff-?label\b/.test(normalized) ||
      /\bapproved drugs?\b/.test(normalized)
    ) {
      return 'drug-discovery';
    }

    if (
      /\binterpret\b/.test(normalized) ||
      /\bgraph theme\b/.test(normalized) ||
      /\bbiological narrative\b/.test(normalized) ||
      /\bcentral concepts?\b/.test(normalized)
    ) {
      return 'graph-explanation';
    }

    if (/\bsummariz(?:e|ing)\b|\bdescribe\b|\bexplain this subgraph\b|\bexplain these nodes\b/.test(normalized)) {
      return 'graph-summary';
    }

    if (/\bcompare\b/.test(normalized) && hasSelectionContext) {
      return 'graph-comparison';
    }

    if (/\bwhat do\b.*\bhave in common\b/.test(normalized) || /\bshared\b/.test(normalized) || /\bcommon\b/.test(normalized)) {
      return 'graph-commonality';
    }

    if (/\bwhy are\b.*\bconnected\b/.test(normalized) || /\bexplain connections\b/.test(normalized) || /\bhow do\b.*\brelate\b/.test(normalized)) {
      return 'graph-connections';
    }

    if (normalized.includes('guideline')) {
      return 'guideline-search';
    }

    if (normalized.includes('indicated') || normalized.includes('approved for') || normalized.includes('indication')) {
      return 'drug-indications';
    }

    if (normalized.includes('drug')) {
      return 'drug-search';
    }

    if (normalized.includes('pathway')) {
      return 'pathway-search';
    }

    if (
      /\bwhich diseases?\b/.test(normalized) &&
      (normalized.includes('associated') || normalized.includes('related') || normalized.includes('linked'))
    ) {
      return 'entity-search';
    }

    if (
      normalized.includes('gene') &&
      (normalized.includes('associated') || normalized.includes('related') || normalized.includes('linked') || normalized.includes('involved'))
    ) {
      return 'entity-search';
    }

    if (
      normalized.includes('expand') ||
      normalized.includes('radius') ||
      normalized.includes('network include') ||
      normalized.includes('network including') ||
      normalized.includes('graph include') ||
      normalized.includes('graph including') ||
      normalized.includes('comprising') ||
      normalized.includes('comprise') ||
      normalized.includes('add to the network') ||
      normalized.includes('add to the graph') ||
      normalized.includes('bring into the network') ||
      normalized.includes('show the network') ||
      normalized.includes('show me a network') ||
      normalized.includes('update the graph') ||
      normalized.includes('update the network')
    ) {
      return 'graph-expansion';
    }

    if (normalized.includes('compare')) {
      return 'comparison';
    }

    if (
      normalized.includes('role') ||
      normalized.includes('related to') ||
      normalized.includes('linked to') ||
      normalized.includes('shortest path') ||
      normalized.includes('come into the picture') ||
      normalized.includes('connected') ||
      normalized.includes('relationship')
    ) {
      return 'path-search';
    }

    return 'unknown';
  }

  private requiresEntityWork(
    intent: QueryRouteIntent,
    isGraphSubjectQuery: boolean,
    hasExplicitEntitySignal: boolean,
  ) {
    if (!hasExplicitEntitySignal) {
      return false;
    }

    if (!isGraphSubjectQuery) {
      return true;
    }

    return [
      'path-search',
      'relationship-analysis',
      'graph-connections',
      'graph-relationship-analysis',
      'ontology-analysis',
      'enrichment-analysis',
      'exposure-analysis',
      'drug-discovery',
      'drug-search',
      'drug-indications',
      'pathway-search',
      'guideline-search',
      'entity-search',
      'comparison',
      'graph-expansion',
    ].includes(intent);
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
      },
    };
  }
}
