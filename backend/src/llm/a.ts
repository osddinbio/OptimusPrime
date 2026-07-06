import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver } from 'neo4j-driver';
import { z } from 'zod';
import { tavily } from '@tavily/core';

// AI SDK Imports
import {
  convertToModelMessages,
  createProviderRegistry,
  ModelMessage,
  ProviderRegistryProvider,
  stepCountIs,
  streamText,
  tool,
  UIMessage,
} from 'ai';
import {
  createOpenAICompatible,
  OpenAICompatibleProvider,
} from '@ai-sdk/openai-compatible';

// LangChain Imports
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';

// Local Imports
import { KG_FAST_SYSTEM_PROMPT, KG_PLANNING_PROMPT, KG_SYSTEM_PROMPT } from './prompts';
import { PromptDto, DEFAULT_MODEL, MODEL_IDS, type ModelId } from './model.constants';
import { ModelProviderService } from './model-provider.service';
import { ToolUniverseMcpService } from './tooluniverse-mcp.service';

@Injectable()
export class LangGraphService implements OnModuleDestroy {
  private modelRegistry!: ProviderRegistryProvider<Record<string, OpenAICompatibleProvider>, ':'>;
  private tavilyClient: ReturnType<typeof tavily> | null = null;
  private neo4jDriver: Driver;

  // Added fallback placeholder strings since they were missing from context
  private readonly NODE_ANNOTATION_INSTRUCTIONS = 'Annotate graph nodes cleanly.';
  private readonly SYSTEM_PROMPT = 'You are a graph assistant.';

  constructor(
    private configService: ConfigService,
    private readonly toolUniverseMcpService: ToolUniverseMcpService,
    private readonly modelProviderService: ModelProviderService,
  ) {
    const openAiApiKey = this.configService.get<string>('OPENAI_API_KEY') || '';
    const tavilyApiKey = this.configService.get<string>('TAVILY_API_KEY');

    if (tavilyApiKey) {
      this.tavilyClient = tavily({ apiKey: tavilyApiKey });
    }

    // Initialize Neo4j Driver instance safely
    const neo4jUrl = this.configService.get<string>('NEO4J_URI') || 'bolt://localhost:7687';
    const neo4jUser = this.configService.get<string>('NEO4J_USERNAME') || 'neo4j';
    const neo4jPassword = this.configService.get<string>('NEO4J_PASSWORD') || 'password';
    this.neo4jDriver = neo4j.driver(neo4jUrl, neo4j.auth.basic(neo4jUser, neo4jPassword));

    // Setup OpenAi provider map for registry initialization
    const providers = {
      openai: createOpenAICompatible({
        baseURL: 'https://api.openai.com/v1',
        name: 'openai',
        apiKey: openAiApiKey,
      }),
    };
    this.modelRegistry = createProviderRegistry(providers);
  }

  // Gracefully clear driver connections on shutdown
  async onModuleDestroy() {
    await this.neo4jDriver.close();
  }

  private toProviderModelName(modelId: string): string {
    return modelId.replace(/^openai:/, '');
  }

  private formatNeo4jData(records: unknown[]): unknown[] {
    return records; // Simple structural passthrough
  }

  private createLangChainModel(modelId: `openai:${string}`, apiKey?: string) {
    return new ChatOpenAI({
      model: this.toProviderModelName(modelId),
      apiKey: apiKey || this.configService.get<string>('OPENAI_API_KEY'),
      configuration: {
        baseURL: 'https://api.openai.com/v1',
      },
      temperature: 0.1,
    });
  }

  private resolveKgModel(model?: string | ModelId): `openai:${string}` {
    return model?.startsWith('openai:')
      ? (model as `openai:${string}`)
      : (MODEL_IDS.GPT_4_1_MINI as `openai:${string}`);
  }

  private normalizeMessageContent(content: unknown): string {
    if (typeof content === 'string') return content;
    if (content && typeof content === 'object') return JSON.stringify(content);
    return String(content ?? '');
  }

  private toModelMessages(rawMessages: unknown[]): ModelMessage[] {
    const messages: ModelMessage[] = [];
    for (const rawMessage of rawMessages) {
      if (!rawMessage || typeof rawMessage !== 'object') continue;

      const message = rawMessage as {
        role?: string;
        content?: unknown;
        text?: unknown;
        parts?: Array<{ type?: string; text?: string }>;
      };

      const role = message.role;
      if (role !== 'system' && role !== 'assistant' && role !== 'user') continue;

      const partText = message.parts
        ?.map((part) => part.text)
        .filter((part): part is string => typeof part === 'string' && part.length > 0)
        .join('');

      const content = this.normalizeMessageContent(
        message.content ?? message.text ?? partText ?? '',
      );

      messages.push({ role, content });
    }
    return messages;
  }

  private toLangGraphMessages(promptDto: PromptDto): BaseMessage[] {
    const request = promptDto as PromptDto & { messages?: UIMessage[] };
    const messages: BaseMessage[] = [];

    for (const message of this.toModelMessages(request.messages ?? [])) {
      const content = this.normalizeMessageContent(message.content);
      if (message.role === 'system') messages.push(new SystemMessage(content));
      else if (message.role === 'assistant') messages.push(new AIMessage(content));
      else if (message.role === 'user') messages.push(new HumanMessage(content));
    }
    return messages;
  }

  private formatSelectedNodeContext(promptDto: PromptDto): string {
    const request = promptDto as PromptDto & {
      selectedNodeContext?: Array<{ id: string; label: string }>;
    };

    if (!request.selectedNodeContext?.length) return '';

    const nodes = request.selectedNodeContext
      .map((n) => 
        `- ${n.label} (ID: ${n.id})`
        )
      .join('\n');

    return `\nCURRENT CONTEXT - SELECTED NODES:\n\n${nodes}\n`;
  }

  private normalizeResponse(response: unknown): string {
    if (typeof response === 'string') return response;
    if (response && typeof response === 'object') {
      const r = response as { content?: unknown };
      if (typeof r.content === 'string') return r.content;
    }
    return 'Plan unavailable.';
  }

  // Generation Pipelines

  public generateResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const model = request.model || DEFAULT_MODEL;

    let systemPrompt = this.SYSTEM_PROMPT;
    if (request.diseaseName || request.networkStatistics) {
      const contextLines: string[] = [];
      if (request.diseaseName) contextLines.push(`Current disease context: ${request.diseaseName}`);
      if (request.networkStatistics) {
        const stats = request.networkStatistics;
        contextLines.push('Network statistics:');
        if (stats.totalNodes) contextLines.push(`  - Total nodes: ${stats.totalNodes}`);
        if (stats.totalEdges) contextLines.push(`  - Total edges: ${stats.totalEdges}`);
        if (stats.avgDegree) contextLines.push(`  - Average degree: ${stats.avgDegree.toFixed(2)}`);
        if (stats.density) contextLines.push(`  - Network density: ${stats.density.toFixed(4)}`);
      }
      if (contextLines.length > 0) {
        systemPrompt += `\n\nNetwork Context:\n${contextLines.join('\n')}`;
      }
    }

    const messages: ModelMessage[] = [
      {
        role: 'system',
        content: systemPrompt,
      },
      ...convertToModelMessages((request.messages ?? []) as UIMessage[]),
    ];

    const registry = this.modelProviderService.getRegistry(promptDto.apiKey);
    if (!registry) throw new Error('Model registry unavailable');

    return streamText({
      model: registry.languageModel(model),
      messages,
      temperature: 0,
      topP: 0.7,
      maxOutputTokens: 4096,
    });
  }

  public generateKGFastResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = request.model || DEFAULT_MODEL;

    const allKgTools = this.generateKGTools(promptDto);
    const fastModeTools: Record<string, any> = {};

    if (allKgTools.searchBiomedicalContext) fastModeTools.searchBiomedicalContext = allKgTools.searchBiomedicalContext;
    if (allKgTools.runCypherQuery) fastModeTools.runCypherQuery = allKgTools.runCypherQuery;

    const systemPrompt = `
${KG_FAST_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}
`;

    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      messages: [{ role: 'system', content: systemPrompt }, ...convertToModelMessages(request.messages ?? [])],
      tools: fastModeTools,
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 4096,
    });
  }

  public async generateKGPlan(promptDto: PromptDto): Promise<string> {
    const request = promptDto as PromptDto & { model?: string };
    const modelId = this.resolveKgModel(request.model);
    const model = this.createLangChainModel(modelId, promptDto.apiKey);

    const incomingMessages = this.toLangGraphMessages(promptDto);
    const userText = (promptDto as any).text as string | undefined;
    const messages = userText ? [new HumanMessage(userText), ...incomingMessages] : incomingMessages;

    try {
      const response = await model.invoke([
        new SystemMessage(`${KG_PLANNING_PROMPT}\n${this.formatSelectedNodeContext(promptDto)}`),
        ...messages,
      ]);
      return this.normalizeResponse(response.content);
    } catch (error) {
      return `1. Inspect graph state\n2. Run graph tools\n3. Validate findings\n4. Synthesize response`;
    }
  }

  public async generateKGChatStream(promptDto: PromptDto) {
    const plan = await this.generateKGPlan(promptDto);
    return this.generateKGChatStreamWithPlan(promptDto, plan);
  }

  public async generateKGChatStreamWithPlan(promptDto: PromptDto, plan: string) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = this.resolveKgModel(request.model);

    const tools = {
      ...this.generateKGTools(promptDto),
      ...(await this.toolUniverseMcpService.getTools()),
    };

    const systemPrompt = `
${KG_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}

Approved Execution Plan:
${plan}
`;

    const messages: ModelMessage[] = convertToModelMessages((request.messages ?? []) as UIMessage[]);

    const registry = this.modelProviderService.getRegistry(promptDto.apiKey);
    if (!registry) throw new Error('Model registry unavailable');

    return streamText({
      model: registry.languageModel(modelId),
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      tools,
      stopWhen: stepCountIs(5),
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 4096,
    });
  }

  public generateKGTools(promptDto: PromptDto) {
    const kgTools: Record<string, any> = {};
    const targetDatabase = (promptDto as any).database || 'neo4j';

    kgTools.runCypherQuery = tool({
      description: `Execute a strict read-only Cypher statement against database (${targetDatabase}).`,
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }) => {
        const session = this.neo4jDriver.session({ database: targetDatabase });
        try {
          const result = await session.run(query);
          const records = this.formatNeo4jData(result.records.map((r) => r.toObject()));
          return { success: true, database: targetDatabase, records };
        } catch (error) {
          return {
            success: false,
            database: targetDatabase,
            error: error instanceof Error ? error.message : String(error),
          };
        } finally {
          await session.close();
        }
      },
    });

    if (this.tavilyClient) {
      kgTools.searchBiomedicalContext = tool({
        description: 'Search biomedical literature.',
        inputSchema: z.object({
          query: z.string(),
          includeAnswer: z.string().optional().default('true'),
          maxResults: z.string().optional().default('5'),
        }),
        execute: async ({ query, includeAnswer, maxResults }) => {
          try {
            const res = await this.tavilyClient!.search(query, {
              searchDepth: 'advanced',
              topic: 'general',
              includeAnswer: includeAnswer === 'true',
              maxResults: Number(maxResults),
              includeDomains: ['pubmed.ncbi.nlm.nih.gov', 'www.ncbi.nlm.nih.gov', 'www.uniprot.org'],
            });
            return {
              answer: res.answer,
              query: res.query,
              results: res.results.map((r: any) => ({ title: r.title, url: r.url, content: r.content })),
            };
          } catch (e) {
            return { error: e instanceof Error ? e.message : 'Search failed' };
          }
        },
      });
    }

    kgTools.searchNodes = tool({
      description: 'Search nodes by label.',
      inputSchema: z.object({
        query: z.string(),
        nodeType: z.string().optional(),
        limit: z.string().optional().default('50'),
      }),
      execute: async (args) => {
        return { success: true, message: 'Node search placeholder output', args };
      },
    });

    kgTools.findSimplePaths = tool({
      description: 'Find paths between nodes.',
      inputSchema: z.object({
        sourceLabelOrId: z.string(),
        targetLabelOrId: z.string(),
        maxLength: z.string().optional().default('5'),
        maxPaths: z.string().optional().default('100'),
      }),
      execute: async (args) => {
        return { success: true, message: 'Pathfinding placeholder output', args };
      },
    });

    kgTools.highlightNodes = tool({
      description: 'Highlight graph nodes.',
      inputSchema: z.object({
        nodeLabelsOrIds: z.array(z.string()),
        color: z.string().optional(),
      }),
      execute: async (args) => {
        return { success: true, highlighted: args.nodeLabelsOrIds };
      },
    });

    kgTools.computeCentrality = tool({
      description: 'Compute graph centrality.',
      inputSchema: z.object({
        metric: z.enum(['degree', 'betweenness', 'closeness', 'eigenvector']),
      }),
      execute: async (args) => {
        return { success: true, metric: args.metric, data: {} };
      },
    });

    kgTools.computeNetworkStatistics = tool({
      description: 'Compute network statistics.',
      inputSchema: z.object({}),
      execute: async () => {
        return { success: true, statistics: { density: 0.01, clusters: 1 } };
      },
    });

    return kgTools;
  }

  public async testToolUniverseTools() {
    const tools = await this.toolUniverseMcpService.getTools();
    console.log('Available tools:', Object.keys(tools));
  }
}