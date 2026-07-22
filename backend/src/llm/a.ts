import { SYSTEM_PROMPT, KG_FAST_SYSTEM_PROMPT, KG_PLANNING_PROMPT, KG_SYSTEM_PROMPT } from './prompts';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver } from 'neo4j-driver';

import {
  convertToModelMessages,
  generateText,
  ModelMessage,
  stepCountIs,
  streamText,
  tool,
  UIMessage,
} from 'ai';

import { z } from 'zod';

import { PromptDto, DEFAULT_MODEL } from './model.constants';

import { tavily } from '@tavily/core';
import { ModelProviderService } from './model-provider.service';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';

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
  }

  async onModuleDestroy() {
    if (this.neo4jDriver) {
      await this.neo4jDriver.close();
    }
  }

  onModuleInit() {
    this.logger.log('LangGraphService initialized');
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
IMPORTANT NODE LINK RULES:
When you mention any graph entity discovered from tools, write the visible entity label as a standard Markdown link using:
[LABEL](/__kg_node__/NODE_ID)
Examples: [TP53](/__kg_node__/gene_123), [Breast Cancer](/__kg_node__/disease_42)
Rules: Copy NODE_ID verbatim from a successful graph tool's id field. Never use a rank, count, score, degree, list position, or label as an ID. Never invent, shorten, normalize, or infer IDs. If an exact tool-returned ID is unavailable, use plain text without a node link.
Do not add a separate "Annotation:" line or repeat the same node again just to attach a link.
Formatting rule: keep the node link on the main mention itself, inline with the bullet or sentence text, for example "- [TP53](/__kg_node__/gene_123) is a direct partner." and not a bullet followed by a second linked line.
Never use the legacy custom syntax [node:NODE_ID:LABEL].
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
  private resolveKgModel(model?: string) {
    return this.modelProviderService.resolveModel(model, 'low');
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
    const modelRegistry = this.modelProviderService.getRegistryForModel(modelId, request.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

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
      model: (modelRegistry as any).languageModel(modelId),
      system: systemPrompt, 
      messages: convertToModelMessages(request.messages ?? []),
      temperature: 0,
      topP: 0.7,
      maxOutputTokens: 4096,
    });
  }

  public generateKGFastResponseStream(promptDto: PromptDto, requestId?: string) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = this.resolveKgModel(request.model);
    const modelRegistry = this.modelProviderService.getRegistryForModel(modelId, request.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

    const allKgTools = this.generateKGTools(promptDto, requestId);
    const fastModeTools: Record<string, any> = {};

    if (allKgTools.searchBiomedicalContext) fastModeTools.searchBiomedicalContext = allKgTools.searchBiomedicalContext;
    if (allKgTools.runCypherQuery) fastModeTools.runCypherQuery = allKgTools.runCypherQuery;

    const systemPrompt = `
${this.KG_FAST_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}
`;

    this.performanceLoggerService.phaseStart(requestId, 'KGFastAgent');
    const startedAt = Date.now();

    return streamText({
      model: (modelRegistry as any).languageModel(modelId),
      system: systemPrompt,
      messages: convertToModelMessages(request.messages ?? []),
      tools: fastModeTools,
      temperature: 0.2,
      topP: 0.3,
      maxOutputTokens: 4096,
      onFinish: ({ finishReason, usage, toolCalls }) => {
        this.performanceLoggerService.phaseEnd(requestId, 'KGFastAgent');
        this.performanceLoggerService.llmCall(requestId, {
          provider: modelId.split(':')[0] ?? null,
          model: modelId,
          purpose: 'kg-fast',
          reasoningLevel: 'low',
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          toolCalls: toolCalls?.length ?? 0,
          finishReason,
          durationMs: Date.now() - startedAt,
          status: 'success',
        });
        this.performanceLoggerService.requestEnd(requestId, { status: 'success', model: modelId });
      },
      onError: ({ error }) => {
        this.performanceLoggerService.phaseEnd(requestId, 'KGFastAgent');
        const message = error instanceof Error ? error.message : String(error);
        this.performanceLoggerService.llmCall(requestId, {
          provider: modelId.split(':')[0] ?? null,
          model: modelId,
          purpose: 'kg-fast',
          reasoningLevel: 'low',
          durationMs: Date.now() - startedAt,
          status: 'error',
          error: message,
        });
        this.performanceLoggerService.error(requestId, { phase: 'KGFastAgent', message });
        this.performanceLoggerService.requestEnd(requestId, { status: 'error', model: modelId });
      },
    });
  }

  public async generateKGPlan(promptDto: PromptDto, requestId?: string): Promise<string> {
    this.performanceLoggerService.phaseStart(requestId, 'PlanningAgent');
    const startedAt = Date.now();
    let modelId: string | undefined;
    try {
      const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
      modelId = this.resolveKgModel(request.model);
      const modelRegistry = this.modelProviderService.getRegistryForModel(modelId, request.apiKey);
      if (!modelRegistry) {
        throw new Error('Model registry is unavailable');
      }
      const incomingMessages = this.toModelMessages(request.messages ?? []);
      const userText = (promptDto as any).text as string | undefined;
      const messages =
        incomingMessages.length > 0
          ? incomingMessages
          : userText
            ? [{ role: 'user', content: userText } satisfies ModelMessage]
            : [];

      this.logger.log(
        `KG plan request config ${JSON.stringify({
          modelId,
          modelName: this.toProviderModelName(modelId),
        })}`,
      );

      const response = await generateText({
        model: (modelRegistry as any).languageModel(modelId),
        system: `${this.KG_PLANNING_PROMPT}\n${this.formatSelectedNodeContext(promptDto)}`,
        messages,
        temperature: 0.3,
        maxOutputTokens: 4096,
      });
      this.performanceLoggerService.llmCall(requestId, {
        provider: modelId.split(':')[0] ?? null,
        model: modelId,
        purpose: 'planning',
        reasoningLevel: 'low',
        inputTokens: response.usage?.inputTokens ?? null,
        outputTokens: response.usage?.outputTokens ?? null,
        toolCalls: 0,
        finishReason: response.finishReason,
        durationMs: Date.now() - startedAt,
        status: 'success',
      });
      return this.normalizeResponse(response.text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.performanceLoggerService.llmCall(requestId, {
        provider: modelId?.split(':')[0] ?? null,
        model: modelId ?? null,
        purpose: 'planning',
        reasoningLevel: 'low',
        durationMs: Date.now() - startedAt,
        status: 'error',
        error: message,
      });
      try {
        console.error('[KG PLAN] Model invocation failed', {
          modelId: ((promptDto as any).model) ?? undefined,
          error: message,
          stack: error instanceof Error ? error.stack : undefined,
        });
      } catch (logErr) {
        console.error('[KG PLAN] Error while logging invocation failure', logErr);
      }

      console.error('Graceful Fallback Active - KG Planner Error:', error);
      return `1. Inspect graph state\n2. Run graph tools\n3. Validate findings\n4. Synthesize response`;
    } finally {
      this.performanceLoggerService.phaseEnd(requestId, 'PlanningAgent');
    }
  }

  private logToolCallsFromStep(requestId: string | undefined, toolCalls: unknown, toolResults: unknown) {
    const calls = Array.isArray(toolCalls) ? toolCalls : [];
    const results = Array.isArray(toolResults) ? toolResults : [];
    const skipTools = new Set(['runCypherQuery', 'searchBiomedicalContext']);

    for (const call of calls as Array<{ toolName?: string; toolCallId?: string }>) {
      const toolName = call.toolName;
      if (!toolName || skipTools.has(toolName)) {
        continue;
      }
      const matchingResult = (results as Array<{ toolCallId?: string; result?: unknown }>).find(
        (result) => result.toolCallId === call.toolCallId,
      );
      this.performanceLoggerService.toolCall(requestId, {
        tool: toolName,
        durationMs: 0,
        success: matchingResult !== undefined,
      });
    }
  }

  public async generateKGChatStream(promptDto: PromptDto, requestId?: string) {
    const plan = await this.generateKGPlan(promptDto, requestId);
    return this.generateKGChatStreamWithPlan(promptDto, plan, requestId);
  }

  public async generateKGChatStreamWithPlan(promptDto: PromptDto, plan: string, requestId?: string) {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    const modelId = this.resolveKgModel(request.model);
    const modelRegistry = this.modelProviderService.getRegistryForModel(modelId, request.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

    // Destructure runCypherQuery out to explicitly deny the model access to raw Cypher executions
    const { runCypherQuery, ...tools } = this.generateKGTools(promptDto, requestId);

    const systemPrompt = `
${this.KG_SYSTEM_PROMPT}
${this.NODE_ANNOTATION_INSTRUCTIONS}
${this.formatSelectedNodeContext(promptDto)}

Approved Execution Plan:
${plan}
`;

    this.performanceLoggerService.phaseStart(requestId, 'KGChatAgent');
    const startedAt = Date.now();

    return streamText({
      model: (modelRegistry as any).languageModel(modelId),
      system: systemPrompt,
      messages: convertToModelMessages(request.messages ?? []),
      tools,
      stopWhen: stepCountIs(5),
      temperature: 0.6,
      topP: 0.9,
      maxOutputTokens: 4096,
      onStepFinish: ({ toolCalls: stepToolCalls, toolResults }) => {
        this.logToolCallsFromStep(requestId, stepToolCalls, toolResults);
      },
      onFinish: ({ finishReason, usage, toolCalls }) => {
        this.performanceLoggerService.phaseEnd(requestId, 'KGChatAgent');
        this.performanceLoggerService.llmCall(requestId, {
          provider: modelId.split(':')[0] ?? null,
          model: modelId,
          purpose: 'kg-chat',
          reasoningLevel: 'low',
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          toolCalls: toolCalls?.length ?? 0,
          finishReason,
          durationMs: Date.now() - startedAt,
          status: 'success',
        });
        this.performanceLoggerService.requestEnd(requestId, { status: 'success', model: modelId });
      },
      onError: ({ error }) => {
        this.performanceLoggerService.phaseEnd(requestId, 'KGChatAgent');
        const message = error instanceof Error ? error.message : String(error);
        this.performanceLoggerService.llmCall(requestId, {
          provider: modelId.split(':')[0] ?? null,
          model: modelId,
          purpose: 'kg-chat',
          reasoningLevel: 'low',
          durationMs: Date.now() - startedAt,
          status: 'error',
          error: message,
        });
        this.performanceLoggerService.error(requestId, { phase: 'KGChatAgent', message });
        this.performanceLoggerService.requestEnd(requestId, { status: 'error', model: modelId });
      },
      // onError: (error) => {
      //   const errorMessage = error instanceof Error ? error.message : String(error);
      //   this.logger.error(`KG chat stream failed: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
      //   return 'The response stream was interrupted after the tool results were received. Retry the request to continue.';
      // },
    });
  }

  public generateKGTools(promptDto: PromptDto, requestId?: string) {
    const kgTools: Record<string, any> = {};
    const targetDatabase = (promptDto as any).database || 'neo4j';

    kgTools.runCypherQuery = tool({
      description: `Execute a strict read-only Cypher statement against database (${targetDatabase}).`,
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }) => {
        const startedAt = Date.now();
        const session = this.neo4jDriver.session({ database: targetDatabase });
        try {
          const result = await session.run(query);
          const records = this.formatNeo4jData(result.records.map((r) => r.toObject()));
          this.performanceLoggerService.neo4jQuery(requestId, {
            queryName: 'runCypherQuery',
            durationMs: Date.now() - startedAt,
            rowsReturned: result.records.length,
            success: true,
            cypher: query,
          });
          return { success: true, database: targetDatabase, records };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.performanceLoggerService.neo4jQuery(requestId, {
            queryName: 'runCypherQuery',
            durationMs: Date.now() - startedAt,
            success: false,
            error: message,
            cypher: query,
          });
          return { success: false, database: targetDatabase, error: message };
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
          const startedAt = Date.now();
          try {
            const res = await this.tavilyClient!.search(query, {
              searchDepth: 'advanced',
              topic: 'general',
              includeAnswer: includeAnswer === 'true',
              maxResults: Number(maxResults),
              includeDomains: ['pubmed.ncbi.nlm.nih.gov', 'www.ncbi.nlm.nih.gov', 'www.uniprot.org'],
            });
            this.performanceLoggerService.externalCall(requestId, {
              service: 'Tavily/PubMed',
              durationMs: Date.now() - startedAt,
              success: true,
            });
            return {
              answer: res.answer,
              query: res.query,
              results: res.results.map((r: any) => ({ title: r.title, url: r.url, content: r.content })),
            };
          } catch (e) {
            const message = e instanceof Error ? e.message : 'Search failed';
            this.performanceLoggerService.externalCall(requestId, {
              service: 'Tavily/PubMed',
              durationMs: Date.now() - startedAt,
              success: false,
              error: message,
            });
            return { error: message };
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
}
