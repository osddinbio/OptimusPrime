import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createOpenAICompatible, type OpenAICompatibleProvider } from '@ai-sdk/openai-compatible';
import { createProviderRegistry, type ProviderRegistryProvider } from 'ai';
import { MODEL_DEFINITIONS, MODEL_IDS, MODEL_ID_LIST, type ModelId } from './model.constants';

export type ReasoningLevel = 'low' | 'high';

@Injectable()
export class ModelProviderService {
  private readonly modelRegistry?: ProviderRegistryProvider<{ nvidia: OpenAICompatibleProvider }, ':'>;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('NVIDIA_API_KEY');
    if (!apiKey) {
      return;
    }

    this.modelRegistry = createProviderRegistry({
      nvidia: createOpenAICompatible({
        name: 'nvidia',
        apiKey,
        baseURL: 'https://integrate.api.nvidia.com/v1',
      }),
    });
  }

  isAvailable() {
    return Boolean(this.modelRegistry);
  }

  getRegistry(customApiKey?: string) {
    if (customApiKey) {
      return createProviderRegistry({
        openai: createOpenAICompatible({
          name: 'openai',
          apiKey: customApiKey,
          baseURL: 'https://api.openai.com/v1',
        }),
      });
    }
    return this.modelRegistry;
  }

  resolveModel(model?: string, reasoningLevel: ReasoningLevel = 'low'): `nvidia:${string}` {
    if (model?.startsWith('nvidia:')) {
      return model as `nvidia:${string}`;
    }

    const configured = this.normalizeConfiguredModel(
      reasoningLevel === 'high' ? 'HIGH_REASONING_MODEL' : 'LOW_REASONING_MODEL',
    );
    if (configured) {
      return configured;
    }

    return reasoningLevel === 'high'
      ? (`${MODEL_DEFINITIONS.DEEPSEEK_R1.provider}:${MODEL_DEFINITIONS.DEEPSEEK_R1.name}` as const)
      : (`${MODEL_DEFINITIONS.GPT_OSS.provider}:${MODEL_DEFINITIONS.GPT_OSS.name}` as const);
  }

  getConfiguredModels() {
    return {
      lowReasoningModel: this.resolveModel(undefined, 'low'),
      highReasoningModel: this.resolveModel(undefined, 'high'),
    };
  }

  private normalizeConfiguredModel(key: 'LOW_REASONING_MODEL' | 'HIGH_REASONING_MODEL') {
    const raw = this.configService.get<string>(key)?.trim();
    if (!raw) {
      return undefined;
    }

    const normalized = raw.includes(':') ? raw : `nvidia:${raw}`;
    return MODEL_ID_LIST.includes(normalized as ModelId) ? (normalized as `nvidia:${string}`) : undefined;
  }

  /**
   * Detect if a model is a reasoning model that requires high completion allocations
   */
  isReasoningModel(modelId: string): boolean {
    const modelName = modelId.includes(':') ? modelId.split(':')[1] : modelId;
    return modelName.includes('gpt-oss') || modelName.includes('deepseek-r1');
  }
}