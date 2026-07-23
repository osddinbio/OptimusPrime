import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export type PerfStatus = 'success' | 'error';

export interface RequestStartParams {
  route: string;
  method: string;
  sessionId?: string;
  userId?: string;
  query?: string;
  model?: string;
  selectedNodeCount?: number;
  selectedEdgeCount?: number;
}

export interface RequestEndParams {
  status?: PerfStatus;
  model?: string;
  retryCount?: number;
}

export interface LlmCallParams {
  provider?: string | null;
  model?: string | null;
  purpose: string;
  reasoningLevel?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  toolCalls?: number | null;
  finishReason?: string | null;
  durationMs: number;
  status: PerfStatus;
  error?: string;
}

export interface ToolCallParams {
  tool: string;
  durationMs: number;
  success: boolean;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface Neo4jQueryParams {
  queryName: string;
  durationMs: number;
  rowsReturned?: number | null;
  success: boolean;
  error?: string;
  cypher?: string;
}

export interface ExternalCallParams {
  service: string;
  durationMs: number;
  success?: boolean;
  error?: string;
}

export interface ErrorParams {
  phase?: string;
  message: string;
  stack?: string;
  durationBeforeFailureMs?: number;
}

export interface AgentStepParams {
  sessionId?: string;
  query?: string;
  stage: string;
  title: string;
  status: string;
  summary?: string;
  /** Whatever the step received to work with (resolved entities, plan batch, graph context, etc). */
  input?: unknown;
  /** Whatever the step produced (evidence counts, validation result, generated plan, etc). */
  output?: unknown;
}

const DEBUG_CYPHER = /^(1|true|yes|on)$/i.test(process.env.PERF_LOG_DEBUG_CYPHER ?? '');

const PHASE_SUMMARY_FIELD_MAP: Record<string, string> = {
  PlanningAgent: 'planningMs',
  GraphContextAgent: 'graphContextMs',
  EntityResolutionAgent: 'entityResolutionMs',
  RetrievalPlanningAgent: 'retrievalPlanningMs',
  CypherAgent: 'cypherMs',
  EvidenceAgent: 'evidenceMs',
  ReasoningAgent: 'reasoningMs',
  KGChatAgent: 'reasoningMs',
  KGFastAgent: 'reasoningMs',
  AnswerAgent: 'answerFormattingMs',
  ExploreAnswerAgent: 'answerFormattingMs',
};

interface RequestAggregate {
  requestId: string;
  route: string;
  method: string;
  sessionId?: string;
  userId?: string;
  model?: string;
  startedAt: number;
  status: PerfStatus;
  phaseDurationsMs: Record<string, number>;
  phaseStarts: Map<string, number>;
  llmCalls: number;
  llmMs: number;
  toolCalls: number;
  toolExecutionMs: number;
  neo4jCalls: number;
  neo4jMs: number;
  externalApiMs: number;
  retryCount: number;
}

@Injectable()
export class PerformanceLoggerService implements OnModuleDestroy {
  private readonly logger = new Logger(PerformanceLoggerService.name);
  private readonly requests = new Map<string, RequestAggregate>();
  private readonly logFilePath = join(this.resolveBackendRoot(), 'test', 'performance-log.ndjson');
  private writeQueue: Promise<void> = Promise.resolve();
  private directoryReady = false;

  requestStart(params: RequestStartParams): string {
    const requestId = randomUUID();
    const aggregate: RequestAggregate = {
      requestId,
      route: params.route,
      method: params.method,
      sessionId: params.sessionId,
      userId: params.userId,
      model: params.model,
      startedAt: Date.now(),
      status: 'success',
      phaseDurationsMs: {},
      phaseStarts: new Map(),
      llmCalls: 0,
      llmMs: 0,
      toolCalls: 0,
      toolExecutionMs: 0,
      neo4jCalls: 0,
      neo4jMs: 0,
      externalApiMs: 0,
      retryCount: 0,
    };
    this.requests.set(requestId, aggregate);

    this.enqueueWrite({
      type: 'request_start',
      requestId,
      sessionId: params.sessionId ?? null,
      route: params.route,
      method: params.method,
      userId: params.userId ?? null,
      query: params.query ?? null,
      timestamp: new Date().toISOString(),
      selectedNodeCount: params.selectedNodeCount ?? 0,
      selectedEdgeCount: params.selectedEdgeCount ?? 0,
    });

    return requestId;
  }

  requestEnd(requestId: string | undefined, params: RequestEndParams = {}) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (!aggregate || !requestId) {
      return;
    }

    const status = params.status ?? aggregate.status;
    const model = params.model ?? aggregate.model;
    const retryCount = params.retryCount ?? aggregate.retryCount;
    const totalDurationMs = Date.now() - aggregate.startedAt;

    const namedPhaseFields: Record<string, number> = {};
    for (const [phase, ms] of Object.entries(aggregate.phaseDurationsMs)) {
      const field = PHASE_SUMMARY_FIELD_MAP[phase];
      if (field) {
        namedPhaseFields[field] = (namedPhaseFields[field] ?? 0) + ms;
      }
    }

    this.enqueueWrite({
      type: 'request_summary',
      requestId,
      route: aggregate.route,
      status,
      totalDurationMs,
      ...namedPhaseFields,
      neo4jMs: aggregate.neo4jMs,
      toolExecutionMs: aggregate.toolExecutionMs,
      llmMs: aggregate.llmMs,
      externalApiMs: aggregate.externalApiMs,
      retryCount,
      toolCalls: aggregate.toolCalls,
      llmCalls: aggregate.llmCalls,
      neo4jCalls: aggregate.neo4jCalls,
      model: model ?? null,
      phases: aggregate.phaseDurationsMs,
      timestamp: new Date().toISOString(),
    });

    this.requests.delete(requestId);
  }

  phaseStart(requestId: string | undefined, phase: string) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    aggregate?.phaseStarts.set(phase, Date.now());

    this.enqueueWrite({
      type: 'phase_start',
      phase,
      requestId: requestId ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  phaseEnd(requestId: string | undefined, phase: string) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    let durationMs: number | null = null;

    if (aggregate) {
      const startedAt = aggregate.phaseStarts.get(phase);
      if (startedAt !== undefined) {
        durationMs = Date.now() - startedAt;
        aggregate.phaseDurationsMs[phase] = (aggregate.phaseDurationsMs[phase] ?? 0) + durationMs;
        aggregate.phaseStarts.delete(phase);
      }
    }

    this.enqueueWrite({
      type: 'phase_end',
      phase,
      requestId: requestId ?? null,
      durationMs,
      timestamp: new Date().toISOString(),
    });
  }

  async trackPhase<T>(requestId: string | undefined, phase: string, fn: () => Promise<T> | T): Promise<T> {
    this.phaseStart(requestId, phase);
    try {
      return await fn();
    } finally {
      this.phaseEnd(requestId, phase);
    }
  }

  llmCall(requestId: string | undefined, params: LlmCallParams) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.llmCalls += 1;
      aggregate.llmMs += params.durationMs;
      if (params.model) {
        aggregate.model = params.model;
      }
      if (params.status === 'error') {
        aggregate.status = 'error';
      }
    }

    this.enqueueWrite({
      type: 'llm',
      requestId: requestId ?? null,
      provider: params.provider ?? null,
      model: params.model ?? null,
      purpose: params.purpose,
      reasoningLevel: params.reasoningLevel ?? null,
      inputTokens: params.inputTokens ?? null,
      outputTokens: params.outputTokens ?? null,
      toolCalls: params.toolCalls ?? null,
      finishReason: params.finishReason ?? null,
      durationMs: params.durationMs,
      status: params.status,
      error: params.error ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  toolCall(requestId: string | undefined, params: ToolCallParams) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.toolCalls += 1;
      aggregate.toolExecutionMs += params.durationMs;
    }

    this.enqueueWrite({
      type: 'tool',
      requestId: requestId ?? null,
      tool: params.tool,
      durationMs: params.durationMs,
      success: params.success,
      error: params.error ?? null,
      metadata: params.metadata ?? undefined,
      timestamp: new Date().toISOString(),
    });
  }

  neo4jQuery(requestId: string | undefined, params: Neo4jQueryParams) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.neo4jCalls += 1;
      aggregate.neo4jMs += params.durationMs;
    }

    this.enqueueWrite({
      type: 'neo4j',
      requestId: requestId ?? null,
      queryName: params.queryName,
      durationMs: params.durationMs,
      rowsReturned: params.rowsReturned ?? null,
      success: params.success,
      error: params.error ?? null,
      cypher: DEBUG_CYPHER ? (params.cypher ?? null) : undefined,
      timestamp: new Date().toISOString(),
    });
  }

  externalCall(requestId: string | undefined, params: ExternalCallParams) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.externalApiMs += params.durationMs;
    }

    this.enqueueWrite({
      type: 'external',
      requestId: requestId ?? null,
      service: params.service,
      durationMs: params.durationMs,
      success: params.success ?? true,
      error: params.error ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Per-step trace for agent pipelines (e.g. OptimusKG's graph-agent): what the step
   * was given and what it produced, so a request can be replayed from the log alone.
   */
  agentStep(requestId: string | undefined, params: AgentStepParams) {
    this.enqueueWrite({
      type: 'agent_step',
      requestId: requestId ?? null,
      sessionId: params.sessionId ?? null,
      query: params.query ?? null,
      stage: params.stage,
      title: params.title,
      status: params.status,
      summary: params.summary ?? null,
      input: params.input ?? null,
      output: params.output ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  recordRetry(requestId: string | undefined) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.retryCount += 1;
    }
  }

  error(requestId: string | undefined, params: ErrorParams) {
    const aggregate = requestId ? this.requests.get(requestId) : undefined;
    if (aggregate) {
      aggregate.status = 'error';
    }

    this.enqueueWrite({
      type: 'error',
      requestId: requestId ?? null,
      phase: params.phase ?? null,
      message: params.message,
      stack: params.stack ?? null,
      durationBeforeFailureMs: params.durationBeforeFailureMs ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  private enqueueWrite(record: Record<string, unknown>) {
    const line = `${JSON.stringify(record)}\n`;
    this.writeQueue = this.writeQueue
      .then(() => this.ensureDirectory())
      .then(() => appendFile(this.logFilePath, line, 'utf8'))
      .catch((error) => {
        this.logger.warn(`Failed to write performance log: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  private async ensureDirectory() {
    if (this.directoryReady) {
      return;
    }
    await mkdir(dirname(this.logFilePath), { recursive: true });
    this.directoryReady = true;
  }

  private resolveBackendRoot() {
    const cwd = process.cwd();
    return basename(cwd).toLowerCase() === 'backend' ? cwd : join(cwd, 'backend');
  }

  async onModuleDestroy() {
    await this.writeQueue;
  }
}
