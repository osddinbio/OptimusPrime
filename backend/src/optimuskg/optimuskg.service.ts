import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Neo4jService } from '@/neo4j/neo4j.service';
import { RedisService } from '@/redis/redis.service';
import { selectSeedNeighbours, type SeedNeighbourRow } from './seed-neighbourhood';
import neo4j, { type Node as Neo4jNode, type Relationship as Neo4jRelationship } from 'neo4j-driver';
import { SessionMode } from 'neo4j-driver';

export interface OptimusNodeSummary {
  id: string;
  typeCode: string;
  typeName: string;
  displayName: string;
  degree: number;
  properties: Record<string, unknown>;
}

export interface OptimusEdgeSummary {
  id: string;
  from: string;
  to: string;
  relation: string;
  labelCode: string;
  undirected: boolean;
  properties: Record<string, unknown>;
}

export interface SerializedNode {
  key: string;
  attributes: Record<string, unknown>;
}

export interface SerializedEdge {
  key: string;
  source: string;
  target: string;
  attributes: Record<string, unknown>;
  undirected?: boolean;
}

export interface SerializedGraphPayload {
  attributes: Record<string, unknown>;
  options: {
    type: 'mixed';
    multi: true;
    allowSelfLoops: true;
  };
  nodes: SerializedNode[];
  edges: SerializedEdge[];
}

export interface OptimusSearchResult {
  id: string;
  typeCode: string;
  typeName: string;
  displayName: string;
  matchedOn: string[];
}

export interface OptimusResolutionCandidate extends OptimusSearchResult {
  score: number;
  description?: string;
  symbol?: string;
  aliases: string[];
  sourceIds: string[];
  sourceNames: string[];
}

export interface OptimusGraphStats {
  nodeCount: number;
  edgeCount: number;
  nodeTypes: Array<{
    typeCode: string;
    typeName: string;
    count: number;
  }>;
  relationshipTypes: Array<{
    relation: string;
    count: number;
  }>;
}

const FULLTEXT_INDEX = 'entitySearch';
const MAX_SUBGRAPH_RADIUS = 3;
const FRONTIER_BATCH_LIMIT = 150;
const CACHE_TTL_STATS_SECONDS = 300;
const CACHE_TTL_RANDOM_SECONDS = 60;
const CACHE_TTL_SEARCH_SECONDS = 120;
const CACHE_TTL_NODE_DETAILS_SECONDS = 300;
const MIN_FRONTIER_BATCH_LIMIT = 12;
const MIN_PER_NODE_LIMIT = 6;

function toNumber(value: unknown): number {
  if (neo4j.isInt(value)) {
    return value.toNumber();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return 0;
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function compactProperties(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined));
}

function parseJsonRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function buildFulltextQuery(query: string): string {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, ''))
    .filter((token) => token.length > 0);

  if (tokens.length === 0) {
    return query.trim();
  }

  return tokens.map((token) => `${token.toLowerCase()}*`).join(' AND ');
}

function normalizeSearchInput(query: string): string {
  return query.trim().toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ');
}

function parseArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/** Most nodes have no `description` property - their real biological text lives in `extraJson.function_descriptions`. */
function extractFunctionDescription(props: Record<string, unknown>): string | undefined {
  const extra = parseJsonRecord(props.extraJson);
  const descriptions = extra?.function_descriptions;
  if (!Array.isArray(descriptions)) {
    return undefined;
  }
  return descriptions.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

const MATCH_TIER_SCORES = {
  'displayName:exact': 180,
  'symbol:exact': 170,
  'id:exact': 170,
  'alias:exact': 165,
  'identifier:exact': 165,
  'name:exact': 155,
  'sourceName:exact': 145,
  'displayName:contains': 90,
  'symbol:contains': 88,
  'alias:contains': 84,
  'identifier:contains': 82,
  'name:contains': 78,
  'sourceName:contains': 70,
  'searchText:contains': 45,
  'description:contains': 35,
  'extra:contains': 30,
} as const;

type MatchTier = keyof typeof MATCH_TIER_SCORES;

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.toLowerCase() : '';
}

function listOf(value: unknown): string[] {
  return parseArray(value).map((item) => item.toLowerCase());
}

/**
 * Replicates the 16-tier exact/contains scoring the metadata Cypher query used to compute over a
 * full label scan - now run in JS over the already-small fulltext/id-index candidate set.
 */
function scoreEntityMatch(
  props: Record<string, unknown>,
  exactVariants: string[],
  primaryQuery: string,
): MatchTier[] {
  const exactSet = new Set(exactVariants);
  const displayName = textOf(props.displayName).trim();
  const name = textOf(props.name).trim();
  const symbol = textOf(props.symbol).trim();
  const id = textOf(props.id).trim();
  const searchTerms = listOf(props.searchTerms);
  const sourceIds = listOf(props.sourceIds);
  const sourceNames = listOf(props.sourceNames);
  const description = textOf(props.description);
  const searchText = textOf(props.searchText);
  const extraJson = textOf(props.extraJson);

  const matched: MatchTier[] = [];
  const add = (condition: boolean, tier: MatchTier) => {
    if (condition) {
      matched.push(tier);
    }
  };

  add(exactSet.has(displayName), 'displayName:exact');
  add(exactSet.has(name), 'name:exact');
  add(exactSet.has(symbol), 'symbol:exact');
  add(exactSet.has(id), 'id:exact');
  add(searchTerms.some((term) => exactSet.has(term.trim())), 'alias:exact');
  add(sourceIds.some((term) => exactSet.has(term.trim())), 'identifier:exact');
  add(sourceNames.some((term) => exactSet.has(term.trim())), 'sourceName:exact');
  add(displayName.includes(primaryQuery), 'displayName:contains');
  add(name.includes(primaryQuery), 'name:contains');
  add(symbol.includes(primaryQuery), 'symbol:contains');
  add(searchTerms.some((term) => term.includes(primaryQuery)), 'alias:contains');
  add(sourceIds.some((term) => term.includes(primaryQuery)), 'identifier:contains');
  add(sourceNames.some((term) => term.includes(primaryQuery)), 'sourceName:contains');
  add(description.includes(primaryQuery), 'description:contains');
  add(searchText.includes(primaryQuery), 'searchText:contains');
  add(extraJson.includes(primaryQuery), 'extra:contains');

  return matched;
}

function mapNode(node: Neo4jNode, degree = 0): OptimusNodeSummary {
  const props = node.properties as Record<string, unknown>;
  return {
    id: String(props.id),
    typeCode: String(props.typeCode),
    typeName: String(props.typeName),
    displayName: String(props.displayName),
    degree,
    properties: compactProperties({
      id: typeof props.id === 'string' ? props.id : undefined,
      typeCode: typeof props.typeCode === 'string' ? props.typeCode : undefined,
      typeName: typeof props.typeName === 'string' ? props.typeName : undefined,
      ontologyCategory: typeof props.typeName === 'string' ? props.typeName : undefined,
      name: typeof props.name === 'string' ? props.name : undefined,
      symbol: typeof props.symbol === 'string' ? props.symbol : undefined,
      approvalStatus: typeof props.approvalStatus === 'string' ? props.approvalStatus : undefined,
      description: typeof props.description === 'string' ? props.description : undefined,
      aliases: parseArray(props.searchTerms),
      sourceIds: parseArray(props.sourceIds),
      sourceNames: parseArray(props.sourceNames),
      sourceDirect: parseArray(props.sourceDirect),
      sourceIndirect: parseArray(props.sourceIndirect),
      searchTerms: parseArray(props.searchTerms),
      extra: parseJsonRecord(props.extraJson),
    }),
  };
}

function mapRelationship(relationship: Neo4jRelationship): OptimusEdgeSummary {
  const props = relationship.properties as Record<string, unknown>;
  return {
    id: String(props.edgeKey ?? relationship.elementId),
    from: String(props.fromId),
    to: String(props.toId),
    relation: relationship.type,
    labelCode: typeof props.labelCode === 'string' ? props.labelCode : '',
    undirected: Boolean(props.undirected),
    properties: compactProperties({
      edgeKey: typeof props.edgeKey === 'string' ? props.edgeKey : undefined,
      labelCode: typeof props.labelCode === 'string' ? props.labelCode : undefined,
      sourceDirect: parseArray(props.sourceDirect),
      sourceIndirect: parseArray(props.sourceIndirect),
      details: parseJsonRecord(props.propertiesJson),
    }),
  };
}

@Injectable()
export class OptimusKgService implements OnModuleInit {
  private readonly logger = new Logger(OptimusKgService.name);
  private readonly queryTimeoutMs: number;
  private readonly expansionQueryTimeoutMs: number;
  private readonly shortestPathQueryTimeoutMs: number;
  private readonly database: string;
  private readonly maxSubgraphNodes: number;
  private readonly maxSubgraphDegreeLimit: number;

  constructor(
    private readonly neo4jService: Neo4jService,
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {
    this.queryTimeoutMs = this.readTimeout('OPTIMUSKG_QUERY_TIMEOUT_MS', 60000);
    this.expansionQueryTimeoutMs = this.readTimeout('OPTIMUSKG_EXPANSION_QUERY_TIMEOUT_MS', 120000);
    this.shortestPathQueryTimeoutMs = this.readTimeout('OPTIMUSKG_SHORTEST_PATH_TIMEOUT_MS', 30000);
    this.database = this.configService.get<string>('OPTIMUSKG_NEO4J_DATABASE', 'optimus');
    this.maxSubgraphNodes = this.readTimeout('OPTIMUSKG_MAX_SUBGRAPH_NODES', 5000);
    this.maxSubgraphDegreeLimit = this.readTimeout('OPTIMUSKG_MAX_DEGREE_LIMIT', 40);
  }

  async onModuleInit() {
    const session = this.getSession();

    try {
      const result = await session.run('CALL db.info() YIELD name RETURN name');
      const databaseName = String(result.records[0]?.get('name') ?? this.database);
      this.logger.log(`Connected to Optimus Neo4j database: ${databaseName}`);
    } catch (error) {
      this.logger.error(`Optimus Neo4j database connection failed: ${this.database}`);
      this.logger.error(error);
    } finally {
      await this.releaseSession(session);
    }

    await this.ensureIndexes();
  }

  private async ensureIndexes() {
    const session = this.getSession('WRITE');

    try {
      await session.run('CREATE INDEX entity_id_index IF NOT EXISTS FOR (n:Entity) ON (n.id)');
    } catch (error) {
      this.logger.warn('Failed to ensure Entity.id index exists');
      this.logger.warn(error);
    }

    try {
      await session.run(
        `CREATE FULLTEXT INDEX ${FULLTEXT_INDEX} IF NOT EXISTS
         FOR (n:Entity) ON EACH [n.displayName, n.name, n.symbol, n.searchTerms, n.sourceIds, n.sourceNames, n.searchText]`,
      );
    } catch (error) {
      this.logger.warn(`Failed to ensure ${FULLTEXT_INDEX} fulltext index exists`);
      this.logger.warn(error);
    } finally {
      await this.releaseSession(session);
    }
  }

  private cacheKey(scope: string, input: Record<string, unknown> = {}) {
    return `optimuskg:${scope}:${JSON.stringify(input)}`;
  }

  private async getCachedValue<T>(key: string): Promise<T | undefined> {
    try {
      const cached = await this.redisService.redisClient.get(key);
      if (!cached) {
        return undefined;
      }

      return JSON.parse(cached) as T;
    } catch {
      return undefined;
    }
  }

  private async setCachedValue<T>(key: string, value: T, ttlSeconds: number) {
    try {
      await this.redisService.redisClient.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch {
      // Ignore cache write failures so Redis does not block graph reads.
    }
  }

  private readTimeout(key: string, fallback: number) {
    const value = this.configService.get<number | string>(key);
    const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private isNeo4jTransactionTimeout(error: unknown) {
    if (!error || typeof error !== 'object') {
      return false;
    }

    return (
      'code' in error && String(error.code) === 'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration'
    );
  }

  private getSession(mode: SessionMode = 'READ') {
    return this.neo4jService.getSession(mode, this.database);
  }

  private async releaseSession(session: ReturnType<Neo4jService['getSession']>) {
    await this.neo4jService.releaseSession(session, 'READ', this.database);
  }

  private async runExpansionStep(params: {
    session: ReturnType<Neo4jService['getSession']>;
    frontierBatch: string[];
    centerNodeIds: string[];
    nodeTypes: string[];
    relationshipTypes: string[];
    perNodeLimit: number;
  }) {
    const attempts: Array<{ frontierBatch: string[]; perNodeLimit: number }> = [];
    const initialFrontierBatch = [...params.frontierBatch];
    const initialPerNodeLimit = Math.max(MIN_PER_NODE_LIMIT, Math.trunc(params.perNodeLimit));
    attempts.push({
      frontierBatch: initialFrontierBatch,
      perNodeLimit: initialPerNodeLimit,
    });

    if (initialFrontierBatch.length > MIN_FRONTIER_BATCH_LIMIT || initialPerNodeLimit > MIN_PER_NODE_LIMIT) {
      attempts.push({
        frontierBatch: initialFrontierBatch.slice(
          0,
          Math.max(MIN_FRONTIER_BATCH_LIMIT, Math.ceil(initialFrontierBatch.length / 2)),
        ),
        perNodeLimit: Math.max(MIN_PER_NODE_LIMIT, Math.ceil(initialPerNodeLimit / 2)),
      });
    }

    attempts.push({
      frontierBatch: initialFrontierBatch.slice(0, Math.min(MIN_FRONTIER_BATCH_LIMIT, initialFrontierBatch.length)),
      perNodeLimit: MIN_PER_NODE_LIMIT,
    });

    let lastError: unknown;

    for (const attempt of attempts) {
      try {
        const result = await params.session.run(
          `
            UNWIND $frontier AS currentId
            MATCH (source:Entity {id: currentId})
            CALL {
              WITH source
              MATCH (source)-[rel]-(target:Entity)
              WHERE (size($relationshipTypes) = 0 OR type(rel) IN $relationshipTypes)
                AND (
                  size($nodeTypes) = 0
                  OR target.typeName IN $nodeTypes
                  OR target.typeCode IN $nodeTypes
                  OR target.id IN $centerNodeIds
                )
              RETURN rel, target
              ORDER BY coalesce(rel.score, 0) DESC, coalesce(target.displayName, target.id)
              LIMIT $perNodeLimit
            }
            RETURN source, rel, target
          `,
          {
            frontier: attempt.frontierBatch,
            centerNodeIds: params.centerNodeIds,
            nodeTypes: params.nodeTypes,
            relationshipTypes: params.relationshipTypes,
            perNodeLimit: neo4j.int(attempt.perNodeLimit),
          },
          { timeout: this.expansionQueryTimeoutMs },
        );

        return {
          result,
          frontierBatchSize: attempt.frontierBatch.length,
          perNodeLimit: attempt.perNodeLimit,
          degraded:
            attempt.frontierBatch.length < initialFrontierBatch.length || attempt.perNodeLimit < initialPerNodeLimit,
        };
      } catch (error) {
        lastError = error;
        if (!this.isNeo4jTransactionTimeout(error)) {
          throw error;
        }
      }
    }

    throw lastError;
  }

  async randomNode(nodeTypes: string[] = []): Promise<OptimusNodeSummary | null> {
    const cacheKey = this.cacheKey('random', { nodeTypes });
    const cached = await this.getCachedValue<OptimusNodeSummary | null>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();

    try {
      const result = await session.run(
        `
          MATCH (n:Entity)
          WHERE size($nodeTypes) = 0 OR n.typeName IN $nodeTypes OR n.typeCode IN $nodeTypes
          WITH n, rand() AS sortKey
          ORDER BY sortKey
          LIMIT 1
          WITH n, COUNT { (n)--() } AS degree
          RETURN n, degree
        `,
        { nodeTypes },
      );

      const record = result.records[0];
      if (!record) {
        await this.setCachedValue(cacheKey, null, CACHE_TTL_RANDOM_SECONDS);
        return null;
      }

      const node = mapNode(record.get('n') as Neo4jNode, toNumber(record.get('degree')));
      await this.setCachedValue(cacheKey, node, CACHE_TTL_RANDOM_SECONDS);
      return node;
    } finally {
      await this.releaseSession(session);
    }
  }

  async searchNodes(query: string, limit: number, nodeTypes: string[] = []): Promise<OptimusSearchResult[]> {
    const boundedLimit = clampInteger(limit, 1, 50);
    const cacheKey = this.cacheKey('search', {
      query: query.trim().toLowerCase(),
      limit: boundedLimit,
      nodeTypes,
    });
    const cached = await this.getCachedValue<OptimusSearchResult[]>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();
    const fulltextQuery = buildFulltextQuery(query);

    try {
      const result = await session.run(
        `
          CALL db.index.fulltext.queryNodes($indexName, $query) YIELD node, score
          WHERE size($nodeTypes) = 0 OR node.typeName IN $nodeTypes OR node.typeCode IN $nodeTypes
          RETURN node, score
          ORDER BY score DESC
          LIMIT $limit
        `,
        {
          indexName: FULLTEXT_INDEX,
          query: fulltextQuery,
          limit: neo4j.int(boundedLimit),
          nodeTypes,
        },
      );

      const payload = result.records.map((record) => {
        const node = record.get('node') as Neo4jNode;
        const props = node.properties as Record<string, unknown>;
        return {
          id: String(props.id),
          typeCode: String(props.typeCode),
          typeName: String(props.typeName),
          displayName: String(props.displayName),
          matchedOn: String(props.searchText ?? '')
            .split(' ')
            .filter((token) => token.includes(query.trim().toLowerCase()))
            .slice(0, 5),
        };
      });
      await this.setCachedValue(cacheKey, payload, CACHE_TTL_SEARCH_SECONDS);
      return payload;
    } catch {
      const fallback = await session.run(
        `
          MATCH (n:Entity)
          WHERE (size($nodeTypes) = 0 OR n.typeName IN $nodeTypes OR n.typeCode IN $nodeTypes)
            AND (
              toLower(n.displayName) CONTAINS toLower($query)
              OR toLower(coalesce(n.name, '')) CONTAINS toLower($query)
              OR toLower(coalesce(n.symbol, '')) CONTAINS toLower($query)
              OR toLower(coalesce(n.searchText, '')) CONTAINS toLower($query)
            )
          RETURN n
          ORDER BY n.displayName
          LIMIT $limit
        `,
        {
          query,
          limit: neo4j.int(boundedLimit),
          nodeTypes,
        },
      );

      const payload = fallback.records.map((record) => {
        const node = record.get('n') as Neo4jNode;
        const props = node.properties as Record<string, unknown>;
        return {
          id: String(props.id),
          typeCode: String(props.typeCode),
          typeName: String(props.typeName),
          displayName: String(props.displayName),
          matchedOn: ['displayName'],
        };
      });
      await this.setCachedValue(cacheKey, payload, CACHE_TTL_SEARCH_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async resolveNodes(
    queries: string[],
    limit: number,
    nodeTypes: string[] = [],
  ): Promise<OptimusResolutionCandidate[]> {
    const boundedLimit = clampInteger(limit, 1, 25);
    const normalizedQueries = Array.from(
      new Set(queries.map(normalizeSearchInput).filter((value) => value.length > 0)),
    );
    const primaryQuery = normalizedQueries[0];

    if (!primaryQuery) {
      return [];
    }

    const exactIdCandidates = Array.from(
      new Set(
        queries
          .map((value) => value.trim())
          .filter((value) => value.length > 0),
      ),
    );

    const cacheKey = this.cacheKey('resolve', {
      queries: normalizedQueries,
      limit: boundedLimit,
      nodeTypes,
    });
    const cached = await this.getCachedValue<OptimusResolutionCandidate[]>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();
    const fulltextQuery = buildFulltextQuery(primaryQuery);
    // Fetch a wider fulltext pool than boundedLimit before the nodeTypes filter narrows it,
    // so a type-scoped call doesn't starve for candidates.
    const fulltextPoolLimit = neo4j.int(Math.min(boundedLimit * 5, 100));

    try {
      // Seeds the candidate set from the two indexed lookups we already have (fulltext index +
      // entity_id_index) instead of a `MATCH (n:Entity)` label scan, then scores only that small
      // set with the same match-tier logic as before.
      let result: Awaited<ReturnType<typeof session.run>>;
      try {
        result = await session.run(
          `
            CALL db.index.fulltext.queryNodes($indexName, $fulltextQuery) YIELD node, score AS ftScore
            WITH node AS n, ftScore
            ORDER BY ftScore DESC
            LIMIT $fulltextPoolLimit
            RETURN n, ftScore
            UNION
            MATCH (n:Entity) WHERE n.id IN $exactIdCandidates
            RETURN n, 0.0 AS ftScore
          `,
          {
            indexName: FULLTEXT_INDEX,
            fulltextQuery,
            fulltextPoolLimit,
            exactIdCandidates,
          },
        );
      } catch {
        // Malformed Lucene query syntax or similar - fall back to the exact-id index lookup only
        // rather than a full label scan.
        result = await session.run('MATCH (n:Entity) WHERE n.id IN $exactIdCandidates RETURN n, 0.0 AS ftScore', {
          exactIdCandidates,
        });
      }

      const candidateNodes = new Map<string, { node: Neo4jNode; ftScore: number }>();
      for (const record of result.records) {
        const node = record.get('n') as Neo4jNode;
        const props = node.properties as Record<string, unknown>;
        const id = String(props.id);
        const ftScore = toNumber(record.get('ftScore'));
        const existing = candidateNodes.get(id);
        if (!existing || ftScore > existing.ftScore) {
          candidateNodes.set(id, { node, ftScore });
        }
      }

      const merged = new Map<string, OptimusResolutionCandidate>();

      for (const { node, ftScore } of candidateNodes.values()) {
        const props = node.properties as Record<string, unknown>;
        const typeName = String(props.typeName);
        const typeCode = String(props.typeCode);
        if (nodeTypes.length > 0 && !nodeTypes.includes(typeName) && !nodeTypes.includes(typeCode)) {
          continue;
        }

        const matchTiers = scoreEntityMatch(props, normalizedQueries, primaryQuery);
        const matchedOn: string[] = [...matchTiers];
        const caseScore = matchTiers.reduce((score, match) => score + MATCH_TIER_SCORES[match], 0);
        const fulltextScore = ftScore > 0 ? Math.max(1, Math.round(ftScore * 20)) : 0;

        if (caseScore === 0 && fulltextScore === 0) {
          continue;
        }
        if (fulltextScore > 0) {
          matchedOn.push('fulltext');
        }

        const id = String(props.id);
        merged.set(id, {
          id,
          typeCode,
          typeName,
          displayName: String(props.displayName),
          matchedOn,
          score: Math.max(caseScore, fulltextScore),
          description:
            (typeof props.description === 'string' && props.description) || extractFunctionDescription(props),
          symbol: typeof props.symbol === 'string' ? props.symbol : undefined,
          aliases: parseArray(props.searchTerms),
          sourceIds: parseArray(props.sourceIds),
          sourceNames: parseArray(props.sourceNames),
        });
      }

      const payload = [...merged.values()]
        .sort(
          (a, b) =>
            b.score - a.score ||
            b.matchedOn.length - a.matchedOn.length ||
            a.displayName.length - b.displayName.length ||
            a.displayName.localeCompare(b.displayName),
        )
        .slice(0, boundedLimit);

      await this.setCachedValue(cacheKey, payload, CACHE_TTL_SEARCH_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async bulkResolveNodes(
    queries: string[],
    nodeTypes: string[] = [],
  ): Promise<Array<{ query: string; match: OptimusSearchResult | null }>> {
    const trimmedQueries = queries.map((query) => query.trim()).filter((query) => query.length > 0);
    const uniqueQueries = Array.from(new Set(trimmedQueries));

    if (uniqueQueries.length === 0) {
      return [];
    }

    const lowerToOriginal = new Map<string, string>();
    for (const query of uniqueQueries) {
      const lower = query.toLowerCase();
      if (!lowerToOriginal.has(lower)) {
        lowerToOriginal.set(lower, query);
      }
    }

    const cacheKey = this.cacheKey('bulk-resolve', {
      queries: [...lowerToOriginal.keys()].sort(),
      nodeTypes,
    });
    const cached = await this.getCachedValue<Array<{ query: string; match: OptimusSearchResult | null }>>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();

    try {
      const matchByLowerQuery = new Map<string, Neo4jNode>();

      // Phase 1: exact id lookup - hits entity_id_index directly instead of a full label scan.
      const exactResult = await session.run(
        `
          UNWIND $queries AS query
          OPTIONAL MATCH (n:Entity {id: query})
          WHERE n IS NULL OR size($nodeTypes) = 0 OR n.typeName IN $nodeTypes OR n.typeCode IN $nodeTypes
          RETURN query, n
        `,
        { queries: uniqueQueries, nodeTypes },
      );

      const unresolved: string[] = [];
      for (const record of exactResult.records) {
        const query = String(record.get('query'));
        const node = record.get('n') as Neo4jNode | null;
        if (node) {
          matchByLowerQuery.set(query.toLowerCase(), node);
        } else {
          unresolved.push(query.toLowerCase());
        }
      }

      // Phase 2: remaining tokens (symbols/names/aliases) via the entitySearch fulltext index,
      // scoped to only what phase 1 couldn't resolve.
      if (unresolved.length > 0) {
        const fulltextQueryToToken = new Map(unresolved.map((token) => [buildFulltextQuery(token), token]));

        const fulltextResult = await session.run(
          `
            UNWIND $queries AS query
            CALL {
              WITH query
              CALL db.index.fulltext.queryNodes($indexName, query) YIELD node, score
              WHERE size($nodeTypes) = 0 OR node.typeName IN $nodeTypes OR node.typeCode IN $nodeTypes
              RETURN node
              ORDER BY score DESC
              LIMIT 1
            }
            RETURN query, node
          `,
          {
            queries: [...fulltextQueryToToken.keys()],
            indexName: FULLTEXT_INDEX,
            nodeTypes,
          },
        );

        for (const record of fulltextResult.records) {
          const token = fulltextQueryToToken.get(String(record.get('query')));
          const node = record.get('node') as Neo4jNode | null;
          if (token && node) {
            matchByLowerQuery.set(token, node);
          }
        }
      }

      const payload = uniqueQueries.map((originalQuery) => {
        const node = matchByLowerQuery.get(originalQuery.toLowerCase());
        if (!node) {
          return { query: originalQuery, match: null };
        }

        const props = node.properties as Record<string, unknown>;
        return {
          query: originalQuery,
          match: {
            id: String(props.id),
            typeCode: String(props.typeCode),
            typeName: String(props.typeName),
            displayName: String(props.displayName),
            matchedOn: ['bulk-resolve'],
          },
        };
      });

      await this.setCachedValue(cacheKey, payload, CACHE_TTL_SEARCH_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async nodeTypeCounts(): Promise<OptimusGraphStats['nodeTypes']> {
    const cacheKey = this.cacheKey('node-types');
    const cached = await this.getCachedValue<OptimusGraphStats['nodeTypes']>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();

    try {
      const typesResult = await session.run(
        'MATCH (n:Entity) RETURN n.typeCode AS typeCode, n.typeName AS typeName, count(*) AS count ORDER BY typeName',
      );

      const payload = typesResult.records.map((record) => ({
        typeCode: String(record.get('typeCode')),
        typeName: String(record.get('typeName')),
        count: toNumber(record.get('count')),
      }));

      await this.setCachedValue(cacheKey, payload, CACHE_TTL_STATS_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async graphStats(): Promise<OptimusGraphStats> {
    const cacheKey = this.cacheKey('stats');
    const cached = await this.getCachedValue<OptimusGraphStats>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();

    try {
      const countsResult = await session.run('MATCH (n:Entity) RETURN count(n) AS nodeCount');
      const typesResult = await session.run(
        'MATCH (n:Entity) RETURN n.typeCode AS typeCode, n.typeName AS typeName, count(*) AS count ORDER BY typeName',
      );
      const relationsResult = await session.run(
        'MATCH (:Entity)-[r]-(:Entity) RETURN type(r) AS relation, count(*) AS count ORDER BY relation',
      );

      const payload = {
        nodeCount: toNumber(countsResult.records[0]?.get('nodeCount')),
        edgeCount: relationsResult.records.reduce((sum, record) => sum + toNumber(record.get('count')), 0),
        nodeTypes: typesResult.records.map((record) => ({
          typeCode: String(record.get('typeCode')),
          typeName: String(record.get('typeName')),
          count: toNumber(record.get('count')),
        })),
        relationshipTypes: relationsResult.records.map((record) => ({
          relation: String(record.get('relation')),
          count: toNumber(record.get('count')),
        })),
      };
      await this.setCachedValue(cacheKey, payload, CACHE_TTL_STATS_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async nodeDetails(nodeId: string): Promise<OptimusNodeSummary> {
    const cacheKey = this.cacheKey('node-details', { nodeId });
    const cached = await this.getCachedValue<OptimusNodeSummary>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const session = this.getSession();

    try {
      const result = await session.run(
        `
          MATCH (n:Entity {id: $nodeId})
          RETURN n, COUNT { (n)--() } AS degree
          LIMIT 1
        `,
        { nodeId },
      );

      const record = result.records[0];
      if (!record) {
        throw new Error(`OptimusKG node ${nodeId} not found`);
      }

      const payload = mapNode(record.get('n') as Neo4jNode, toNumber(record.get('degree')));
      await this.setCachedValue(cacheKey, payload, CACHE_TTL_NODE_DETAILS_SECONDS);
      return payload;
    } finally {
      await this.releaseSession(session);
    }
  }

  async subgraph(
    nodeId: string,
    radius: number,
    maxNodes: number,
    degreeLimit: number,
    relationshipTypes: string[] = [],
    nodeTypes: string[] = [],
  ): Promise<SerializedGraphPayload> {
    const session = this.getSession();
    const boundedRadius = clampInteger(radius, 1, MAX_SUBGRAPH_RADIUS);
    const boundedDegreeLimit = clampInteger(degreeLimit, 1, this.maxSubgraphDegreeLimit);
    const boundedMaxNodes = clampInteger(maxNodes, 1, this.maxSubgraphNodes);

    try {
      const centerResult = await session.run(
        `
          MATCH (center:Entity {id: $nodeId})
          RETURN center
        `,
        { nodeId },
      );

      const centerRecord = centerResult.records[0];
      if (!centerRecord) {
        return this.serializeGraph([], [], { centerNodeId: nodeId, radius: boundedRadius, truncated: false });
      }

      const center = centerRecord.get('center') as Neo4jNode;
      const nodesById = new Map<string, Neo4jNode>([[String(center.properties.id), center]]);
      const edgesById = new Map<string, OptimusEdgeSummary>();
      const visited = new Set<string>([String(center.properties.id)]);
      let frontier = [String(center.properties.id)];
      let truncated = false;

      for (let depth = 0; depth < boundedRadius && frontier.length > 0; depth += 1) {
        if (nodesById.size >= boundedMaxNodes) {
          truncated = true;
          break;
        }

        const remainingCapacity = Math.max(1, boundedMaxNodes - nodesById.size);
        const frontierBatchSize = Math.max(1, Math.min(frontier.length, remainingCapacity, FRONTIER_BATCH_LIMIT));
        const frontierBatch = frontier.slice(0, frontierBatchSize);
        if (frontier.length > frontierBatchSize) {
          truncated = true;
        }

        const expansionStep = await this.runExpansionStep({
          session,
          frontierBatch,
          centerNodeIds: [nodeId],
          nodeTypes,
          relationshipTypes,
          perNodeLimit: boundedDegreeLimit,
        });
        const expansionResult = expansionStep.result;
        if (expansionStep.degraded) {
          truncated = true;
        }

        const nextFrontier: string[] = [];
        const nextFrontierSet = new Set<string>();

        for (const record of expansionResult.records) {
          const source = record.get('source') as Neo4jNode;
          const target = record.get('target') as Neo4jNode;
          const relationship = record.get('rel') as Neo4jRelationship;
          const targetId = String(target.properties.id);
          const sourceId = String(source.properties.id);
          nodesById.set(sourceId, source);

          const edgeSummary = mapRelationship(relationship);
          edgesById.set(edgeSummary.id, edgeSummary);

          if (!nodesById.has(targetId)) {
            if (nodesById.size >= boundedMaxNodes) {
              truncated = true;
              continue;
            }

            nodesById.set(targetId, target);
          }

          if (!visited.has(targetId) && !nextFrontierSet.has(targetId)) {
            visited.add(targetId);
            nextFrontierSet.add(targetId);
            nextFrontier.push(targetId);
          }
        }

        frontier = nextFrontier;
      }

      const degreeResult = await session.run(
        `
          UNWIND $nodeIds AS candidateId
          MATCH (n:Entity {id: candidateId})
          RETURN n.id AS nodeId, COUNT { (n)--() } AS degree
        `,
        {
          nodeIds: [...nodesById.keys()],
        },
        { timeout: this.queryTimeoutMs },
      );

      const degreeByNodeId = new Map<string, number>(
        degreeResult.records.map((record) => [String(record.get('nodeId')), toNumber(record.get('degree'))]),
      );

      const nodes = [...nodesById.values()].map((node) =>
        mapNode(node, degreeByNodeId.get(String(node.properties.id)) ?? 0),
      );
      const edges = [...edgesById.values()].filter((edge) => nodesById.has(edge.from) && nodesById.has(edge.to));

      return this.serializeGraph(nodes, edges, {
        centerNodeId: nodeId,
        radius: boundedRadius,
        truncated,
      });
    } finally {
      await this.releaseSession(session);
    }
  }

  /**
   * Neighbourhood of each seed, trimmed to its most highly connected neighbours.
   * Unlike expandSubgraph this ranks by the neighbour's own degree (the KG has no edge scores,
   * so expandSubgraph's per-node LIMIT ends up alphabetical) and is bounded by the seed budget
   * in seed-neighbourhood.ts rather than by the shared degree-limit clamp.
   */
  async seedNeighbourhoods(seedIds: string[], preferredTypes: string[] = []): Promise<SerializedGraphPayload> {
    const boundedSeedIds = Array.from(new Set(seedIds.filter((seedId) => seedId.trim().length > 0)));
    const emptyPayload = () =>
      this.serializeGraph([], [], { expandedFromNodeIds: boundedSeedIds, radius: 1, truncated: false });

    if (boundedSeedIds.length === 0) {
      return emptyPayload();
    }

    const session = this.getSession();

    try {
      const rankResult = await session.run(
        `
          UNWIND $seedIds AS seedId
          MATCH (s:Entity {id: seedId})--(t:Entity)
          WITH seedId, s, t, COUNT { (t)--() } AS degree
          RETURN seedId,
                 COUNT { (s)--() } AS seedDegree,
                 t.id AS id,
                 coalesce(t.typeName, '') AS typeName,
                 degree
        `,
        { seedIds: boundedSeedIds },
        { timeout: this.expansionQueryTimeoutMs },
      );

      const seedDegrees = new Map<string, number>();
      const rows: SeedNeighbourRow[] = rankResult.records.map((record) => {
        const seedId = String(record.get('seedId'));
        seedDegrees.set(seedId, toNumber(record.get('seedDegree')));
        return {
          seedId,
          id: String(record.get('id')),
          typeName: String(record.get('typeName')),
          degree: toNumber(record.get('degree')),
        };
      });

      const selected = selectSeedNeighbours(rows, preferredTypes);
      if (selected.length === 0) {
        return emptyPayload();
      }

      const degreeByNodeId = new Map<string, number>(seedDegrees);
      for (const row of selected) {
        degreeByNodeId.set(row.id, row.degree);
      }

      const hydrateResult = await session.run(
        `
          UNWIND $pairs AS pair
          MATCH (s:Entity {id: pair.seedId})-[rel]-(t:Entity {id: pair.targetId})
          RETURN s AS source, rel, t AS target
        `,
        { pairs: selected.map((row) => ({ seedId: row.seedId, targetId: row.id })) },
        { timeout: this.expansionQueryTimeoutMs },
      );

      const nodesById = new Map<string, Neo4jNode>();
      const edgesById = new Map<string, OptimusEdgeSummary>();
      for (const record of hydrateResult.records) {
        const source = record.get('source') as Neo4jNode;
        const target = record.get('target') as Neo4jNode;
        const relationship = record.get('rel') as Neo4jRelationship;
        nodesById.set(String(source.properties.id), source);
        nodesById.set(String(target.properties.id), target);
        const edgeSummary = mapRelationship(relationship);
        edgesById.set(edgeSummary.id, edgeSummary);
      }

      const nodes = [...nodesById.values()].map((node) =>
        mapNode(node, degreeByNodeId.get(String(node.properties.id)) ?? 0),
      );
      const edges = [...edgesById.values()].filter((edge) => nodesById.has(edge.from) && nodesById.has(edge.to));

      return this.serializeGraph(nodes, edges, {
        expandedFromNodeIds: boundedSeedIds,
        radius: 1,
        truncated: false,
      });
    } finally {
      await this.releaseSession(session);
    }
  }

  async expandSubgraph(
    nodeIds: string[],
    hops: number,
    maxNodes: number,
    degreeLimit: number,
    relationshipTypes: string[] = [],
    nodeTypes: string[] = [],
  ): Promise<SerializedGraphPayload> {
    const boundedNodeIds = Array.from(new Set(nodeIds.filter((nodeId) => nodeId.trim().length > 0)));
    const boundedRadius = clampInteger(hops, 1, MAX_SUBGRAPH_RADIUS);
    const expansionSeedLimitApplied = nodeIds.length > boundedNodeIds.length;

    if (boundedNodeIds.length === 0) {
      return this.serializeGraph([], [], {
        expandedFromNodeIds: [],
        radius: boundedRadius,
        expansionSeedLimitApplied,
        truncated: false,
      });
    }

    const boundedDegreeLimit = clampInteger(degreeLimit, 1, this.maxSubgraphDegreeLimit);
    const boundedMaxNodes = clampInteger(maxNodes, 1, this.maxSubgraphNodes);
    const session = this.getSession();

    try {
      const seedResult = await session.run(
        `
          UNWIND $nodeIds AS seedId
          MATCH (center:Entity {id: seedId})
          RETURN center
        `,
        { nodeIds: boundedNodeIds },
      );

      const nodesById = new Map<string, Neo4jNode>();
      const edgesById = new Map<string, OptimusEdgeSummary>();
      const visited = new Set<string>();
      let frontier: string[] = [];
      let truncated = false;

      for (const record of seedResult.records) {
        const center = record.get('center') as Neo4jNode;
        const centerId = String(center.properties.id);
        if (visited.has(centerId)) {
          continue;
        }
        if (nodesById.size >= boundedMaxNodes) {
          truncated = true;
          continue;
        }

        nodesById.set(centerId, center);
        visited.add(centerId);
        frontier.push(centerId);
      }

      outer: for (let depth = 0; depth < boundedRadius && frontier.length > 0; depth += 1) {
        if (nodesById.size >= boundedMaxNodes) {
          truncated = true;
          break;
        }

        const nextFrontier: string[] = [];
        const nextFrontierSet = new Set<string>();

        for (let offset = 0; offset < frontier.length; offset += FRONTIER_BATCH_LIMIT) {
          if (nodesById.size >= boundedMaxNodes) {
            truncated = true;
            break outer;
          }

          const frontierBatch = frontier.slice(offset, offset + FRONTIER_BATCH_LIMIT);

          const expansionStep = await this.runExpansionStep({
            session,
            frontierBatch,
            centerNodeIds: boundedNodeIds,
            nodeTypes,
            relationshipTypes,
            perNodeLimit: boundedDegreeLimit,
          });
          if (expansionStep.degraded) {
            truncated = true;
          }

          for (const record of expansionStep.result.records) {
            const source = record.get('source') as Neo4jNode;
            const target = record.get('target') as Neo4jNode;
            const relationship = record.get('rel') as Neo4jRelationship;
            const targetId = String(target.properties.id);
            const sourceId = String(source.properties.id);
            nodesById.set(sourceId, source);

            const edgeSummary = mapRelationship(relationship);
            edgesById.set(edgeSummary.id, edgeSummary);

            if (!nodesById.has(targetId)) {
              if (nodesById.size >= boundedMaxNodes) {
                truncated = true;
                continue;
              }

              nodesById.set(targetId, target);
            }

            if (!visited.has(targetId) && !nextFrontierSet.has(targetId)) {
              visited.add(targetId);
              nextFrontierSet.add(targetId);
              nextFrontier.push(targetId);
            }
          }
        }

        frontier = nextFrontier;
      }

      const degreeResult = await session.run(
        `
          UNWIND $nodeIds AS candidateId
          MATCH (n:Entity {id: candidateId})
          RETURN n.id AS nodeId, COUNT { (n)--() } AS degree
        `,
        {
          nodeIds: [...nodesById.keys()],
        },
        { timeout: this.queryTimeoutMs },
      );

      const degreeByNodeId = new Map<string, number>(
        degreeResult.records.map((record) => [String(record.get('nodeId')), toNumber(record.get('degree'))]),
      );

      const nodes = [...nodesById.values()].map((node) =>
        mapNode(node, degreeByNodeId.get(String(node.properties.id)) ?? 0),
      );
      const edges = [...edgesById.values()].filter((edge) => nodesById.has(edge.from) && nodesById.has(edge.to));

      return this.serializeGraph(nodes, edges, {
        expandedFromNodeIds: boundedNodeIds,
        radius: boundedRadius,
        expansionSeedLimitApplied,
        truncated,
      });
    } finally {
      await this.releaseSession(session);
    }
  }

  async shortestPath(
    sourceId: string,
    targetId: string,
    maxDepth: number,
    relationshipTypes: string[] = [],
    nodeTypes: string[] = [],
  ): Promise<{ found: boolean; graph: SerializedGraphPayload }> {
    const session = this.getSession();
    const boundedMaxDepth = clampInteger(maxDepth, 1, 12);

    try {
      const result = await session.run(
        `
          MATCH (source:Entity {id: $sourceId}), (target:Entity {id: $targetId})
          MATCH path = shortestPath((source)-[*..${boundedMaxDepth}]-(target))
          WHERE path IS NOT NULL
            AND ALL(node IN nodes(path) WHERE size($nodeTypes) = 0 OR node.typeName IN $nodeTypes OR node.typeCode IN $nodeTypes)
            AND ALL(rel IN relationships(path) WHERE size($relationshipTypes) = 0 OR type(rel) IN $relationshipTypes)
          RETURN nodes(path) AS nodes, relationships(path) AS relationships
        `,
        {
          sourceId,
          targetId,
          relationshipTypes,
          nodeTypes,
        },
        { timeout: this.shortestPathQueryTimeoutMs },
      );

      const record = result.records[0];
      if (!record) {
        return {
          found: false,
          graph: this.serializeGraph([], [], { sourceId, targetId, maxDepth: boundedMaxDepth }),
        };
      }

      const nodes = (record.get('nodes') as Neo4jNode[]).map((node) => mapNode(node));
      const edges = (record.get('relationships') as Neo4jRelationship[]).map(mapRelationship);

      return {
        found: true,
        graph: this.serializeGraph(nodes, edges, {
          sourceId,
          targetId,
          maxDepth: boundedMaxDepth,
          pathFound: true,
        }),
      };
    } finally {
      await this.releaseSession(session);
    }
  }

  private serializeGraph(
    nodes: OptimusNodeSummary[],
    edges: OptimusEdgeSummary[],
    attributes: Record<string, unknown> = {},
  ): SerializedGraphPayload {
    return {
      attributes: {
        source: 'OptimusKG',
        generatedAt: new Date().toISOString(),
        ...attributes,
      },
      options: {
        type: 'mixed',
        multi: true,
        allowSelfLoops: true,
      },
      nodes: nodes.map((node) => ({
        key: node.id,
        attributes: compactProperties({
          ID: node.id,
          label: node.displayName,
          nodeType: node.typeName,
          typeCode: node.typeCode,
          degree: node.degree,
          description: typeof node.properties.description === 'string' ? node.properties.description : undefined,
          ...node.properties,
        }),
      })),
      edges: edges.map((edge) => ({
        key: edge.id,
        source: edge.from,
        target: edge.to,
        undirected: edge.undirected,
        attributes: compactProperties({
          relation: edge.relation,
          label: edge.relation,
          edgeType: edge.relation,
          labelCode: edge.labelCode,
          undirected: edge.undirected,
          ...edge.properties,
        }),
      })),
    };
  }
}
