import { KG_FAST_SYSTEM_PROMPT, KG_PLANNING_PROMPT, KG_SYSTEM_PROMPT } from './prompts';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver } from 'neo4j-driver'; // Added Neo4j driver library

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

import {
  PromptDto,
  DEFAULT_MODEL,
} from './model.constants';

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
import { ToolUniverseMcpService } from './tooluniverse-mcp.service';

@Injectable()
export class LangGraphService implements OnModuleDestroy {

  // Basic Configuration 
  private modelRegistry: ProviderRegistryProvider<
    { nvidia: OpenAICompatibleProvider },
    ':'
  >;

  private tavilyClient: ReturnType<typeof tavily> | null = null;
  private neo4jDriver: Driver; // Neo4j driver instance pool

  constructor(
    private configService: ConfigService,
    private readonly toolUniverseMcpService: ToolUniverseMcpService,
  ) {
    const nvidiaApiKey = this.configService.get<string>('NVIDIA_API_KEY');

    if (!nvidiaApiKey) {
      throw new Error('NVIDIA_API_KEY is not configured');
    }

    const tavilyApiKey = this.configService.get<string>('TAVILY_API_KEY');

    if (tavilyApiKey) {
      this.tavilyClient = tavily({
        apiKey: tavilyApiKey,
      });
    }

    this.modelRegistry = createProviderRegistry({
      nvidia: createOpenAICompatible({
        name: 'nvidia',
        apiKey: nvidiaApiKey,
        baseURL: 'https://integrate.api.nvidia.com/v1',
      }),
    });

    // Extract connection environment properties safely
    const neo4jUri = this.configService.get<string>('NEO4J_URI') || 'bolt://localhost:7687';
    const neo4jUser = this.configService.get<string>('NEO4J_USERNAME') || 'neo4j';
    const neo4jPassword = this.configService.get<string>('NEO4J_PASSWORD') || 'password123';
    
    this.neo4jDriver = neo4j.driver(neo4jUri, neo4j.auth.basic(neo4jUser, neo4jPassword));
  }

  async onModuleDestroy() {
    // Teardown long-lived active socket pools gracefully
    await this.neo4jDriver.close();
  }

  /**
   * Deep-converts Neo4j native 64-bit Integer representations back into standard JS numbers.
   * This ensures payload structures pass cleanly to the LLM context.
   */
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

  // Core Prompts & Instructions
  private readonly NODE_ANNOTATION_INSTRUCTIONS = `
IMPORTANT NODE ANNOTATION RULES:

Whenever you mention important graph entities discovered from tools,
annotate them using:

[node:NODE_ID:LABEL]

Examples:

[node:gene_123:TP53]
[node:disease_42:Breast Cancer]

Rules:
- Only use IDs returned by tools.
- Never invent IDs.
- Only annotate important entities.
- Prefer genes, diseases, pathways, hubs, biomarkers, and connector nodes.
`;

  private readonly SYSTEM_PROMPT = `
Answer biomedical questions precisely.

Rules:
- Return concise responses.
- Focus on genes, pathways, interactions.
- Small explanations unless explicitly requested.
`;

  private readonly KG_SYSTEM_PROMPT = KG_SYSTEM_PROMPT;
  private readonly KG_FAST_SYSTEM_PROMPT = KG_FAST_SYSTEM_PROMPT;
  private readonly KG_PLANNING_PROMPT = KG_PLANNING_PROMPT;

  // Helper Functions
  private toProviderModelName(modelId: `nvidia:${string}`): string {
    const [provider, model] = modelId.split(':');

    if (provider === 'nvidia' && model) {
      return model;
    }

    return DEFAULT_MODEL.split(':')[1];
  }

  private createLangChainModel(modelId: `nvidia:${string}`) {
    return new ChatOpenAI({
      model: this.toProviderModelName(modelId),
      apiKey: this.configService.get<string>('NVIDIA_API_KEY'),
      configuration: {
        baseURL: 'https://integrate.api.nvidia.com/v1',
      },
      temperature: 0.1,
    });
  }

  private normalizeMessageContent(content: unknown): string {
    if (typeof content === 'string') {
      return content;
    }

    if (content && typeof content === 'object') {
      return JSON.stringify(content);
    }

    return String(content ?? '');
  }

  private toModelMessages(rawMessages: unknown[]): ModelMessage[] {
    const messages: ModelMessage[] = [];

    for (const rawMessage of rawMessages) {
      if (!rawMessage || typeof rawMessage !== 'object') {
        continue;
      }

      const message = rawMessage as {
        role?: string;
        content?: unknown;
        text?: unknown;
        parts?: Array<{
          type?: string;
          text?: string;
        }>;
      };

      const role = message.role;

      if (role !== 'system' && role !== 'assistant' && role !== 'user') {
        continue;
      }

      const partText = message.parts
        ?.map((part) => part.text)
        .filter((part): part is string => typeof part === 'string' && part.length > 0)
        .join('');

      const content = this.normalizeMessageContent(
        message.content ?? message.text ?? partText ?? '',
      );

      messages.push({
        role,
        content,
      });
    }

    return messages;
  }

  private toLangGraphMessages(promptDto: PromptDto): BaseMessage[] {
    const request = promptDto as PromptDto & {
      messages?: UIMessage[];
    };

    const messages: BaseMessage[] = [];

    for (const message of this.toModelMessages(request.messages ?? [])) {
      const content = this.normalizeMessageContent(message.content);

      if (message.role === 'system') {
        messages.push(new SystemMessage(content));
        continue;
      }

      if (message.role === 'assistant') {
        messages.push(new AIMessage(content));
        continue;
      }

      if (message.role === 'user') {
        messages.push(new HumanMessage(content));
      }
    }

    return messages;
  }

  private formatSelectedNodeContext(promptDto: PromptDto): string {
    const request = promptDto as PromptDto & {
      selectedNodeContext?: Array<{
        id: string;
        label: string;
      }>;
    };

    if (!request.selectedNodeContext?.length) {
      return '';
    }

    const nodes = request.selectedNodeContext
      .map((n) => `- ${n.label} (ID: ${n.id})`)
      .join('\n');

    return `
CURRENT CONTEXT - SELECTED NODES:

${nodes}
`;
  }

  private normalizeResponse(response: unknown): string {
    if (typeof response === 'string') {
      return response;
    }

    if (response && typeof response === 'object') {
      const r = response as { content?: unknown };
      if (typeof r.content === 'string') {
        return r.content;
      }
    }

    return 'Plan unavailable.';
  }

  // Generation Pipelines
  
  public generateResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & {
      model?: string;
      messages?: UIMessage[];
    };

    const model = request.model || DEFAULT_MODEL;

    let systemPrompt = this.SYSTEM_PROMPT;
    if (request.diseaseName || request.networkStatistics) {
      const contextLines: string[] = [];
      
      if (request.diseaseName) {
        contextLines.push(`Current disease context: ${request.diseaseName}`);
      }
      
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

    return streamText({
      model: this.modelRegistry.languageModel(model),
      messages,
      temperature: 0,
      topP: 0.7,
      maxOutputTokens: 4096,
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'llm-generate-response',
      },
    });
  }

  /**
   * FAST MODE: Direct execution stream utilizing identical KG System Prompts
   * and Node Context arrangements, completely skipping planning steps.
   */
 public generateKGFastResponseStream(promptDto: PromptDto) {
    const request = promptDto as PromptDto & {
      model?: string;
      messages?: UIMessage[];
    };

    const modelId = request.model || DEFAULT_MODEL;

    // 1. Generate local graph tools passing the active session configuration parameters
    const allKgTools = this.generateKGTools(promptDto);
    const fastModeTools: Record<string, any> = {};

    if (allKgTools.searchBiomedicalContext) {
      fastModeTools.searchBiomedicalContext = allKgTools.searchBiomedicalContext;
    }
    
    // Also expose the new Cypher tool to Fast Mode so users can still execute queries quickly
    if (allKgTools.runCypherQuery) {
      fastModeTools.runCypherQuery = allKgTools.runCypherQuery;
    }

    // 2. Assemble the context-grounded system instructions
    const systemPrompt = `
${this.KG_FAST_SYSTEM_PROMPT}

${this.NODE_ANNOTATION_INSTRUCTIONS}

${this.formatSelectedNodeContext(promptDto)}

Response rules:
1. Address the user's request efficiently using the provided context.
2. Maintain focus on key biological relationships and node clusters.
3. Annotate important entities using:
[node:NODE_ID:LABEL]
4. Direct answer execution mode active: Do not formulate structural plans. You may invoke graph search tools or literature verification functions directly if strictly necessary.
`;

    const messages: ModelMessage[] = [
      {
        role: 'system',
        content: systemPrompt,
      },
      ...convertToModelMessages((request.messages ?? []) as UIMessage[]),
    ];

    // 3. Execute the performance-optimized generation stream
    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      messages,
      tools: fastModeTools,
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 4096,
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'kg-chat-fast-mode',
      },
    });
  }

  public async generateKGPlan(promptDto: PromptDto): Promise<string> {
    const request = promptDto as PromptDto & { model?: string };
    const modelId = (request.model || DEFAULT_MODEL) as `nvidia:${string}`;
    const model = this.createLangChainModel(modelId);

    const incomingMessages = this.toLangGraphMessages(promptDto);
    const userText = (promptDto as any).text as string | undefined;
    const messages = userText
      ? [new HumanMessage(userText), ...incomingMessages]
      : incomingMessages;

    try {
      const response = await model.invoke([
        new SystemMessage(`
${this.KG_PLANNING_PROMPT}

${this.formatSelectedNodeContext(promptDto)}
         
the user current input is ${userText} answer based on that and the KG_PLANNING_PROMPT guidelines.
        `),
        ...messages,
      ]);

      return this.normalizeResponse(response.content);
    } catch (error) {
      return `
1. Inspect graph state
2. Run graph tools
3. Validate findings
4. Synthesize response
`;
    }
  }

  public async generateKGChatStream(promptDto: PromptDto) {
    const plan = await this.generateKGPlan(promptDto);
    return this.generateKGChatStreamWithPlan(promptDto, plan);
  }

  public async generateKGChatStreamWithPlan(promptDto: PromptDto, plan: string) {
    const request = promptDto as PromptDto & {
      model?: string;
      messages?: UIMessage[];
    };

    const modelId = (request.model || DEFAULT_MODEL) as `nvidia:${string}`;

    // Forward the promptDto containing the session database key into the tool factory mapping
    const tools = {
      ...this.generateKGTools(promptDto),
    };

    const systemPrompt = `
${this.KG_SYSTEM_PROMPT}

${this.NODE_ANNOTATION_INSTRUCTIONS}

${this.formatSelectedNodeContext(promptDto)}

Approved Execution Plan:

${plan}

Response rules:

1. Start with the execution plan.
2. Execute tools when needed.
3. Highlight important graph entities.
4. Annotate important entities using:

[node:NODE_ID:LABEL]

5. Never invent node IDs.
6. Only use IDs returned by tools.
`;

    const messages: ModelMessage[] = [
      {
        role: 'system',
        content: systemPrompt,
      },
      ...convertToModelMessages((request.messages ?? []) as UIMessage[]),
    ];

    return streamText({
      model: this.modelRegistry.languageModel(modelId),
      messages,
      tools,
      stopWhen: stepCountIs(5),
      temperature: 0.1,
      topP: 0.9,
      maxOutputTokens: 4096,
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'kg-chat-tool-calling',
      },
    });
  }

  // Built-in Graph Manipulation & Query Toolset
  public generateKGTools(promptDto: PromptDto) {
    const kgTools: Record<string, any> = {};

    // Safely extract target session database, falling back to basic neo4j configuration
    const targetDatabase = (promptDto as any).database || 'neo4j';

    // NEW TOOL: Isolated Read-Only Cypher Processing Interface
    kgTools.runCypherQuery = tool({
      description: `Execute a strict read-only Cypher graph evaluation statement against the current active dynamic Neo4j instance session database (${targetDatabase}). Use this tool to perform precise sub-graph matches, list direct relationships, or run node property filtering that standard static analytical APIs cannot gather.`,
      inputSchema: z.object({
        query: z.string().describe('The clean Cypher query string to execute. Example: MATCH (n)-[r]->(m) RETURN n,r,m LIMIT 5'),
      }),
      execute: async ({ query }) => {
        // Build session routed explicitly to the dynamic isolated space
        const session = this.neo4jDriver.session({ database: targetDatabase });
        try {
          const result = await session.run(query);
          
          const rawRecords = result.records.map((record) => record.toObject());
          const records = this.formatNeo4jData(rawRecords);

          return {
            success: true,
            database: targetDatabase,
            summary: `Returned ${records.length} database entities matching layout query patterns.`,
            records,
          };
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
              includeDomains: [
                'pubmed.ncbi.nlm.nih.gov',
                'www.ncbi.nlm.nih.gov',
                'www.uniprot.org',
              ],
            });

            return {
              answer: res.answer,
              query: res.query,
              results: res.results.map((r: any) => ({
                title: r.title,
                url: r.url,
                content: r.content,
                score: r.score,
              })),
            };
          } catch (e) {
            return {
              error: e instanceof Error ? e.message : 'Search failed',
            };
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
    });

    kgTools.findSimplePaths = tool({
      description: 'Find paths between nodes.',
      inputSchema: z.object({
        sourceLabelOrId: z.string(),
        targetLabelOrId: z.string(),
        maxLength: z.string().optional().default('5'),
        maxPaths: z.string().optional().default('100'),
      }),
    });

    kgTools.highlightNodes = tool({
      description: 'Highlight graph nodes.',
      inputSchema: z.object({
        nodeLabelsOrIds: z.array(z.string()),
        color: z.string().optional(),
      }),
    });

    kgTools.computeCentrality = tool({
      description: 'Compute graph centrality.',
      inputSchema: z.object({
        metric: z.enum(['degree', 'betweenness', 'closeness', 'eigenvector']),
      }),
    });

    kgTools.computeNetworkStatistics = tool({
      description: 'Compute network statistics.',
      inputSchema: z.object({}),
    });

    return kgTools;
  }

  // Diagnostic Test Framework
  public async testToolUniverseTools() {
    const tools = await this.toolUniverseMcpService.getTools();
    console.log('Available tools:', Object.keys(tools));

    const testCases: Record<string, Record<string, unknown>> = {
      PubMed_search_articles: { query: 'Alzheimer disease biomarkers' },
      UniProt_get_entry_by_accession: { accession: 'P04637' },
      search_clinical_trials: { condition: 'Alzheimer disease' },
      FAERS_count_death_related_by_drug: { drug_name: 'Aspirin' },
      DGIdb_get_drug_gene_interactions: { gene: 'BRCA1' },
      GDC_get_mutation_frequency: { gene: 'TP53', cancer_type: 'BRCA' },
      ChEMBL_get_molecule: { chembl_id: 'CHEMBL25' },
      get_HPO_ID_by_phenotype: { phenotype: 'Seizures' },
      MedlinePlus_get_genetics_condition_by_name: { condition_name: 'Cystic fibrosis' },
    };

    for (const toolName of Object.keys(tools)) {
      const tool = tools[toolName];
      if (!testCases[toolName]) {
        continue;
      }

      try {
        const result = await tool.execute(testCases[toolName]);
      } catch (error) {
        console.error(`FAILED: ${toolName}`, error);
      }
    }
  }
}