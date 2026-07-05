import { z } from 'zod';

export const SUPPORTED_BIOMEDICAL_NODE_TYPES = [
  'Gene',
  'Disease',
  'BiologicalProcess',
  'Phenotype',
  'Drug',
  'Anatomy',
  'MolecularFunction',
  'CellularComponent',
  'Pathway',
  'Exposure',
] as const;

export const BiomedicalNodeTypeSchema = z.enum(SUPPORTED_BIOMEDICAL_NODE_TYPES);

export const ExploreIntentSchema = z.object({
  primaryGoal: z.string().trim().min(1).max(80).default('General Exploration'),
  focusNodeTypes: z.array(BiomedicalNodeTypeSchema).max(6).default([]),
  preferredExpansionTypes: z.array(BiomedicalNodeTypeSchema).max(8).default([]),
});

export const BiomedicalAnswerItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  nodeType: BiomedicalNodeTypeSchema,
});

export const BiomedicalExtractionEntityListSchema = z.array(BiomedicalAnswerItemSchema).max(32).default([]);
export const BiomedicalExtractionConceptListSchema = z.array(BiomedicalAnswerItemSchema).max(32).default([]);

export const BiomedicalExtractionSchema = z.object({
  entities: BiomedicalExtractionEntityListSchema,
  concepts: BiomedicalExtractionConceptListSchema,
});

export const BiomedicalAnswerSchema = z.object({
  answer: z.string().trim().min(1),
  entities: z.array(BiomedicalAnswerItemSchema).max(24).default([]),
  concepts: z.array(BiomedicalAnswerItemSchema).max(24).default([]),
  intent: ExploreIntentSchema.default({
    primaryGoal: 'General Exploration',
    focusNodeTypes: [],
    preferredExpansionTypes: [],
  }),
});

export type BiomedicalNodeType = z.infer<typeof BiomedicalNodeTypeSchema>;
export type BiomedicalAnswerItem = z.infer<typeof BiomedicalAnswerItemSchema>;
export type BiomedicalExtraction = z.infer<typeof BiomedicalExtractionSchema>;
export type ExploreIntent = z.infer<typeof ExploreIntentSchema>;
export type BiomedicalAnswer = z.infer<typeof BiomedicalAnswerSchema>;
