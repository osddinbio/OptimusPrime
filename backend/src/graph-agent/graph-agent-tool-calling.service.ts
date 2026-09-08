import { Injectable, Logger } from '@nestjs/common';
import { convertToModelMessages, createUIMessageStream, stepCountIs, type UIMessageStreamWriter } from 'ai';
import type { ModelId } from '@/llm/model.constants';
import { GRAPH_AGENT_TOOL_CALLING_SYSTEM_PROMPT } from '@/llm/system-prompts';
import { LlmProviderUnavailableError } from '@/llm/model-provider.service';
import { ConversationGraphStateService } from './conversation-graph-state.service';
import { EvidenceAgentService } from './evidence-agent.service';
import { GraphAgentLlmService } from './graph-agent-llm.service';
import { GraphAgentToolsService } from './graph-agent-tools.service';
import { GraphContextAgentService } from './graph-context-agent.service';
import type { GraphAgentChatRequestDto } from './graph-agent.dto';
import type {
  GraphAction,
  GraphAgentUIMessage,
  GraphDebugStep,
  GraphEvidenceItem,
  GraphToolResult,
  RetrievalPlanStep,
} from './graph-agent.types';
import { createStepId, extractLatestUserText } from './graph-agent.utils';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';
import { QueryRouterService } from './query-router.service';

// Bounds the tool-calling loop. prepareStep forces toolChoice: 'none' on the last step so the
// model must produce a text answer instead of potentially ending on a bare tool call.
const MAX_TOOL_CALL_STEPS = 6;

// The graph-agent chat pipeline: one native tool-calling streamText call, mirroring the
// Normal-KG pipeline in backend/src/llm/a.ts. The model decides which tools to call - see
// graph-agent-tools.service.ts.
@Injectable()
export class GraphAgentToolCallingService {
  private readonly logger = new Logger(GraphAgentToolCallingService.name);

  constructor(
    private readonly conversationStateService: ConversationGraphStateService,
    private readonly graphContextAgentService: GraphContextAgentService,
    private readonly queryRouterService: QueryRouterService,
    private readonly graphAgentLlmService: GraphAgentLlmService,
    private readonly graphAgentToolsService: GraphAgentToolsService,
    private readonly evidenceAgentService: EvidenceAgentService,
    private readonly performanceLoggerService: PerformanceLoggerService,
  ) {}

  createChatStream(promptDto: GraphAgentChatRequestDto) {
    const messages = (promptDto.messages as GraphAgentUIMessage[] | undefined) ?? [];
    const query = extractLatestUserText(messages);
    const sessionId = promptDto.sessionId || `graph-agent-tools-${Date.now()}`;
    const requestedModel = promptDto.model as ModelId | undefined;
    const apiKey = promptDto.apiKey;

    const requestId = this.performanceLoggerService.requestStart({
      route: '/graph-agent/chat',
      method: 'POST',
      sessionId,
      userId: promptDto.userId,
      query,
      model: requestedModel,
      selectedNodeCount: promptDto.selectedNodeContext?.length ?? 0,
      selectedEdgeCount: promptDto.selectedEdgeContext?.length ?? 0,
    });
    const debugCtx = { requestId, sessionId, query };

    return createUIMessageStream<GraphAgentUIMessage>({
      originalMessages: messages,
      onFinish: async ({ isAborted }) => {
        this.performanceLoggerService.requestEnd(requestId, {
          status: isAborted ? 'error' : 'success',
          model: requestedModel,
        });
      },
      execute: async ({ writer }) => {
        if (!query) {
          this.writeText(writer, 'Please provide a graph question to analyze.');
          return;
        }

        const responseId = `${sessionId}-${Date.now()}`;
        const previousState = await this.conversationStateService.getConversationGraphState(sessionId);

        const queryRoute = await this.queryRouterService.route({
          query,
          selectedNodeContext: promptDto.selectedNodeContext ?? [],
          selectedEdgeContext: promptDto.selectedEdgeContext ?? [],
          networkContext: promptDto.networkContext,
          model: requestedModel,
          apiKey,
        });
        this.writeDebugStep(debugCtx, writer, {
          stage: 'routing',
          title: 'Query routed',
          status: 'success',
          summary: `Classified as ${queryRoute.category}.`,
          details: { category: queryRoute.category, reasons: queryRoute.reasons },
        });

        const graphContext = this.graphContextAgentService.build({
          queryRoute,
          selectedNodeContext: promptDto.selectedNodeContext ?? [],
          selectedEdgeContext: promptDto.selectedEdgeContext ?? [],
          networkContext: promptDto.networkContext,
          state: previousState,
        });
        const scope = {
          nodeIds:
            graphContext.selectedNodes.length > 0
              ? graphContext.selectedNodes.map((node) => node.id)
              : graphContext.visibleNodeIds,
          edgeIds:
            graphContext.selectedEdges.length > 0
              ? graphContext.selectedEdges.map((edge) => edge.id)
              : graphContext.visibleEdgeIds,
        };
        this.writeDebugStep(debugCtx, writer, {
          stage: 'graph-context',
          title: 'Graph context assembled',
          status: 'success',
          summary: `Using ${graphContext.graphScope.mode} scope with ${scope.nodeIds.length} in-scope node(s).`,
          details: { graphScope: graphContext.graphScope, activeAnchors: graphContext.activeAnchors },
        });

        const allowCypher = queryRoute.category === 'CYPHER_QUERY' || queryRoute.category === 'MIXED_QUERY';
        const accumulatedItems: GraphEvidenceItem[] = [];
        const accumulatedPlan: RetrievalPlanStep[] = [];
        const accumulatedGraphActions: GraphAction[] = [];
        const accumulatedWarnings: string[] = [];

        const tools = this.graphAgentToolsService.buildTools({
          scope,
          allowCypher,
          onResult: (label: string, result: GraphToolResult) => {
            accumulatedItems.push(...result.evidence);
            accumulatedGraphActions.push(...result.graphActions);
            accumulatedWarnings.push(...result.warnings);
            this.writeDebugStep(debugCtx, writer, {
              stage: 'tool-call',
              title: `Called ${label}`,
              status: result.evidence.length > 0 ? 'success' : 'warning',
              summary:
                result.evidence.length > 0
                  ? `${label} returned ${result.evidence.length} evidence item(s).`
                  : `${label} returned no results - the agent will retry with a different approach.`,
              details: { warnings: result.warnings },
            });
          },
        });

        const contextLines = [
          graphContext.activeAnchors.length > 0
            ? `Selected/active nodes: ${graphContext.activeAnchors.map((node) => `${node.label} (ID: ${node.id})`).join(', ')}`
            : 'No nodes are currently selected.',
        ].join('\n');

        let toolCallCount = 0;
        const stream = this.graphAgentLlmService.streamWithTools({
          system: `${GRAPH_AGENT_TOOL_CALLING_SYSTEM_PROMPT}\n\n${contextLines}`,
          messages: convertToModelMessages(messages),
          tools,
          functionId: 'graph-agent-tool-calling',
          model: requestedModel,
          apiKey,
          reasoningLevel: 'low',
          stopWhen: stepCountIs(MAX_TOOL_CALL_STEPS),
          prepareStep: ({ stepNumber }: { stepNumber: number }) => {
            if (stepNumber === MAX_TOOL_CALL_STEPS - 1) {
              return { toolChoice: 'none' as const };
            }
            // One forced replan: the first tool round came back with zero evidence, so make the
            // model try something different instead of answering "the graph has no context".
            // Forced once only - a genuinely empty graph costs one extra call, not five.
            if (stepNumber === 1 && toolCallCount > 0 && accumulatedItems.length === 0) {
              return { toolChoice: 'required' as const };
            }
            return undefined;
          },
          onStepFinish: ({ toolCalls }: { toolCalls: unknown[] }) => {
            toolCallCount += toolCalls?.length ?? 0;
          },
          onFinish: () => {
            const evidenceBundle = this.evidenceAgentService.buildBundle({
              query,
              items: accumulatedItems,
              resolvedEntities: [],
              plan: accumulatedPlan,
              warnings: accumulatedWarnings,
              selectedNodeIds: promptDto.networkContext?.selectedNodeIds ?? previousState.selectedNodeIds,
              visibleNodeIds: promptDto.networkContext?.visibleNodeIds ?? previousState.visibleNodeIds,
            });
            writer.write({ type: 'data-graphEvidence', id: `graph-evidence-${responseId}`, data: evidenceBundle });
            writer.write({
              type: 'data-graphActions',
              id: `graph-actions-${responseId}`,
              data: accumulatedGraphActions,
            });
            writer.write({
              type: 'data-graphState',
              id: `graph-state-${responseId}`,
              data: { sessionId, state: previousState },
            });
            this.writeDebugStep(debugCtx, writer, {
              stage: 'answer',
              title: 'Answer synthesized from tool results',
              status: 'success',
              summary: `The model made ${toolCallCount} tool call(s) before answering.`,
              details: { toolCallCount },
            });
          },
        });

        writer.merge(
          stream.toUIMessageStream<GraphAgentUIMessage>({
            onError: () => 'The response stream was interrupted. Retry the request to continue.',
          }),
        );
      },
      onError: (error) => {
        if (error instanceof LlmProviderUnavailableError) {
          this.performanceLoggerService.requestEnd(requestId, { status: 'error', model: requestedModel });
          return 'NVIDIA Servers are Busy at the moment. Please try again shortly.';
        }
        return error instanceof Error ? error.message : 'Graph-agent request failed';
      },
    });
  }

  private writeText(writer: UIMessageStreamWriter<GraphAgentUIMessage>, text: string) {
    const id = `text-${Date.now()}`;
    writer.write({ type: 'text-start', id });
    writer.write({ type: 'text-delta', id, delta: text });
    writer.write({ type: 'text-end', id });
  }

  private writeDebugStep(
    debugCtx: { requestId: string; sessionId: string; query: string },
    writer: UIMessageStreamWriter<GraphAgentUIMessage>,
    step: Omit<GraphDebugStep, 'id' | 'createdAt'>,
  ) {
    writer.write({
      type: 'data-graphDebug',
      id: createStepId(`graph-debug-${step.stage}`),
      data: [{ ...step, id: createStepId(`graph-debug-step-${step.stage}`), createdAt: new Date().toISOString() }],
    });
    this.performanceLoggerService.agentStep(debugCtx.requestId, {
      sessionId: debugCtx.sessionId,
      query: debugCtx.query,
      stage: step.stage,
      title: step.title,
      status: step.status,
      summary: step.summary,
      output: step.details ?? null,
    });
  }
}
