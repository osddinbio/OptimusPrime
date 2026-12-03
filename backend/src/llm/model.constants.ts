import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const MODEL_DEFINITIONS = {
  GLM_5_2: {
    provider: 'nvidia',
    name: 'z-ai/glm-5.2',
    label: 'GLM 5.2',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  MISTRAL_LARGE_3: {
    provider: 'nvidia',
    name: 'mistralai/mistral-large-3-675b-instruct-2512',
    label: 'Mistral Large 3 675B',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '256K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  STEP_3_5_FLASH: {
    provider: 'nvidia',
    name: 'stepfun-ai/step-3.5-flash',
    label: 'Step 3.5 Flash',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '256K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  KIMI_K2_6: {
    provider: 'nvidia',
    name: 'moonshotai/kimi-k2.6',
    label: 'Kimi K2.6',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  NEMOTRON_3_SUPER_120B: {
    provider: 'nvidia',
    name: 'nvidia/nemotron-3-super-120b-a12b',
    label: 'Nemotron 3 Super 120B',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  GPT_OSS: {
    provider: 'nvidia',
    name: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '128K',
    maxTokens: '4K',
    isPremium: false,
    requiresApiKey: false,
  },

  DEEPSEEK_PRO: {
    provider: 'nvidia',
    name: 'deepseek-ai/deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    contextWindow: '128K',
    maxTokens: '4K',
    isPremium: false,
    requiresApiKey: false,
  },

  GPT_4_1_MINI: {
    provider: 'openai',
    name: 'gpt-4.1-mini',
    label: 'GPT-4.1 Mini',
    chef: 'OpenAI',
    chefSlug: 'openai',
    providers: ['openai'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  GPT_5_1_MINI: {
    provider: 'openai',
    name: 'gpt-5.1-mini',
    label: 'GPT-5.1 Mini',
    chef: 'OpenAI',
    chefSlug: 'openai',
    providers: ['openai'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: false,
  },

  GPT_5: {
    provider: 'openai',
    name: 'gpt-5',
    label: 'GPT-5',
    chef: 'OpenAI',
    chefSlug: 'openai',
    providers: ['openai'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: true,
  },

  GPT_5_4: {
    provider: 'openai',
    name: 'gpt-5.4',
    label: 'GPT-5.4',
    chef: 'OpenAI',
    chefSlug: 'openai',
    providers: ['openai'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: true,
  },

  GPT_5_5: {
    provider: 'openai',
    name: 'gpt-5.5',
    label: 'GPT-5.5',
    chef: 'OpenAI',
    chefSlug: 'openai',
    providers: ['openai'],
    contextWindow: '128K',
    maxTokens: '16K',
    isPremium: false,
    requiresApiKey: true,
  },
} as const;

export type ModelKey = keyof typeof MODEL_DEFINITIONS;

// Mapping from key to full id (strongly typed) + frozen
export const MODEL_IDS = Object.freeze(
  Object.fromEntries(Object.entries(MODEL_DEFINITIONS).map(([k, def]) => [k, `${def.provider}:${def.name}`])) as {
    [K in ModelKey]: `${(typeof MODEL_DEFINITIONS)[K]['provider']}:${(typeof MODEL_DEFINITIONS)[K]['name']}`;
  },
);

// Union of full model IDs
export type ModelId = (typeof MODEL_IDS)[ModelKey];

// Array of model id literals for schema building / validation
export const MODEL_ID_LIST = Object.values(MODEL_IDS);

// Default model optimized for graph tool orchestration
export const DEFAULT_MODEL: ModelId = MODEL_IDS.GPT_4_1_MINI;

export const AVAILABLE_MODELS = Object.freeze(
  Object.entries(MODEL_DEFINITIONS).map(([key, def]) => ({
    key,
    id: `${def.provider}:${def.name}` as `${typeof def.provider}:${typeof def.name}`,
    provider: def.provider,
    name: def.name,
    label: def.label,
    chef: def.chef,
    chefSlug: def.chefSlug,
    providers: [...def.providers],
    contextWindow: def.contextWindow,
    maxTokens: def.maxTokens,
    isPremium: def.isPremium,
    requiresApiKey: def.requiresApiKey,
  })),
);

// Helper to resolve a model id safely by key
export function getModelId(key: ModelKey): ModelId {
  return MODEL_IDS[key];
}

// Schema preserves all your custom biological network context validation tracks intact
export const PromptDtoSchema = z.object({
  text: z.string().optional(),
  database: z.string().optional(),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  messages: z.array(z.any()).optional(),
  sessionId: z.string().optional(),
  userId: z.string().optional(),
  selectedNodeContext: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
      }),
    )
    .optional(),
  diseaseName: z.string().optional(),
  networkStatistics: z
    .object({
      totalNodes: z.number().optional(),
      totalEdges: z.number().optional(),
      avgDegree: z.number().optional(),
      density: z.number().optional(),
    })
    .optional(),
});

export class PromptDto extends createZodDto(PromptDtoSchema) {}
