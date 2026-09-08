import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { GRAPH_DROP_QUERY, NEO4J_CONFIG, NEO4J_DRIVER } from '@/neo4j/neo4j.constants';
import type { Neo4jConfig } from '@/interfaces';
import { Driver, Session, SessionMode } from 'neo4j-driver';
import { RedisService } from '@/redis/redis.service';
import { regexp } from '@/neo4j/neo4j.util';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class Neo4jService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Neo4jService.name);
  private readonly sessionPools = new Map<string, Session[]>();
  private readonly MAX_POOL_SIZE: number;
  private readonly KEY_EXPIRY: number;
  private readonly optimusDatabase: string;

  constructor(
    @Inject(NEO4J_CONFIG) private readonly config: Neo4jConfig,
    @Inject(NEO4J_DRIVER) private readonly driver: Driver,
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {
    this.MAX_POOL_SIZE = this.configService.get<number>('NEO4J_MAX_POOL_SIZE') ?? 10;
    this.KEY_EXPIRY = this.configService.get<number>('REDIS_KEY_EXPIRY') ?? 120;
    this.optimusDatabase = this.configService.get<string>('OPTIMUSKG_NEO4J_DATABASE', 'optimus');
  }

  async onModuleInit() {
    try {
      await this.driver.getServerInfo();
      this.logger.log('Connected to Neo4j');
      this.logger.log(`Database: ${this.config.database}`);
      await this.redisService.onKeyExpiration(async (key: string) => {
        key = key.replace(regexp`^${this.redisService.keyPrefix}`, '');
        if (key.startsWith('user:')) return;
        const exists = await this.graphExists(key);
        if (exists) {
          const session = this.getSession();
          await session.run(GRAPH_DROP_QUERY, { graphName: key });
          await this.releaseSession(session);
        }
      });
    } catch (error) {
      this.logger.error('Database not connected');
      this.logger.error(error);
    }
  }

  async onModuleDestroy() {
    await this.driver.close();
  }

  async graphExists(graphName: string): Promise<boolean> {
    const session = this.getSession();
    const result = await session.run<{ exists: boolean }>(
      'CALL gds.graph.exists($graphName) YIELD exists RETURN exists',
      { graphName },
    );
    await this.releaseSession(session);
    return result.records[0].get('exists');
  }

  async bindGraph(graphName: string, userID: string) {
    const result = await this.redisService.redisClient.multi().get(userID).ttl(userID).exec();
    if (!result) return;
    const [[, val], [, ttl]] = result;
    if (val) {
      if (val === graphName) {
        if ((await this.redisService.redisClient.exists(graphName)) === 1) return;
      } else {
        const num = await this.redisService.redisClient.decr(val as string);
        if (num === 0) {
          const session = this.getSession();
          await this.redisService.redisClient.del(val as string);
          await session.run(GRAPH_DROP_QUERY, { graphName: val });
          await this.releaseSession(session);
        }
      }
    }
    await this.redisService.redisClient
      .multi()
      .incr(graphName)
      .expire(graphName, this.KEY_EXPIRY)
      .set(userID, graphName, 'EX', Math.max(ttl as number, 120))
      .exec();
  }

  private getPool(mode: SessionMode, database = this.config.database ?? '') {
    const key = `${mode}:${database}`;
    const pool = this.sessionPools.get(key);
    if (pool) {
      return pool;
    }

    const created: Session[] = [];
    this.sessionPools.set(key, created);
    return created;
  }

  getSession(mode: SessionMode = 'READ', database = this.config.database): Session {
    const pool = this.getPool(mode, database ?? '');
    if (pool.length > 0) {
      return pool.pop()!;
    }
    return this.driver.session({
      database,
      defaultAccessMode: mode,
    });
  }

  async releaseSession(session: Session, mode: SessionMode = 'READ', database = this.config.database) {
    const pool = this.getPool(mode, database ?? '');
    if (pool.length < this.MAX_POOL_SIZE) {
      pool.push(session);
    } else {
      await session.close();
    }
  }

  // The Optimus knowledge graph (:Entity nodes) lives in its own database, separate from the
  // app-wide default (:Gene/:Disease). Anything querying :Entity must go through this pair -
  // both halves, or the session lands back in the wrong pool (pool key is `${mode}:${database}`).
  getOptimusSession(mode: SessionMode = 'READ'): Session {
    return this.getSession(mode, this.optimusDatabase);
  }

  async releaseOptimusSession(session: Session, mode: SessionMode = 'READ') {
    await this.releaseSession(session, mode, this.optimusDatabase);
  }
}
