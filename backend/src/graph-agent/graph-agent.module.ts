import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis from 'ioredis';
import { AlgorithmModule } from '@/algorithm/algorithm.module';
import { OptimusKgModule } from '@/optimuskg/optimuskg.module';
import { ThrottlerBehindProxyGuard } from '@/llm/llm-throttle.guard';
import { ConversationGraphStateService } from './conversation-graph-state.service';
import { EvidenceAgentService } from './evidence-agent.service';
import { CypherAgentService } from './cypher-agent.service';
import { GraphAnalysisService } from './graph-analysis.service';
import { GraphContextAgentService } from './graph-context-agent.service';
import { GraphAgentLlmService } from './graph-agent-llm.service';
import { GraphAgentController } from './graph-agent.controller';
import { GraphAgentToolCallingService } from './graph-agent-tool-calling.service';
import { GraphAgentToolsService } from './graph-agent-tools.service';
import { GraphAlgorithmsService } from './graph-algorithms.service';
import { GraphMaterializationService } from './graph-materialization.service';
import { GraphRetrieverService } from './graph-retriever.service';
import { QueryRouterService } from './query-router.service';
import { RetrievalOperationsService } from './retrieval-operations.service';
import { ExploreAnswerNetworkService } from './explore-answer-network.service';
import { LlmModule } from '@/llm/llm.module';

@Module({
  imports: [
    AlgorithmModule,
    OptimusKgModule,
    LlmModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        throttlers: [
          {
            name: 'short',
            ttl: 10000,
            limit: 20,
          },
          {
            name: 'long',
            ttl: 60000,
            limit: 40,
          },
        ],
        storage: new ThrottlerStorageRedisService(
          new Redis({
            host: configService.get('REDIS_HOST', 'localhost'),
            port: configService.get('REDIS_PORT', 6379),
            password: configService.get('REDIS_PASSWORD'),
            keyPrefix: 'throttler:graph-agent:',
          }),
        ),
      }),
    }),
  ],
  controllers: [GraphAgentController],
  providers: [
    ThrottlerBehindProxyGuard,
    ConversationGraphStateService,
    GraphAgentLlmService,
    GraphContextAgentService,
    QueryRouterService,
    RetrievalOperationsService,
    CypherAgentService,
    GraphAnalysisService,
    GraphMaterializationService,
    GraphAlgorithmsService,
    GraphRetrieverService,
    EvidenceAgentService,
    GraphAgentToolsService,
    GraphAgentToolCallingService,
    ExploreAnswerNetworkService,
  ],
})
export class GraphAgentModule {}
