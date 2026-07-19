import { Injectable, Logger } from '@nestjs/common';
import { appendFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { FinishReason, UIMessage } from 'ai';
import { ModelProviderService } from '@/llm/model-provider.service';

@Injectable()
export class TestPipelineLoggerService {
  private readonly logger = new Logger(TestPipelineLoggerService.name);
  private readonly enabled = /^(1|true|yes|on)$/i.test(process.env.TEST_PIPELINE_ENABLED ?? '');
  private readonly logFilePath = join(this.resolveBackendRoot(), 'test', 'graph-agent-session-log.jsonl');

  constructor(private readonly modelProviderService: ModelProviderService) {}

  async logGraphAgentChat(params: {
    source: string;
    sessionId: string;
    userId?: string;
    query: string;
    requestedModel?: string;
    responseMarkdown: string;
    finishReason?: FinishReason;
    isAborted: boolean;
    messageCount: number;
    selectedNodeCount: number;
    selectedEdgeCount: number;
  }) {
    if (!this.enabled) {
      return;
    }

    const answerModel = this.resolveModelSafely(params.requestedModel, 'high');
    const record = {
      timestamp: new Date().toISOString(),
      source: params.source,
      sessionId: params.sessionId,
      userId: params.userId ?? null,
      query: params.query,
      responseMarkdown: params.responseMarkdown,
      finishReason: params.finishReason ?? 'unknown',
      isAborted: params.isAborted,
      models: {
        requested: params.requestedModel ?? null,
        lowReasoning: this.resolveModelSafely(params.requestedModel, 'low'),
        highReasoning: answerModel,
        answer: answerModel,
      },
      requestContext: {
        messageCount: params.messageCount,
        selectedNodeCount: params.selectedNodeCount,
        selectedEdgeCount: params.selectedEdgeCount,
      },
    };

    try {
      await mkdir(dirname(this.logFilePath), { recursive: true });
      await appendFile(this.logFilePath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to write test pipeline log: ${message}`);
    }
  }

  extractResponseMarkdown(message: Pick<UIMessage, 'parts'> | undefined) {
    return (
      message?.parts
        .filter((part): part is Extract<(typeof message.parts)[number], { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('')
        .trim() ?? ''
    );
  }

  private resolveModelSafely(model: string | undefined, reasoningLevel: 'low' | 'high') {
    try {
      return this.modelProviderService.resolveModel(model, reasoningLevel);
    } catch {
      return model ?? null;
    }
  }

  private resolveBackendRoot() {
    const cwd = process.cwd();
    return basename(cwd).toLowerCase() === 'backend' ? cwd : join(cwd, 'backend');
  }
}
