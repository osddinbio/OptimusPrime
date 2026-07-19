import { Injectable, Logger } from '@nestjs/common';
import { generateObject } from 'ai';
import type { ModelId } from '@/llm/model.constants';
import { ModelProviderService, type ReasoningLevel } from '@/llm/model-provider.service';
import type { ZodType } from 'zod';

@Injectable()
export class GraphAgentLlmService {
  private readonly logger = new Logger(GraphAgentLlmService.name);

  constructor(private readonly modelProviderService: ModelProviderService) {}

  isAvailable() {
    return this.modelProviderService.isAvailable();
  }

  async generateStructuredObject<T>(params: {
    schema: ZodType<T>;
    system: string;
    prompt: string;
    functionId: string;
    model?: ModelId;
    reasoningLevel?: ReasoningLevel;
    temperature?: number;
    maxOutputTokens?: number;
  }): Promise<T | undefined> {
    const modelRegistry = this.modelProviderService.getRegistry();
    if (!modelRegistry) {
      return undefined;
    }

    try {
      const resolvedModel = this.modelProviderService.resolveModel(params.model, params.reasoningLevel ?? 'low');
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
        experimental_telemetry: {
          isEnabled: true,
          functionId: params.functionId,
        },
      });

      return object;
    } catch {
      return undefined;
    }
  }
}
