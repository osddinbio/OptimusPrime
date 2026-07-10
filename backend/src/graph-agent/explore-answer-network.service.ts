import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { ModelId } from '@/llm/model.constants';
import {
  buildExploreBiomedicalAnswerPrompt,
  buildExploreBiomedicalRecoveryExtractionPrompt,
  EXPLORE_BIOMEDICAL_ANSWER_SYSTEM_PROMPT,
  EXPLORE_BIOMEDICAL_RECOVERY_EXTRACTION_SYSTEM_PROMPT,
} from '@/llm/system-prompts';
import {
  OptimusKgService,
  type OptimusNodeSummary,
  type OptimusResolutionCandidate,
  type SerializedGraphPayload,
} from '@/optimuskg/optimuskg.service';
import { RedisService } from '@/redis/redis.service';
import type {
  ExploreAnswerNetworkBuildDto,
  ExploreAnswerNetworkPrepareDto,
} from './graph-agent.dto';
import { ConversationGraphStateService } from './conversation-graph-state.service';
import { EvidenceAgentService } from './evidence-agent.service';
import { GraphAgentLlmService } from './graph-agent-llm.service';
import {
  BiomedicalAnswerSchema,
  BiomedicalExtractionSchema,
  SUPPORTED_BIOMEDICAL_NODE_TYPES,
  type BiomedicalAnswer,
  type BiomedicalExtraction,
  type BiomedicalAnswerItem,
  type BiomedicalNodeType,
  type ExploreIntent,
} from './biomedical-answer.contract';
import type {
  ConversationGraphState,
  GraphAction,
  GraphEvidenceBundle,
  GraphEvidenceItem,
  ResolvedEntity,
  RetrievalPlanStep,
} from './graph-agent.types';
import { createStepId, matchesType } from './graph-agent.utils';

const EXTRACTED_ITEM_KIND_VALUES = ['entity', 'concept'] as const;
const ACCEPTED_SEED_KIND_VALUES = ['primary', 'related'] as const;
const REJECTED_REASON_VALUES = ['no_match', 'below_threshold', 'ambiguous', 'deprioritized'] as const;
const CANDIDATE_STAGE_VALUES = [
  'exact-typed',
  'alias-typed',
  'synonym-typed',
  'identifier-typed',
  'exact-any',
  'alias-any',
  'synonym-any',
  'identifier-any',
  'semantic',
  'fuzzy-typed',
  'fuzzy-any',
] as const;

const SUPPORTED_NODE_TYPES = SUPPORTED_BIOMEDICAL_NODE_TYPES;
const EXPLICIT_GENE_STOPWORDS = new Set([
  'AD',
  'API',
  'CSV',
  'CSF',
  'DNA',
  'EOAD',
  'GO',
  'GWAS',
  'HGNC',
  'HTML',
  'JSON',
  'KEGG',
  'PPI',
  'PDF',
  'RNA',
  'STRING',
  'TSV',
  'URL',
]);
type SupportedNodeType = BiomedicalNodeType;
type ExtractedItemKind = (typeof EXTRACTED_ITEM_KIND_VALUES)[number];
type AcceptedSeedKind = (typeof ACCEPTED_SEED_KIND_VALUES)[number];
type RejectedReason = (typeof REJECTED_REASON_VALUES)[number];
type CandidateStage = (typeof CANDIDATE_STAGE_VALUES)[number];

type ExtractedItem = {
  id: string;
  name: string;
  originalName: string;
  canonicalName: string;
  suggestedNodeType: SupportedNodeType;
  confidence: number;
  kind: ExtractedItemKind;
  mentionCount: number;
};

type PreparedCandidate = {
  id: string;
  displayName: string;
  typeCode: string;
  typeName: string;
  score: number;
  confidence: number;
  matchedOn: string[];
  aliases: string[];
  sourceIds: string[];
  sourceNames: string[];
  resolutionStage: NonNullable<ResolvedEntity['resolutionStage']>;
  candidateStage: CandidateStage;
  typeMatchesExpected: boolean;
  degree: number;
  fuzzyScore: number;
};

type CandidateGroup = {
  extractedItemId: string;
  extractedName: string;
  originalName: string;
  canonicalName: string;
  suggestedNodeType: SupportedNodeType;
  kind: ExtractedItemKind;
  candidates: PreparedCandidate[];
};

type AcceptedSeed = {
  extractedItemId: string;
  extractedName: string;
  originalName: string;
  canonicalName: string;
  kind: AcceptedSeedKind;
  id: string;
  displayName: string;
  typeCode: string;
  typeName: string;
  score: number;
  confidence: number;
  matchedOn: string[];
  candidateStage: CandidateStage;
  typeMatchesExpected: boolean;
  mentionCount: number;
  seedScore: number;
  degree: number;
};

type RejectedItem = {
  extractedItemId: string;
  name: string;
  suggestedNodeType: SupportedNodeType;
  reason: RejectedReason;
  detail: string;
};

type MatchedEntityTelemetry = {
  extractedItemId: string;
  extractedName: string;
  candidateCount: number;
  topCandidateId?: string;
  topCandidateLabel?: string;
  topCandidateType?: string;
};

type ExpansionCandidateTelemetry = {
  nodeId: string;
  candidateNode: string;
  typeName: string;
  graphScore: number;
  typeBonus: number;
  anchorConnectivityBonus: number;
  queryRelevanceBonus: number;
  proximityPenalty: number;
  finalScore: number;
  distanceToNearestAnchor: number;
  anchorSupportCount: number;
  connectedAnchorIds: string[];
  selected: boolean;
  selectedViaPath: boolean;
};

type FinalNodeTypeDistributionEntry = {
  typeName: string;
  count: number;
  ratio: number;
};

type GraphValidationCoverage = {
  typeName: string;
  requiredRatio: number;
  actualRatio: number;
  satisfied: boolean;
};

type GraphValidationResult = {
  status: 'pending' | 'passed' | 'failed';
  passed: boolean;
  reranked: boolean;
  seedRetention: boolean;
  intentCoverage: boolean;
  anchorConnectivity: boolean;
  relevanceCheck: boolean;
  reasons: string[];
  coverageByType: GraphValidationCoverage[];
  connectedNodeRatio: number;
  unrelatedNodeRatio: number;
};

type ExtractionValidationMetrics = {
  entityCount: number;
  conceptCount: number;
  extractionPassed: boolean;
  answerLength: number;
  usedRecovery: boolean;
  failureReasons: string[];
};

type GraphBuildTelemetry = {
  biomedicalAnswer?: BiomedicalAnswer;
  extractedEntities: ExtractedItem[];
  llmEntities: Array<{
    name: string;
    originalName: string;
    canonicalName: string;
    suggestedNodeType: SupportedNodeType;
    kind: ExtractedItemKind;
    mentionCount: number;
  }>;
  canonicalEntities: Array<{
    originalName: string;
    canonicalName: string;
    nodeType: SupportedNodeType;
    kind: ExtractedItemKind;
  }>;
  matchedEntities: MatchedEntityTelemetry[];
  candidateMatches: CandidateGroup[];
  primarySeeds: AcceptedSeed[];
  relatedCandidates: AcceptedSeed[];
  resolvedSeeds: AcceptedSeed[];
  survivingSeeds: AcceptedSeed[];
  droppedSeeds: AcceptedSeed[];
  selectedSeeds: AcceptedSeed[];
  focusNodeTypes: SupportedNodeType[];
  preferredExpansionTypes: SupportedNodeType[];
  expansionCandidates: ExpansionCandidateTelemetry[];
  selectedExpansionNodes: ExpansionCandidateTelemetry[];
  finalNodeTypeDistribution: FinalNodeTypeDistributionEntry[];
  graphValidationResult: GraphValidationResult;
  graphValidation: GraphValidationResult;
  extractionValidation: ExtractionValidationMetrics;
  entitiesRejected: number;
};

type StoredPreparation = {
  preparationId: string;
  sessionId: string;
  query: string;
  answer: string;
  createdAt: string;
  extractedItems: ExtractedItem[];
  intent: ExploreIntent;
  candidateGroups: CandidateGroup[];
  primarySeeds: AcceptedSeed[];
  relatedCandidates: AcceptedSeed[];
  acceptedSeeds: AcceptedSeed[];
  rejectedItems: RejectedItem[];
  telemetry: GraphBuildTelemetry;
};

@Injectable()
export class ExploreAnswerNetworkService {
  private readonly preparationTtlSeconds = 60 * 60;

  constructor(
    private readonly graphAgentLlmService: GraphAgentLlmService,
    private readonly evidenceAgentService: EvidenceAgentService,
    private readonly conversationStateService: ConversationGraphStateService,
    private readonly redisService: RedisService,
    private readonly optimusKgService: OptimusKgService,
  ) {}

  async prepare(dto: ExploreAnswerNetworkPrepareDto) {
    const sessionId = dto.sessionId?.trim() || `explore-answer-${Date.now()}`;
    const query = dto.query.trim();
    const extraction = await this.extractAnswerPreparation(
      query,
      dto.answer.trim(),
      dto.biomedicalAnswer,
      dto.model as ModelId | undefined,
    );
    if (!extraction.metrics.extractionPassed) {
      throw new UnprocessableEntityException({
        message: 'Structured biomedical extraction failed before candidate search.',
        extractionValidation: extraction.metrics,
      });
    }
    const answer = extraction.biomedicalAnswer.answer.trim();
    const candidateGroups = await this.prepareCandidateGroups(extraction.items);
    const { primarySeeds, relatedCandidates, acceptedSeeds, rejectedItems } = this.decideSeeds(
      extraction.items,
      extraction.intent,
      candidateGroups,
    );
    const telemetry = this.buildTelemetry(
      extraction.biomedicalAnswer,
      extraction.items,
      extraction.intent,
      candidateGroups,
      primarySeeds,
      relatedCandidates,
      rejectedItems,
      extraction.metrics,
    );
    const preparationId = createStepId('explore-preparation');

    const stored: StoredPreparation = {
      preparationId,
      sessionId,
      query,
      answer,
      createdAt: new Date().toISOString(),
      extractedItems: extraction.items,
      intent: extraction.intent,
      candidateGroups,
      primarySeeds,
      relatedCandidates,
      acceptedSeeds,
      rejectedItems,
      telemetry,
    };

    await this.redisService.redisClient.set(
      this.cacheKey(preparationId),
      JSON.stringify(stored),
      'EX',
      this.preparationTtlSeconds,
    );

    return {
      preparationId,
      sessionId,
      extractedItems: extraction.items,
      intent: extraction.intent,
      candidateGroups,
      primarySeeds,
      relatedCandidates,
      acceptedSeeds,
      rejectedItems,
      telemetry,
      candidateCount: candidateGroups.reduce((sum, group) => sum + group.candidates.length, 0),
      topCandidates: candidateGroups
        .map((group) => group.candidates[0])
        .filter((candidate): candidate is PreparedCandidate => Boolean(candidate))
        .slice(0, 12),
    };
  }

  async build(dto: ExploreAnswerNetworkBuildDto) {
    const loaded = await this.loadPreparation(dto.preparationId);
    if (!loaded) {
      throw new NotFoundException('Prepared network state was not found or has expired.');
    }
    const stored = this.normalizeStoredPreparation(loaded);

    const sessionId = dto.sessionId?.trim() || stored.sessionId;
    const resolvedEntities = this.toResolvedEntities(stored.primarySeeds);
    if (resolvedEntities.length === 0) {
      throw new UnprocessableEntityException('No prepared graph seeds were available for this answer.');
    }

    const preferredExpansionTypes =
      stored.intent.preferredExpansionTypes.length > 0
        ? stored.intent.preferredExpansionTypes
        : Array.from(new Set(resolvedEntities.map((entity) => entity.typeName as SupportedNodeType))).slice(0, 8);
    const primarySeedCount = stored.primarySeeds.length;
    const plan: RetrievalPlanStep[] = [
      {
        id: createStepId('explore-build-network'),
        intent: 'graph-discovery',
        operation: 'build-multi-entity-network',
        executor: 'retrieval-operations',
        tool: 'buildMultiEntityNetwork',
        description: `Build an intent-aware network from accepted answer seeds: ${resolvedEntities
          .map((entity) => entity.displayName)
          .join(', ')}.`,
        params: {
          nodeIds: resolvedEntities.map((entity) => entity.id),
          nodeTypes: preferredExpansionTypes,
          aggregateMode: 'union',
          minSupport: primarySeedCount > 2 ? 2 : 1,
          limit: 28,
          maxNodes: 160,
        },
      },
    ];

    const buildResult = await this.buildIntentAwareGraph(stored);
    const graph = buildResult.graph;
    if (!graph || graph.nodes.length === 0) {
      throw new UnprocessableEntityException('The prepared answer entities did not produce a graph.');
    }

    stored.telemetry = buildResult.telemetry;
    await this.redisService.redisClient.set(
      this.cacheKey(stored.preparationId),
      JSON.stringify(stored),
      'EX',
      this.preparationTtlSeconds,
    );

    const highlightNodeIds = buildResult.highlightNodeIds;
    const graphActions = this.normalizeGraphActions([], graph, highlightNodeIds);
    const evidenceItems = this.ensureEvidenceItems(
      [],
      graph,
      resolvedEntities,
      stored,
      highlightNodeIds,
    );
    const evidenceBundle = this.evidenceAgentService.buildBundle({
      query: stored.query,
      items: evidenceItems,
      resolvedEntities,
      plan,
      warnings: buildResult.warnings,
      selectedNodeIds: highlightNodeIds,
      visibleNodeIds: graph.nodes.map((node) => node.key),
      replanAttempts: 0,
    });

    const previousState = await this.conversationStateService.getConversationGraphState(sessionId);
    const nextState = await this.conversationStateService.saveConversationGraphState(
      this.buildConversationState({
        sessionId,
        query: stored.query,
        previousState,
        resolvedEntities,
        evidenceBundle,
        plan,
        graph,
        highlightNodeIds,
      }),
    );

    return {
      sessionId,
      preparationId: stored.preparationId,
      graph,
      graphEvidence: evidenceBundle,
      graphActions,
      graphState: nextState,
      seedNodeIds: resolvedEntities.map((entity) => entity.id),
      graphBuildTelemetry: buildResult.telemetry,
    };
  }

  private async extractAnswerPreparation(
    query: string,
    answer: string,
    biomedicalAnswer: BiomedicalAnswer | undefined,
    model?: ModelId,
  ) {
    const explicitGeneEntities = this.extractExplicitGeneEntities(answer);
    const structured =
      this.normalizeBiomedicalAnswer(biomedicalAnswer) ??
      (await this.runBiomedicalAnswerGeneration(query, answer, model));
    const normalizedAnswer =
      structured ??
      this.normalizeBiomedicalAnswer({
        answer,
        entities: [],
        concepts: [],
        intent: this.inferHeuristicIntent(query, []),
      });
    if (!normalizedAnswer) {
      throw new UnprocessableEntityException('A structured biomedical answer could not be generated for this query.');
    }

    let initialAnswer = normalizedAnswer;
    if (explicitGeneEntities.length > 0) {
      initialAnswer = {
        ...normalizedAnswer,
        entities: this.mergeBiomedicalAnswerItems(normalizedAnswer.entities, explicitGeneEntities),
      };
    }

    const initialMetrics = this.computeExtractionValidationMetrics(initialAnswer.answer, initialAnswer, false);
    let finalAnswer = initialAnswer;
    let metrics = initialMetrics;

    if (!initialMetrics.extractionPassed) {
      const recovered = await this.runBiomedicalRecoveryExtraction(
        query,
        initialAnswer.answer || answer,
        model,
      );
      if (recovered) {
        finalAnswer = {
          ...initialAnswer,
          entities: this.mergeBiomedicalAnswerItems(recovered.entities, explicitGeneEntities),
          concepts: recovered.concepts,
        };
      }
      metrics = this.computeExtractionValidationMetrics(finalAnswer.answer, finalAnswer, true);
    }

    if (!metrics.extractionPassed) {
      return {
        biomedicalAnswer: finalAnswer,
        items: [],
        intent: this.mergeIntent(finalAnswer.intent, this.inferHeuristicIntent(query, []), []),
        metrics,
      };
    }

    const structuredItems = this.toExtractedItems(finalAnswer);
    const llmItems = this.mergeExtractedItems([
      ...structuredItems,
      ...this.extractExplicitGeneItems(answer, structuredItems.length),
    ]);
    const heuristicIntent = this.inferHeuristicIntent(query, llmItems);
    const intent = this.mergeIntent(finalAnswer.intent, heuristicIntent, llmItems);

    return {
      biomedicalAnswer: {
        ...finalAnswer,
        intent,
      },
      items: llmItems.slice(0, 20),
      intent,
      metrics,
    };
  }

  private runBiomedicalAnswerGeneration(query: string, answer: string, model?: ModelId) {
    return this.graphAgentLlmService.generateStructuredObject({
      schema: BiomedicalAnswerSchema,
      system: EXPLORE_BIOMEDICAL_ANSWER_SYSTEM_PROMPT,
      prompt: buildExploreBiomedicalAnswerPrompt(query, answer),
      functionId: 'explore-answer-network-biomedical-answer',
      model,
      reasoningLevel: 'high',
      temperature: 0,
      maxOutputTokens: 1800,
    });
  }

  private async runBiomedicalRecoveryExtraction(query: string, answer: string, model?: ModelId) {
    return (
      (await this.graphAgentLlmService.generateStructuredObject({
        schema: BiomedicalExtractionSchema,
        system: EXPLORE_BIOMEDICAL_RECOVERY_EXTRACTION_SYSTEM_PROMPT,
        prompt: buildExploreBiomedicalRecoveryExtractionPrompt(query, answer),
        functionId: 'explore-answer-network-recovery-extraction',
        model,
        reasoningLevel: 'low',
        temperature: 0,
        maxOutputTokens: 1400,
      }))
    );
  }

  private computeExtractionValidationMetrics(
    answerText: string,
    extraction: Pick<BiomedicalAnswer, 'entities' | 'concepts'>,
    usedRecovery: boolean,
  ): ExtractionValidationMetrics {
    const entityCount = extraction.entities.length;
    const conceptCount = extraction.concepts.length;
    const answerLength = answerText.trim().length;
    const failureReasons: string[] = [];

    if (entityCount === 0 && conceptCount === 0) {
      failureReasons.push('No biomedical entities or concepts were returned.');
    }

    if (answerLength > 500 && entityCount < 3) {
      failureReasons.push('Long biomedical answer had fewer than 3 extracted entities.');
    }

    return {
      entityCount,
      conceptCount,
      extractionPassed: failureReasons.length === 0,
      answerLength,
      usedRecovery,
      failureReasons,
    };
  }

  private async prepareCandidateGroups(extractedItems: ExtractedItem[]) {
    return Promise.all(
      extractedItems.map(async (item) => {
        const variants = this.buildSearchVariants(item);
        const [typedCandidates, anyTypeCandidates] = await Promise.all([
          this.optimusKgService.resolveNodes(variants, 12, [item.suggestedNodeType]),
          this.optimusKgService.resolveNodes(variants, 16, []),
        ]);

        const candidates = await this.rankCandidates(item, typedCandidates, anyTypeCandidates);
        return {
          extractedItemId: item.id,
          extractedName: item.name,
          originalName: item.originalName,
          canonicalName: item.canonicalName,
          suggestedNodeType: item.suggestedNodeType,
          kind: item.kind,
          candidates,
        } satisfies CandidateGroup;
      }),
    );
  }

  private async rankCandidates(
    item: ExtractedItem,
    typedCandidates: OptimusResolutionCandidate[],
    anyTypeCandidates: OptimusResolutionCandidate[],
  ) {
    const merged = new Map<string, PreparedCandidate & { priority: number }>();

    for (const candidate of [...typedCandidates, ...anyTypeCandidates]) {
      const prepared = this.toPreparedCandidate(candidate, item.suggestedNodeType, item.canonicalName);
      const priority = this.candidatePriority(prepared);
      const existing = merged.get(prepared.id);
      if (!existing || priority > existing.priority || prepared.score > existing.score) {
        merged.set(prepared.id, {
          ...prepared,
          priority,
        });
      }
    }

    const ranked = [...merged.values()]
      .sort(
        (a, b) =>
          b.priority - a.priority ||
          b.degree - a.degree ||
          b.score - a.score ||
          b.confidence - a.confidence ||
          a.displayName.localeCompare(b.displayName),
      )
      .slice(0, 8)
      .map(({ priority: _priority, ...candidate }) => candidate);

    return this.enrichCandidateDegrees(ranked);
  }

  private decideSeeds(
    extractedItems: ExtractedItem[],
    intent: ExploreIntent,
    candidateGroups: CandidateGroup[],
  ) {
    const primarySeeds: AcceptedSeed[] = [];
    const relatedCandidates: AcceptedSeed[] = [];
    const rejectedItems: RejectedItem[] = [];

    for (const item of extractedItems) {
      const group = candidateGroups.find((entry) => entry.extractedItemId === item.id);
      if (!group || group.candidates.length === 0) {
        rejectedItems.push({
          extractedItemId: item.id,
          name: item.name,
          suggestedNodeType: item.suggestedNodeType,
          reason: 'no_match',
          detail: 'No candidates were returned for this extracted item.',
        });
        continue;
      }

      const topCandidate = group.candidates[0];
      const secondCandidate = group.candidates[1];
      const acceptanceThreshold = this.minimumAcceptanceConfidence(item);
      if (
        secondCandidate &&
        topCandidate.candidateStage === secondCandidate.candidateStage &&
        Math.abs(topCandidate.score - secondCandidate.score) <= 8 &&
        Math.abs(topCandidate.confidence - secondCandidate.confidence) <= 0.05
      ) {
        rejectedItems.push({
          extractedItemId: item.id,
          name: item.name,
          suggestedNodeType: item.suggestedNodeType,
          reason: 'ambiguous',
          detail: `Top candidates "${topCandidate.displayName}" and "${secondCandidate.displayName}" were too close to choose safely.`,
        });
        continue;
      }

      if (topCandidate.confidence < acceptanceThreshold) {
        rejectedItems.push({
          extractedItemId: item.id,
          name: item.name,
          suggestedNodeType: item.suggestedNodeType,
          reason: 'below_threshold',
          detail: `Best candidate confidence ${topCandidate.confidence.toFixed(2)} was below ${acceptanceThreshold.toFixed(2)}.`,
        });
        continue;
      }

      primarySeeds.push(this.toAcceptedSeed(item, topCandidate, 'primary', intent));

      const relatedCandidate = group.candidates.find(
        (candidate) =>
          candidate.id !== topCandidate.id &&
          candidate.confidence >= 0.68 &&
          (
            intent.preferredExpansionTypes.includes(candidate.typeName as SupportedNodeType) ||
            candidate.typeName !== topCandidate.typeName ||
            candidate.degree > topCandidate.degree
          ),
      );
      if (relatedCandidate) {
        relatedCandidates.push(this.toAcceptedSeed(item, relatedCandidate, 'related', intent));
      }
    }

    const dedupeSeeds = (seeds: AcceptedSeed[]) => {
      const deduped = new Map<string, AcceptedSeed>();
      for (const seed of seeds) {
        const key = `${seed.id}:${seed.kind}`;
        const existing = deduped.get(key);
        if (!existing || seed.seedScore > existing.seedScore) {
          deduped.set(key, seed);
        }
      }
      return [...deduped.values()].sort(
        (a, b) =>
          b.seedScore - a.seedScore ||
          b.mentionCount - a.mentionCount ||
          b.degree - a.degree ||
          b.confidence - a.confidence ||
          a.displayName.localeCompare(b.displayName),
      );
    };

    const dedupedPrimarySeeds = dedupeSeeds(primarySeeds);
    const dedupedRelatedCandidates = dedupeSeeds(
      relatedCandidates.filter((candidate) => !dedupedPrimarySeeds.some((seed) => seed.id === candidate.id)),
    );

    return {
      primarySeeds: dedupedPrimarySeeds,
      relatedCandidates: dedupedRelatedCandidates,
      acceptedSeeds: [...dedupedPrimarySeeds, ...dedupedRelatedCandidates],
      rejectedItems,
    };
  }

  private buildTelemetry(
    biomedicalAnswer: BiomedicalAnswer,
    extractedItems: ExtractedItem[],
    intent: ExploreIntent,
    candidateGroups: CandidateGroup[],
    primarySeeds: AcceptedSeed[],
    relatedCandidates: AcceptedSeed[],
    rejectedItems: RejectedItem[],
    extractionValidation: ExtractionValidationMetrics,
  ): GraphBuildTelemetry {
    return {
      biomedicalAnswer,
      extractedEntities: extractedItems,
      llmEntities: extractedItems.map((item) => ({
        name: item.name,
        originalName: item.originalName,
        canonicalName: item.canonicalName,
        suggestedNodeType: item.suggestedNodeType,
        kind: item.kind,
        mentionCount: item.mentionCount,
      })),
      canonicalEntities: extractedItems.map((item) => ({
        originalName: item.originalName,
        canonicalName: item.canonicalName,
        nodeType: item.suggestedNodeType,
        kind: item.kind,
      })),
      matchedEntities: candidateGroups.map((group) => ({
        extractedItemId: group.extractedItemId,
        extractedName: group.extractedName,
        candidateCount: group.candidates.length,
        topCandidateId: group.candidates[0]?.id,
        topCandidateLabel: group.candidates[0]?.displayName,
        topCandidateType: group.candidates[0]?.typeName,
      })),
      candidateMatches: candidateGroups,
      primarySeeds,
      relatedCandidates,
      resolvedSeeds: primarySeeds,
      survivingSeeds: [],
      droppedSeeds: [],
      selectedSeeds: [...primarySeeds, ...relatedCandidates],
      focusNodeTypes: intent.focusNodeTypes,
      preferredExpansionTypes: intent.preferredExpansionTypes,
      expansionCandidates: [],
      selectedExpansionNodes: [],
      finalNodeTypeDistribution: [],
      graphValidationResult: {
        status: 'pending',
        passed: false,
        reranked: false,
        seedRetention: false,
        intentCoverage: false,
        anchorConnectivity: false,
        relevanceCheck: false,
        reasons: ['Graph has not been built yet.'],
        coverageByType: [],
        connectedNodeRatio: 0,
        unrelatedNodeRatio: 0,
      },
      graphValidation: {
        status: 'pending',
        passed: false,
        reranked: false,
        seedRetention: false,
        intentCoverage: false,
        anchorConnectivity: false,
        relevanceCheck: false,
        reasons: ['Graph has not been built yet.'],
        coverageByType: [],
        connectedNodeRatio: 0,
        unrelatedNodeRatio: 0,
      },
      extractionValidation,
      entitiesRejected: rejectedItems.length,
    };
  }

  private async buildIntentAwareGraph(stored: StoredPreparation) {
    const anchorNodeIds = stored.primarySeeds.map((seed) => seed.id);
    const expansionSeedIds = this.mergeUnique(
      anchorNodeIds,
      stored.relatedCandidates.map((seed) => seed.id),
    );
    const initialRadius = expansionSeedIds.length >= 3 ? 3 : 2;
    let radius = initialRadius;
    let rawGraph = await this.optimusKgService.expandSubgraph(expansionSeedIds, radius, 480, 26, [], []);
    rawGraph = await this.ensureAnchorNodesInGraph(rawGraph, stored.primarySeeds);

    if (rawGraph.nodes.length < stored.primarySeeds.length + 12 && radius < 4) {
      radius = Math.max(radius + 1, 4);
      rawGraph = await this.optimusKgService.expandSubgraph(expansionSeedIds, radius, 640, 30, [], []);
      rawGraph = await this.ensureAnchorNodesInGraph(rawGraph, stored.primarySeeds);
    }

    const rankingContext = this.createGraphRankingContext(rawGraph, anchorNodeIds);
    const rankedCandidates = this.rankExpansionCandidates(rawGraph, stored, rankingContext);

    let selection = this.selectExpansionNodes(rawGraph, rankedCandidates, stored.intent, rankingContext, false);
    let graph = this.filterGraphToSelection(rawGraph, selection.selectedNodeIds, radius);
    let validation = this.validateGraphBuild(graph, stored.primarySeeds, stored.intent, false);

    if (!validation.passed && (!validation.intentCoverage || !validation.relevanceCheck)) {
      selection = this.selectExpansionNodes(rawGraph, rankedCandidates, stored.intent, rankingContext, true);
      graph = this.filterGraphToSelection(rawGraph, selection.selectedNodeIds, radius);
      validation = this.validateGraphBuild(graph, stored.primarySeeds, stored.intent, true);
    }

    const survivingSeeds = stored.primarySeeds.filter((seed) => graph.nodes.some((node) => node.key === seed.id));
    const droppedSeeds = stored.primarySeeds.filter((seed) => !graph.nodes.some((node) => node.key === seed.id));
    if (droppedSeeds.length > 0 && process.env.NODE_ENV !== 'production') {
      throw new Error('Anchor node removed during graph construction');
    }

    const selectedCandidateIds = new Set(selection.selectedCandidateIds);
    const selectedViaPathIds = new Set(selection.selectedViaPathIds);
    const expansionCandidates = rankedCandidates.map((candidate) => ({
      ...candidate,
      selected: selectedCandidateIds.has(candidate.nodeId),
      selectedViaPath: selectedViaPathIds.has(candidate.nodeId),
    }));
    const finalNodeTypeDistribution = this.computeNodeTypeDistribution(graph);
    const highlightNodeIds = survivingSeeds.map((seed) => seed.id).slice(0, 12);

    return {
      graph,
      highlightNodeIds,
      warnings: validation.passed ? [] : validation.reasons,
      telemetry: {
        ...stored.telemetry,
        primarySeeds: stored.primarySeeds,
        relatedCandidates: stored.relatedCandidates,
        resolvedSeeds: stored.primarySeeds,
        survivingSeeds,
        droppedSeeds,
        selectedSeeds: [...stored.primarySeeds, ...stored.relatedCandidates],
        focusNodeTypes: stored.intent.focusNodeTypes,
        preferredExpansionTypes: stored.intent.preferredExpansionTypes,
        expansionCandidates,
        selectedExpansionNodes: expansionCandidates.filter((candidate) => candidate.selected),
        finalNodeTypeDistribution,
        graphValidationResult: validation,
        graphValidation: validation,
        extractionValidation: stored.telemetry.extractionValidation,
      } satisfies GraphBuildTelemetry,
    };
  }

  private async ensureAnchorNodesInGraph(graph: SerializedGraphPayload, seeds: AcceptedSeed[]) {
    const missingSeeds = seeds.filter((seed) => !graph.nodes.some((node) => node.key === seed.id));
    if (missingSeeds.length === 0) {
      return graph;
    }

    const missingNodes = await Promise.all(
      missingSeeds.map(async (seed) => {
        try {
          const details = await this.optimusKgService.nodeDetails(seed.id);
          return {
            key: details.id,
            attributes: {
              ID: details.id,
              label: details.displayName,
              nodeType: details.typeName,
              typeCode: details.typeCode,
              degree: details.degree,
              ...details.properties,
            },
          };
        } catch {
          return {
            key: seed.id,
            attributes: {
              ID: seed.id,
              label: seed.displayName,
              nodeType: seed.typeName,
              typeCode: seed.typeCode,
              degree: 0,
            },
          };
        }
      }),
    );

    return {
      ...graph,
      nodes: [...graph.nodes, ...missingNodes],
    };
  }

  private createGraphRankingContext(graph: SerializedGraphPayload, anchorNodeIds: string[]) {
    const adjacency = new Map<string, Set<string>>();
    for (const node of graph.nodes) {
      adjacency.set(node.key, new Set<string>());
    }
    for (const edge of graph.edges) {
      adjacency.get(edge.source)?.add(edge.target);
      adjacency.get(edge.target)?.add(edge.source);
    }

    const nearestAnchor = this.computeNearestAnchorTree(adjacency, anchorNodeIds);
    const perAnchorDistances = new Map<string, Map<string, number>>();
    for (const anchorNodeId of anchorNodeIds) {
      perAnchorDistances.set(anchorNodeId, this.computeDistancesFromAnchor(adjacency, anchorNodeId, 3));
    }

    return {
      adjacency,
      nearestDistances: nearestAnchor.distances,
      nearestParents: nearestAnchor.parents,
      perAnchorDistances,
      anchorNodeIds,
    };
  }

  private rankExpansionCandidates(
    graph: SerializedGraphPayload,
    stored: StoredPreparation,
    context: ReturnType<ExploreAnswerNetworkService['createGraphRankingContext']>,
  ) {
    const anchorNodeIdSet = new Set(context.anchorNodeIds);
    const relevanceTerms = this.buildRelevanceTerms(stored);

    return graph.nodes
      .filter((node) => !anchorNodeIdSet.has(node.key))
      .map((node) => {
        const typeName = this.nodeTypeName(node);
        const distanceToNearestAnchor = context.nearestDistances.get(node.key) ?? Number.POSITIVE_INFINITY;
        const connectedAnchorIds = context.anchorNodeIds.filter((anchorId) => {
          const distance = context.perAnchorDistances.get(anchorId)?.get(node.key);
          return typeof distance === 'number' && distance <= 2;
        });
        const anchorSupportCount = connectedAnchorIds.length;
        const graphScore = Math.min(90, this.localGraphDegree(context.adjacency, node.key) * 18 + (distanceToNearestAnchor === 1 ? 12 : 0));
        const typeBonus = this.typeBonus(typeName, stored.intent);
        const queryRelevanceBonus = this.queryRelevanceBonus(node, relevanceTerms, stored.relatedCandidates);
        const proximityPenalty =
          distanceToNearestAnchor <= 1
            ? 0
            : distanceToNearestAnchor === 2
              ? -20
              : distanceToNearestAnchor === 3
                ? -50
                : -999;
        const finalScore = graphScore + typeBonus + anchorSupportCount * 50 + queryRelevanceBonus + proximityPenalty;
        const candidate = {
          nodeId: node.key,
          candidateNode: this.nodeLabel(node),
          typeName,
          graphScore,
          typeBonus,
          anchorConnectivityBonus: anchorSupportCount * 50,
          queryRelevanceBonus,
          proximityPenalty,
          finalScore,
          distanceToNearestAnchor,
          anchorSupportCount,
          connectedAnchorIds,
          selected: false,
          selectedViaPath: false,
        } satisfies ExpansionCandidateTelemetry;

        return candidate;
      })
      .filter((candidate) => {
        if (candidate.distanceToNearestAnchor <= 3) {
          return true;
        }

        return (
          stored.intent.preferredExpansionTypes.includes(candidate.typeName as SupportedNodeType) &&
          candidate.queryRelevanceBonus >= 18
        );
      })
      .sort(
        (a, b) =>
          b.finalScore - a.finalScore ||
          b.anchorSupportCount - a.anchorSupportCount ||
          a.distanceToNearestAnchor - b.distanceToNearestAnchor ||
          a.candidateNode.localeCompare(b.candidateNode),
      );
  }

  private selectExpansionNodes(
    graph: SerializedGraphPayload,
    rankedCandidates: ExpansionCandidateTelemetry[],
    intent: ExploreIntent,
    context: ReturnType<ExploreAnswerNetworkService['createGraphRankingContext']>,
    strictIntent: boolean,
  ) {
    const selectedNodeIds = new Set<string>(context.anchorNodeIds);
    const selectedCandidateIds = new Set<string>();
    const selectedViaPathIds = new Set<string>();
    const targetNodeCount = Math.min(
      Math.max(context.anchorNodeIds.length + 40, 60),
      Math.max(context.anchorNodeIds.length, Math.min(120, graph.nodes.length)),
    );
    const candidates = strictIntent
      ? rankedCandidates.filter(
          (candidate) =>
            intent.focusNodeTypes.includes(candidate.typeName as SupportedNodeType) ||
            intent.preferredExpansionTypes.includes(candidate.typeName as SupportedNodeType) ||
            candidate.anchorSupportCount > 1 ||
            candidate.queryRelevanceBonus >= 20,
        )
      : rankedCandidates;

    if (strictIntent && intent.focusNodeTypes.length > 0) {
      for (const focusType of intent.focusNodeTypes) {
        const requiredCount = this.requiredCoverageCount(focusType, targetNodeCount);
        for (const candidate of candidates) {
          if (candidate.typeName !== focusType) {
            continue;
          }
          if (this.countNodesOfType(graph, selectedNodeIds, focusType) >= requiredCount) {
            break;
          }
          this.addCandidatePath(candidate, selectedNodeIds, selectedCandidateIds, selectedViaPathIds, context);
          if (selectedNodeIds.size >= targetNodeCount) {
            break;
          }
        }
      }
    }

    for (const candidate of candidates) {
      if (selectedNodeIds.size >= targetNodeCount) {
        break;
      }
      this.addCandidatePath(candidate, selectedNodeIds, selectedCandidateIds, selectedViaPathIds, context);
    }

    return {
      selectedNodeIds: [...selectedNodeIds],
      selectedCandidateIds: [...selectedCandidateIds],
      selectedViaPathIds: [...selectedViaPathIds],
    };
  }

  private addCandidatePath(
    candidate: ExpansionCandidateTelemetry,
    selectedNodeIds: Set<string>,
    selectedCandidateIds: Set<string>,
    selectedViaPathIds: Set<string>,
    context: ReturnType<ExploreAnswerNetworkService['createGraphRankingContext']>,
  ) {
    const anchorNodeIdSet = new Set(context.anchorNodeIds);
    const pathNodeIds = this.pathToNearestAnchor(candidate.nodeId, context.nearestParents, anchorNodeIdSet);
    selectedCandidateIds.add(candidate.nodeId);
    for (const pathNodeId of pathNodeIds) {
      if (!selectedNodeIds.has(pathNodeId) && pathNodeId !== candidate.nodeId) {
        selectedViaPathIds.add(pathNodeId);
      }
      selectedNodeIds.add(pathNodeId);
    }
    selectedNodeIds.add(candidate.nodeId);
  }

  private filterGraphToSelection(graph: SerializedGraphPayload, selectedNodeIds: string[], radius: number) {
    const selectedNodeIdSet = new Set(selectedNodeIds);
    return {
      ...graph,
      nodes: graph.nodes.filter((node) => selectedNodeIdSet.has(node.key)),
      edges: graph.edges.filter((edge) => selectedNodeIdSet.has(edge.source) && selectedNodeIdSet.has(edge.target)),
      attributes: {
        ...graph.attributes,
        radius,
      },
    };
  }

  private validateGraphBuild(
    graph: SerializedGraphPayload,
    primarySeeds: AcceptedSeed[],
    intent: ExploreIntent,
    reranked: boolean,
  ): GraphValidationResult {
    const anchorNodeIds = primarySeeds.map((seed) => seed.id);
    const anchorNodeIdSet = new Set(anchorNodeIds);
    const distribution = this.computeNodeTypeDistribution(graph);
    const distributionMap = new Map(distribution.map((entry) => [entry.typeName, entry.ratio]));
    const coverageByType = intent.focusNodeTypes.map((focusType) => {
      const requiredRatio = this.requiredCoverageRatio(focusType);
      const actualRatio = distributionMap.get(focusType) ?? 0;
      return {
        typeName: focusType,
        requiredRatio,
        actualRatio,
        satisfied: actualRatio >= requiredRatio,
      };
    });
    const seedRetention = primarySeeds.every((seed) => graph.nodes.some((node) => node.key === seed.id));
    const intentCoverage = coverageByType.every((coverage) => coverage.satisfied);
    const adjacency = new Map<string, Set<string>>();
    for (const node of graph.nodes) {
      adjacency.set(node.key, new Set<string>());
    }
    for (const edge of graph.edges) {
      adjacency.get(edge.source)?.add(edge.target);
      adjacency.get(edge.target)?.add(edge.source);
    }

    const connectedToAnchors = this.computeConnectedNodes(adjacency, anchorNodeIds);
    const connectedNodeRatio = graph.nodes.length === 0 ? 0 : connectedToAnchors.size / graph.nodes.length;
    const anchorConnectivity = graph.nodes.length === 0 ? false : connectedNodeRatio >= 0.5;

    const nonAnchorNodes = graph.nodes.filter((node) => !anchorNodeIdSet.has(node.key));
    const unrelatedNodeCount = nonAnchorNodes.filter((node) => {
      const typeName = this.nodeTypeName(node);
      return (
        !intent.focusNodeTypes.includes(typeName as SupportedNodeType) &&
        !intent.preferredExpansionTypes.includes(typeName as SupportedNodeType)
      );
    }).length;
    const suspiciousLabelCount = nonAnchorNodes.filter((node) =>
      /(cartilage|skeletal|chondrocyte|facial|morphogenesis|craniofacial|limb|bone)/i.test(
        `${this.nodeLabel(node)} ${String(node.attributes.description ?? '')}`,
      ),
    ).length;
    const unrelatedNodeRatio = nonAnchorNodes.length === 0 ? 0 : unrelatedNodeCount / nonAnchorNodes.length;
    const relevanceCheck =
      suspiciousLabelCount <= Math.max(1, Math.floor(nonAnchorNodes.length * 0.18)) && unrelatedNodeRatio <= 0.45;

    const reasons: string[] = [];
    if (!seedRetention) {
      reasons.push('One or more anchor nodes were removed during graph construction.');
    }
    if (!intentCoverage) {
      reasons.push('The final graph does not satisfy the requested focus-node coverage thresholds.');
    }
    if (!anchorConnectivity) {
      reasons.push('Too many returned nodes are not connected to an anchor in the final graph.');
    }
    if (!relevanceCheck) {
      reasons.push('The final graph is dominated by off-intent or biologically unrelated regions.');
    }

    return {
      status: reasons.length === 0 ? 'passed' : 'failed',
      passed: reasons.length === 0,
      reranked,
      seedRetention,
      intentCoverage,
      anchorConnectivity,
      relevanceCheck,
      reasons,
      coverageByType,
      connectedNodeRatio,
      unrelatedNodeRatio,
    };
  }

  private computeNodeTypeDistribution(graph: SerializedGraphPayload): FinalNodeTypeDistributionEntry[] {
    if (graph.nodes.length === 0) {
      return [];
    }

    const counts = new Map<string, number>();
    for (const node of graph.nodes) {
      const typeName = this.nodeTypeName(node);
      counts.set(typeName, (counts.get(typeName) ?? 0) + 1);
    }

    return [...counts.entries()]
      .map(([typeName, count]) => ({
        typeName,
        count,
        ratio: Number((count / graph.nodes.length).toFixed(3)),
      }))
      .sort((a, b) => b.count - a.count || a.typeName.localeCompare(b.typeName));
  }

  private computeNearestAnchorTree(adjacency: Map<string, Set<string>>, anchorNodeIds: string[]) {
    const distances = new Map<string, number>();
    const parents = new Map<string, string>();
    const queue: string[] = [];

    for (const anchorNodeId of anchorNodeIds) {
      if (!adjacency.has(anchorNodeId)) {
        adjacency.set(anchorNodeId, new Set<string>());
      }
      distances.set(anchorNodeId, 0);
      queue.push(anchorNodeId);
    }

    while (queue.length > 0) {
      const nodeId = queue.shift()!;
      const currentDistance = distances.get(nodeId) ?? 0;
      for (const neighborNodeId of adjacency.get(nodeId) ?? []) {
        if (distances.has(neighborNodeId)) {
          continue;
        }
        distances.set(neighborNodeId, currentDistance + 1);
        parents.set(neighborNodeId, nodeId);
        queue.push(neighborNodeId);
      }
    }

    return { distances, parents };
  }

  private computeDistancesFromAnchor(adjacency: Map<string, Set<string>>, anchorNodeId: string, maxDepth: number) {
    const distances = new Map<string, number>([[anchorNodeId, 0]]);
    const queue: Array<{ nodeId: string; distance: number }> = [{ nodeId: anchorNodeId, distance: 0 }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.distance >= maxDepth) {
        continue;
      }
      for (const neighborNodeId of adjacency.get(current.nodeId) ?? []) {
        if (distances.has(neighborNodeId)) {
          continue;
        }
        distances.set(neighborNodeId, current.distance + 1);
        queue.push({ nodeId: neighborNodeId, distance: current.distance + 1 });
      }
    }

    return distances;
  }

  private pathToNearestAnchor(nodeId: string, parents: Map<string, string>, anchorNodeIdSet: Set<string>) {
    const pathNodeIds: string[] = [];
    let currentNodeId = nodeId;
    let guard = 0;

    while (!anchorNodeIdSet.has(currentNodeId) && guard < 8) {
      pathNodeIds.push(currentNodeId);
      const parentNodeId = parents.get(currentNodeId);
      if (!parentNodeId) {
        break;
      }
      currentNodeId = parentNodeId;
      guard += 1;
    }

    return pathNodeIds.reverse();
  }

  private computeConnectedNodes(adjacency: Map<string, Set<string>>, anchorNodeIds: string[]) {
    const visited = new Set<string>();
    const queue = [...anchorNodeIds];

    for (const anchorNodeId of anchorNodeIds) {
      visited.add(anchorNodeId);
    }

    while (queue.length > 0) {
      const nodeId = queue.shift()!;
      for (const neighborNodeId of adjacency.get(nodeId) ?? []) {
        if (visited.has(neighborNodeId)) {
          continue;
        }
        visited.add(neighborNodeId);
        queue.push(neighborNodeId);
      }
    }

    return visited;
  }

  private buildRelevanceTerms(stored: StoredPreparation) {
    const stopWords = new Set([
      'what',
      'which',
      'with',
      'that',
      'this',
      'from',
      'into',
      'about',
      'associated',
      'association',
      'disease',
      'genes',
      'gene',
      'pathway',
      'pathways',
      'and',
      'the',
      'for',
    ]);

    return Array.from(
      new Set(
        [
          ...stored.query.toLowerCase().split(/[^a-z0-9-]+/),
          ...stored.extractedItems.flatMap((item) => item.name.toLowerCase().split(/[^a-z0-9-]+/)),
        ].filter((term) => term.length >= 4 && !stopWords.has(term)),
      ),
    );
  }

  private typeBonus(typeName: string, intent: ExploreIntent) {
    if (intent.focusNodeTypes.includes(typeName as SupportedNodeType)) {
      return 100;
    }

    const preferredIndex = intent.preferredExpansionTypes.indexOf(typeName as SupportedNodeType);
    if (preferredIndex >= 0) {
      return [50, 45, 40, 30, 20][preferredIndex] ?? 15;
    }

    switch (typeName) {
      case 'BiologicalProcess':
        return 20;
      case 'Disease':
        return 15;
      case 'Phenotype':
        return 10;
      default:
        return 8;
    }
  }

  private queryRelevanceBonus(node: SerializedGraphPayload['nodes'][number], relevanceTerms: string[], relatedCandidates: AcceptedSeed[]) {
    const label = this.nodeLabel(node).toLowerCase();
    const description = String(node.attributes.description ?? '').toLowerCase();
    const aliases = Array.isArray(node.attributes.aliases)
      ? (node.attributes.aliases as unknown[]).filter((value): value is string => typeof value === 'string')
      : [];
    const haystack = `${label} ${description} ${aliases.join(' ').toLowerCase()}`;
    let bonus = 0;

    for (const term of relevanceTerms) {
      if (haystack.includes(term)) {
        bonus += term.length >= 8 ? 8 : 5;
      }
    }

    if (relatedCandidates.some((candidate) => candidate.id === node.key)) {
      bonus += 12;
    } else if (relatedCandidates.some((candidate) => haystack.includes(candidate.displayName.toLowerCase()))) {
      bonus += 8;
    }

    return Math.min(40, bonus);
  }

  private localGraphDegree(adjacency: Map<string, Set<string>>, nodeId: string) {
    return adjacency.get(nodeId)?.size ?? 0;
  }

  private countNodesOfType(graph: SerializedGraphPayload, selectedNodeIds: Set<string>, typeName: string) {
    return graph.nodes.filter((node) => selectedNodeIds.has(node.key) && this.nodeTypeName(node) === typeName).length;
  }

  private requiredCoverageRatio(typeName: string) {
    switch (typeName) {
      case 'Gene':
        return 0.3;
      case 'Pathway':
        return 0.15;
      case 'BiologicalProcess':
        return 0.12;
      case 'Disease':
      case 'Drug':
        return 0.1;
      default:
        return 0.08;
    }
  }

  private requiredCoverageCount(typeName: string, targetNodeCount: number) {
    return Math.max(1, Math.ceil(targetNodeCount * this.requiredCoverageRatio(typeName)));
  }

  private nodeLabel(node: SerializedGraphPayload['nodes'][number]) {
    return String(node.attributes.label ?? node.attributes.displayName ?? node.key);
  }

  private nodeTypeName(node: SerializedGraphPayload['nodes'][number]) {
    return String(node.attributes.nodeType ?? node.attributes.typeName ?? node.attributes.typeCode ?? 'Entity');
  }

  private toPreparedCandidate(
    candidate: OptimusResolutionCandidate,
    expectedNodeType: SupportedNodeType,
    queryName: string,
  ): PreparedCandidate {
    const resolutionStage = this.classifyStage(candidate);
    const typeMatchesExpected = matchesType(candidate.typeName, [expectedNodeType]);
    const fuzzyScore = this.computeFuzzyScore(candidate, queryName);
    const candidateStage = this.toCandidateStage(resolutionStage, typeMatchesExpected, fuzzyScore);
    return {
      id: candidate.id,
      displayName: candidate.displayName,
      typeCode: candidate.typeCode,
      typeName: candidate.typeName,
      score: candidate.score,
      confidence: this.scoreCandidateConfidence(candidate, candidateStage),
      matchedOn: candidate.matchedOn,
      aliases: candidate.aliases,
      sourceIds: candidate.sourceIds,
      sourceNames: candidate.sourceNames,
      resolutionStage,
      candidateStage,
      typeMatchesExpected,
      degree: 0,
      fuzzyScore,
    };
  }

  private toAcceptedSeed(
    item: ExtractedItem,
    candidate: PreparedCandidate,
    kind: AcceptedSeedKind,
    intent: ExploreIntent,
  ): AcceptedSeed {
    const seedScore = this.scoreSeed(item, candidate, intent);
    return {
      extractedItemId: item.id,
      extractedName: item.name,
      originalName: item.originalName,
      canonicalName: item.canonicalName,
      kind,
      id: candidate.id,
      displayName: candidate.displayName,
      typeCode: candidate.typeCode,
      typeName: candidate.typeName,
      score: candidate.score,
      confidence: candidate.confidence,
      matchedOn: candidate.matchedOn,
      candidateStage: candidate.candidateStage,
      typeMatchesExpected: candidate.typeMatchesExpected,
      mentionCount: item.mentionCount,
      seedScore,
      degree: candidate.degree,
    };
  }

  private toResolvedEntities(acceptedSeeds: AcceptedSeed[]): ResolvedEntity[] {
    const deduped = new Map<string, ResolvedEntity>();

    for (const seed of acceptedSeeds) {
      if (deduped.has(seed.id)) {
        continue;
      }

      deduped.set(seed.id, {
        id: seed.id,
        query: seed.canonicalName,
        displayName: seed.displayName,
        typeCode: seed.typeCode,
        typeName: seed.typeName,
        confidence: seed.confidence,
        matchedOn: seed.matchedOn,
        resolutionStage: this.stageFromCandidateStage(seed.candidateStage),
        source: 'query',
        seedTerms: [seed.originalName, seed.canonicalName, seed.displayName],
      });
    }

    return [...deduped.values()];
  }

  private ensureEvidenceItems(
    items: GraphEvidenceItem[],
    graph: SerializedGraphPayload,
    resolvedEntities: ResolvedEntity[],
    stored: StoredPreparation,
    highlightNodeIds: string[],
  ): GraphEvidenceItem[] {
    if (items.length > 0) {
      return items;
    }

    return [
      {
        id: createStepId('explore-graph-evidence'),
        kind: 'query',
        title: 'Prepared answer network',
        summary: `Built an intent-aware graph from accepted answer seeds for "${stored.query}".`,
        score: 0.84,
        nodeIds: highlightNodeIds,
        edgeIds: graph.edges.map((edge) => edge.key).slice(0, 40),
        metadata: {
          resolvedEntities: resolvedEntities.map((entity) => ({
            id: entity.id,
            displayName: entity.displayName,
            typeName: entity.typeName,
          })),
          intent: stored.intent,
          telemetry: stored.telemetry,
        },
      },
    ];
  }

  private buildConversationState(params: {
    sessionId: string;
    query: string;
    previousState: ConversationGraphState;
    resolvedEntities: ResolvedEntity[];
    evidenceBundle: GraphEvidenceBundle;
    plan: RetrievalPlanStep[];
    graph: SerializedGraphPayload;
    highlightNodeIds: string[];
  }): ConversationGraphState {
    const visibleNodeIds = params.graph.nodes.map((node) => node.key);
    const visibleEdgeIds = params.graph.edges.map((edge) => edge.key);

    return {
      ...params.previousState,
      sessionId: params.sessionId,
      activeEntities: params.resolvedEntities,
      resolvedNodeIds: this.mergeUnique(
        params.previousState.resolvedNodeIds,
        params.resolvedEntities.map((entity) => entity.id),
      ),
      frontierNodeIds: visibleNodeIds,
      retrievedNodeIds: visibleNodeIds,
      evidenceCache: [...params.evidenceBundle.items, ...params.previousState.evidenceCache],
      priorQueries: this.mergeUnique([params.query], params.previousState.priorQueries),
      lastPlan: params.plan,
      selectedNodeIds: params.highlightNodeIds,
      selectedEdgeIds: [],
      visibleNodeIds,
      visibleEdgeIds,
      pendingClarification: undefined,
      updatedAt: new Date().toISOString(),
    };
  }

  private collectHighlightNodeIds(graphActions: GraphAction[], fallbackNodeIds: string[]) {
    const highlighted = graphActions.flatMap((action) => {
      if (action.type === 'load-subgraph') {
        return action.highlightNodeIds ?? [];
      }
      if (action.type === 'focus-nodes') {
        return action.nodeIds;
      }
      return action.type === 'highlight-path' ? action.nodeIds : [];
    });

    return this.mergeUnique(highlighted, fallbackNodeIds).slice(0, 12);
  }

  private normalizeGraphActions(
    graphActions: GraphAction[],
    graph: SerializedGraphPayload,
    highlightNodeIds: string[],
  ) {
    if (graphActions.length === 0) {
      return [
        {
          id: createStepId('explore-load-subgraph'),
          type: 'load-subgraph' as const,
          mode: 'replace' as const,
          graph,
          highlightNodeIds,
          focusMode: 'fit-viewport' as const,
        },
      ];
    }

    return graphActions.map((action) =>
      action.type === 'load-subgraph'
        ? {
            ...action,
            mode: 'replace',
            highlightNodeIds: action.highlightNodeIds?.length ? action.highlightNodeIds : highlightNodeIds,
            focusMode: 'fit-viewport' as const,
          }
        : action,
    );
  }

  private buildSearchVariants(item: ExtractedItem) {
    const variants = new Set<string>();
    for (const rawValue of [item.originalName, item.canonicalName, item.name]) {
      const trimmed = rawValue.trim();
      if (trimmed.length < 2) {
        continue;
      }
      const normalized = trimmed.replace(/\s+/g, ' ');
      variants.add(normalized);
      variants.add(normalized.replace(/-/g, ' '));
      variants.add(normalized.replace(/\s+/g, '-'));
      variants.add(normalized.replace(/'s\b/gi, ''));
      variants.add(this.toTitleCase(normalized));
      variants.add(this.expandGreekVariants(normalized));
      variants.add(this.expandGreekVariants(normalized.replace(/-/g, ' ')));
      variants.add(this.expandAmyloidVariants(normalized));
      variants.add(this.stripAlleleSuffix(normalized));
    }

    if (item.suggestedNodeType === 'Disease' && !/\bdisease\b/i.test(item.canonicalName)) {
      variants.add(`${item.canonicalName} disease`);
      variants.add(this.toTitleCase(`${item.canonicalName} disease`));
    }

    return [...variants].map((variant) => variant.trim()).filter((variant) => variant.length >= 2);
  }

  private mergeExtractedItems(items: ExtractedItem[]) {
    const deduped = new Map<string, ExtractedItem>();

    for (const item of items) {
      const name = this.cleanEntityName(item.name);
      if (name.length < 2) {
        continue;
      }

      const normalizedItem: ExtractedItem = {
        ...item,
        name,
        originalName: this.cleanEntityName(item.originalName),
        canonicalName: this.cleanEntityName(item.canonicalName),
        confidence: this.clampConfidence(item.confidence),
        mentionCount: Math.max(1, Math.trunc(item.mentionCount || 1)),
      };
      const key = `${normalizedItem.canonicalName.toLowerCase()}:${normalizedItem.suggestedNodeType}:${normalizedItem.kind}`;
      const existing = deduped.get(key);
      if (!existing) {
        deduped.set(key, normalizedItem);
        continue;
      }

      deduped.set(key, {
        ...existing,
        name:
          normalizedItem.confidence > existing.confidence || existing.name.length === 0
            ? normalizedItem.name
            : existing.name,
        originalName: existing.originalName.length >= normalizedItem.originalName.length ? existing.originalName : normalizedItem.originalName,
        confidence: Math.max(existing.confidence, normalizedItem.confidence),
        mentionCount: existing.mentionCount + normalizedItem.mentionCount,
        kind: normalizedItem.kind === 'entity' ? 'entity' : existing.kind,
      });
    }

    return [...deduped.values()].sort(
      (a, b) =>
        b.mentionCount - a.mentionCount ||
        b.confidence - a.confidence ||
        a.canonicalName.localeCompare(b.canonicalName),
    );
  }

  private mergeIntent(
    llmIntent: ExploreIntent | undefined,
    heuristicIntent: ExploreIntent,
    items: ExtractedItem[],
  ): ExploreIntent {
    const focusNodeTypes = this.uniqueNodeTypes([
      ...(llmIntent?.focusNodeTypes ?? []),
      ...heuristicIntent.focusNodeTypes,
    ]).slice(0, 6);
    const preferredExpansionTypes = this.uniqueNodeTypes([
      ...(llmIntent?.preferredExpansionTypes ?? []),
      ...heuristicIntent.preferredExpansionTypes,
      ...focusNodeTypes,
    ]).slice(0, 8);
    const primaryGoal =
      llmIntent?.primaryGoal?.trim().length
        ? llmIntent.primaryGoal.trim()
        : heuristicIntent.primaryGoal;

    if (preferredExpansionTypes.length === 0 && items.some((item) => item.suggestedNodeType === 'Disease')) {
      preferredExpansionTypes.push('Disease');
    }

    return {
      primaryGoal,
      focusNodeTypes,
      preferredExpansionTypes,
    };
  }

  private inferHeuristicIntent(query: string, items: ExtractedItem[]): ExploreIntent {
    const normalizedQuery = query.toLowerCase();
    const focusNodeTypes = new Set<SupportedNodeType>();

    if (/\bgenes?\b|\bproteins?\b/.test(normalizedQuery)) {
      focusNodeTypes.add('Gene');
    }
    if (/\bpathways?\b/.test(normalizedQuery)) {
      focusNodeTypes.add('Pathway');
    }
    if (/\bbiological processes?\b|\bmechanisms?\b|\bmetabolism\b|\binflammation\b/.test(normalizedQuery)) {
      focusNodeTypes.add('BiologicalProcess');
    }
    if (/\bdrugs?\b|\btherap(?:y|ies)\b/.test(normalizedQuery)) {
      focusNodeTypes.add('Drug');
    }
    if (/\bphenotypes?\b|\bsymptoms?\b/.test(normalizedQuery)) {
      focusNodeTypes.add('Phenotype');
    }

    const hasDiseaseSeed =
      /\bdisease\b|\bdementia\b|\balzheimer(?:'s)?\b|\bparkinson(?:'s)?\b|\bcancer\b/.test(normalizedQuery) ||
      items.some((item) => item.suggestedNodeType === 'Disease');
    const preferredExpansionTypes = new Set<SupportedNodeType>();

    if (hasDiseaseSeed) {
      preferredExpansionTypes.add('Disease');
    }
    focusNodeTypes.forEach((type) => preferredExpansionTypes.add(type));
    if (hasDiseaseSeed && !preferredExpansionTypes.has('Gene')) {
      preferredExpansionTypes.add('Gene');
    }
    if (hasDiseaseSeed && !preferredExpansionTypes.has('Pathway')) {
      preferredExpansionTypes.add('Pathway');
    }
    if (hasDiseaseSeed && !preferredExpansionTypes.has('BiologicalProcess')) {
      preferredExpansionTypes.add('BiologicalProcess');
    }

    const primaryGoal = hasDiseaseSeed
      ? 'Disease Exploration'
      : focusNodeTypes.has('Drug')
        ? 'Drug Discovery'
        : focusNodeTypes.has('Pathway')
          ? 'Pathway Exploration'
          : focusNodeTypes.has('Gene')
            ? 'Gene Exploration'
            : 'General Exploration';

    return {
      primaryGoal,
      focusNodeTypes: [...focusNodeTypes],
      preferredExpansionTypes: [...preferredExpansionTypes],
    };
  }

  private mergeBiomedicalAnswerItems(existing: BiomedicalAnswerItem[], additional: BiomedicalAnswerItem[]) {
    const merged = new Map<string, BiomedicalAnswerItem>();

    for (const item of [...existing, ...additional]) {
      const normalizedName = this.cleanEntityName(item.name);
      if (normalizedName.length < 2) {
        continue;
      }

      const key = `${normalizedName.toLowerCase()}:${item.nodeType}`;
      if (!merged.has(key)) {
        merged.set(key, {
          name: normalizedName,
          nodeType: item.nodeType,
        });
      }
    }

    return [...merged.values()];
  }

  private normalizeBiomedicalAnswer(answer: BiomedicalAnswer | undefined) {
    if (!answer) {
      return undefined;
    }
    const parsed = BiomedicalAnswerSchema.safeParse(answer);
    if (!parsed.success) {
      return undefined;
    }
    return parsed.data;
  }

  private toExtractedItems(answer: BiomedicalAnswer) {
    const items: ExtractedItem[] = [];
    for (const entity of answer.entities) {
      items.push(this.createExtractedItem(entity, 'entity', answer.answer, items.length));
    }
    for (const concept of answer.concepts) {
      items.push(this.createExtractedItem(concept, 'concept', answer.answer, items.length));
    }
    return this.mergeExtractedItems(items);
  }

  private extractExplicitGeneEntities(answerText: string): BiomedicalAnswerItem[] {
    const genes = this.collectExplicitGeneSymbols(answerText);
    return genes.map((name) => ({
      name,
      nodeType: 'Gene' as const,
    }));
  }

  private extractExplicitGeneItems(answerText: string, startIndex: number): ExtractedItem[] {
    return this.collectExplicitGeneSymbols(answerText).map((gene, offset) => ({
      id: `explicit-gene-${startIndex + offset}`,
      name: gene,
      originalName: gene,
      canonicalName: gene,
      suggestedNodeType: 'Gene' as const,
      confidence: 0.96,
      kind: 'entity' as const,
      mentionCount: this.countItemMentions(answerText, gene, gene),
    }));
  }

  private createExtractedItem(
    item: BiomedicalAnswerItem,
    kind: ExtractedItemKind,
    answerText: string,
    index: number,
  ): ExtractedItem {
    const originalName = this.cleanEntityName(item.name);
    const canonicalName = this.canonicalizeEntityName(originalName, item.nodeType as SupportedNodeType);
    return {
      id: `llm-item-${index}`,
      name: canonicalName,
      originalName,
      canonicalName,
      suggestedNodeType: item.nodeType as SupportedNodeType,
      confidence: kind === 'entity' ? 0.9 : 0.82,
      kind,
      mentionCount: this.countItemMentions(answerText, originalName, canonicalName),
    };
  }

  private classifyStage(candidate: OptimusResolutionCandidate): NonNullable<ResolvedEntity['resolutionStage']> {
    if (
      candidate.matchedOn.some((match) =>
        ['displayName:exact', 'symbol:exact', 'id:exact', 'name:exact'].includes(match),
      )
    ) {
      return 'exact';
    }

    if (candidate.matchedOn.includes('alias:exact')) {
      return 'alias';
    }

    if (
      candidate.matchedOn.some((match) =>
        ['sourceName:exact', 'alias:contains', 'displayName:contains'].includes(match),
      )
    ) {
      return 'synonym';
    }

    if (candidate.matchedOn.includes('identifier:exact')) {
      return 'identifier';
    }

    return 'semantic';
  }

  private toCandidateStage(
    resolutionStage: NonNullable<ResolvedEntity['resolutionStage']>,
    typeMatchesExpected: boolean,
    fuzzyScore: number,
  ): CandidateStage {
    if (resolutionStage === 'semantic' && fuzzyScore >= 0.8) {
      return typeMatchesExpected ? 'fuzzy-typed' : 'fuzzy-any';
    }
    if (resolutionStage === 'semantic') {
      return 'semantic';
    }
    if (resolutionStage === 'identifier') {
      return typeMatchesExpected ? 'identifier-typed' : 'identifier-any';
    }
    if (resolutionStage === 'synonym') {
      return typeMatchesExpected ? 'synonym-typed' : 'synonym-any';
    }
    if (resolutionStage === 'alias') {
      return typeMatchesExpected ? 'alias-typed' : 'alias-any';
    }

    return typeMatchesExpected ? 'exact-typed' : 'exact-any';
  }

  private stageFromCandidateStage(candidateStage: CandidateStage): NonNullable<ResolvedEntity['resolutionStage']> {
    if (candidateStage.startsWith('exact')) return 'exact';
    if (candidateStage.startsWith('alias')) return 'alias';
    if (candidateStage.startsWith('synonym')) return 'synonym';
    if (candidateStage.startsWith('identifier')) return 'identifier';
    return 'semantic';
  }

  private candidatePriority(candidate: PreparedCandidate) {
    switch (candidate.candidateStage) {
      case 'exact-typed':
        return 900;
      case 'alias-typed':
        return 800;
      case 'synonym-typed':
        return 700;
      case 'identifier-typed':
        return 650;
      case 'exact-any':
        return 550;
      case 'alias-any':
        return 450;
      case 'synonym-any':
        return 350;
      case 'identifier-any':
        return 300;
      case 'fuzzy-typed':
        return 240;
      case 'fuzzy-any':
        return 210;
      default:
        return 200;
    }
  }

  private scoreCandidateConfidence(candidate: OptimusResolutionCandidate, candidateStage: CandidateStage) {
    const baseByStage: Record<CandidateStage, number> = {
      'exact-typed': 0.98,
      'alias-typed': 0.92,
      'synonym-typed': 0.84,
      'identifier-typed': 0.8,
      'exact-any': 0.78,
      'alias-any': 0.72,
      'synonym-any': 0.66,
      'identifier-any': 0.62,
      semantic: 0.58,
      'fuzzy-typed': 0.6,
      'fuzzy-any': 0.56,
    };
    const base = baseByStage[candidateStage];

    return this.clampConfidence(base + Math.min(0.06, candidate.score / 600));
  }

  private minimumAcceptanceConfidence(item: ExtractedItem) {
    if (item.kind === 'concept') {
      return item.confidence >= 0.75 ? 0.58 : 0.55;
    }

    return item.confidence >= 0.8 ? 0.62 : 0.58;
  }

  private async enrichCandidateDegrees(candidates: PreparedCandidate[]) {
    const enriched = await Promise.all(
      candidates.map(async (candidate) => {
        try {
          const details = await this.optimusKgService.nodeDetails(candidate.id);
          return {
            ...candidate,
            degree: details.degree,
          };
        } catch {
          return candidate;
        }
      }),
    );

    return enriched.sort(
      (a, b) =>
        this.candidatePriority(b) - this.candidatePriority(a) ||
        b.degree - a.degree ||
        b.score - a.score ||
        a.displayName.localeCompare(b.displayName),
    );
  }

  private scoreSeed(item: ExtractedItem, candidate: PreparedCandidate, intent: ExploreIntent) {
    const mentionFrequency = Math.min(18, item.mentionCount * 6);
    const biomedicalImportance = this.biomedicalImportanceScore(candidate.typeName);
    const connectivity = Math.min(18, Math.round(Math.log10(candidate.degree + 1) * 12));
    const intentRelevance =
      intent.focusNodeTypes.includes(candidate.typeName as SupportedNodeType)
        ? 18
        : intent.preferredExpansionTypes.includes(candidate.typeName as SupportedNodeType)
          ? 10
          : item.suggestedNodeType === candidate.typeName
            ? 6
            : 2;
    const matchConfidence = Math.round(candidate.confidence * 30);
    return mentionFrequency + biomedicalImportance + connectivity + intentRelevance + matchConfidence;
  }

  private biomedicalImportanceScore(typeName: string) {
    switch (typeName) {
      case 'Gene':
        return 16;
      case 'Disease':
        return 15;
      case 'Drug':
        return 14;
      case 'Pathway':
        return 13;
      case 'BiologicalProcess':
        return 12;
      case 'Exposure':
        return 11;
      default:
        return 8;
    }
  }

  private computeFuzzyScore(candidate: OptimusResolutionCandidate, queryName: string) {
    const target = this.normalizeForFuzzy(queryName);
    const aliases = candidate.aliases.map((alias) => this.normalizeForFuzzy(alias));
    const sourceNames = candidate.sourceNames.map((name) => this.normalizeForFuzzy(name));
    const terms = [
      this.normalizeForFuzzy(candidate.displayName),
      ...aliases,
      ...sourceNames,
    ].filter((value) => value.length > 0);
    if (terms.length === 0) {
      return 0;
    }
    const exactLike = terms.some((value) => value === target);
    if (exactLike && candidate.matchedOn.includes('fulltext')) {
      return 0.82;
    }
    return Math.max(
      ...terms.map((value) =>
        target.includes(value) || value.includes(target)
          ? Math.min(value.length, target.length) / Math.max(value.length, target.length)
          : 0,
      ),
    );
  }

  private canonicalizeEntityName(value: string, nodeType: SupportedNodeType) {
    const cleaned = this.cleanEntityName(value);
    const lowered = cleaned.toLowerCase();
    const diseaseCanonicalMap: Record<string, string> = {
      "alzheimer's disease": 'Alzheimer disease',
      'alzheimer disease': 'Alzheimer disease',
      pd: 'Parkinson disease',
      "parkinson's disease": 'Parkinson disease',
      'parkinson disease': 'Parkinson disease',
      copd: 'Chronic obstructive pulmonary disease',
      t2d: 'Type 2 diabetes mellitus',
      'type 2 diabetes': 'Type 2 diabetes mellitus',
    };
    const geneCanonicalMap: Record<string, string> = {
      her2: 'ERBB2',
      'α-synuclein': 'SNCA',
      'alpha-synuclein': 'SNCA',
      'apoe ε4': 'APOE',
      'apoe e4': 'APOE',
    };
    if (nodeType === 'Disease' && diseaseCanonicalMap[lowered]) {
      return diseaseCanonicalMap[lowered];
    }
    if (nodeType === 'Gene' && geneCanonicalMap[lowered]) {
      return geneCanonicalMap[lowered];
    }
    if (nodeType === 'Gene') {
      const strippedAllele = this.stripAlleleSuffix(cleaned);
      if (/^[A-Za-z0-9-]{2,16}$/.test(strippedAllele)) {
        return strippedAllele.toUpperCase();
      }
    }
    return this.toTitleCase(cleaned);
  }

  private collectExplicitGeneSymbols(answerText: string) {
    const symbols = new Set<string>();
    const matches =
      answerText.match(/\b[A-Z0-9]{2,10}(?:-[A-Z0-9]{1,10})?(?:\s*\/\s*[A-Z0-9]{2,10}(?:-[A-Z0-9]{1,10})?)*\b/g) ?? [];

    for (const match of matches) {
      for (const rawSymbol of match.split('/')) {
        const symbol = rawSymbol.trim().replace(/[.,;:()]+$/g, '');
        if (!this.isLikelyGeneSymbol(symbol)) {
          continue;
        }
        symbols.add(symbol);
      }
    }

    return [...symbols];
  }

  private isLikelyGeneSymbol(value: string) {
    if (!/^[A-Z0-9]{2,10}(?:-[A-Z0-9]{1,10})?$/.test(value)) {
      return false;
    }

    if (EXPLICIT_GENE_STOPWORDS.has(value)) {
      return false;
    }

    return /[A-Z]/.test(value) && /\d/.test(value) ? true : value.length >= 4;
  }

  private countItemMentions(answerText: string, originalName: string, canonicalName: string) {
    const haystack = ` ${answerText.toLowerCase()} `;
    const candidates = Array.from(
      new Set([
        originalName.toLowerCase(),
        canonicalName.toLowerCase(),
        this.stripAlleleSuffix(originalName).toLowerCase(),
        this.stripAlleleSuffix(canonicalName).toLowerCase(),
      ].filter((value) => value.length > 1)),
    );
    const count = candidates.reduce((maxCount, candidate) => {
      const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = haystack.match(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'gi'));
      return Math.max(maxCount, matches?.length ?? 0);
    }, 0);
    return Math.max(1, count);
  }

  private expandAmyloidVariants(value: string) {
    if (!/\bamyloid beta\b/i.test(value)) {
      return value;
    }

    return value
      .replace(/\bamyloid beta\b/gi, 'amyloid-beta')
      .replace(/\bamyloid-beta\b/gi, 'amyloid β')
      .replace(/\bamyloid β\b/gi, 'beta amyloid');
  }

  private expandGreekVariants(value: string) {
    return value
      .replace(/\balpha\b/gi, 'α')
      .replace(/\bbeta\b/gi, 'β')
      .replace(/\bgamma\b/gi, 'γ')
      .replace(/\bdelta\b/gi, 'δ')
      .replace(/\bepsilon\b/gi, 'ε');
  }

  private stripAlleleSuffix(value: string) {
    return value.replace(/\s+(?:ε|e)[2-9]\b/gi, '').replace(/\s+[A-Z0-9]+\*?[0-9]+\b/gi, '').trim();
  }

  private normalizeForFuzzy(value: string) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  private cleanEntityName(value: string) {
    return value
      .trim()
      .replace(/^[`"'([{<\s]+|[`"',.;:)\]}>]+$/g, '')
      .replace(/\s+/g, ' ');
  }

  private clampConfidence(value: number) {
    return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  }

  private uniqueNodeTypes(values: SupportedNodeType[]) {
    return Array.from(new Set(values.filter((value) => SUPPORTED_NODE_TYPES.includes(value))));
  }

  private toTitleCase(value: string) {
    return value.replace(/\w\S*/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
  }

  private mergeUnique(primary: string[], secondary: string[]) {
    return Array.from(new Set([...primary, ...secondary].filter((value) => value.trim().length > 0)));
  }

  private cacheKey(preparationId: string) {
    return `graph-agent:explore-preparation:${preparationId}`;
  }

  private normalizeStoredPreparation(stored: StoredPreparation): StoredPreparation {
    const primarySeeds = stored.primarySeeds ?? stored.acceptedSeeds.filter((seed) => seed.kind === 'primary');
    const relatedCandidates =
      stored.relatedCandidates ?? stored.acceptedSeeds.filter((seed) => seed.kind === 'related');
    const existingTelemetry = (stored as { telemetry?: GraphBuildTelemetry }).telemetry;
    const cachedBiomedicalAnswer =
      existingTelemetry && 'biomedicalAnswer' in existingTelemetry
        ? existingTelemetry.biomedicalAnswer
        : undefined;
    const cachedExtractionValidation =
      existingTelemetry && 'extractionValidation' in existingTelemetry
        ? existingTelemetry.extractionValidation
        : undefined;
    const telemetry =
      existingTelemetry ??
      this.buildTelemetry(
        cachedBiomedicalAnswer ?? {
          answer: stored.answer,
          entities: [],
          concepts: [],
          intent: stored.intent,
        },
        stored.extractedItems,
        stored.intent,
        stored.candidateGroups ?? [],
        primarySeeds,
        relatedCandidates,
        stored.rejectedItems ?? [],
        cachedExtractionValidation ?? {
          entityCount: stored.extractedItems.filter((item) => item.kind === 'entity').length,
          conceptCount: stored.extractedItems.filter((item) => item.kind === 'concept').length,
          extractionPassed: stored.extractedItems.length > 0,
          answerLength: stored.answer.length,
          usedRecovery: false,
          failureReasons: stored.extractedItems.length > 0 ? [] : ['Legacy preparation lacked extracted biomedical entities.'],
        },
      );

    return {
      ...stored,
      primarySeeds,
      relatedCandidates,
      acceptedSeeds: stored.acceptedSeeds ?? [...primarySeeds, ...relatedCandidates],
      telemetry: {
        ...telemetry,
        primarySeeds: telemetry.primarySeeds ?? primarySeeds,
        relatedCandidates: telemetry.relatedCandidates ?? relatedCandidates,
        resolvedSeeds: telemetry.resolvedSeeds ?? primarySeeds,
        selectedSeeds: telemetry.selectedSeeds ?? [...primarySeeds, ...relatedCandidates],
        candidateMatches: telemetry.candidateMatches ?? stored.candidateGroups ?? [],
        graphValidation: telemetry.graphValidation ?? telemetry.graphValidationResult,
      },
    };
  }

  private async loadPreparation(preparationId: string) {
    const raw = await this.redisService.redisClient.get(this.cacheKey(preparationId));
    if (!raw) {
      return null;
    }

    return JSON.parse(raw) as StoredPreparation;
  }
}
