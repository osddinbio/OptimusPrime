import { Injectable } from '@nestjs/common';
import type {
  ConversationGraphState,
  GraphContextResult,
  GraphNetworkContext,
  GraphSelectionEdgeContext,
  GraphSelectionNodeContext,
  QueryRoute,
} from './graph-agent.types';

@Injectable()
export class GraphContextAgentService {
  build(params: {
    queryRoute: QueryRoute;
    selectedNodeContext: GraphSelectionNodeContext[];
    selectedEdgeContext: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
    state: ConversationGraphState;
  }): GraphContextResult {
    const { queryRoute, selectedNodeContext, selectedEdgeContext, networkContext, state } = params;
    const selectedNodeTypes = Array.from(
      new Set(selectedNodeContext.map((node) => node.nodeType).filter((value): value is string => Boolean(value))),
    ).sort((a, b) => a.localeCompare(b));
    const selectedEdgeTypes = Array.from(
      new Set(selectedEdgeContext.map((edge) => edge.relation).filter((value): value is string => Boolean(value))),
    ).sort((a, b) => a.localeCompare(b));
    // Sourced from the query router's own LLM classification (queryRoute.signals) instead of a
    // second regex pass - one LLM call now serves both routing and anchor/scope decisions.
    const graphReferences = {
      referencesSelection: queryRoute.signals.hasGraphReference,
      referencesNodes: queryRoute.signals.hasGraphReference,
      referencesEdges: queryRoute.signals.referencesEdges,
      referencesSessionGraph: queryRoute.signals.referencesSessionGraph,
    };

    const activeAnchors = this.pickActiveAnchors({
      queryRoute,
      graphReferences,
      selectedNodeContext,
      state,
    });
    const visibleNodes =
      networkContext?.visibleNodeContext && networkContext.visibleNodeContext.length > 0
        ? networkContext.visibleNodeContext
        : state.visibleNodeIds.reduce<GraphSelectionNodeContext[]>((nodes, nodeId) => {
            const entity = state.activeEntities.find((candidate) => candidate.id === nodeId);
            if (!entity) {
              return nodes;
            }

            nodes.push({
              id: entity.id,
              label: entity.displayName,
              nodeType: entity.typeName,
            });

            return nodes;
          }, []);

    return {
      activeAnchors,
      selectedNodes: selectedNodeContext,
      selectedEdges: selectedEdgeContext,
      visibleNodes,
      visibleNodeIds: networkContext?.visibleNodeIds ?? state.visibleNodeIds,
      visibleEdgeIds: networkContext?.visibleEdgeIds ?? state.visibleEdgeIds,
      graphScope: {
        mode: this.pickGraphScopeMode({
          queryRoute,
          activeAnchors,
          graphReferences,
          networkContext,
          state,
        }),
        selectedNodeCount: selectedNodeContext.length,
        selectedEdgeCount: selectedEdgeContext.length,
        visibleNodeCount: networkContext?.totalNodes ?? state.visibleNodeIds.length,
        visibleEdgeCount: networkContext?.totalEdges ?? state.visibleEdgeIds.length,
      },
      graphReferences,
      selectedNodeTypes,
      selectedEdgeTypes,
    };
  }

  private pickActiveAnchors(params: {
    queryRoute: QueryRoute;
    graphReferences: GraphContextResult['graphReferences'];
    selectedNodeContext: GraphSelectionNodeContext[];
    state: ConversationGraphState;
  }): GraphSelectionNodeContext[] {
    const { queryRoute, graphReferences, selectedNodeContext, state } = params;

    if (
      selectedNodeContext.length > 0 &&
      (
        queryRoute.category === 'GRAPH_QUERY' ||
        queryRoute.category === 'MIXED_QUERY' ||
        graphReferences.referencesSelection ||
        graphReferences.referencesNodes
      )
    ) {
      return selectedNodeContext;
    }

    if (
      selectedNodeContext.length === 0 &&
      (graphReferences.referencesSelection || graphReferences.referencesSessionGraph) &&
      state.selectedNodeIds.length > 0
    ) {
      const entityById = new Map(state.activeEntities.map((entity) => [entity.id, entity]));
      const fallbackAnchors: GraphSelectionNodeContext[] = [];

      for (const nodeId of state.selectedNodeIds) {
        const entity = entityById.get(nodeId);
        if (!entity) {
          continue;
        }

        fallbackAnchors.push({
          id: entity.id,
          label: entity.displayName,
          nodeType: entity.typeName,
        });
      }

      return fallbackAnchors.slice(0, 12);
    }

    return [];
  }

  private pickGraphScopeMode(params: {
    queryRoute: QueryRoute;
    activeAnchors: GraphSelectionNodeContext[];
    graphReferences: GraphContextResult['graphReferences'];
    networkContext?: GraphNetworkContext;
    state: ConversationGraphState;
  }): GraphContextResult['graphScope']['mode'] {
    const { queryRoute, activeAnchors, graphReferences, networkContext, state } = params;

    if (activeAnchors.length > 0) {
      return 'selection';
    }
    if (queryRoute.category === 'GRAPH_DISCOVERY_QUERY') {
      return 'discovery';
    }
    // A loaded graph (visible or referenced session graph) is the default scope for any
    // query with no explicit selection - the model shouldn't need the query text to say
    // "graph"/"network" before it's allowed to see what's already on screen.
    if ((networkContext?.totalNodes ?? 0) > 0 || state.visibleNodeIds.length > 0) {
      return 'visible-subgraph';
    }
    if (graphReferences.referencesSessionGraph && state.activeEntities.length > 0) {
      return 'session';
    }

    return 'none';
  }
}
