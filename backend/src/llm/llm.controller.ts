import {
  Body,
  Controller,
  Get,
  Post,
  HttpException,
  HttpStatus,
  Res,
  UseGuards,
} from '@nestjs/common';
import { pipeUIMessageStreamToResponse, type UIMessage } from 'ai';

import type { Response } from 'express';

import {
  observe,
  updateActiveTrace,
} from '@langfuse/tracing';

import { LlmService } from './llm.service';

import {
  LangGraphService as LangGraphLlmService,
} from './LLM';

import {
  PromptDto,
  AVAILABLE_MODELS,
  DEFAULT_MODEL,
} from '@/llm/model.constants';

import { ThrottlerBehindProxyGuard } from './llm-throttle.guard';
import { TestPipelineLoggerService } from '@/graph-agent/test-pipeline-logger.service';
import { PerformanceLoggerService } from '@/logging/performance-logger.service';

function formatOpenAIError(error: unknown, defaultMessage: string): string {
  const message = error instanceof Error ? error.message : defaultMessage;
  const lowerMsg = message.toLowerCase();

  if (lowerMsg.includes('api key') || lowerMsg.includes('401') || lowerMsg.includes('unauthorized')) {
    if (lowerMsg.includes('required')) {
      return message;
    }
    if (lowerMsg.includes('expired') || lowerMsg.includes('quota') || lowerMsg.includes('429')) {
      return 'Your OpenAI API key has expired or you have exceeded your quota. Please check your plan and billing details.';
    }
    return 'Invalid OpenAI API key provided. Please verify your API key and try again.';
  }

  if (lowerMsg.includes('429') || lowerMsg.includes('quota')) {
    return 'You have exceeded your current OpenAI API quota or rate limit. Please check your plan and billing details.';
  }

  return message;
}

type TraceRequest = PromptDto & {
  model?: string;
  messages?: Array<unknown>;
  userId?: string;
  sessionId?: string;
};

type KGChatRequest = PromptDto & {
  plan?: string;
};

@Controller('llm')
export class LlmController {
  constructor(
    private readonly llmService: LlmService,
    private readonly kgLlmService: LangGraphLlmService,
    private readonly testPipelineLoggerService: TestPipelineLoggerService,
    private readonly performanceLoggerService: PerformanceLoggerService,
  ) { }

  private toTraceRequest(promptDto: PromptDto) {
    return promptDto as TraceRequest;
  }

  @Get('models')
  getModels() {
    return {
      defaultModel: DEFAULT_MODEL,
      models: AVAILABLE_MODELS,
    };
  }

  // =========================================================
  // NORMAL CHAT
  // =========================================================

  @Post('chat')
  @UseGuards(ThrottlerBehindProxyGuard)
  async streamResponse(
    @Body() promptDto: PromptDto,
    @Res() res: Response,
  ) {
    const request = this.toTraceRequest(promptDto);
    const requestId = this.performanceLoggerService.requestStart({
      route: '/llm/chat',
      method: 'POST',
      sessionId: request.sessionId,
      userId: request.userId,
      query: this.extractLatestUserText(request.messages),
      model: request.model || DEFAULT_MODEL,
    });

    return observe(
      async () => {
        try {
          updateActiveTrace({
            name: 'llm-chat-request',
            userId: request.userId,
            sessionId: request.sessionId,
            metadata: {
              model: request.model || DEFAULT_MODEL,
              messageCount: request.messages?.length || 0,
            },
          });

          const result = this.llmService.generateResponseStream(promptDto, requestId);

          return result.pipeUIMessageStreamToResponse(res);
        } catch (error) {
          const errorMessage = formatOpenAIError(error, 'Failed to generate response stream');
          this.performanceLoggerService.error(requestId, {
            phase: 'chat',
            message: errorMessage,
            stack: error instanceof Error ? error.stack : undefined,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'error' });
          throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
        }
      },
      {
        name: 'handle-llm-chat',
        captureInput: true,
        captureOutput: false,
        endOnExit: false,
      },
    )();
  }

  // =========================================================
  // KG PLANNER
  // =========================================================

  @Post('kg-plan')
  @UseGuards(ThrottlerBehindProxyGuard)
  async generateKGPlan(
    @Body() promptDto: PromptDto,
  ) {
    const request = this.toTraceRequest(promptDto);
    console.log("kg plan request", promptDto);
    const requestId = this.performanceLoggerService.requestStart({
      route: '/llm/kg-plan',
      method: 'POST',
      sessionId: request.sessionId,
      userId: request.userId,
      query: this.extractLatestUserText(request.messages),
      model: request.model || DEFAULT_MODEL,
    });

    return observe(
      async () => {
        try {
          updateActiveTrace({
            name: 'kg-plan-request',
            userId: request.userId,
            sessionId: request.sessionId,
            metadata: {
              model: request.model || DEFAULT_MODEL,
              messageCount: request.messages?.length || 0,
            },
          });

          const plan = await this.kgLlmService.generateKGPlan(promptDto, requestId);
          this.performanceLoggerService.requestEnd(requestId, { status: 'success' });

          return {
            success: true,
            plan,
          };
        } catch (error) {
          const errorMessage = formatOpenAIError(error, 'Failed to generate KG plan');
          this.performanceLoggerService.error(requestId, {
            phase: 'PlanningAgent',
            message: errorMessage,
            stack: error instanceof Error ? error.stack : undefined,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'error' });
          throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
        }
      },
      {
        name: 'handle-kg-plan',
        captureInput: true,
        captureOutput: true,
        endOnExit: true,
      },
    )();
  }

  @Post('explore-chat')
  @UseGuards(ThrottlerBehindProxyGuard)
  async streamExploreResponse(@Body() promptDto: PromptDto, @Res() res: Response) {
    const requestId = this.performanceLoggerService.requestStart({
      route: '/llm/explore-chat',
      method: 'POST',
      sessionId: promptDto.sessionId,
      userId: promptDto.userId,
      query: this.extractLatestUserText(promptDto.messages),
      model: promptDto.model || DEFAULT_MODEL,
    });

    return observe(
      async () => {
        try {
          updateActiveTrace({
            name: 'llm-explore-chat-request',
            userId: promptDto.userId,
            sessionId: promptDto.sessionId,
            metadata: {
              model: promptDto.model || DEFAULT_MODEL,
              messageCount: promptDto.messages?.length || 0,
            },
          });

          const result = this.llmService.generateExploreResponseStream(promptDto, requestId);
          return pipeUIMessageStreamToResponse({
            response: res,
            stream: result,
            status: HttpStatus.OK,
          });
        } catch (error) {
          const errorMessage = formatOpenAIError(error, 'Failed to generate explore response stream');
          this.performanceLoggerService.error(requestId, {
            phase: 'ExploreAnswerAgent',
            message: errorMessage,
            stack: error instanceof Error ? error.stack : undefined,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'error' });
          throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
        }
      },
      {
        name: 'handle-llm-explore-chat',
        captureInput: true,
        captureOutput: false,
        endOnExit: false,
      },
    )();
  }

  // =========================================================
  // KG CHAT STREAM API
  // =========================================================

  @Post('kg-chat')
  @UseGuards(ThrottlerBehindProxyGuard)
  async streamKGChat(
    @Body() promptDto: KGChatRequest,
    @Res() res: Response,
  ) {
    console.log("kg chat request", promptDto);
    const request = this.toTraceRequest(promptDto);
    const requestId = this.performanceLoggerService.requestStart({
      route: '/llm/kg-chat',
      method: 'POST',
      sessionId: request.sessionId,
      userId: request.userId,
      query: this.extractLatestUserText(request.messages),
      model: request.model || DEFAULT_MODEL,
      selectedNodeCount: request.selectedNodeContext?.length ?? 0,
    });

    return observe(
      async () => {
        try {
          updateActiveTrace({
            name: 'kg-chat-request',
            userId: request.userId,
            sessionId: request.sessionId,
            metadata: {
              model: request.model || DEFAULT_MODEL,
              messageCount: request.messages?.length || 0,
              hasPlan: !!promptDto.plan,
            },
          });

          const plan = promptDto.plan ?? `
1. Inspect graph state
2. Run graph tools
3. Validate findings
4. Synthesize response
`;

          const result = await this.kgLlmService.generateKGChatStreamWithPlan(
            promptDto,
            plan,
            requestId,
          );

          return result.pipeUIMessageStreamToResponse(res, {
            originalMessages: (request.messages as UIMessage[] | undefined) ?? [],
            onFinish: async ({ responseMessage, finishReason, isAborted }) => {
              await this.testPipelineLoggerService.logGraphAgentChat({
                source: 'llm/kg-chat',
                sessionId: request.sessionId ?? `kg-chat-${Date.now()}`,
                userId: request.userId,
                query: this.extractLatestUserText(request.messages),
                requestedModel: request.model,
                responseMarkdown: this.testPipelineLoggerService.extractResponseMarkdown(responseMessage),
                finishReason,
                isAborted,
                messageCount: request.messages?.length ?? 0,
                selectedNodeCount: request.selectedNodeContext?.length ?? 0,
                selectedEdgeCount: 0,
              });
            },
          });
        } catch (error) {
          const errorMessage = formatOpenAIError(error, 'Failed to generate KG chat stream');
          this.performanceLoggerService.error(requestId, {
            phase: 'KGChatAgent',
            message: errorMessage,
            stack: error instanceof Error ? error.stack : undefined,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'error' });
          throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
        }
      },
      {
        name: 'handle-kg-chat',
        captureInput: true,
        captureOutput: false,
        endOnExit: false,
      },
    )();
  }

  // =========================================================
  // KG FAST STREAM API (NO-TOOL, NO-PLAN MODE)
  // =========================================================

  @Post('kg-fast')
  @UseGuards(ThrottlerBehindProxyGuard)
  async streamKGFast(
    @Body() promptDto: PromptDto,
    @Res() res: Response,
  ) {
    console.log("kg fast request", promptDto);
    const request = this.toTraceRequest(promptDto);
    const requestId = this.performanceLoggerService.requestStart({
      route: '/llm/kg-fast',
      method: 'POST',
      sessionId: request.sessionId,
      userId: request.userId,
      query: this.extractLatestUserText(request.messages),
      model: request.model || DEFAULT_MODEL,
      selectedNodeCount: request.selectedNodeContext?.length ?? 0,
    });

    return observe(
      async () => {
        try {
          updateActiveTrace({
            name: 'kg-fast-request',
            userId: request.userId,
            sessionId: request.sessionId,
            metadata: {
              model: request.model || DEFAULT_MODEL,
              messageCount: request.messages?.length || 0,
              mode: 'fast-execution',
            },
          });

          const result = this.kgLlmService.generateKGFastResponseStream(promptDto, requestId);

          return result.pipeUIMessageStreamToResponse(res, {
            originalMessages: (request.messages as UIMessage[] | undefined) ?? [],
            onFinish: async ({ responseMessage, finishReason, isAborted }) => {
              await this.testPipelineLoggerService.logGraphAgentChat({
                source: 'llm/kg-fast',
                sessionId: request.sessionId ?? `kg-fast-${Date.now()}`,
                userId: request.userId,
                query: this.extractLatestUserText(request.messages),
                requestedModel: request.model,
                responseMarkdown: this.testPipelineLoggerService.extractResponseMarkdown(responseMessage),
                finishReason,
                isAborted,
                messageCount: request.messages?.length ?? 0,
                selectedNodeCount: request.selectedNodeContext?.length ?? 0,
                selectedEdgeCount: 0,
              });
            },
          });
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Failed to generate KG fast stream';
          this.performanceLoggerService.error(requestId, {
            phase: 'KGFastAgent',
            message: errorMessage,
            stack: error instanceof Error ? error.stack : undefined,
          });
          this.performanceLoggerService.requestEnd(requestId, { status: 'error' });
          throw new HttpException(errorMessage, HttpStatus.INTERNAL_SERVER_ERROR);
        }
      },
      {
        name: 'handle-kg-fast',
        captureInput: true,
        captureOutput: false,
        endOnExit: false,
      },
    )();
  }

  private extractLatestUserText(messages?: Array<unknown>) {
    if (!messages?.length) {
      return '';
    }

    const lastUserMessage = [...messages].reverse().find((message) => {
      return typeof message === 'object' && message !== null && 'role' in message && message.role === 'user';
    }) as UIMessage | undefined;

    return this.testPipelineLoggerService.extractResponseMarkdown(lastUserMessage);
  }
}
