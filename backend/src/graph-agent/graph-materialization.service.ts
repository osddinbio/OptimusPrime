import { Injectable } from '@nestjs/common';
import Graph from 'graphology';
import neo4j, { type Node as Neo4jNode, type Relationship as Neo4jRelationship } from 'neo4j-driver';
import { Neo4jService } from '@/neo4j/neo4j.service';
import { OptimusKgService, type SerializedGraphPayload } from '@/optimuskg/optimuskg.service';
import { serializeGraphFromRecords, toNumber } from './graph-agent.utils';

const GRAPH_MATERIALIZATION_TIMEOUT_MS = 8000;
const DEFAULT_NODE_EDGE_LIMIT = 1200;

@Injectable()
export class GraphMaterializationService {
  constructor(
    private readonly neo4jService: Neo4jService,
    private readonly optimusKgService: OptimusKgService,
  ) {}

  async resolveSerializedGraph(params: {
    graph?: SerializedGraphPayload;
    nodeIds?: string[];
    edgeIds?: string[];
    seedNodeIds?: string[];
    hops?: number;
    maxNodes?: number;
    degreeLimit?: number;
    relationshipTypes?: string[];
    nodeTypes?: string[];
  }): Promise<SerializedGraphPayload | undefined> {
    if (params.graph && params.graph.nodes.length > 0) {
      return params.graph;
    }

    const nodeIds = this.dedupeIds(params.nodeIds ?? []);
    const edgeIds = this.dedupeIds(params.edgeIds ?? []);
    if (nodeIds.length > 0 || edgeIds.length > 0) {
      const { nodes, relationships } = await this.loadNodeSetSubgraph(
        nodeIds,
        edgeIds,
        Math.max(DEFAULT_NODE_EDGE_LIMIT, nodeIds.length * 8, edgeIds.length * 4),
      );
      return serializeGraphFromRecords(nodes, relationships, {
        retrieval: 'graph-materialization:node-edge-slice',
        nodeIds,
        edgeIds,
      });
    }

    const seedNodeIds = this.dedupeIds(params.seedNodeIds ?? []);
    if (seedNodeIds.length === 0) {
      return undefined;
    }

    return this.optimusKgService.expandSubgraph(
      seedNodeIds.slice(0, 8),
      Math.max(1, Math.trunc(toNumber(params.hops ?? 2))),
      Math.max(60, Math.trunc(toNumber(params.maxNodes ?? 180))),
      Math.max(8, Math.trunc(toNumber(params.degreeLimit ?? 18))),
      params.relationshipTypes ?? [],
      params.nodeTypes ?? [],
    );
  }

  materializeGraph(graph: SerializedGraphPayload) {
    const materialized = new Graph({ multi: true, type: 'mixed', allowSelfLoops: true });

    for (const node of graph.nodes) {
      if (!materialized.hasNode(node.key)) {
        materialized.addNode(node.key, {
          ...node.attributes,
          label: String(node.attributes.label ?? node.key),
          nodeType: String(node.attributes.nodeType ?? node.attributes.typeCode ?? 'Entity'),
        });
      }
    }

    for (const edge of graph.edges) {
      if (!materialized.hasNode(edge.source) || !materialized.hasNode(edge.target)) {
        continue;
      }

      const attributes = {
        ...edge.attributes,
        score: typeof edge.attributes.score === 'number' ? edge.attributes.score : 0,
      };

      if (edge.undirected) {
        materialized.addUndirectedEdgeWithKey(edge.key, edge.source, edge.target, attributes);
      } else {
        materialized.addDirectedEdgeWithKey(edge.key, edge.source, edge.target, attributes);
      }
    }

    return materialized;
  }

  private dedupeIds(ids: string[]) {
    return [...new Set(ids.map((value) => value.trim()).filter((value) => value.length > 0))];
  }

  private async loadNodeSetSubgraph(nodeIds: string[], edgeIds: string[], limit: number) {
    const dedupedNodeIds = this.dedupeIds(nodeIds);
    const dedupedEdgeIds = this.dedupeIds(edgeIds);
    const session = this.neo4jService.getOptimusSession();

    try {
      const nodeResult = dedupedNodeIds.length
        ? await session.run(
            `
              MATCH (node:Entity)
              WHERE node.id IN $nodeIds
              RETURN node
              LIMIT $limit
            `,
            {
              nodeIds: dedupedNodeIds,
              limit: neo4j.int(Math.max(1, limit)),
            },
            { timeout: GRAPH_MATERIALIZATION_TIMEOUT_MS },
          )
        : { records: [] as Array<{ get(key: string): Neo4jNode }> };

      const relationshipRecords: Array<{ get(key: string): Neo4jNode | Neo4jRelationship }> = [];

      if (dedupedNodeIds.length > 0) {
        const scopedRelationships = await session.run(
          `
            MATCH (source:Entity)-[rel]-(target:Entity)
            WHERE source.id IN $nodeIds
              AND target.id IN $nodeIds
            RETURN source, rel, target
            LIMIT $limit
          `,
          {
            nodeIds: dedupedNodeIds,
            limit: neo4j.int(Math.max(1, limit)),
          },
          { timeout: GRAPH_MATERIALIZATION_TIMEOUT_MS },
        );
        relationshipRecords.push(...scopedRelationships.records);
      }

      if (dedupedEdgeIds.length > 0) {
        const edgeScopedRelationships = await session.run(
          `
            MATCH (source:Entity)-[rel]-(target:Entity)
            WHERE coalesce(rel.edgeKey, rel.elementId) IN $edgeIds OR rel.elementId IN $edgeIds
            RETURN source, rel, target
            LIMIT $limit
          `,
          {
            edgeIds: dedupedEdgeIds,
            limit: neo4j.int(Math.max(1, limit)),
          },
          { timeout: GRAPH_MATERIALIZATION_TIMEOUT_MS },
        );
        relationshipRecords.push(...edgeScopedRelationships.records);
      }

      const nodes = nodeResult.records.map((record) => record.get('node') as Neo4jNode);
      const relationshipNodes: Neo4jNode[] = [];
      const relationships: Neo4jRelationship[] = [];

      for (const record of relationshipRecords) {
        relationshipNodes.push(record.get('source') as Neo4jNode, record.get('target') as Neo4jNode);
        relationships.push(record.get('rel') as Neo4jRelationship);
      }

      return {
        nodes: [...nodes, ...relationshipNodes],
        relationships,
      };
    } finally {
      await this.neo4jService.releaseOptimusSession(session);
    }
  }
}
