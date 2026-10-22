import neo4j from 'neo4j-driver';
import { ModelMessage, UIMessage } from 'ai';
import { PromptDto } from './model.constants';

export function formatNeo4jData(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (neo4j.isInt(obj)) return obj.toNumber();
  if (Array.isArray(obj)) return obj.map((item) => formatNeo4jData(item));
  if (typeof obj === 'object') {
    const formatted: Record<string, any> = {};
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        formatted[key] = formatNeo4jData(obj[key]);
      }
    }
    return formatted;
  }
  return obj;
}

export function toProviderModelName(modelId: string, defaultModel: string): string {
  const [, model] = modelId.split(':');
  return model || defaultModel.split(':')[1];
}

export function normalizeMessageContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') return JSON.stringify(content);
  return String(content ?? '');
}

export function toModelMessages(rawMessages: unknown[]): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (const rawMessage of rawMessages) {
    if (!rawMessage || typeof rawMessage !== 'object') continue;

    const message = rawMessage as {
      role?: string;
      content?: unknown;
      text?: unknown;
      parts?: Array<{ type?: string; text?: string }>;
    };

    const role = message.role;
    if (role !== 'system' && role !== 'assistant' && role !== 'user') continue;

    const partText = message.parts
      ?.map((part) => part.text)
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join('');

    const content = normalizeMessageContent(
      message.content ?? message.text ?? partText ?? '',
    );

    messages.push({ role, content });
  }
  return messages;
}

export function formatSelectedNodeContext(promptDto: PromptDto): string {
  const request = promptDto as PromptDto & {
    selectedNodeContext?: Array<{ id: string; label: string }>;
  };

  if (!request.selectedNodeContext?.length) return '';

  const nodes = request.selectedNodeContext
    .map((n) => `- ${n.label} (ID: ${n.id})`)
    .join('\n');

  return `\nCURRENT CONTEXT - SELECTED NODES:\n\n${nodes}\n`;
}

export function formatNetworkContext(promptDto: PromptDto): string {
  const request = promptDto as PromptDto & {
    diseaseName?: string;
    networkStatistics?: {
      totalNodes?: number;
      totalEdges?: number;
      avgDegree?: number;
      density?: number;
    };
  };

  const contextLines: string[] = [];
  if (request.diseaseName) {
    contextLines.push(`Current disease context: ${request.diseaseName}`);
  }
  if (request.networkStatistics) {
    const stats = request.networkStatistics;
    contextLines.push('Network statistics:');
    if (stats.totalNodes) contextLines.push(`  - Total nodes: ${stats.totalNodes}`);
    if (stats.totalEdges) contextLines.push(`  - Total edges: ${stats.totalEdges}`);
    if (stats.avgDegree) contextLines.push(`  - Average degree: ${stats.avgDegree.toFixed(2)}`);
    if (stats.density) contextLines.push(`  - Network density: ${stats.density.toFixed(4)}`);
  }

  return contextLines.length > 0 ? `\n\nNetwork Context:\n${contextLines.join('\n')}` : '';
}

export function normalizeResponse(response: unknown): string {
  if (typeof response === 'string') return response;
  if (response && typeof response === 'object') {
    const r = response as { content?: unknown };
    if (typeof r.content === 'string') return r.content;
  }
  return 'Plan unavailable.';
}