import { SYSTEM_PROMPT, KG_FAST_SYSTEM_PROMPT, KG_PLANNING_PROMPT, KG_SYSTEM_PROMPT } from './prompts';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver } from 'neo4j-driver';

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

import { z } from 'zod';

import { PromptDto, DEFAULT_MODEL } from './model.constants';

import {
  createOpenAICompatible,
  OpenAICompatibleProvider,
} from '@ai-sdk/openai-compatible';

import { tavily } from '@tavily/core';

import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';

import { ChatOpenAI } from '@langchain/openai';
import { ModelProviderService } from './model-provider.service';

@Injectable()
export class LangGraphService implements OnModuleDestroy, OnModuleInit {
  private readonly logger = new Logger(LangGraphService.name);
  private modelRegistry: ProviderRegistryProvider< Record<string, OpenAICompatibleProvider>,':' >;
  private tavilyClient: ReturnType<typeof tavily> | null = null;
  private neo4jDriver: Driver;
  private readonly llmHttpDebug: boolean;
  private readonly nvidiaBaseUrl: string;

  constructor(
    private configService: ConfigService,
    private readonly modelProviderService: ModelProviderService,
  ) {
    this.llmHttpDebug = /^(1|true|yes|on)$/i.test(this.configService.get<string>('LLM_HTTP_DEBUG') ?? '');
    this.nvidiaBaseUrl = (this.configService.get<string>('NVIDIA_BASE_URL') || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
    const nvidiaApiKey = this.configService.get<string>('NVIDIA_API_KEY');
    const tavilyApiKey = this.configService.get<string>('TAVILY_API_KEY');

    if (tavilyApiKey) {
      this.tavilyClient = tavily({
        apiKey: tavilyApiKey,
      });
    }

    const neo4jUri = this.configService.get<string>('NEO4J_URI_chat') || 'bolt://localhost:7687';
    const neo4jUser = this.configService.get<string>('NEO4J_USER') || 'neo4j';
    const neo4jPassword = this.configService.get<string>('NEO4J_PASSWORD') || 'password';
    
    this.neo4jDriver = neo4j.driver(
      neo4jUri,
      neo4j.auth.basic(neo4jUser, neo4jPassword)
    );

    const providers: Record<string, OpenAICompatibleProvider> = {
      nvidia: createOpenAICompatible({
        name: 'nvidia',
        apiKey: nvidiaApiKey,
        baseURL: this.nvidiaBaseUrl,
        fetch: this.createLoggedFetch('nvidia'),
      }),
    };

    this.logger.log(
      `KG provider configured ${JSON.stringify({
        provider: 'nvidia',
        baseURL: this.nvidiaBaseUrl,
        apiKeyPresent: Boolean(nvidiaApiKey),
        apiKeyPreview: this.maskApiKey(nvidiaApiKey || ''),
        httpProxy: this.configService.get<string>('HTTP_PROXY') || process.env.HTTP_PROXY || null,
        httpsProxy: this.configService.get<string>('HTTPS_PROXY') || process.env.HTTPS_PROXY || null,
        noProxy: this.configService.get<string>('NO_PROXY') || process.env.NO_PROXY || null,
        llmHttpDebug: this.llmHttpDebug,
      })}`,
    );

    this.modelRegistry = createProviderRegistry(providers);
  }

  async onModuleDestroy() {
    if (this.neo4jDriver) {
      await this.neo4jDriver.close();
    }
  }

  onModuleInit() {
    this.logger.log(
      `LangGraphService initialized ${JSON.stringify({
        provider: 'nvidia',
        baseURL: this.nvidiaBaseUrl,
        apiKeyPresent: Boolean(this.configService.get<string>('NVIDIA_API_KEY')),
        apiKeyPreview: this.maskApiKey(this.configService.get<string>('NVIDIA_API_KEY') || ''),
        httpProxy: this.configService.get<string>('HTTP_PROXY') || process.env.HTTP_PROXY || null,
        httpsProxy: this.configService.get<string>('HTTPS_PROXY') || process.env.HTTPS_PROXY || null,
        noProxy: this.configService.get<string>('NO_PROXY') || process.env.NO_PROXY || null,
        llmHttpDebug: this.llmHttpDebug,
      })}`,
    );
  }

  private formatNeo4jData(obj: any): any {
    if (obj === null || obj === undefined) return obj;
    if (neo4j.isInt(obj)) return obj.toNumber();
    if (Array.isArray(obj)) return obj.map((item) => this.formatNeo4jData(item));
    if (typeof obj === 'object') {
      const formatted: Record<string, any> = {};
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          formatted[key] = this.formatNeo4jData(obj[key]);
        }
      }
      return formatted;
    }
    return obj;
  }

  private readonly NODE_ANNOTATION_INSTRUCTIONS = `
IMPORTANT NODE ANNOTATION RULES:
Whenever you mention any graph entities discovered from tools, annotate them using: [node:NODE_ID:LABEL]
Examples: [node:gene_123:TP53], [node:disease_42:Breast Cancer]
Rules: Copy NODE_ID verbatim from a successful graph tool's id field. Never use a rank, count, score, degree, list position, or label as an ID. Never invent, shorten, normalize, or infer IDs. If an exact tool-returned ID is unavailable, use plain text without node markup.
`;

  private readonly SYSTEM_PROMPT = SYSTEM_PROMPT;
  private readonly KG_SYSTEM_PROMPT = KG_SYSTEM_PROMPT;
  private readonly KG_FAST_SYSTEM_PROMPT = KG_FAST_SYSTEM_PROMPT;
  private readonly KG_PLANNING_PROMPT = KG_PLANNING_PROMPT;

  private toProviderModelName(modelId: string): string {
    const [, model] = modelId.split(':');
    return model || DEFAULT_MODEL.split(':')[1];
  }

  /**
   * Resolves and forces the model string primitive to a strict template literal type required by the registry
   */
  private resolveKgModel(model?: string): `nvidia:${string}` {
    const target = model || DEFAULT_MODEL;
    return (target.includes(':') ? target : `nvidia:${target}`) as `nvidia:${string}`;
  }

  private createLangChainModel(modelId: `nvidia:${string}`) {
    const modelName = this.toProviderModelName(modelId);

    this.logger.log(
      `KG LangChain model config ${JSON.stringify({
        modelId,
        modelName,
        baseURL: this.nvidiaBaseUrl,
        apiKeyPresent: Boolean(this.configService.get<string>('NVIDIA_API_KEY')),
        apiKeyPreview: this.maskApiKey(this.configService.get<string>('NVIDIA_API_KEY') || ''),
        httpProxy: this.configService.get<string>('HTTP_PROXY') || process.env.HTTP_PROXY || null,
        httpsProxy: this.configService.get<string>('HTTPS_PROXY') || process.env.HTTPS_PROXY || null,
        noProxy: this.configService.get<string>('NO_PROXY') || process.env.NO_PROXY || null,
      })}`,
    );

    const config: any = {
      model: modelName,
      apiKey: this.configService.get<string>('NVIDIA_API_KEY'),
      configuration: {
        baseURL: this.nvidiaBaseUrl,
        fetch: this.createLoggedFetch('nvidia-langchain'),
      },
      temperature: 0.3,
      maxTokens: 4096,
    };

    return new ChatOpenAI(config);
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
      .map((n) => `- ${n.label} (ID: ${n.id})`)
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

  // =========================================================
  // Generation Pipelines
  // =========================================================

  public generateResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = this.resolveKgModel(request.model);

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

    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      system: systemPrompt, 
      messages: convertToModelMessages(request.messages ?? []),
      temperature: 0,
      topP: 0.7,
      maxOutputTokens: 4096,
    });
  }

  public generateKGFastResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = this.resolveKgModel(request.model);

    const allKgTools = this.generateKGTools(promptDto);
    const fastModeTools: Record<string, any> = {};

    if (allKgTools.searchBiomedicalContext) fastModeTools.searchBiomedicalContext = allKgTools.searchBiomedicalContext;
    if (allKgTools.runCypherQuery) fastModeTools.runCypherQuery = allKgTools.runCypherQuery;

    const systemPrompt = `
${this.KG_FAST_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}
`;

    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      system: systemPrompt, 
      messages: convertToModelMessages(request.messages ?? []),
      tools: fastModeTools,
      temperature: 1,
      topP:0.9,
      maxOutputTokens: 4096,
    });
  }

  public async generateKGPlan(promptDto: PromptDto): Promise<string> {
    try {
      const request = promptDto as PromptDto & { model?: string };
      const modelId = this.resolveKgModel(request.model);
      this.logger.log(
        `KG plan request config ${JSON.stringify({
          modelId,
          modelName: this.toProviderModelName(modelId),
          baseURL: this.nvidiaBaseUrl,
          apiKeyPresent: Boolean(this.configService.get<string>('NVIDIA_API_KEY')),
          apiKeyPreview: this.maskApiKey(this.configService.get<string>('NVIDIA_API_KEY') || ''),
          httpProxy: this.configService.get<string>('HTTP_PROXY') || process.env.HTTP_PROXY || null,
          httpsProxy: this.configService.get<string>('HTTPS_PROXY') || process.env.HTTPS_PROXY || null,
          noProxy: this.configService.get<string>('NO_PROXY') || process.env.NO_PROXY || null,
          llmHttpDebug: this.llmHttpDebug,
        })}`,
      );
      const model = this.createLangChainModel(modelId);

      const incomingMessages = this.toLangGraphMessages(promptDto);
      const userText = (promptDto as any).text as string | undefined;
      const messages = userText ? [new HumanMessage(userText), ...incomingMessages] : incomingMessages;

      this.logger.log(
        `KG plan invoking LangChain model ${JSON.stringify({
          modelId,
          modelName: this.toProviderModelName(modelId),
        })}`,
      );

      const response = await model.invoke([
        new SystemMessage(`${this.KG_PLANNING_PROMPT}\n${this.formatSelectedNodeContext(promptDto)}`),
        ...messages,
      ]);
      return this.normalizeResponse(response.content);
    } catch (error) {
      try {
        console.error('[KG PLAN] Model invocation failed', {
          modelId: ((promptDto as any).model) ?? undefined,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      } catch (logErr) {
        console.error('[KG PLAN] Error while logging invocation failure', logErr);
      }

      console.error('Graceful Fallback Active - KG Planner Error:', error);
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

    // Destructure runCypherQuery out to explicitly deny the model access to raw Cypher executions
    const { runCypherQuery, ...tools } = this.generateKGTools(promptDto);

    const systemPrompt = `
${this.KG_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}

Approved Execution Plan:
${plan}
`;

    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      system: systemPrompt, 
      messages: convertToModelMessages(request.messages ?? []),
      tools, 
      stopWhen: stepCountIs(5),
      temperature: 0.6,
      topP: 0.9,
      maxOutputTokens: 4096,
      // onError: (error) => {
      //   const errorMessage = error instanceof Error ? error.message : String(error);
      //   this.logger.error(`KG chat stream failed: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
      //   return 'The response stream was interrupted after the tool results were received. Retry the request to continue.';
      // },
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
          return { success: false, database: targetDatabase, error: error instanceof Error ? error.message : String(error) };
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
      description: 'Search for nodes by label using fuzzy matching. Only returns visible nodes.',
      inputSchema: z.object({
        query: z.string().describe('Search query for node labels'),
        nodeType: z.string().optional().describe('Filter by specific node type'),
        limit: z.string().optional().default('50').describe('Maximum results to return (numeric string)'),
      }),
    });


   kgTools.findSimplePaths = tool({
      description:
        'Find simple paths between two nodes using graphology-simple-path. Returns shortest paths first. Excludes paths through hidden nodes.',
      inputSchema: z.object({
        sourceLabelOrId: z.string().describe('Source node label or ID'),
        targetLabelOrId: z.string().describe('Target node label or ID'),
        maxLength: z.string().optional().default('5').describe('Maximum path length (numeric string)'),
        maxPaths: z.string().optional().default('100').describe('Maximum paths to find (numeric string)'),
      }),
    });

      kgTools.getNeighborhood = tool({
      description: 'Get immediate neighbors of node(s). Excludes hidden neighbors.',
      inputSchema: z.object({
        nodeLabelsOrIds: z.array(z.string()).describe('Center node labels or IDs'),
        hops: z.string().optional().default('1').describe('Number of hops (numeric string)'),
      }),
    });
  kgTools.highlightNodes = tool({
      description: 'Highlight nodes and zoom camera to them.',
      inputSchema: z.object({
        nodeLabelsOrIds: z.array(z.string()).describe('Nodes to highlight'),
        color: z
          .string()
          .optional()
          .describe("Don't use this unless highlight color is specified by the user (hex or css name)"),
      }),
    });

     kgTools.computeCentrality = tool({
      description:
        'Calculate centrality metrics (degree, betweenness, closeness, eigenvector). Only computes for visible nodes.',
      inputSchema: z.object({
        metric: z.enum(['degree', 'betweenness', 'closeness', 'eigenvector']).describe('Centrality metric to compute'),
        nodeIds: z
          .array(z.string())
          .optional()
          .describe('Specific nodes to compute (optional, computes all if omitted)'),
      }),
    });

     kgTools.computeNetworkStatistics = tool({
      description: 'Compute overall graph metrics. Only computes for visible nodes/edges.',
      inputSchema: z.object({}),
    });


    return kgTools;
  }

  private createLoggedFetch(provider: 'nvidia' | 'nvidia-langchain'): typeof fetch {
    return async (input, init) => {
      const method = init?.method || 'GET';
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined));
      const authorization = headers.get('authorization');

      if (this.llmHttpDebug) {
        this.logger.log(
          `${provider} request ${JSON.stringify({
            provider,
            method,
            url,
            authorization: authorization ? this.maskAuthorization(authorization) : null,
            contentType: headers.get('content-type'),
            httpProxy: this.configService.get<string>('HTTP_PROXY') || process.env.HTTP_PROXY || null,
            httpsProxy: this.configService.get<string>('HTTPS_PROXY') || process.env.HTTPS_PROXY || null,
            noProxy: this.configService.get<string>('NO_PROXY') || process.env.NO_PROXY || null,
          })}`,
        );
      }

      const response = await fetch(input, init);
      const contentType = response.headers.get('content-type');
      const location = response.headers.get('location');
      const shouldLogBody = this.llmHttpDebug || !response.ok || !contentType?.toLowerCase().includes('application/json');

      if (shouldLogBody) {
        let preview: string | null = null;
        try {
          preview = (await response.clone().text()).slice(0, 500);
        } catch (error) {
          preview = `<<failed to read response preview: ${error instanceof Error ? error.message : String(error)}>>`;
        }

        this.logger.warn(
          `${provider} response ${JSON.stringify({
            provider,
            method,
            url,
            status: response.status,
            statusText: response.statusText,
            contentType,
            location,
            headers: Object.fromEntries(response.headers.entries()),
            bodyPreview: preview,
          })}`,
        );
      }

      return response;
    };
  }

  private maskAuthorization(value: string) {
    const [scheme, token] = value.split(/\s+/, 2);
    return `${scheme || 'Bearer'} ${this.maskApiKey(token || '')}`;
  }

  private maskApiKey(value: string) {
    if (!value) {
      return '';
    }

    if (value.length <= 8) {
      return `${value.slice(0, 2)}***`;
    }

    return `${value.slice(0, 4)}***${value.slice(-4)}`;
  }
}
