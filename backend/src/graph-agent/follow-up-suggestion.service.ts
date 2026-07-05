import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { ModelId } from '@/llm/model.constants';
import { GRAPH_AGENT_FOLLOW_UP_SUGGESTIONS_SYSTEM_PROMPT } from '@/llm/system-prompts';
import { GraphAgentLlmService } from './graph-agent-llm.service';
import type { ConversationGraphState, GraphContextResult, GraphEvidenceBundle } from './graph-agent.types';

const FOLLOW_UP_SUGGESTION_SCHEMA = z.object({
  suggestions: z.array(z.string().trim().min(1).max(160)).max(3),
});

@Injectable()
export class FollowUpSuggestionService {
  constructor(private readonly graphAgentLlmService: GraphAgentLlmService) {}

  async generate(params: {
    query: string;
    evidence: GraphEvidenceBundle;
    graphContext: GraphContextResult;
    state: ConversationGraphState;
    model?: ModelId;
  }) {
    if (!this.graphAgentLlmService.isAvailable()) {
      return this.buildFallbackSuggestions(params);
    }

    const result = await this.graphAgentLlmService.generateStructuredObject({
      schema: FOLLOW_UP_SUGGESTION_SCHEMA,
      model: params.model,
      reasoningLevel: 'low',
      functionId: 'graph-agent-follow-up-suggestions',
      temperature: 0.1,
      maxOutputTokens: 220,
      system: GRAPH_AGENT_FOLLOW_UP_SUGGESTIONS_SYSTEM_PROMPT,
      prompt: [
        `Current question: ${params.query}`,
        `Planner operations: ${params.evidence.plan.map((step) => step.operation).join(', ') || 'none'}`,
        `Resolved entities: ${params.evidence.resolvedEntities.map((entity) => `${entity.displayName} [${entity.typeName}]`).join(' | ') || 'none'}`,
        `Evidence items: ${params.evidence.items.slice(0, 6).map((item) => `${item.title}: ${item.summary}`).join(' | ') || 'none'}`,
        `Graph scope: ${params.graphContext.graphScope.mode}`,
        `Conversation topic: ${params.state.memory?.currentInvestigation ?? 'none'}`,
        `Topical concepts: ${params.state.memory?.topicalConcepts.join(', ') || 'none'}`,
        `Previous queries: ${params.state.priorQueries.slice(0, 6).join(' | ') || 'none'}`,
      ].join('\n'),
    });

    if (!result) {
      return this.buildFallbackSuggestions(params);
    }

    return this.normalizeSuggestions(result.suggestions, params.state.priorQueries);
  }

  private buildFallbackSuggestions(params: {
    query: string;
    evidence: GraphEvidenceBundle;
    graphContext: GraphContextResult;
    state: ConversationGraphState;
  }) {
    const suggestions: string[] = [];
    const labels = [
      ...params.evidence.resolvedEntities.map((entity) => entity.displayName),
      ...params.graphContext.activeAnchors.map((node) => node.label),
    ].filter((value, index, all) => value.trim().length > 0 && all.indexOf(value) === index);
    const joined = labels.slice(0, 3).join(', ');
    const operations = new Set(params.evidence.plan.map((step) => step.operation));

    if (labels.length > 0) {
      suggestions.push(`What pathways best explain ${joined}?`);
      suggestions.push(`Which genes or proteins are most central around ${joined}?`);
    }
    if (operations.has('dwpc-analysis')) {
      suggestions.push(`Which drug or target candidates rank just below the top results for ${joined || 'this graph'}?`);
    }
    if (operations.has('community-analysis')) {
      suggestions.push('Which community appears most relevant to the current disease mechanism?');
    }
    if (operations.has('path-analysis')) {
      suggestions.push(`Which alternative mechanistic routes connect ${joined || 'these entities'}?`);
    }
    if (suggestions.length === 0) {
      suggestions.push(`Which nearby pathways, drugs, or diseases should I inspect next for "${params.query}"?`);
    }

    return this.normalizeSuggestions(suggestions, params.state.priorQueries);
  }

  private normalizeSuggestions(suggestions: string[], previousQueries: string[]) {
    const seen = new Set(previousQueries.map((query) => query.trim().toLowerCase()));

    return suggestions.filter((suggestion) => {
      const normalized = suggestion.trim().toLowerCase();
      if (normalized.length === 0 || seen.has(normalized)) {
        return false;
      }
      if (seen.has(normalized)) {
        return false;
      }
      seen.add(normalized);
      return true;
    }).slice(0, 3);
  }
}
