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
  /\bthose\b/i,
  /\bthem\b/i,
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
  /\b[A-Za-z0-9'-]+(?:\s+[A-Za-z0-9'-]+){0,4}\s+(?:disease|syndrome|disorder|dementia|cancer|phenotype|guideline|pathway)\b/i,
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

const ROUTE_SUBJECT_SCHEMA = z.object({
  subject: z.enum(['graph', 'entity', 'mixed']),
  shouldBypassEntityResolution: z.boolean(),
});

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
    const hasGraphContext =
      deterministic.signals.hasSelectionContext ||
      params.networkContext?.totalNodes !== undefined && params.networkContext.totalNodes > 0 ||
      (params.networkContext?.visibleNodeIds?.length ?? 0) > 0;

    if (!this.shouldUseLlmRefinement(params.query, deterministic, hasGraphContext) || !this.graphAgentLlmService.isAvailable()) {
      return deterministic;
    }

    const refined = await this.graphAgentLlmService.generateStructuredObject({
      schema: ROUTE_SUBJECT_SCHEMA,
      model: params.model,
      reasoningLevel: 'low',
      functionId: 'graph-agent-query-routing',
      temperature: 0,
      maxOutputTokens: 180,
      system:
        'Classify whether the user is primarily asking about the current graph context, an external entity lookup, or both. Return graph when the query is about listing, counting, summarizing, or analyzing what is already in the current graph or visible network. Return entity when the query mainly needs resolving a biomedical entity not already grounded in the current graph. Return mixed only when both are necessary.',
      prompt: [
        `Query: ${params.query}`,
        `Deterministic route: ${deterministic.category} / ${deterministic.intent}`,
        `Has graph context: ${hasGraphContext}`,
        `Selected node count: ${params.selectedNodeContext?.length ?? 0}`,
        `Visible node count: ${params.networkContext?.totalNodes ?? 0}`,
        `Top visible node types: ${params.networkContext?.topNodeTypes?.map((entry) => `${entry.type} (${entry.count})`).join(', ') || 'none'}`,
      ].join('\n'),
    });

    if (!refined) {
      return deterministic;
    }

    if (refined.subject === 'graph' && refined.shouldBypassEntityResolution && hasGraphContext) {
      return {
        ...deterministic,
        category: 'GRAPH_QUERY',
        requiresEntityExtraction: false,
        requiresEntityResolution: false,
        requiresGraphContext: true,
        preferredExecutor: 'graph_analysis',
        reasons: [...deterministic.reasons, 'llm-refined-graph-subject'],
        llmAssisted: true,
      };
    }

    if (refined.subject === 'mixed' && hasGraphContext) {
      return {
        ...deterministic,
        category: 'MIXED_QUERY',
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        requiresGraphContext: true,
        preferredExecutor: 'mixed',
        reasons: [...deterministic.reasons, 'llm-refined-mixed-subject'],
        llmAssisted: true,
      };
    }

    if (refined.subject === 'entity' && deterministic.category === 'UNKNOWN') {
      return {
        ...deterministic,
        category: 'ENTITY_QUERY',
        requiresEntityExtraction: true,
        requiresEntityResolution: true,
        preferredExecutor: 'retrieval',
        reasons: [...deterministic.reasons, 'llm-refined-entity-subject'],
        llmAssisted: true,
      };
    }

    return deterministic;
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

  private shouldUseLlmRefinement(query: string, route: QueryRoute, hasGraphContext: boolean) {
    if (!hasGraphContext || route.category === 'CYPHER_QUERY' || route.category === 'GRAPH_DISCOVERY_QUERY') {
      return false;
    }

    if (route.category === 'UNKNOWN') {
      return true;
    }

    if (route.category === 'ENTITY_QUERY' || route.category === 'MIXED_QUERY') {
      return /\b(list|show|which|what|count|how many|summari[sz]e|analy[sz]e|describe)\b/i.test(query);
    }

    return false;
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
