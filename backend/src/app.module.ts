import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { Neo4jModule } from './neo4j/neo4j.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Neo4jScheme } from '@/interfaces';
import { GraphqlModule } from './graphql/graphql.module';
import { LlmModule } from './llm/llm.module';
import { AlgorithmModule } from './algorithm/algorithm.module';
import { RedisModule } from './redis/redis.module';
import { RedisService } from '@/redis/redis.service';
import { ClickhouseModule } from './clickhouse/clickhouse.module';
import { APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { OptimusKgModule } from './optimuskg/optimuskg.module';
import { GraphAgentModule } from './graph-agent/graph-agent.module';
import { LoggingModule } from './logging/logging.module';

function parseNeo4jUri(uri?: string): { scheme: Neo4jScheme; host: string; port: number } | null {
  if (!uri) {
    return null;
  }

  try {
    const parsed = new URL(uri);
    return {
      scheme: parsed.protocol.replace(':', '') as Neo4jScheme,
      host: parsed.hostname,
      port: Number(parsed.port || 7687),
    };
  } catch {
    return null;
  }
}

@Module({
  imports: [
    LoggingModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      cache: true,
    }),
    Neo4jModule.forRootAsync({
      useFactory: (configService: ConfigService) => ({
        scheme: configService.get<Neo4jScheme>('NEO4J_SCHEME', 'bolt'),
        host: configService.get<string>('NEO4J_HOST', 'localhost'),
        port: configService.get<number>('NEO4J_PORT', 7687),
        username: configService.get<string>('NEO4J_USERNAME', 'neo4j'),
        password: configService.get<string>('NEO4J_PASSWORD', ''),
        database: configService.get<string>('NEO4J_DATABASE', 'tbep'),
        maxConnectionPoolSize: configService.get<number>('NEO4J_MAX_CONNECTION_POOL_SIZE', 100),
        connectionAcquisitionTimeout: configService.get<number>('NEO4J_CONNECTION_ACQUISITION_TIMEOUT_MS', 60000),
      }),
      inject: [ConfigService],
    }),
    GraphqlModule,
    LlmModule,
    AlgorithmModule,
    {
      module: RedisModule,
      global: true,
      exports: [RedisService],
    },
    ClickhouseModule,
    OptimusKgModule,
    GraphAgentModule,
  ],
  providers: [
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
  ],
  controllers: [AppController],
})
export class AppModule {}
