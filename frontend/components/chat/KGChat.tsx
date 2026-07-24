'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type JSONValue, lastAssistantMessageIsCompleteWithToolCalls } from 'ai';
import { BookmarkIcon, CheckIcon, CrownIcon, KeyRoundIcon, RefreshCcwIcon, ZapIcon } from 'lucide-react';
import React from 'react';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { LLM_MODELS } from '@/lib/data';
import { useStore } from '@/lib/hooks';
import { useKGStore } from '@/lib/hooks/use-kg-store';
import { useLlmModelSelector } from '@/lib/hooks/use-llm-model-selector';
import type { KGUIMessage } from '@/lib/kg-chat-types';
import { buildNodeSearchIndex, buildPropertySearchIndex, KG_TOOLS, type ToolContext } from '@/lib/kg-tools';
import { generateSessionId, getUserId } from '@/lib/langfuse-tracking';
import { cn, llmApiBaseURL } from '@/lib/utils';
import { Checkpoint, CheckpointIcon, CheckpointTrigger } from '../ai-elements/checkpoint';
import { Conversation, ConversationContent, ConversationScrollButton } from '../ai-elements/conversation';
import {
  Message,
  MessageAction,
  MessageActions,
  MessageAttachment,
  MessageAttachments,
  MessageAvatar,
  MessageContent,
  MessageCopyAction,
} from '../ai-elements/message';
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorLogoGroup,
  ModelSelectorName,
  ModelSelectorTrigger,
} from '../ai-elements/model-selector';
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputAttachment,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputProvider,
  PromptInputSpeechButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from '../ai-elements/prompt-input';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '../ai-elements/reasoning';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { ExecutionPlan, ToolDrawer } from './ResearchAssistant';

type CheckpointType = {
  id: string;
  messageIndex: number;
  timestamp: Date;
  messageCount: number;
};

const KG_CHAT_MODELS = [
  {
    id: 'nvidia:openai/gpt-oss-120b',
    provider: 'nvidia',
    name: 'openai/gpt-oss-120b',
    label: 'GPT OSS 120B',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    requiresApiKey: false,
    isPremium: false,
  },
  {
    id: 'nvidia:deepseek-ai/deepseek-v4-pro',
    provider: 'nvidia',
    name: 'deepseek-ai/deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    chef: 'NVIDIA',
    chefSlug: 'nvidia',
    providers: ['nvidia'],
    requiresApiKey: false,
    isPremium: false,
  },
] as const;

const KG_NODE_HREF_PREFIX = '/__kg_node__/';

const MAX_TOOL_OUTPUT_CHARS = 60_000;
const MAX_TOOL_OUTPUT_DEPTH = 8;
const MAX_TOOL_OUTPUT_ITEMS = 200;

/**
 * Tool results are returned to the server in the next chat request. Convert
 * graph-library values to JSON-safe data and bound their size so one large or
 * cyclic result cannot abort that continuation request.
 */
function createSafeToolOutput(value: unknown): JSONValue {
  let characterCount = 0;
  let truncated = false;
  const seen = new WeakSet<object>();

  const visit = (item: unknown, depth: number): unknown => {
    if (depth > MAX_TOOL_OUTPUT_DEPTH) {
      truncated = true;
      return '[Truncated: maximum nesting depth reached]';
    }

    if (item === null || typeof item === 'boolean' || typeof item === 'number') {
      return Number.isFinite(item) ? item : String(item);
    }

    if (typeof item === 'string') {
      const available = Math.max(0, MAX_TOOL_OUTPUT_CHARS - characterCount);
      if (item.length > available) truncated = true;
      const safeString = item.slice(0, available);
      characterCount += safeString.length;
      return safeString;
    }

    if (typeof item === 'bigint') return item.toString();
    if (typeof item === 'undefined' || typeof item === 'function' || typeof item === 'symbol') {
      return String(item);
    }

    if (item instanceof Date) return item.toISOString();
    if (item instanceof Error) return { name: item.name, message: item.message };

    if (typeof item === 'object') {
      if (seen.has(item)) {
        truncated = true;
        return '[Circular reference omitted]';
      }
      seen.add(item);

      if (Array.isArray(item)) {
        if (item.length > MAX_TOOL_OUTPUT_ITEMS) truncated = true;
        return item.slice(0, MAX_TOOL_OUTPUT_ITEMS).map(entry => visit(entry, depth + 1));
      }

      const entries = Object.entries(item as Record<string, unknown>);
      if (entries.length > MAX_TOOL_OUTPUT_ITEMS) truncated = true;
      return Object.fromEntries(
        entries.slice(0, MAX_TOOL_OUTPUT_ITEMS).map(([key, entry]) => [key, visit(entry, depth + 1)]),
      );
    }

    return String(item);
  };

  const output = visit(value, 0);
  return (truncated ? { output, truncated: true } : output) as JSONValue;
}

export interface KGChatProps {
  onChatOpen?: (isOpen: boolean) => void;
  children?: (props: KGChatRenderProps) => React.ReactNode;
}

export interface KGChatRenderProps {
  model: string;
  isFastMode: boolean;
  setIsFastMode: (enabled: boolean) => void;
  plan: string | null;
  planStatus: 'idle' | 'loading' | 'ready' | 'error';
  planError: string | null;
  messages: KGUIMessage[];
  status: ReturnType<typeof useChat>['status'];
  checkpoints: CheckpointType[];
  handleSubmit: (message: PromptInputMessage) => Promise<void>;
  handleDeleteMessages: () => void;
  handleSubmitAction: () => void;
  setModel: (model: string) => void;
  regenerate: () => void;
  createCheckpoint: (messageIndex: number) => void;
  restoreToCheckpoint: (messageIndex: number) => void;
  renderMessages: (alert?: { component: React.ReactNode; show: boolean }) => React.ReactNode;
  renderPromptInput: () => React.ReactNode;
}

function extractTextFromReactNode(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }

  if (Array.isArray(node)) {
    return node.map(extractTextFromReactNode).join('');
  }

  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextFromReactNode(node.props.children);
  }

  return '';
}

export function KGChat({ onChatOpen, children }: KGChatProps) {
  const [isFastMode, setIsFastMode] = React.useState<boolean>(false);
  const [checkpoints, setCheckpoints] = React.useState<CheckpointType[]>([]);

  // Changed mapping keys from numeric indices to stable string IDs (User Message IDs)
  const [plans, setPlans] = React.useState<Record<string, string>>({});
  const [planStatus, setPlanStatus] = React.useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [planError, setPlanError] = React.useState<string | null>(null);
  const planRequestId = React.useRef(0);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const {
    apiDialogOpen,
    apiKeyInput,
    apiKeys,
    availableModels,
    handleApiDialogOpenChange,
    handleDeleteApiKey,
    handleSaveApiKey,
    model,
    modelSelectorOpen,
    pendingModelData,
    selectedModelData,
    selectModel,
    setApiKeyInput,
    setModel,
    setModelSelectorOpen,
    openApiKeyDialog,
  } = useLlmModelSelector('nvidia:openai/gpt-oss-120b');

  const sessionId = React.useMemo(() => generateSessionId(), []);

  const database = React.useMemo(() => {
    if (typeof window === 'undefined') return 'neo4j';
    const params = new URLSearchParams(window.location.search);
    return params.get('database') || 'neo4j';
  }, []);

  const currentApiUrl = React.useMemo(() => {
    return `${llmApiBaseURL()}/${isFastMode ? 'kg-fast' : 'kg-chat'}`;
  }, [isFastMode]);

  const chatTransport = React.useMemo(() => {
    return new DefaultChatTransport({
      api: currentApiUrl,
    });
  }, [currentApiUrl]);

  // Derive the latest plan using structural object values safely
  const latestPlan = React.useMemo(() => {
    const planValues = Object.values(plans);
    if (!planValues.length) return null;
    return planValues[planValues.length - 1] || null;
  }, [plans]);

  const normalizeLegacyNodeLinks = React.useCallback((text: string) => {
    return text.replace(/\[node:([^\]]+)\]/g, (_match, payload: string) => {
      const separatorIndex = payload.indexOf(':');
      if (separatorIndex <= 0) {
        return `[node:${payload}]`;
      }

      const id = payload.slice(0, separatorIndex).trim();
      const label = payload.slice(separatorIndex + 1).trim() || id;
      const safeLabel = label.replace(/]/g, '\\]');

      return `[${safeLabel}](${KG_NODE_HREF_PREFIX}${encodeURIComponent(id)})`;
    });
  }, []);

  const resolveGraphNodeId = React.useCallback((nodeId: string, label?: string) => {
    const sigma = useKGStore.getState().sigmaInstance;
    if (!sigma) return null;

    const graph = sigma.getGraph();
    if (graph.hasNode(nodeId)) {
      return nodeId;
    }

    if (!label) {
      return null;
    }

    const normalizedLabel = label.trim().toLowerCase();
    return (
      graph.nodes().find(candidateId => {
        const candidateLabel = graph.getNodeAttribute(candidateId, 'label');
        return (
          candidateId.trim().toLowerCase() === normalizedLabel ||
          (typeof candidateLabel === 'string' && candidateLabel.trim().toLowerCase() === normalizedLabel)
        );
      }) || null
    );
  }, []);

  const focusNode = React.useCallback(
    (nodeId: string, label: string) => {
      const sigma = useKGStore.getState().sigmaInstance;
      if (!sigma) {
        toast.error('Graph is not loaded.');
        return;
      }

      const graph = sigma.getGraph();
      const resolvedNodeId = resolveGraphNodeId(nodeId, label);

      if (!resolvedNodeId) {
        console.warn(`Annotated node could not be resolved: id="${nodeId}", label="${label}"`);
        toast.error(`Node "${label || nodeId}" is not present in the current graph view.`);
        return;
      }

      graph.updateNodeAttributes(resolvedNodeId, attrs => {
        attrs.highlighted = true;
        attrs.zIndex = 100;
        return attrs;
      });

      const pos = sigma.getNodeDisplayData(resolvedNodeId);

      if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
        sigma.getCamera().animate({ x: pos.x, y: pos.y, ratio: 0.5 }, { duration: 500 });
      } else {
        console.warn(`Node centering skipped: Coordinates missing for "${resolvedNodeId}".`, pos);
      }

      sigma.refresh();
    },
    [resolveGraphNodeId],
  );

  const markdownComponents = React.useMemo<Components>(
    () => ({
      a: ({ href, children, ...props }) => {
        if (href?.startsWith(KG_NODE_HREF_PREFIX)) {
          const relativeHref = href.slice(KG_NODE_HREF_PREFIX.length);
          const encodedNodeId = relativeHref.split(/[?#]/, 1)[0] || '';
          const nodeId = decodeURIComponent(encodedNodeId);
          const label = extractTextFromReactNode(children).trim() || nodeId;

          return (
            <button
              type='button'
              onClick={() => focusNode(nodeId, label)}
              className='inline cursor-pointer rounded-full px-2 py-0.5 font-medium text-blue-700 transition hover:bg-blue-200'
            >
              {children}
            </button>
          );
        }

        return (
          <a {...props} href={href} rel='noreferrer' target='_blank'>
            {children}
          </a>
        );
      },
    }),
    [focusNode],
  );

  const {
    messages: rawMessages,
    setMessages,
    sendMessage,
    status,
    regenerate,
    stop,
    clearError,
    addToolOutput,
  } = useChat({
    transport: chatTransport,
    onError(error) {
      const isTimeout = error.message?.toLowerCase().includes('timeout') || error.name === 'TimeoutError';

      if (isTimeout) {
        toast.error('NVIDIA Services Unavailable', {
          cancel: { label: 'Close', onClick() {} },
          description:
            'The NVIDIA servers are currently experiencing high traffic or are temporarily down. Please wait a few moments and try your request again.',
        });
      } else {
        toast.error('Failed to fetch response from LLM', {
          cancel: { label: 'Close', onClick() {} },
          description:
            error.message ||
            'The response stream ended unexpectedly. Your completed tool results are preserved; retry to continue.',
        });
      }
    },
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    async onToolCall({ toolCall }) {
      if (toolCall.dynamic || isFastMode) return;

      const currentSigmaInstance = useKGStore.getState().sigmaInstance;
      const currentKgPropertyOptions = useKGStore.getState().kgPropertyOptions;
      const currentRadioOptions = useStore.getState().radioOptions;

      if (!currentSigmaInstance) {
        addToolOutput({
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
          state: 'output-error',
          errorText: 'Graph is not loaded.',
        });
        return;
      }

      const graph = currentSigmaInstance.getGraph();
      const graphSearchIndex = buildNodeSearchIndex(graph);
      const propertySearchIndex = buildPropertySearchIndex(currentKgPropertyOptions || {}, currentRadioOptions);

      const toolContext: ToolContext = {
        store: useKGStore.getState(),
        legacy_store: useStore.getState(),
        graphSearchIndex,
        propertySearchIndex,
      };

      try {
        const toolFn = KG_TOOLS[toolCall.toolName as keyof typeof KG_TOOLS];
        if (!toolFn) {
          throw new Error(`Tool '${toolCall.toolName}' not found in registry`);
        }

        const result = await toolFn(toolCall.input as any, toolContext);
        if (!result.success) {
          throw new Error(result.error || 'Tool execution failed');
        }

        addToolOutput({
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
          output: createSafeToolOutput(result.data),
        });

        if (result.visualUpdate) {
          const { visualUpdate } = result;

          if (visualUpdate.highlightedNodes) {
            for (const nodeId of visualUpdate.highlightedNodes) {
              if (graph.hasNode(nodeId)) {
                graph.updateNodeAttributes(nodeId, attrs => {
                  attrs.highlighted = true;
                  attrs.zIndex = 100;
                  return attrs;
                });
              }
            }
          }

          if (visualUpdate.highlightedEdges) {
            for (const edgeId of visualUpdate.highlightedEdges) {
              if (graph.hasEdge(edgeId)) {
                graph.updateEdgeAttributes(edgeId, attrs => {
                  attrs.highlighted = true;
                  attrs.zIndex = 100;
                  return attrs;
                });
              }
            }
          }

          if (visualUpdate.cameraTarget) {
            const camera = currentSigmaInstance.getCamera();
            camera.animate(
              {
                x: visualUpdate.cameraTarget.x,
                y: visualUpdate.cameraTarget.y,
                ratio: visualUpdate.cameraTarget.ratio || 0.5,
              },
              { duration: 500 },
            );
          }

          currentSigmaInstance.refresh();
        }
      } catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        console.warn(`KG tool '${toolCall.toolName}' failed:`, errorText);

        addToolOutput({
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
          state: 'output-error',
          errorText,
        });
      }
    },
  });

  const messages = rawMessages as KGUIMessage[];

  const latestToolParts = React.useMemo(() => {
    if (isFastMode) {
      return [];
    }

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'assistant') {
        continue;
      }

      const toolParts = message.parts.filter(
        part => (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) && 'state' in part && 'input' in part,
      );

      if (toolParts.length > 0) {
        return toolParts;
      }
    }

    return [];
  }, [isFastMode, messages]);

  React.useEffect(() => {
    useKGStore.setState({ chatToolParts: latestToolParts });
  }, [latestToolParts]);

  const createCheckpoint = React.useCallback((messageIndex: number) => {
    const checkpoint: CheckpointType = {
      id: `checkpoint-${Date.now()}-${messageIndex}`,
      messageIndex,
      timestamp: new Date(),
      messageCount: messageIndex + 1,
    };
    setCheckpoints(prev => [...prev, checkpoint]);
  }, []);

  const restoreToCheckpoint = React.useCallback(
    (messageIndex: number) => {
      const slicedMessages = messages.slice(0, messageIndex + 1);
      setMessages(slicedMessages);
      setCheckpoints(prev => prev.filter(cp => cp.messageIndex <= messageIndex));

      // Clean up stale plan records tracking beyond active slice structures
      setPlans(prev => {
        const nextPlans = { ...prev };
        const activeUserIds = new Set(slicedMessages.filter(m => m.role === 'user').map(m => m.id));
        Object.keys(nextPlans).forEach(key => {
          if (!activeUserIds.has(key)) {
            delete nextPlans[key];
          }
        });
        return nextPlans;
      });

      toast.success('Checkpoint restored', {
        description: `Conversation restored to ${messageIndex + 1} messages`,
      });
    },
    [messages, setMessages],
  );

  const fetchPlan = React.useCallback(
    async (
      messageText: string | undefined,
      selectedNodeContext: { id: string; label: string }[],
      userId: string,
      currentMessages: any[],
      userMessageId: string,
    ) => {
      const trimmedText = messageText?.trim();
      if (!trimmedText) {
        setPlanStatus('idle');
        setPlanError(null);
        return null;
      }

      const requestId = planRequestId.current + 1;
      planRequestId.current = requestId;
      setPlanStatus('loading');
      setPlanError(null);

      try {
        const response = await fetch(`${llmApiBaseURL()}/kg-plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: trimmedText,
            model,
            apiKey: selectedModelData ? apiKeys[selectedModelData.chefSlug] || undefined : undefined,
            database,
            sessionId,
            userId,
            selectedNodeContext,
            // Include the message being submitted: `currentMessages` only contains
            // completed turns when this request is made.
            messages: [
              ...currentMessages,
              {
                id: userMessageId,
                role: 'user',
                parts: [{ type: 'text', text: trimmedText }],
              },
            ],
          }),
        });

        if (!response.ok) {
          throw new Error(`Failed to generate plan (${response.status})`);
        }

        const data = (await response.json()) as { plan?: string };
        const nextPlan = typeof data.plan === 'string' ? data.plan : null;

        if (requestId !== planRequestId.current) return null;

        if (!nextPlan) {
          setPlanStatus('error');
          setPlanError('Plan unavailable.');
          return null;
        }

        // Map plan uniquely using the specific userMessageId context key
        setPlans(prev => ({ ...prev, [userMessageId]: nextPlan }));
        setPlanStatus('ready');
        return nextPlan;
      } catch (error) {
        if (requestId !== planRequestId.current) return null;

        const errorText = error instanceof Error ? error.message : 'Failed to generate plan.';
        setPlanStatus('error');
        setPlanError(errorText);
        return null;
      }
    },
    [database, model, selectedModelData, sessionId, apiKeys],
  );

  const handleSubmit = async (message: PromptInputMessage) => {
    const hasText = Boolean(message.text);
    const hasAttachments = Boolean(message.files?.length);

    if (!(hasText || hasAttachments)) return;

    if (selectedModelData?.requiresApiKey && !apiKeys[selectedModelData.chefSlug]) {
      openApiKeyDialog(model);
      toast.error('API key required', {
        description: `Add your ${selectedModelData.chef} API key to use ${selectedModelData.name}.`,
      });
      return;
    }

    onChatOpen?.(true);

    const currentSigmaInstance = useKGStore.getState().sigmaInstance;
    if (currentSigmaInstance) {
      const graph = currentSigmaInstance.getGraph();

      graph.forEachNode(nodeId => {
        graph.updateNodeAttributes(nodeId, attrs => {
          attrs.highlighted = false;
          attrs.zIndex = 1;
          return attrs;
        });
      });

      graph.forEachEdge(edgeId => {
        graph.updateEdgeAttributes(edgeId, attrs => {
          attrs.highlighted = false;
          attrs.zIndex = 1;
          return attrs;
        });
      });

      currentSigmaInstance.refresh();
    }

    const selectedNodes = useKGStore.getState().selectedNodes || [];
    const graph = currentSigmaInstance?.getGraph();
    const selectedNodeContext = selectedNodes.map(nodeId => {
      const label = graph?.getNodeAttribute(nodeId, 'label') || nodeId;
      return { id: nodeId, label };
    });

    const userId = getUserId();

    // Explicit unique ID setup decouples timing races from array indexes
    const userMessageId = `user-msg-${Date.now()}`;

    // Optimistically add user message to UI to avoid delay perception
    const optimisticMessage = {
      id: userMessageId,
      role: 'user',
      content: message.text,
      parts: [{ type: 'text', text: message.text }, ...(message.files?.map(f => ({ type: 'file', url: f.url })) || [])],
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setMessages(prev => [...prev, optimisticMessage as any]);

    const planText = isFastMode
      ? null
      : await fetchPlan(message.text, selectedNodeContext, userId, messages, userMessageId);

    // Remove the optimistic message so sendMessage can append it without duplication
    // React will batch this update with the one inside sendMessage, preventing any flicker.
    setMessages(prev => prev.filter(m => m.id !== userMessageId));

    sendMessage(
      { text: message.text, files: message.files },
      {
        body: {
          model,
          sessionId,
          userId,
          apiKey: selectedModelData ? apiKeys[selectedModelData.chefSlug] || undefined : undefined,
          selectedNodeContext,
          database,
          ...(planText ? { plan: planText } : {}),
        },
      },
    );
  };

  const handleDeleteMessages = () => {
    setMessages([]);
    setCheckpoints([]);
    setPlans({});
    onChatOpen?.(false);
  };

  const handleSubmitAction = () => {
    if (status === 'submitted' || status === 'streaming') {
      stop();
    } else if (status === 'error') {
      setMessages(messages.slice(0, -1));
      clearError();
    }
  };

  const renderMessages = (alert?: { component: React.ReactNode; show: boolean }) => (
    <Conversation className='h-full'>
      <ConversationContent>
        {messages.map((message, messageIndex) => {
          const checkpoint = checkpoints.find(cp => cp.messageIndex === messageIndex);
          const hasAttachments = message.parts.some(part => part.type === 'file');

          return (
            <React.Fragment key={message.id}>
              <div className='fade-in slide-in-from-bottom-10 animate-in duration-300'>
                {hasAttachments && (
                  <MessageAttachments className='mb-2'>
                    {message.parts
                      .filter(part => part.type === 'file')
                      .map((part, i) => (
                        <MessageAttachment key={`${message.id}-attachment-${i}`} data={part} />
                      ))}
                  </MessageAttachments>
                )}

                {(() => {
                  const textParts = message.parts.filter(part => part.type === 'text');
                  const reasoningParts = message.parts.filter(part => part.type === 'reasoning');
                  const toolParts = message.parts.filter(
                    part =>
                      (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) &&
                      'state' in part &&
                      'input' in part,
                  );

                  return (
                    <React.Fragment>
                      {textParts.length > 0 && (
                        <React.Fragment>
                          {(() => {
                            const responseText = textParts.map(p => p.text).join('\n');
                            const renderedMarkdown = normalizeLegacyNodeLinks(responseText);

                            return (
                              <Message from={message.role}>
                                <MessageContent className='!bg-transparent !text-gray-900 shadow-none'>
                                  <div className='inline-block w-full text-base leading-relaxed'>
                                    <ReactMarkdown components={markdownComponents} remarkPlugins={[remarkGfm]}>
                                      {renderedMarkdown}
                                    </ReactMarkdown>
                                  </div>
                                </MessageContent>

                                <MessageAvatar
                                  className={cn('shadow', message.role === 'assistant' && 'p-1')}
                                  src={message.role === 'user' ? '/image/user.png' : '/image/logo.svg'}
                                  name={message.role === 'user' ? 'You' : 'AI'}
                                />
                              </Message>
                            );
                          })()}

                          {message.role === 'assistant' && (
                            <MessageActions className='-mt-2 pl-10'>
                              {messages.length - 1 === messageIndex && (
                                <MessageAction onClick={() => regenerate()} label='Retry'>
                                  <RefreshCcwIcon className='size-3' />
                                </MessageAction>
                              )}

                              <MessageCopyAction text={textParts.map(p => p.text).join('\n')} />

                              {!checkpoint && (
                                <MessageAction
                                  onClick={() => createCheckpoint(messageIndex)}
                                  label='Checkpoint'
                                  tooltip='Save this point'
                                >
                                  <BookmarkIcon className='size-3' />
                                </MessageAction>
                              )}
                            </MessageActions>
                          )}
                        </React.Fragment>
                      )}

                      {reasoningParts.length > 0 && (
                        <Reasoning
                          className='w-full'
                          isStreaming={status === 'streaming' && message.id === messages.at(-1)?.id}
                        >
                          <ReasoningTrigger />
                          <ReasoningContent className='rounded-md border p-2 text-black'>
                            {reasoningParts.map(part => part.text).join('\n\n')}
                          </ReasoningContent>
                        </Reasoning>
                      )}

                      {/* Explicit identifier look-back extracts matching data directly from preceding user turn */}
                      {!isFastMode &&
                        message.role === 'assistant' &&
                        (() => {
                          const previousMessage = messages[messageIndex - 1];
                          const associatedPlan =
                            previousMessage && previousMessage.role === 'user' ? plans[previousMessage.id] : null;

                          return <ExecutionPlan plan={associatedPlan || null} toolParts={toolParts} />;
                        })()}

                      {!isFastMode && message.role === 'assistant' && <ToolDrawer toolParts={toolParts} />}
                    </React.Fragment>
                  );
                })()}
              </div>

              {checkpoint && (
                <Checkpoint className='my-4'>
                  <CheckpointIcon />
                  <CheckpointTrigger onClick={() => restoreToCheckpoint(checkpoint.messageIndex)}>
                    Restore checkpoint ({checkpoint.messageCount} messages)
                  </CheckpointTrigger>
                </Checkpoint>
              )}
            </React.Fragment>
          );
        })}
        {alert?.show && alert?.component}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );

  const renderPromptInput = () => {
    const modelGroups = ['NVIDIA', 'OpenAI', ...new Set(availableModels.map(entry => entry.chef))].filter(
      (chef, index, all) => all.indexOf(chef) === index && availableModels.some(entry => entry.chef === chef),
    );

    return (
      <PromptInputProvider>
        <Dialog open={apiDialogOpen} onOpenChange={handleApiDialogOpenChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{pendingModelData?.chef ?? 'Provider'} API Key</DialogTitle>
              <DialogDescription>
                {pendingModelData
                  ? `An API key is required to use ${pendingModelData.name}. Your key is stored only in this browser and sent directly with your requests — it is never saved on our servers.`
                  : 'Please provide your API key to use this model.'}
              </DialogDescription>
            </DialogHeader>
            <Input
              type='password'
              placeholder='Enter API key'
              value={apiKeyInput}
              onChange={e => setApiKeyInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleSaveApiKey();
              }}
              autoFocus
            />
            <DialogFooter>
              {pendingModelData && apiKeys[pendingModelData.chefSlug] && (
                <Button variant='destructive' onClick={handleDeleteApiKey} className='mr-auto'>
                  Remove Key
                </Button>
              )}
              <Button variant='outline' onClick={() => handleApiDialogOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={handleSaveApiKey}>Save & Use Model</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <PromptInput globalDrop multiple onSubmit={handleSubmit} className='mx-2'>
          <PromptInputAttachments>{attachment => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
          <PromptInputBody>
            <PromptInputTextarea
              ref={textareaRef}
              disabled={
                status === 'error' || status === 'submitted' || status === 'streaming' || planStatus === 'loading'
              }
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools>
              <PromptInputActionMenu>
                <PromptInputActionMenuTrigger />
                <PromptInputActionMenuContent>
                  <PromptInputActionAddAttachments />
                </PromptInputActionMenuContent>
              </PromptInputActionMenu>
              <PromptInputSpeechButton textareaRef={textareaRef} />

              {/* <button
                type="button"
                onClick={() => {
                  const nextState = !isFastMode;
                  setIsFastMode(nextState);
                  toast.info(nextState ? 'Fast Mode Active' : 'Standard Workflow Engaged', {
                    description: nextState 
                      ? 'Bypassing tool execution pipelines for instantaneous response streaming.'
                      : 'The AI will compute structured plans and run graph analytics tools.',
                  });
                }}
                className={cn(
                  'inline-flex items-center justify-center rounded-md text-xs font-medium border h-7 px-2 gap-1 bg-white hover:bg-gray-50 text-gray-600 shadow-sm transition-colors duration-200 cursor-pointer select-none',
                  isFastMode && 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-700'
                )}
              >
                <ZapIcon className={cn('size-3.5', isFastMode && 'fill-amber-500 text-amber-500 animate-pulse')} />
                <span>Fast Mode</span>
              </button> */}

              <ModelSelector onOpenChange={setModelSelectorOpen} open={modelSelectorOpen}>
                <ModelSelectorTrigger asChild>
                  <PromptInputButton>
                    {selectedModelData?.chefSlug && <ModelSelectorLogo provider={selectedModelData.chefSlug} />}
                    {selectedModelData && (
                      <ModelSelectorName className='flex items-center gap-1.5'>
                        <span>{selectedModelData.name}</span>
                        {selectedModelData.isPremium && (
                          <CrownIcon className='size-3 text-green-600 dark:text-green-400' />
                        )}
                        {selectedModelData.requiresApiKey && !apiKeys[selectedModelData.chefSlug] && (
                          <KeyRoundIcon className='size-3 text-amber-500' />
                        )}
                      </ModelSelectorName>
                    )}
                  </PromptInputButton>
                </ModelSelectorTrigger>
                <ModelSelectorContent>
                  <ModelSelectorInput placeholder='Search models...' />
                  <ModelSelectorList>
                    <ModelSelectorEmpty>No models found.</ModelSelectorEmpty>
                    {modelGroups.map(chef => (
                      <ModelSelectorGroup heading={chef} key={chef}>
                        {availableModels
                          .filter(entry => entry.chef === chef)
                          .map(entry => (
                            <ModelSelectorItem key={entry.id} onSelect={() => selectModel(entry.id)} value={entry.id}>
                              <ModelSelectorLogo provider={entry.chefSlug} />
                              <ModelSelectorName>
                                <div className='flex items-center gap-1.5'>
                                  <span>{entry.name}</span>
                                  {entry.isPremium && (
                                    <CrownIcon className='size-3 text-green-600 dark:text-green-400' />
                                  )}
                                </div>
                              </ModelSelectorName>
                              <ModelSelectorLogoGroup>
                                {entry.providers.map(provider => (
                                  <ModelSelectorLogo key={provider} provider={provider} />
                                ))}
                              </ModelSelectorLogoGroup>
                              {entry.requiresApiKey && (
                                <button
                                  type='button'
                                  className='ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
                                  title={apiKeys[entry.chefSlug] ? 'Update API key' : 'API key required'}
                                  onClick={event => {
                                    event.stopPropagation();
                                    openApiKeyDialog(entry.id);
                                  }}
                                >
                                  <KeyRoundIcon
                                    className={cn('size-3.5', !apiKeys[entry.chefSlug] && 'text-amber-500')}
                                  />
                                </button>
                              )}
                              {model === entry.id ? (
                                <CheckIcon className={cn(entry.requiresApiKey ? 'ml-1' : 'ml-auto', 'size-4')} />
                              ) : (
                                <div className={cn(entry.requiresApiKey ? 'ml-1' : 'ml-auto', 'size-4')} />
                              )}
                            </ModelSelectorItem>
                          ))}
                      </ModelSelectorGroup>
                    ))}
                  </ModelSelectorList>
                </ModelSelectorContent>
              </ModelSelector>
            </PromptInputTools>
            <PromptInputSubmit status={planStatus === 'loading' ? 'submitted' : status} onClick={handleSubmitAction} />
          </PromptInputFooter>
        </PromptInput>
      </PromptInputProvider>
    );
  };

  if (children) {
    return (
      <>
        {children({
          model,
          isFastMode,
          setIsFastMode,
          plan: latestPlan,
          planStatus,
          planError,
          messages,
          status,
          checkpoints,
          handleSubmit,
          handleDeleteMessages,
          handleSubmitAction,
          setModel,
          regenerate,
          createCheckpoint,
          restoreToCheckpoint,
          renderMessages,
          renderPromptInput,
        })}
      </>
    );
  }

  return null;
}
