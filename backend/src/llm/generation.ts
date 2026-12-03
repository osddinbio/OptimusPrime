import {
  convertToModelMessages,
  generateText,
  ModelMessage,
  stepCountIs,
  streamText,
  UIMessage,
} from 'ai';
import { Logger } from '@nestjs/common';
import { PromptDto, DEFAULT_MODEL } from './model.constants';
import { ModelProviderService } from './model-provider.service';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';
import {
  SYSTEM_PROMPT,
  KG_FAST_SYSTEM_PROMPT,
  KG_PLANNING_PROMPT,
  KG_SYSTEM_PROMPT,
  Node_Annotation,
} from './prompts';
import {
  toProviderModelName,
  toModelMessages,
  formatSelectedNodeContext,
  formatNetworkContext,
  normalizeResponse,
} from './helper';

export interface GenerationContext {
  modelProviderService: ModelProviderService;
  performanceLoggerService: PerformanceLoggerService;
  logger: Logger;
}

function resolveKgModel(modelProviderService: ModelProviderService, model?: string) {
  return modelProviderService.resolveModel(model, 'low');
}

function logToolCallsFromStep(
  performanceLoggerService: PerformanceLoggerService,
  requestId: string | undefined,
  toolCalls: unknown,
  toolResults: unknown,
) {
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  const results = Array.isArray(toolResults) ? toolResults : [];
  const skipTools = new Set(['runCypherQuery', 'searchBiomedicalContext']);

  for (const call of calls as Array<{ toolName?: string; toolCallId?: string }>) {
    const toolName = call.toolName;
    if (!toolName || skipTools.has(toolName)) continue;

    const matchingResult = (results as Array<{ toolCallId?: string; result?: unknown }>).find(
      (result) => result.toolCallId === call.toolCallId,
    );
    performanceLoggerService.toolCall(requestId, {
      tool: toolName,
      durationMs: 0,
      success: matchingResult !== undefined,
    });
  }
}

export function executeResponseStream(
  ctx: GenerationContext,
  promptDto: PromptDto,
) {
  const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
  const modelId = resolveKgModel(ctx.modelProviderService, request.model);
  const modelRegistry = ctx.modelProviderService.getRegistryForModel(modelId, request.apiKey);
  if (!modelRegistry) throw new Error('Model registry is unavailable');

  const systemPrompt = `${SYSTEM_PROMPT}${formatNetworkContext(promptDto)}`;

  return streamText({
    model: (modelRegistry as any).languageModel(modelId),
    system: systemPrompt,
    messages: convertToModelMessages(request.messages ?? []),
    temperature: 0,
    topP: 0.7,
    maxOutputTokens: 4096,
  });
}

export function executeKGFastResponseStream(
  ctx: GenerationContext,
  promptDto: PromptDto,
  tools: Record<string, any>,
  requestId?: string,
) {
  const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
  const modelId = resolveKgModel(ctx.modelProviderService, request.model);
  const modelRegistry = ctx.modelProviderService.getRegistryForModel(modelId, request.apiKey);
  if (!modelRegistry) throw new Error('Model registry is unavailable');

  const fastModeTools: Record<string, any> = {};
  if (tools.searchBiomedicalContext) fastModeTools.searchBiomedicalContext = tools.searchBiomedicalContext;
  if (tools.runCypherQuery) fastModeTools.runCypherQuery = tools.runCypherQuery;

  const systemPrompt = `
${KG_FAST_SYSTEM_PROMPT}
${Node_Annotation}
${formatSelectedNodeContext(promptDto)}
`;

  ctx.performanceLoggerService.phaseStart(requestId, 'KGFastAgent');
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
      ctx.performanceLoggerService.phaseEnd(requestId, 'KGFastAgent');
      ctx.performanceLoggerService.llmCall(requestId, {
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
      ctx.performanceLoggerService.requestEnd(requestId, { status: 'success', model: modelId });
    },
    onError: ({ error }) => {
      ctx.performanceLoggerService.phaseEnd(requestId, 'KGFastAgent');
      const message = error instanceof Error ? error.message : String(error);
      ctx.performanceLoggerService.llmCall(requestId, {
        provider: modelId.split(':')[0] ?? null,
        model: modelId,
        purpose: 'kg-fast',
        reasoningLevel: 'low',
        durationMs: Date.now() - startedAt,
        status: 'error',
        error: message,
      });
      ctx.performanceLoggerService.error(requestId, { phase: 'KGFastAgent', message });
      ctx.performanceLoggerService.requestEnd(requestId, { status: 'error', model: modelId });
    },
  });
}

export async function executeKGPlan(
  ctx: GenerationContext,
  promptDto: PromptDto,
  requestId?: string,
): Promise<string> {
  ctx.performanceLoggerService.phaseStart(requestId, 'PlanningAgent');
  const startedAt = Date.now();
  let modelId: string | undefined;

  try {
    const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
    modelId = resolveKgModel(ctx.modelProviderService, request.model);
    const modelRegistry = ctx.modelProviderService.getRegistryForModel(modelId, request.apiKey);
    if (!modelRegistry) throw new Error('Model registry is unavailable');

    const incomingMessages = toModelMessages(request.messages ?? []);
    const userText = (promptDto as any).text as string | undefined;
    const messages =
      incomingMessages.length > 0
        ? incomingMessages
        : userText
          ? [{ role: 'user', content: userText } satisfies ModelMessage]
          : [];

    ctx.logger.log(
      `KG plan request config ${JSON.stringify({
        modelId,
        modelName: toProviderModelName(modelId, DEFAULT_MODEL),
      })}`,
    );

    const response = await generateText({
      model: (modelRegistry as any).languageModel(modelId),
      system: `${KG_PLANNING_PROMPT}\n${formatSelectedNodeContext(promptDto)}`,
      messages,
      temperature: 0.3,
      maxOutputTokens: 4096,
    });

    ctx.performanceLoggerService.llmCall(requestId, {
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

    return normalizeResponse(response.text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.performanceLoggerService.llmCall(requestId, {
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
    ctx.performanceLoggerService.phaseEnd(requestId, 'PlanningAgent');
  }
}

export function executeKGChatStreamWithPlan(
  ctx: GenerationContext,
  promptDto: PromptDto,
  plan: string,
  tools: Record<string, any>,
  requestId?: string,
) {
  const request = promptDto as PromptDto & { model?: string; messages?: UIMessage[] };
  const modelId = resolveKgModel(ctx.modelProviderService, request.model);
  const modelRegistry = ctx.modelProviderService.getRegistryForModel(modelId, request.apiKey);
  if (!modelRegistry) throw new Error('Model registry is unavailable');

  // Strip runCypherQuery to deny the LLM direct query execution in final chat
  const { runCypherQuery: _, ...safeTools } = tools;

  const systemPrompt = `
${KG_SYSTEM_PROMPT}
${Node_Annotation}
${formatSelectedNodeContext(promptDto)}

Approved Execution Plan:
${plan}
`;

  ctx.performanceLoggerService.phaseStart(requestId, 'KGChatAgent');
  const startedAt = Date.now();

  return streamText({
    model: (modelRegistry as any).languageModel(modelId),
    system: systemPrompt,
    messages: convertToModelMessages(request.messages ?? []),
    tools: safeTools,
    stopWhen: stepCountIs(5),
    temperature: 0.6,
    topP: 0.9,
    maxOutputTokens: 4096,
    onStepFinish: ({ toolCalls: stepToolCalls, toolResults }) => {
      logToolCallsFromStep(ctx.performanceLoggerService, requestId, stepToolCalls, toolResults);
    },
    onFinish: ({ finishReason, usage, toolCalls }) => {
      ctx.performanceLoggerService.phaseEnd(requestId, 'KGChatAgent');
      ctx.performanceLoggerService.llmCall(requestId, {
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
      ctx.performanceLoggerService.requestEnd(requestId, { status: 'success', model: modelId });
    },
    onError: ({ error }) => {
      ctx.performanceLoggerService.phaseEnd(requestId, 'KGChatAgent');
      const message = error instanceof Error ? error.message : String(error);
      ctx.performanceLoggerService.llmCall(requestId, {
        provider: modelId.split(':')[0] ?? null,
        model: modelId,
        purpose: 'kg-chat',
        reasoningLevel: 'low',
        durationMs: Date.now() - startedAt,
        status: 'error',
        error: message,
      });
      ctx.performanceLoggerService.error(requestId, { phase: 'KGChatAgent', message });
      ctx.performanceLoggerService.requestEnd(requestId, { status: 'error', model: modelId });
    },
  });
}