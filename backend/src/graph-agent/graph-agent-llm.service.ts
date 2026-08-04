import { Injectable, Logger } from '@nestjs/common';
import { generateObject, streamText, type ModelMessage } from 'ai';
import type { ModelId } from '@/llm/model.constants';
import { LlmProviderUnavailableError, ModelProviderService, type ReasoningLevel } from '@/llm/model-provider.service';
import type { ZodType } from 'zod';

const LLM_CALL_TIMEOUT_MS = 10_000;
// Once the provider has confirmed-failed once (a 504, or one of these calls timing out), skip
// attempting the LLM entirely for a while rather than paying another timeout on every subsequent
// stage/request - the deterministic fallback each caller already has takes over immediately instead.
const CIRCUIT_BREAKER_COOLDOWN_MS = 30_000;

@Injectable()
export class GraphAgentLlmService {
  private readonly logger = new Logger(GraphAgentLlmService.name);
  private lastProviderFailureAt: number | null = null;

  constructor(private readonly modelProviderService: ModelProviderService) {}

  isAvailable() {
    return this.modelProviderService.isAvailable();
  }

  private circuitBreakerOpen() {
    return this.lastProviderFailureAt !== null && Date.now() - this.lastProviderFailureAt < CIRCUIT_BREAKER_COOLDOWN_MS;
  }

  private isTimeoutError(error: unknown): boolean {
    return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
  }

  async generateStructuredObject<T>(params: {
    schema: ZodType<T>;
    system: string;
    prompt: string;
    functionId: string;
    model?: ModelId;
    apiKey?: string;
    reasoningLevel?: ReasoningLevel;
    temperature?: number;
    maxOutputTokens?: number;
  }): Promise<T | undefined> {
    if (this.circuitBreakerOpen()) {
      return undefined;
    }

    try {
      const resolvedModel = this.modelProviderService.resolveModel(params.model, params.reasoningLevel ?? 'low');
      // getRegistryForModel (not getRegistry) - an "openai:..." resolvedModel needs the OpenAI
      // provider registry, not the NVIDIA-only one getRegistry() returns.
      const modelRegistry = this.modelProviderService.getRegistryForModel(resolvedModel, params.apiKey);
      if (!modelRegistry) {
        return undefined;
      }
      this.logger.log(
        `[OptimusKGAgent] llm.call ${JSON.stringify({
          functionId: params.functionId,
          requestedModel: params.model ?? null,
          resolvedModel,
          reasoningLevel: params.reasoningLevel ?? 'low',
          maxOutputTokens: params.maxOutputTokens ?? 900,
        })}`,
      );
      const { object } = await generateObject({
        model: (modelRegistry as any).languageModel(resolvedModel),
        schema: params.schema,
        system: params.system,
        prompt: params.prompt,
        temperature: params.temperature ?? 0.1,
        maxOutputTokens: params.maxOutputTokens ?? 900,
        abortSignal: AbortSignal.timeout(LLM_CALL_TIMEOUT_MS),
        experimental_telemetry: {
          isEnabled: true,
          functionId: params.functionId,
        },
      });

      return object;
    } catch (error) {
      // A confirmed provider-down error (502/503/504) propagates and is caught once at the top of
      // the pipeline, which stops the whole request with a clear message - every other LLM call in
      // this request would fail the same way, so there's no point grinding through them.
      if (error instanceof LlmProviderUnavailableError) {
        this.lastProviderFailureAt = Date.now();
        throw error;
      }
      // A timeout is softer than a confirmed outage - it might be one slow call, not a dead
      // provider - so this stage alone falls back to its deterministic path instead of stopping
      // the request, but it still opens the circuit breaker so repeated timeouts stop compounding.
      if (this.isTimeoutError(error)) {
        this.lastProviderFailureAt = Date.now();
        this.logger.warn(
          `[OptimusKGAgent] llm.call timeout ${JSON.stringify({ functionId: params.functionId, timeoutMs: LLM_CALL_TIMEOUT_MS })}`,
        );
        return undefined;
      }
      return undefined;
    }
  }

  // Tool-calling counterpart of generateStructuredObject: instead of asking for one structured
  // object, the model gets a set of tools and decides itself which to call, with what arguments,
  // across up to `stopWhen` steps - the model chooses the operation, not a regex/enum classifier.
  // This mirrors the Normal-KG pipeline's generateKGChatStreamWithPlan (backend/src/llm/a.ts).
  streamWithTools<TOOLS extends Record<string, unknown>>(params: {
    system: string;
    messages: ModelMessage[];
    tools: TOOLS;
    functionId: string;
    model?: ModelId;
    apiKey?: string;
    reasoningLevel?: ReasoningLevel;
    temperature?: number;
    maxOutputTokens?: number;
    stopWhen?: Parameters<typeof streamText>[0]['stopWhen'];
    prepareStep?: Parameters<typeof streamText>[0]['prepareStep'];
    onStepFinish?: Parameters<typeof streamText>[0]['onStepFinish'];
    onFinish?: Parameters<typeof streamText>[0]['onFinish'];
    onError?: Parameters<typeof streamText>[0]['onError'];
  }) {
    const resolvedModel = this.modelProviderService.resolveModel(params.model, params.reasoningLevel ?? 'low');
    // getRegistryForModel (not getRegistry) - same fix as generateStructuredObject: an
    // "openai:..." resolvedModel needs the OpenAI provider registry, not the NVIDIA-only one.
    const modelRegistry = this.modelProviderService.getRegistryForModel(resolvedModel, params.apiKey);
    if (!modelRegistry) {
      throw new Error('Model registry is unavailable');
    }

    this.logger.log(
      `[OptimusKGAgent] llm.streamWithTools ${JSON.stringify({
        functionId: params.functionId,
        requestedModel: params.model ?? null,
        resolvedModel,
        reasoningLevel: params.reasoningLevel ?? 'low',
      })}`,
    );

    return streamText({
      model: (modelRegistry as any).languageModel(resolvedModel),
      system: params.system,
      messages: params.messages,
      tools: params.tools as any,
      stopWhen: params.stopWhen,
      prepareStep: params.prepareStep,
      temperature: params.temperature ?? 0.3,
      maxOutputTokens: params.maxOutputTokens ?? 4096,
      experimental_telemetry: {
        isEnabled: true,
        functionId: params.functionId,
      },
      onStepFinish: params.onStepFinish,
      onFinish: params.onFinish,
      onError: params.onError,
    });
  }
}
