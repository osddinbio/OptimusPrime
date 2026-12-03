import { Module } from '@nestjs/common';
import { LlmController } from './llm.controller';
import { LlmService } from './llm.service';
import { LangGraphService  as LangGraphLlmService } from './LLM';
import { ToolUniverseMcpService } from './tooluniverse-mcp.service';
import { ModelProviderService } from './model-provider.service';
import { TestPipelineLoggerService } from '@/graph-agent/test-pipeline-logger.service';
import { ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { ConfigModule, ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        throttlers: [
          {
            name: 'short',
            ttl: 10000, // 10 seconds
            limit: 20,
          },
          {
            name: 'long',
            ttl: 60000, // 1 minute
            limit: 40,
          },
        ],
        storage: new ThrottlerStorageRedisService(
          new Redis({
            host: configService.get('REDIS_HOST', 'localhost'),
            port: configService.get('REDIS_PORT', 6379),
            password: configService.get('REDIS_PASSWORD'),
            keyPrefix: 'throttler:llm:',
          }),
        ),
      }),
    }),
  ],
  controllers: [LlmController],
  providers: [LlmService, LangGraphLlmService, ToolUniverseMcpService, ModelProviderService, TestPipelineLoggerService],
  exports: [ModelProviderService],
})
export class LlmModule {}
