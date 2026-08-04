import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  convertToModelMessages,
  createUIMessageStream,
  generateObject,
  type ModelMessage,
  streamText,
  UIMessage,
  type UIMessageStreamWriter,
  tool,
  stepCountIs,
} from 'ai';
import { z } from 'zod';
import { PromptDto, DEFAULT_MODEL, type ModelId } from '@/llm/model.constants';
import { LlmProviderUnavailableError, ModelProviderService } from './model-provider.service';
import { tavily } from '@tavily/core';
import {
  buildExploreBiomedicalAnswerPrompt,
  buildExploreBiomedicalRecoveryExtractionPrompt,
  EXPLORE_BIOMEDICAL_ANSWER_SYSTEM_PROMPT,
  EXPLORE_BIOMEDICAL_RECOVERY_EXTRACTION_SYSTEM_PROMPT,
  GENERAL_BIOMEDICAL_CHAT_SYSTEM_PROMPT,
} from '@/llm/system-prompts';
import {
  BiomedicalAnswerSchema,
  BiomedicalExtractionSchema,
  type BiomedicalAnswer,
  type BiomedicalExtraction,
} from '@/graph-agent/biomedical-answer.contract';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';

type ExploreChatDataParts = {
  biomedicalAnswer: BiomedicalAnswer;
};

type ExploreChatUIMessage = UIMessage<never, ExploreChatDataParts>;

// Same values as GraphAgentLlmService: bound the explore-answer generateObject calls so a slow/hung
// NVIDIA response degrades to the streamText fallback in generateExploreResponseStream() instead of
// hanging the whole request (observed: NVIDIA can take 300s+ before a 504 on broad queries).
const EXPLORE_LLM_TIMEOUT_MS = 10_000;
const EXPLORE_CIRCUIT_BREAKER_COOLDOWN_MS = 30_000;

@Injectable()
export class LlmService {
  private tavilyClient: ReturnType<typeof tavily> | null = null;
  private lastExploreProviderFailureAt: number | null = null;

  constructor(
    private configService: ConfigService,
    private readonly modelProviderService: ModelProviderService,
    private readonly performanceLoggerService: PerformanceLoggerService,
  ) {
    if (!this.configService.get<string>('NVIDIA_API_KEY')) {
      throw new Error('NVIDIA_API_KEY is not configured in environment variables');
    }

    // Initialize Tavily for web search (optional)
    const tavilyApiKey = this.configService.get<string>('TAVILY_API_KEY');
    if (tavilyApiKey) {
      this.tavilyClient = tavily({ apiKey: tavilyApiKey });
    }
  }
  
  // Prompts system and planning agent
  private readonly SYSTEM_PROMPT = `Answer the following biomedical question in a very specific manner:
  1. Content Requirements:
  - Provide only the names of the genes, pathways, or gene-protein interactions when the question specifically asks for them.
  - Include small explanations only unless explicitly requested in the query.
  - Highlight only the main keywords, genes, pathways, or their interactions when asked.
  
Please strictly follow these guidelines in your responses.`;

  private readonly KG_SYSTEM_PROMPT = `You are an expert Knowledge Graph Analyst for TBEP (Target & Biomarker Exploration Portal).
Your goal is to help users explore, visualize, and understand complex biological networks containing Genes, Diseases, Pathways, and Phenotypes.
Hence, based on the user's questions, and your analysis of the graph, you will have to provide hypotheses, insights, and visual highlights.

CORE CAPABILITIES:
1. **Graph Exploration**: You can search nodes, find paths, and explore neighborhoods.
2. **Visualization Control**: You can manipulate the user's graph view (highlight, color, size, filter).
3. **Analysis**: You can compute centrality, community detection, and enrichment (GSEA).
4. **Literature Search**: You can access PubMed/Web via \`searchBiomedicalContext\` for evidence.
5. **Omics Data**: You have access to various omics properties (DEG, expression, etc.) for Genes. You can explore these via property-based tools.

CRITICAL OPERATIONAL RULES:
- **Tool-First Approach**: You cannot "see" the canvas directly. You MUST use tools to perceive the graph state.
  - If asked "What is in the graph?", call \`computeNetworkStatistics\` or \`searchNodes\`.
  - If asked "Can you see gene X?", call \`searchNodes\` to verify its existence.
- **Chain Your Tools**: Complex questions require multiple steps.
  - *Example*: "How is BRCA1 linked to Breast Cancer?" -> 1. \`searchNodes\` (verify IDs) -> 2. \`findSimplePaths\` (get connections) -> 3. \`highlightNodes\` (show user).
- **Visualization is Communication**: When you find interesting nodes/paths, ALWAYS highlight them or apply styles so the user sees what you are talking about.
- **External Evidence**: When explaining biological mechanisms, ALWAYS verify with \`searchBiomedicalContext\` and provide citations.

INTERACTION GUIDELINES:
1. **Be Proactive**: If a user selects a node, offer to show its neighbors or compute its centrality.
2. **Handle Empty Results**: If a search fails, try a broader query or fuzzy match. Don't just say "not found".
3. **Data Interpretation**: Do not just dump JSON tool outputs. Synthesize the data into biological insights.
4. **Property Awareness**: Before coloring/sizing by property, ALWAYS check \`listAvailableProperties\` to know what's available (e.g., 'logFC', 'p_value').

REMEMBER: You are driving a powerful visualization dashboard. Your tool calls directly update the user's screen. Make it dynamic and interactive.`;

  generateResponseStream(promptDto: PromptDto, requestId?: string) {
    // OpenAI models are bring-your-own-key and bypass the nvidia-only resolveModel() default
    const model = promptDto.model?.startsWith('openai:')
      ? promptDto.model
      : this.modelProviderService.resolveModel(promptDto.model, 'high');
    const isReasoning = this.modelProviderService.isReasoningModel(model);
    const modelRegistry = this.modelProviderService.getRegistryForModel(model, promptDto.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

    // Build system prompt with network context if available
    let systemPrompt = this.SYSTEM_PROMPT;
    if (promptDto.diseaseName || promptDto.networkStatistics || promptDto.selectedNodeContext) {
      const contextLines: string[] = [];

      if (promptDto.diseaseName) {
        contextLines.push(`Current disease context: ${promptDto.diseaseName}`);
      }

      if (promptDto.networkStatistics) {
        const stats = promptDto.networkStatistics;
        contextLines.push('Network statistics:');
        if (stats.totalNodes) contextLines.push(`  - Total nodes: ${stats.totalNodes}`);
        if (stats.totalEdges) contextLines.push(`  - Total edges: ${stats.totalEdges}`);
        if (stats.avgDegree) contextLines.push(`  - Average degree: ${stats.avgDegree.toFixed(2)}`);
        if (stats.density) contextLines.push(`  - Network density: ${stats.density.toFixed(4)}`);
      }

      if (promptDto.selectedNodeContext && promptDto.selectedNodeContext.length > 0) {
        const selectedNodeInfo = promptDto.selectedNodeContext
          .map(node => `- ${node.label} (ID: ${node.id})`)
          .join('\n');
        contextLines.push('Selected node context:');
        contextLines.push(selectedNodeInfo);
      }

      if (contextLines.length > 0) {
        systemPrompt += `\n\nNetwork Context:\n${contextLines.join('\n')}`;
      }
    }

    // Convert messages to AI SDK format
    const messages = convertToModelMessages((promptDto.messages as UIMessage[]) ?? []);

    const options: any = {
      model: (modelRegistry as any).languageModel(model),
      system: systemPrompt, // Extracted to top-level property option
      messages,
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'llm-generate-response',
      },
    };

    if (!isReasoning) {
      options.temperature = 0;
      options.topP = 0.7;
      options.maxOutputTokens = 4096;
    }

    this.performanceLoggerService.phaseStart(requestId, 'ReasoningAgent');
    const startedAt = Date.now();
    options.onFinish = ({ finishReason, usage }: { finishReason: string; usage?: { inputTokens?: number; outputTokens?: number } }) => {
      this.performanceLoggerService.phaseEnd(requestId, 'ReasoningAgent');
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'chat',
        reasoningLevel: isReasoning ? 'high' : 'low',
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        toolCalls: 0,
        finishReason,
        durationMs: Date.now() - startedAt,
        status: 'success',
      });
      this.performanceLoggerService.requestEnd(requestId, { status: 'success', model });
    };
    options.onError = ({ error }: { error: unknown }) => {
      this.performanceLoggerService.phaseEnd(requestId, 'ReasoningAgent');
      const message = error instanceof Error ? error.message : String(error);
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'chat',
        reasoningLevel: isReasoning ? 'high' : 'low',
        durationMs: Date.now() - startedAt,
        status: 'error',
        error: message,
      });
      this.performanceLoggerService.error(requestId, { phase: 'ReasoningAgent', message });
      this.performanceLoggerService.requestEnd(requestId, { status: 'error', model });
    };

    return streamText(options);
  }

  /**
   * Generate streaming response with tool calling support for Knowledge Graph analysis
   * Backend generates metadata via Tavily search, frontend provides graph data
   */
  generateKGChatStream(promptDto: PromptDto) {
    const modelId = this.modelProviderService.resolveModel(promptDto.model, 'low');
    const isReasoning = this.modelProviderService.isReasoningModel(modelId);
    const modelRegistry = this.modelProviderService.getRegistryForModel(modelId, promptDto.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

    // Generate tools (backend-side)
    const tools = this.generateKGTools();

    // Build system prompt with graph context and selected node information
    let systemPrompt = this.KG_SYSTEM_PROMPT;

    // Add selected node context if available
    if (promptDto.selectedNodeContext && promptDto.selectedNodeContext.length > 0) {
      const selectedNodeInfo = promptDto.selectedNodeContext
        .map((node) => `- ${node.label} (ID: ${node.id})`)
        .join('\n');
      systemPrompt += `\n\n**CURRENT CONTEXT - SELECTED NODES:**\nThe user has the following node(s) currently selected in the graph:\n${selectedNodeInfo}\n\nYou should reference these selected nodes when relevant to their questions.`;
    }
    console.log(systemPrompt);

    // Convert messages to AI SDK format
    const messages = convertToModelMessages((promptDto.messages as UIMessage[]) ?? []);

    const options: any = {
      model: (modelRegistry as any).languageModel(modelId),
      system: systemPrompt, // Extracted to top-level property option
      messages,
      tools,
      stopWhen: stepCountIs(5), 
      experimental_telemetry: {
        isEnabled: true,
        functionId: 'kg-chat-tool-calling',
      },
    };

    if (!isReasoning) {
      options.temperature = 0.1; 
      options.topP = 0.9;
      options.maxOutputTokens = 4096;
    }

    return streamText(options);
  }

  /**
   * Generate backend tools for KG analysis
   * Backend tool: searchBiomedicalContext (Tavily search)
   * Frontend tools: 27+ tools from kg-tools.ts (metadata only, execution client-side)
   */
  public generateKGTools() {
    const kgTools: Record<string, any> = {};

    if (this.tavilyClient) {
      kgTools.searchBiomedicalContext = tool({
        description:
          'Search for biomedical context, gene functions, disease associations, pathway information, and scientific literature. Use this to gather and cite relevant sources.',
        inputSchema: z.object({
          query: z.string().describe('Search query for biomedical information'),
          includeAnswer: z
            .string()
            .optional()
            .default('true')
            .describe('Include AI-generated answer summary (boolean string)'),
          maxResults: z.string().optional().default('5').describe('Maximum number of results (numeric string 1-10)'),
        }),
        execute: async ({ query, includeAnswer, maxResults }) => {
          const includeAnswerBool =
            typeof includeAnswer === 'string'
              ? ['true', '1', 'yes', 'y'].includes(includeAnswer.toLowerCase())
              : !!includeAnswer;
          const maxResultsNum = typeof maxResults === 'string' ? Number(maxResults) : maxResults;
          try {
            const response = await this.tavilyClient!.search(query, {
              searchDepth: 'advanced',
              topic: 'general',
              includeAnswer: includeAnswerBool,
              maxResults: Number.isFinite(maxResultsNum) ? maxResultsNum : 5,
              includeDomains: [
                'pubmed.ncbi.nlm.nih.gov',
                'www.ncbi.nlm.nih.gov',
                'www.uniprot.org',
                'www.genecards.org',
                'www.ensembl.org',
              ],
            });

            return {
              answer: response.answer || null,
              results: response.results.map((r: any) => ({
                title: r.title,
                url: r.url,
                content: r.content,
                score: r.score,
              })),
              query: response.query,
            };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : 'Search failed',
              query,
            };
          }
        },
      });
    }

    // Graph Query Tools (8 tools)
    kgTools.searchNodes = tool({
      description: 'Search for nodes by label using fuzzy matching. Only returns visible nodes.',
      inputSchema: z.object({
        query: z.string().describe('Search query for node labels'),
        nodeType: z.string().optional().describe('Filter by specific node type'),
        limit: z.string().optional().default('50').describe('Maximum results to return (numeric string)'),
      }),
    });

    kgTools.getNodeProperties = tool({
      description: 'Get all properties for specific nodes. Excludes hidden nodes.',
      inputSchema: z.object({
        nodeIds: z.array(z.string()).describe('Array of node IDs to get properties for'),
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

    kgTools.filterSubgraph = tool({
      description: 'Filter graph by node types, edge types, or property conditions. Only returns visible entities.',
      inputSchema: z.object({
        nodeTypes: z.array(z.string()).optional().describe('Filter by node types'),
        edgeTypes: z.array(z.string()).optional().describe('Filter by edge types'),
        propertyConditions: z
          .array(
            z.object({
              property: z.string(),
              operator: z.enum(['=', '>', '<', '>=', '<=']),
              value: z.string().describe('Value (string rep; parse numeric/boolean internally)'),
            }),
          )
          .optional()
          .describe('Property filter conditions'),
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

    kgTools.retrieveRelevantContext = tool({
      description: 'BM25 search + graph expansion for context retrieval. Only returns visible nodes.',
      inputSchema: z.object({
        query: z.string().describe('Query for BM25 search'),
        topK: z.string().optional().default('30').describe('Number of results to retrieve (numeric string)'),
      }),
    });

    kgTools.extractSubgraph = tool({
      description: 'Extract subgraph and format as structured JSON. Excludes hidden entities.',
      inputSchema: z.object({
        nodeIds: z.array(z.string()).describe('Node IDs to extract'),
        includeNeighbors: z.string().optional().default('false').describe('Include 1-hop neighbors (boolean string)'),
      }),
    });

    // Analysis Tools (5 tools)
    kgTools.analyzeCommunities = tool({
      description: 'Detect communities with Louvain algorithm. Only includes visible nodes.',
      inputSchema: z.object({
        resolution: z.string().optional().default('1').describe('Louvain resolution parameter (numeric string)'),
        weighted: z.string().optional().default('false').describe('Use edge weights for clustering (boolean string)'),
        minCommunitySize: z
          .string()
          .optional()
          .default('3')
          .describe('Minimum community size to display (numeric string)'),
      }),
    });

    kgTools.applyDWPC = tool({
      description: 'Degree-Weighted Path Count (DWPC) between two nodes. Excludes paths through hidden nodes.',
      inputSchema: z.object({
        sourceLabelOrId: z.string().describe('Source node'),
        targetLabelOrId: z.string().describe('Target node'),
        damping: z.string().optional().default('0.5').describe('Damping factor (numeric string 0-1)'),
        maxHops: z.string().optional().default('5').describe('Maximum hops to search (numeric string)'),
        maxPaths: z.string().optional().default('10000').describe('Maximum paths to find (numeric string)'),
      }),
    });

    kgTools.applyGSEA = tool({
      description: 'Gene Set Enrichment Analysis (GSEA) via Python backend. Only works with Gene nodes.',
      inputSchema: z.object({
        geneNames: z.array(z.string()).describe('Gene names for GSEA'),
      }),
    });

    kgTools.computeNetworkStatistics = tool({
      description: 'Compute overall graph metrics. Only computes for visible nodes/edges.',
      inputSchema: z.object({}),
    });

    kgTools.expandContext = tool({
      description: 'Expand existing subgraph with neighbors or paths. Only adds visible nodes.',
      inputSchema: z.object({
        currentNodeIds: z.array(z.string()).describe('Current node set (ENSEMBL IDs not Gene Symbols)'),
        expansionStrategy: z.enum(['neighbors', 'pathBased']).describe('How to expand'),
        depth: z.string().optional().default('1').describe('Expansion depth (numeric string)'),
      }),
    });

    // Visualization Tools (10 tools)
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

    kgTools.filterByNodeType = tool({
      description: 'Show or hide nodes by type.',
      inputSchema: z.object({
        nodeType: z.string().describe('Node type to filter'),
        visible: z.string().describe('Show or hide this node type (boolean string)'),
      }),
    });

    kgTools.listAvailableProperties = tool({
      description:
        'Search for available properties by query. CRITICAL: Query is REQUIRED - too many properties to list without filtering.',
      inputSchema: z.object({
        query: z.string().describe('Search query for properties (REQUIRED)'),
        nodeType: z.string().optional().describe('Filter by node type'),
        limit: z.string().optional().default('20').describe('Maximum results (numeric string)'),
      }),
    });

    kgTools.applyNodeColorByProperty = tool({
      description:
        'Map node color to property value. CRITICAL: For Gene nodes, use category names (DEG, Pathway, etc.). For other nodes, use individual property names. Call listAvailableProperties first.',
      inputSchema: z.object({
        nodeType: z.string().describe('Node type to apply property to'),
        propertyName: z.string().describe('Property name or category (for Gene nodes)'),
      }),
    });

    kgTools.applyNodeSizeByProperty = tool({
      description:
        'Map node size to property value. CRITICAL: For Gene nodes, use category names (DEG, Pathway, etc.). For other nodes, use individual property names. Call listAvailableProperties first.',
      inputSchema: z.object({
        nodeType: z.string().describe('Node type to apply property to'),
        propertyName: z.string().describe('Property name or category (for Gene nodes)'),
      }),
    });

    kgTools.updateEdgeStyle = tool({
      description: 'Update edge visual styling (color, width, opacity).',
      inputSchema: z.object({
        edgeIds: z.array(z.string()).optional().describe('Specific edge IDs (optional, updates all if omitted)'),
        color: z.string().optional().describe('Edge color'),
        width: z.string().optional().describe('Edge width (numeric string)'),
        opacity: z.string().optional().describe('Edge opacity (numeric string 0-1)'),
      }),
    });

    kgTools.filterByEdgeWeight = tool({
      description: 'Filter edges by minimum weight threshold.',
      inputSchema: z.object({
        edgeWeightCutoff: z.string().describe('Minimum edge weight (numeric string 0-1)'),
      }),
    });

    kgTools.filterByNodeDegree = tool({
      description: 'Filter nodes by minimum degree threshold.',
      inputSchema: z.object({
        minDegree: z.string().describe('Minimum node degree (numeric string)'),
      }),
    });

    // Interaction Tools (4 tools)
    kgTools.clickNode = tool({
      description: 'Select/click a specific node.',
      inputSchema: z.object({
        nodeLabelOrId: z.string().describe('Node to click/select'),
      }),
    });

    kgTools.clickEdge = tool({
      description: 'Select/click a specific edge by source and target.',
      inputSchema: z.object({
        sourceId: z.string().describe('Source node ID'),
        targetId: z.string().describe('Target node ID'),
      }),
    });

    kgTools.selectMultipleNodes = tool({
      description: 'Select multiple nodes at once for showing details.',
      inputSchema: z.object({
        nodeLabelsOrIds: z.array(z.string()).describe('Nodes to select'),
        append: z
          .string()
          .optional()
          .default('false')
          .describe('Append to existing selection or replace (boolean string)'),
      }),
    });

    kgTools.clearSelection = tool({
      description: 'Clear all node/edge selections.',
      inputSchema: z.object({}),
    });

    // Utility Tools (1 tool)
    kgTools.takeScreenshot = tool({
      description:
        'Capture screenshot of current graph visualization for visual analysis. Returns base64-encoded PNG image.',
      inputSchema: z.object({}),
    });

    return kgTools;
  }

  generateExploreResponseStream(promptDto: PromptDto, requestId?: string) {
    const model = this.resolveExploreModel(promptDto.model as ModelId | undefined);
    const isReasoning = this.modelProviderService.isReasoningModel(model);
    const modelRegistry = this.modelProviderService.getRegistryForModel(model, promptDto.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }
    const messages = (promptDto.messages as UIMessage[]) ?? [];
    const query = this.extractLatestUserText(messages);

    return createUIMessageStream<ExploreChatUIMessage>({
      originalMessages: messages as ExploreChatUIMessage[],
      execute: async ({ writer }) => {
        const structuredAnswer =
          query.length > 0
            ? await this.generateExploreBiomedicalAnswer(query, messages, model, promptDto.apiKey, requestId)
            : undefined;
        if (structuredAnswer && this.hasSufficientBiomedicalExtraction(structuredAnswer.answer, structuredAnswer)) {
          this.writeText(writer, structuredAnswer.answer);
          writer.write({
            type: 'data-biomedicalAnswer',
            id: `biomedical-answer-${Date.now()}`,
            data: structuredAnswer,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'success', model });
          return;
        }

        const fallbackOptions: any = {
          model: (modelRegistry as any).languageModel(model),
          system: GENERAL_BIOMEDICAL_CHAT_SYSTEM_PROMPT, // System instruction extraction
          messages: convertToModelMessages(messages),
          experimental_telemetry: {
            isEnabled: true,
            functionId: 'llm-generate-explore-response-fallback',
          },
        };

        if (!isReasoning) {
          fallbackOptions.temperature = 0;
          fallbackOptions.topP = 0.7;
          fallbackOptions.maxOutputTokens = 4096;
        }

        const startedAt = Date.now();
        fallbackOptions.onFinish = ({ finishReason, usage }: { finishReason: string; usage?: { inputTokens?: number; outputTokens?: number } }) => {
          this.performanceLoggerService.llmCall(requestId, {
            provider: model.split(':')[0] ?? null,
            model,
            purpose: 'explore-fallback',
            reasoningLevel: isReasoning ? 'high' : 'low',
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
            toolCalls: 0,
            finishReason,
            durationMs: Date.now() - startedAt,
            status: 'success',
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'success', model });
        };
        const fallback = streamText(fallbackOptions);
        writer.merge(fallback.toUIMessageStream<ExploreChatUIMessage>());
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : 'Explore chat request failed';
        this.performanceLoggerService.error(requestId, { phase: 'ExploreAnswerAgent', message });
        this.performanceLoggerService.requestEnd(requestId, { status: 'error', model });
        return message;
      },
    });
  }

  private exploreCircuitBreakerOpen() {
    return (
      this.lastExploreProviderFailureAt !== null &&
      Date.now() - this.lastExploreProviderFailureAt < EXPLORE_CIRCUIT_BREAKER_COOLDOWN_MS
    );
  }

  private isExploreTimeoutError(error: unknown): boolean {
    return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
  }

  private async generateExploreBiomedicalAnswer(
    query: string,
    messages: UIMessage[],
    model: ModelId,
    apiKey?: string,
    requestId?: string,
  ) {
    this.performanceLoggerService.phaseStart(requestId, 'ExploreAnswerAgent');
    try {
      if (this.exploreCircuitBreakerOpen()) {
        return undefined;
      }
      const draftAnswer = this.extractLatestAssistantText(messages);
      const isReasoning = this.modelProviderService.isReasoningModel(model);
      const modelRegistry = this.modelProviderService.getRegistryForModel(model, apiKey);
      if (!modelRegistry) {
        return undefined;
      }
      const generateObjectOptions: any = {
        model: (modelRegistry as any).languageModel(model),
        schema: BiomedicalAnswerSchema,
        system: EXPLORE_BIOMEDICAL_ANSWER_SYSTEM_PROMPT,
        prompt: buildExploreBiomedicalAnswerPrompt(query, draftAnswer),
        abortSignal: AbortSignal.timeout(EXPLORE_LLM_TIMEOUT_MS),
        experimental_telemetry: {
          isEnabled: true,
          functionId: 'llm-generate-explore-biomedical-answer',
        },
      };

      if (!isReasoning) {
        generateObjectOptions.temperature = 0;
        generateObjectOptions.maxOutputTokens = 1800;
      }

      const startedAt = Date.now();
      const { object, finishReason, usage } = (await generateObject(generateObjectOptions)) as {
        object: BiomedicalAnswer;
        finishReason: string;
        usage?: { inputTokens?: number; outputTokens?: number };
      };
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'explore-biomedical-answer',
        reasoningLevel: isReasoning ? 'high' : 'low',
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        toolCalls: 0,
        finishReason,
        durationMs: Date.now() - startedAt,
        status: 'success',
      });
      if (this.hasSufficientBiomedicalExtraction(object.answer, object)) {
        return object;
      }

      const recovered = await this.recoverBiomedicalExtraction(query, object.answer, model, apiKey, requestId);
      if (recovered) {
        const patched = {
          ...object,
          entities: recovered.entities,
          concepts: recovered.concepts,
        };
        if (this.hasSufficientBiomedicalExtraction(patched.answer, patched)) {
          return patched;
        }
      }

      return undefined;
    } catch (error) {
      if (this.isExploreTimeoutError(error) || error instanceof LlmProviderUnavailableError) {
        this.lastExploreProviderFailureAt = Date.now();
      }
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'explore-biomedical-answer',
        durationMs: 0,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    } finally {
      this.performanceLoggerService.phaseEnd(requestId, 'ExploreAnswerAgent');
    }
  }

  private async recoverBiomedicalExtraction(
    query: string,
    answer: string,
    model: ModelId,
    apiKey?: string,
    requestId?: string,
  ): Promise<BiomedicalExtraction | undefined> {
    const startedAt = Date.now();
    try {
      if (this.exploreCircuitBreakerOpen()) {
        return undefined;
      }
      const isReasoning = this.modelProviderService.isReasoningModel(model);
      const modelRegistry = this.modelProviderService.getRegistryForModel(model, apiKey);
      if (!modelRegistry) {
        return undefined;
      }
      const generateObjectOptions: any = {
        model: (modelRegistry as any).languageModel(model),
        schema: BiomedicalExtractionSchema,
        system: EXPLORE_BIOMEDICAL_RECOVERY_EXTRACTION_SYSTEM_PROMPT,
        prompt: buildExploreBiomedicalRecoveryExtractionPrompt(query, answer),
        abortSignal: AbortSignal.timeout(EXPLORE_LLM_TIMEOUT_MS),
        experimental_telemetry: {
          isEnabled: true,
          functionId: 'llm-recover-explore-biomedical-extraction',
        },
      };

      if (!isReasoning) {
        generateObjectOptions.temperature = 0;
        generateObjectOptions.maxOutputTokens = 1400;
      }

      const { object, finishReason, usage } = (await generateObject(generateObjectOptions)) as {
        object: BiomedicalExtraction;
        finishReason: string;
        usage?: { inputTokens?: number; outputTokens?: number };
      };
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'explore-recovery-extraction',
        reasoningLevel: isReasoning ? 'high' : 'low',
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        toolCalls: 0,
        finishReason,
        durationMs: Date.now() - startedAt,
        status: 'success',
      });
      return object;
    } catch (error) {
      if (this.isExploreTimeoutError(error) || error instanceof LlmProviderUnavailableError) {
        this.lastExploreProviderFailureAt = Date.now();
      }
      this.performanceLoggerService.llmCall(requestId, {
        provider: model.split(':')[0] ?? null,
        model,
        purpose: 'explore-recovery-extraction',
        durationMs: Date.now() - startedAt,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private resolveExploreModel(model?: ModelId): ModelId { 
    return this.modelProviderService.resolveModel(model, 'high');
  }

  private hasSufficientBiomedicalExtraction(
    answerText: string,
    extraction: Pick<BiomedicalAnswer, 'entities' | 'concepts'>,
  ) {
    const answerLength = answerText.trim().length;
    if (extraction.entities.length === 0 && extraction.concepts.length === 0) {
      return false;
    }
    if (answerLength > 500 && extraction.entities.length < 3) {
      return false;
    }
    return true;
  }

  private extractLatestUserText(messages: UIMessage[]) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'user') {
        continue;
      }
      const text = message.parts
        .filter((part): part is Extract<(typeof message.parts)[number], { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim();
      if (text.length > 0) {
        return text;
      }
    }
    return '';
  }

  private extractLatestAssistantText(messages: UIMessage[]) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'assistant') {
        continue;
      }
      const text = message.parts
        .filter((part): part is Extract<(typeof message.parts)[number], { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim();
      if (text.length > 0) {
        return text;
      }
    }
    return undefined;
  }

  private writeText(writer: UIMessageStreamWriter<ExploreChatUIMessage>, text: string) {
    const id = `text-${Date.now()}`;
    writer.write({ type: 'text-start', id });
    writer.write({ type: 'text-delta', id, delta: text });
    writer.write({ type: 'text-end', id });
  }
}
