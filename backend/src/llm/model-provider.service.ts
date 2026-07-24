import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createOpenAICompatible, type OpenAICompatibleProvider } from '@ai-sdk/openai-compatible';
import { createOpenAI } from '@ai-sdk/openai';
import { createProviderRegistry, type ProviderRegistryProvider } from 'ai';
import { MODEL_DEFINITIONS, MODEL_ID_LIST, type ModelId, AVAILABLE_MODELS } from './model.constants';
import { createLlmProxyFetch, getLlmProxyDebugInfo, type ProxyFetch } from './proxy';

export type ReasoningLevel = 'low' | 'high';

/** Thrown when the upstream LLM provider itself is down (502/503/504), not when a call just
 * returned a bad/unparseable response - callers use this to stop fast instead of cascading
 * through several more doomed LLM calls before finally giving up. */
export class LlmProviderUnavailableError extends Error {
  constructor(
    public readonly provider: string,
    public readonly status: number,
  ) {
    super(`${provider} provider returned ${status} - upstream unavailable`);
    this.name = 'LlmProviderUnavailableError';
  }
}

const GATEWAY_UNAVAILABLE_STATUS_CODES = new Set([502, 503, 504]);

@Injectable()
export class ModelProviderService {
  private readonly logger = new Logger(ModelProviderService.name);
  private readonly llmHttpDebug: boolean;
  private readonly nvidiaBaseUrl: string;
  private readonly openaiBaseUrl: string;
  private readonly llmFetch: ProxyFetch;
  private readonly modelRegistry?: ProviderRegistryProvider<{ nvidia: OpenAICompatibleProvider }, ':'>;

  constructor(private readonly configService: ConfigService) {
    this.llmHttpDebug = /^(1|true|yes|on)$/i.test(this.configService.get<string>('LLM_HTTP_DEBUG') ?? '');
    this.nvidiaBaseUrl = this.normalizeBaseUrl(
      this.configService.get<string>('NVIDIA_BASE_URL') || 'https://integrate.api.nvidia.com/v1',
    );
    this.openaiBaseUrl = this.normalizeBaseUrl(
      this.configService.get<string>('OPENAI_BASE_URL') || 'https://api.openai.com/v1',
    );
    this.llmFetch = createLlmProxyFetch(this.configService);

    const apiKey = this.configService.get<string>('NVIDIA_API_KEY');
    if (!apiKey) {
      this.logger.warn('NVIDIA_API_KEY is not configured. NVIDIA provider registry was not created.');
      return;
    }

    this.logProviderBootstrap('nvidia', this.nvidiaBaseUrl, apiKey);

    this.modelRegistry = createProviderRegistry({
      nvidia: createOpenAICompatible({
        name: 'nvidia',
        apiKey,
        baseURL: this.nvidiaBaseUrl,
        fetch: this.createLoggedFetch('nvidia'),
      }),
    });
  }

  isAvailable() {
    return Boolean(this.modelRegistry);
  }

  getRegistry(customApiKey?: string) {
    if (customApiKey) {
      this.logProviderBootstrap('openai', this.openaiBaseUrl, customApiKey);
      return createProviderRegistry({
        // Uses the official OpenAI provider (not openai-compatible) since it knows which
        // models are reasoning models and swaps max_tokens for max_completion_tokens accordingly.
        openai: createOpenAI({
          apiKey: customApiKey,
          baseURL: this.openaiBaseUrl,
          fetch: this.createLoggedFetch('openai'),
        }),
      });
    }
    return this.modelRegistry;
  }

  /**
   * Resolves the registry that owns `model`. OpenAI models are bring-your-own-key:
   * the caller must supply the key the user entered in the model selector.
   */
  getRegistryForModel(model: string, customApiKey?: string) {
    if (model.startsWith('openai:')) {
      let apiKey = customApiKey;

      if (!apiKey) {
        const modelDef = AVAILABLE_MODELS.find(m => m.id === model);
        if (modelDef && !modelDef.requiresApiKey) {
          apiKey = this.configService.get<string>('OPENAI_API_KEY');
          if (!apiKey) {
            throw new Error('The backend OpenAI API key is not configured for this model.');
          }
        }
      }

      if (!apiKey) {
        throw new Error(
          'An OpenAI API key is required to use this model. Please add your API key in the model selector.',
        );
      }
      return this.getRegistry(apiKey);
    }
    return this.getRegistry();
  }

  resolveModel(model?: string, reasoningLevel: ReasoningLevel = 'low'): ModelId {
    if (model && MODEL_ID_LIST.includes(model as ModelId)) {
      return model as ModelId;
    }

    const configured = this.normalizeConfiguredModel(
      reasoningLevel === 'high' ? 'HIGH_REASONING_MODEL' : 'LOW_REASONING_MODEL',
    );
    if (configured) {
      return configured;
    }

    return `${MODEL_DEFINITIONS.GPT_OSS.provider}:${MODEL_DEFINITIONS.GPT_OSS.name}` as const;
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
    return MODEL_ID_LIST.includes(normalized as ModelId) ? (normalized as ModelId) : undefined;
  }

  /**
   * Detect if a model is a reasoning model that requires high completion allocations
   */
  isReasoningModel(modelId: string): boolean {
    const modelName = modelId.includes(':') ? modelId.split(':')[1] : modelId;
    return modelName.includes('gpt-oss');
  }

  private normalizeBaseUrl(url: string) {
    return url.replace(/\/$/, '');
  }

  private logProviderBootstrap(provider: 'nvidia' | 'openai', baseURL: string, apiKey: string) {
    this.logger.log(
      `${provider} provider configured ${JSON.stringify({
        provider,
        baseURL,
        apiKeyPresent: Boolean(apiKey),
        apiKeyPreview: this.maskApiKey(apiKey),
        ...getLlmProxyDebugInfo(this.configService),
        llmHttpDebug: this.llmHttpDebug,
      })}`,
    );
  }

  private createLoggedFetch(provider: 'nvidia' | 'openai'): typeof fetch {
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
            ...getLlmProxyDebugInfo(this.configService),
          })}`,
        );
      }

        const response = await this.llmFetch(input, init);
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

      if (GATEWAY_UNAVAILABLE_STATUS_CODES.has(response.status)) {
        throw new LlmProviderUnavailableError(provider, response.status);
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
