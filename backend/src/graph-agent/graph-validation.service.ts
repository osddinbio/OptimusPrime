import { Injectable } from '@nestjs/common';
import type { GraphAction, GraphEvidenceBundle, GraphValidationSummary, QueryIntentClassification, ResolvedEntity } from './graph-agent.types';
import type { SerializedGraphPayload } from '@/optimuskg/optimuskg.service';

@Injectable()
export class GraphValidationService {
  validate(params: {
    evidence: GraphEvidenceBundle;
    graphActions: GraphAction[];
    resolvedEntities: ResolvedEntity[];
    intent: QueryIntentClassification;
  }): GraphValidationSummary {
    const graph = this.pickLatestGraph(params.graphActions);
    const graphNodeIds = new Set(graph?.nodes.map((node) => node.key) ?? []);
    const seedIds = params.resolvedEntities.map((entity) => entity.id).filter((id) => id.length > 0);
    const seedRetention =
      seedIds.length === 0 || seedIds.some((seedId) => graphNodeIds.has(seedId) || this.evidenceMentionsNode(params.evidence, seedId));
    const requestedTypeCoverage = this.computeRequestedTypeCoverage(graph, params.intent.requestedEntityTypes);
    const connectedNodeCoverage = this.computeConnectedNodeCoverage(graph);
    const unrelatedNodeRatio = this.computeUnrelatedNodeRatio(graph, seedIds);
    const reasons: string[] = [];
    const repairHints: string[] = [];

    if (!seedRetention) {
      reasons.push('Resolved seed entities were not retained in the returned graph evidence.');
      repairHints.push('retry-from-seeds');
    }
    if (params.intent.requestedEntityTypes.length > 0 && requestedTypeCoverage < 0.5) {
      reasons.push('Requested biomedical node types are underrepresented in the returned graph.');
      repairHints.push('expand-requested-types');
    }
    if (graph && graph.nodes.length >= 6 && connectedNodeCoverage < 0.6) {
      reasons.push('The returned graph is too fragmented for confident interpretation.');
      repairHints.push('prefer-connected-expansion');
    }
    if (graph && graph.nodes.length >= 8 && unrelatedNodeRatio > 0.55) {
      reasons.push('Unrelated regions dominate the returned graph slice.');
      repairHints.push('tighten-expansion-radius');
    }

    return {
      passed: reasons.length === 0,
      seedRetention,
      requestedTypeCoverage,
      connectedNodeCoverage,
      unrelatedNodeRatio,
      reasons,
      repairHints,
    };
  }

  private pickLatestGraph(actions: GraphAction[]): SerializedGraphPayload | undefined {
    for (let index = actions.length - 1; index >= 0; index -= 1) {
      const action = actions[index];
      if (action.type === 'load-subgraph') {
        return action.graph;
      }
    }

    return undefined;
  }

  private evidenceMentionsNode(evidence: GraphEvidenceBundle, nodeId: string) {
    return evidence.items.some((item) => item.nodeIds.includes(nodeId));
  }

  private computeRequestedTypeCoverage(graph: SerializedGraphPayload | undefined, requestedTypes: string[]) {
    if (requestedTypes.length === 0) {
      return 1;
    }
    if (!graph) {
      return requestedTypes.length === 0 ? 1 : 0;
    }

    const presentTypes = new Set(
      graph.nodes
        .map((node) => {
          const nodeType = node.attributes.nodeType ?? node.attributes.typeName ?? node.attributes.typeCode;
          return typeof nodeType === 'string' ? nodeType.toLowerCase() : '';
        })
        .filter((value) => value.length > 0),
    );
    const matched = requestedTypes.filter((type) => presentTypes.has(type.toLowerCase())).length;
    return matched / Math.max(1, requestedTypes.length);
  }

  private computeConnectedNodeCoverage(graph: SerializedGraphPayload | undefined) {
    if (!graph || graph.nodes.length === 0) {
      return 1;
    }
    if (graph.nodes.length === 1) {
      return 1;
    }

    const connectedNodeIds = new Set<string>();
    for (const edge of graph.edges) {
      connectedNodeIds.add(edge.source);
      connectedNodeIds.add(edge.target);
    }

    return connectedNodeIds.size / graph.nodes.length;
  }

  private computeUnrelatedNodeRatio(graph: SerializedGraphPayload | undefined, seedIds: string[]) {
    if (!graph || graph.nodes.length === 0 || seedIds.length === 0) {
      return 0;
    }

    const adjacency = new Map<string, Set<string>>();
    for (const node of graph.nodes) {
      adjacency.set(node.key, new Set());
    }
    for (const edge of graph.edges) {
      adjacency.get(edge.source)?.add(edge.target);
      adjacency.get(edge.target)?.add(edge.source);
    }

    const nearSeed = new Set<string>(seedIds.filter((seedId) => adjacency.has(seedId)));
    for (const seedId of seedIds) {
      for (const neighbor of adjacency.get(seedId) ?? []) {
        nearSeed.add(neighbor);
      }
    }

    return Math.max(0, (graph.nodes.length - nearSeed.size) / graph.nodes.length);
  }
}
