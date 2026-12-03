import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver } from 'neo4j-driver';
import { tavily } from '@tavily/core';

import { PromptDto } from './model.constants';
import { ModelProviderService } from './model-provider.service';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';

import { createKGTools } from './tools';
import {
  GenerationContext,
  executeResponseStream,
  executeKGFastResponseStream,
  executeKGPlan,
  executeKGChatStreamWithPlan,
} from './generation';

@Injectable()
export class LangGraphService implements OnModuleDestroy, OnModuleInit {
  private readonly logger = new Logger(LangGraphService.name);
  private tavilyClient: ReturnType<typeof tavily> | null = null;
  private neo4jDriver: Driver;

  constructor(
    private configService: ConfigService,
    private readonly modelProviderService: ModelProviderService,
    private readonly performanceLoggerService: PerformanceLoggerService,
  ) {
    const tavilyApiKey = this.configService.get<string>('TAVILY_API_KEY');
    if (tavilyApiKey) {
      this.tavilyClient = tavily({ apiKey: tavilyApiKey });
    }

    const neo4jUri = this.configService.get<string>('NEO4J_URI_chat') || 'bolt://localhost:7687';
    const neo4jUser = this.configService.get<string>('NEO4J_USER') || 'neo4j';
    const neo4jPassword = this.configService.get<string>('NEO4J_PASSWORD') || 'password';

    this.neo4jDriver = neo4j.driver(neo4jUri, neo4j.auth.basic(neo4jUser, neo4jPassword));
  }

  async onModuleDestroy() {
    if (this.neo4jDriver) {
      await this.neo4jDriver.close();
    }
  }

  onModuleInit() {
    this.logger.log('LangGraphService initialized');
  }

  private get generationContext(): GenerationContext {
    return {
      modelProviderService: this.modelProviderService,
      performanceLoggerService: this.performanceLoggerService,
      logger: this.logger,
    };
  }

  public generateKGTools(promptDto: PromptDto, requestId?: string) {
    return createKGTools({
      neo4jDriver: this.neo4jDriver,
      tavilyClient: this.tavilyClient,
      performanceLoggerService: this.performanceLoggerService,
      promptDto,
      requestId,
    });
  }


  public generateResponseStream(promptDto: PromptDto) {
    return executeResponseStream(this.generationContext, promptDto);
  }

  public generateKGFastResponseStream(promptDto: PromptDto, requestId?: string) {
    const tools = this.generateKGTools(promptDto, requestId);
    return executeKGFastResponseStream(this.generationContext, promptDto, tools, requestId);
  }

  public async generateKGPlan(promptDto: PromptDto, requestId?: string): Promise<string> {
    return executeKGPlan(this.generationContext, promptDto, requestId);
  }

  public async generateKGChatStream(promptDto: PromptDto, requestId?: string) {
    const plan = await this.generateKGPlan(promptDto, requestId);
    return this.generateKGChatStreamWithPlan(promptDto, plan, requestId);
  }

  public async generateKGChatStreamWithPlan(promptDto: PromptDto, plan: string, requestId?: string) {
    const tools = this.generateKGTools(promptDto, requestId);
    return executeKGChatStreamWithPlan(this.generationContext, promptDto, plan, tools, requestId);
  }
}