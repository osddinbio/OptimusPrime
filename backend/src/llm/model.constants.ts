import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const MODEL_DEFINITIONS = {
  GPT_4_1_MINI: { provider: 'openai', name: 'gpt-4.1-mini' },
  GPT_5_MINI: { provider: 'openai', name: 'gpt-5-mini' },
  GPT_5: { provider: 'openai', name: 'gpt-5' },
  GPT_4O: { provider: 'openai', name: 'gpt-4o' },
  GPT_3_5_TURBO: { provider: 'openai', name: 'gpt-3.5-turbo' },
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

// Default model (can be changed in one place)
export const DEFAULT_MODEL: ModelId = MODEL_IDS.GPT_4_1_MINI;

// Helper to resolve a model id safely by key
export function getModelId(key: ModelKey): ModelId {
  return MODEL_IDS[key];
}

// Schema uses derived literal union of model IDs from single source of truth
export const PromptDtoSchema = z.object({
  text: z.string().optional(),
  database: z.string().optional(),
  model: z.enum(MODEL_ID_LIST).optional(),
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
