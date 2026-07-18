import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const MODEL_DEFINITIONS = {
  GPT_OSS: { provider: 'nvidia', name: 'openai/gpt-oss-120b' },
  DEEP_SEEK: {provider: 'nvidia', name: 'deepseek-ai/deepseek-v4-pro'}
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
export const DEFAULT_MODEL: ModelId = MODEL_IDS.GPT_OSS;

export const AVAILABLE_MODELS = Object.freeze(
  Object.entries(MODEL_DEFINITIONS).map(([key, def]) => ({
    key,
    id: `${def.provider}:${def.name}` as `${typeof def.provider}:${typeof def.name}`,
    provider: def.provider,
    name: def.name,
    label: def.name.split('/').pop() || def.name,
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
