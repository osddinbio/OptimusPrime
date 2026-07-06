import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createOpenAICompatible, type OpenAICompatibleProvider } from '@ai-sdk/openai-compatible';
import { createProviderRegistry, type ProviderRegistryProvider } from 'ai';
import { MODEL_DEFINITIONS, MODEL_IDS, MODEL_ID_LIST, type ModelId } from './model.constants';

export type ReasoningLevel = 'low' | 'high';

@Injectable()
export class ModelProviderService {
  private readonly modelRegistry?: ProviderRegistryProvider<{ openai: OpenAICompatibleProvider }, ':'>;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      return;
    }

    this.modelRegistry = createProviderRegistry({
      openai: createOpenAICompatible({
        name: 'openai',
        apiKey,
        baseURL: 'https://api.openai.com/v1',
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

  resolveModel(model?: ModelId, reasoningLevel: ReasoningLevel = 'low'): `openai:${string}` {
    if (model?.startsWith('openai:')) {
      return model as `openai:${string}`;
    }

    const configured = this.normalizeConfiguredModel(
      reasoningLevel === 'high' ? 'HIGH_REASONING_MODEL' : 'LOW_REASONING_MODEL',
    );
    if (configured) {
      return configured;
    }

    return reasoningLevel === 'high'
      ? (`${MODEL_DEFINITIONS.GPT_5_MINI.provider}:${MODEL_DEFINITIONS.GPT_5_MINI.name}` as const)
      : (`${MODEL_DEFINITIONS.GPT_4_1_MINI.provider}:${MODEL_DEFINITIONS.GPT_4_1_MINI.name}` as const);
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

    const normalized = raw.includes(':') ? raw : `openai:${raw}`;
    return MODEL_ID_LIST.includes(normalized as ModelId) ? (normalized as `openai:${string}`) : undefined;
  }
}
