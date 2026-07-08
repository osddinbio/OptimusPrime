'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from 'ai';
import { BookmarkIcon, CheckIcon, RefreshCcwIcon, CrownIcon } from 'lucide-react';
import React from 'react';
import { ZapIcon } from '@primer/octicons-react';
import { toast } from 'sonner';
import { LLM_MODELS } from '@/lib/data';
import { useStore } from '@/lib/hooks';
import { useKGStore } from '@/lib/hooks/use-kg-store';
import type { KGUIMessage } from '@/lib/kg-chat-types';
import { buildNodeSearchIndex, buildPropertySearchIndex, KG_TOOLS, type ToolContext } from '@/lib/kg-tools';
import { generateSessionId, getUserId } from '@/lib/langfuse-tracking';
import { cn, envURL } from '@/lib/utils';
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
  MessageResponse,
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
import { ActivityTimeline, ExecutionPlan, ToolDrawer } from './ResearchAssistant';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../ui/dialog';

type CheckpointType = {
  id: string;
  messageIndex: number;
  timestamp: Date;
  messageCount: number;
};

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
  messages: ReturnType<typeof useChat>['messages'];
  status: ReturnType<typeof useChat>['status'];
  checkpoints: CheckpointType[];
  handleSubmit: (message: PromptInputMessage) => Promise<void>;
  handleDeleteMessages: () => void;
  handleSubmitAction: () => void;
  setModel: (model: (typeof LLM_MODELS)[number]['id']) => void;
  regenerate: () => void;
  createCheckpoint: (messageIndex: number) => void;
  restoreToCheckpoint: (messageIndex: number) => void;
  renderMessages: (alert?: { component: React.ReactNode; show: boolean }) => React.ReactNode;
  renderPromptInput: () => React.ReactNode;
}

export function KGChat({ onChatOpen, children }: KGChatProps) {
  const [model, setModel] = React.useState<(typeof LLM_MODELS)[number]['id']>(LLM_MODELS[0].id);
  const [isFastMode, setIsFastMode] = React.useState<boolean>(false);
  const [modelSelectorOpen, setModelSelectorOpen] = React.useState(false);
  const [apiDialogOpen, setApiDialogOpen] = React.useState(false);
  const [apiKey, setApiKey] = React.useState('');
  const [checkpoints, setCheckpoints] = React.useState<CheckpointType[]>([]);
  const [plan, setPlan] = React.useState<string | null>(null);
  const [planStatus, setPlanStatus] = React.useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [planError, setPlanError] = React.useState<string | null>(null);
  const planRequestId = React.useRef(0);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const sessionId = React.useMemo(() => generateSessionId(), []);

  // -----------------------------------------------------------
  // NEW: Read dynamic database string from the browser URL params
  // -----------------------------------------------------------
  const database = React.useMemo(() => {
    if (typeof window === 'undefined') return 'neo4j';
    const params = new URLSearchParams(window.location.search);
    return params.get('database') || 'neo4j';
  }, []);

  // 1. Maintain an active, mutable reference to escape useChat's stale initialization closure
  const isFastModeRef = React.useRef(isFastMode);
  React.useEffect(() => {
    isFastModeRef.current = isFastMode;
  }, [isFastMode]);

  // 2. Dynamic proxy transport routing layer intercepts hook calls on the fly
  const dynamicTransport = React.useMemo(() => {
    return new Proxy({}, {
      get(target, prop) {
        const currentApi = `${envURL(process.env.NEXT_PUBLIC_LLM_BACKEND_URL)}/${
          isFastModeRef.current ? 'kg-fast' : 'kg-chat'
        }`;
        const instance = new DefaultChatTransport({ api: currentApi });
        const value = Reflect.get(instance, prop);
        return typeof value === 'function' ? value.bind(instance) : value;
      }
    }) as any;
  }, []);

  // 3. Sanitizes structural Markdown and double pipelines layout artifacts directly out of parsing paths
  const parseAnnotatedText = (text: string) => {
    const regex = /\[node:(.*?):(.*?)\]/g;
    const parts: Array<{ type: 'text'; value: string } | { type: 'node'; id: string; label: string }> = [];

    let lastIndex = 0;
    let match;

    const sanitizeText = (val: string) => {
      return val
        .replace(/\*\*/g, '')                  // Strip raw asterisks leakage
        .replace(/\s*\|\s*\|\s*/g, '\n\n• ')   // Turn double pipes into stylized bullet segments
        .replace(/\s*\|\s*/g, ' — ');           // Turn single pipes into inline layout breaks
    };

    while ((match = regex.exec(text))) {
      if (match.index > lastIndex) {
        parts.push({
          type: 'text',
          value: sanitizeText(text.slice(lastIndex, match.index)),
        });
      }

      parts.push({
        type: 'node',
        id: match[1],
        label: match[2],
      });

      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      parts.push({
        type: 'text',
        value: sanitizeText(text.slice(lastIndex)),
      });
    }

    return parts;
  };

  // Fixed node canvas alignment using live rendering display data from your tool logic
  const focusNode = React.useCallback((nodeId: string) => {
    const sigma = useKGStore.getState().sigmaInstance;
    if (!sigma) return;

    const graph = sigma.getGraph();
    if (!graph.hasNode(nodeId)) {
      toast.error('Node not found');
      return;
    }

    graph.updateNodeAttributes(nodeId, (attrs) => {
      attrs.highlighted = true;
      attrs.zIndex = 100;
      return attrs;
    });

    const pos = sigma.getNodeDisplayData(nodeId);

    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
      sigma.getCamera().animate(
        { x: pos.x, y: pos.y, ratio: 0.5 },
        { duration: 500 }
      );
    } else {
      console.warn(`Node centering skipped: Display coordinates missing for node "${nodeId}".`, pos);
      toast.error('Unable to center: Node display layout coordinates unavailable.');
    }

    sigma.refresh();
  }, []);

  const { messages, setMessages, sendMessage, status, regenerate, stop, clearError, addToolOutput } =
    useChat<KGUIMessage>({
      transport: dynamicTransport,
      onError(error) {
        toast.error('Failed to fetch response from LLM', {
          cancel: { label: 'Close', onClick() {} },
          description: error.message || 'LLM server is not responding. Please try again later.',
        });
      },
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
      async onToolCall({ toolCall }) {
        if (toolCall.dynamic || isFastModeRef.current) return;

        const currentSigmaInstance = useKGStore.getState().sigmaInstance;
        const currentKgPropertyOptions = useKGStore.getState().kgPropertyOptions;
        const currentRadioOptions = useStore.getState().radioOptions;

        if (!currentSigmaInstance) {
          throw new Error('Graph not loaded. Please upload or load a knowledge graph first.');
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
            output: result.data as any,
          });

          if (result.visualUpdate) {
            const { visualUpdate } = result;

            if (visualUpdate.highlightedNodes) {
              for (const nodeId of visualUpdate.highlightedNodes) {
                if (graph.hasNode(nodeId)) {
                  graph.updateNodeAttributes(nodeId, (attrs) => {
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
                  graph.updateEdgeAttributes(edgeId, (attrs) => {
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
                { duration: 500 }
              );
            }

            currentSigmaInstance.refresh();
          }
        } catch (error) {
          const errorText = error instanceof Error ? error.message : String(error);
          toast.error('Tool execution failed', {
            description: errorText,
            cancel: { label: 'Close', onClick() {} },
          });

          addToolOutput({
            tool: toolCall.toolName,
            toolCallId: toolCall.toolCallId,
            state: 'output-error',
            errorText,
          });
        }
      },
    });

  const createCheckpoint = React.useCallback((messageIndex: number) => {
    const checkpoint: CheckpointType = {
      id: `checkpoint-${Date.now()}-${messageIndex}`,
      messageIndex,
      timestamp: new Date(),
      messageCount: messageIndex + 1,
    };
    setCheckpoints((prev) => [...prev, checkpoint]);
  }, []);

  const restoreToCheckpoint = React.useCallback(
    (messageIndex: number) => {
      setMessages(messages.slice(0, messageIndex + 1));
      setCheckpoints((prev) => prev.filter((cp) => cp.messageIndex <= messageIndex));
      toast.success('Checkpoint restored', {
        description: `Conversation restored to ${messageIndex + 1} messages`,
      });
    },
    [messages, setMessages]
  );

  // -----------------------------------------------------------
  // UPDATED: Injected database string into PromptDto request payload
  // -----------------------------------------------------------
  const fetchPlan = React.useCallback(
    async (messageText: string | undefined, selectedNodeContext: { id: string; label: string }[], userId: string) => {
      const trimmedText = messageText?.trim();
      if (!trimmedText) {
        setPlan(null);
        setPlanStatus('idle');
        setPlanError(null);
        return null;
      }

      const requestId = planRequestId.current + 1;
      planRequestId.current = requestId;
      setPlanStatus('loading');
      setPlanError(null);
      setPlan(null);

      try {
        const response = await fetch(`${envURL(process.env.NEXT_PUBLIC_LLM_BACKEND_URL)}/kg-plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: trimmedText,
            model,
            database, // <-- Added parameter mapping for the planning pipeline
            sessionId,
            userId,
            selectedNodeContext,
          }),
        });

        if (!response.ok) {
          throw new Error(`Failed to generate plan (${response.status})`);
        }

        const data = (await response.json()) as { plan?: string };
        const nextPlan = typeof data.plan === 'string' ? data.plan : null;

        if (requestId !== planRequestId.current) return null;

        if (!nextPlan) {
          setPlan(null);
          setPlanStatus('error');
          setPlanError('Plan unavailable.');
          return null;
        }

        setPlan(nextPlan);
        setPlanStatus('ready');
        return nextPlan;
      } catch (error) {
        if (requestId !== planRequestId.current) return null;

        const errorText = error instanceof Error ? error.message : 'Failed to generate plan.';
        setPlan(null);
        setPlanStatus('error');
        setPlanError(errorText);
        return null;
      }
    },
    [model, sessionId, database] // <-- Added database inside callback hooks tracking layout
  );

  // -----------------------------------------------------------
  // UPDATED: Injected database string into useChat body variables
  // -----------------------------------------------------------
  const handleSubmit = async (message: PromptInputMessage) => {
    const hasText = Boolean(message.text);
    const hasAttachments = Boolean(message.files?.length);

    if (!(hasText || hasAttachments)) return;

    onChatOpen?.(true);

    const selectedNodes = useKGStore.getState().selectedNodes || [];
    const graph = useKGStore.getState().sigmaInstance?.getGraph();
    const selectedNodeContext = selectedNodes.map((nodeId) => {
      const label = graph?.getNodeAttribute(nodeId, 'label') || nodeId;
      return { id: nodeId, label };
    });
    
    const userId = getUserId();
    
    const planText = isFastMode 
      ? null 
      : await fetchPlan(message.text, selectedNodeContext, userId);

    sendMessage(
      { text: message.text, files: message.files },
      {
        body: {
          model,
          sessionId,
          userId: getUserId(),
          apiKey: apiKey || undefined,
          selectedNodeContext,
          database, // <-- Added parameter mapping for standard/fast execution stream channels
          ...(planText ? { plan: planText } : {}),
        },
      }
    );
  };

  const handleDeleteMessages = () => {
    setMessages([]);
    setCheckpoints([]);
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
          const checkpoint = checkpoints.find((cp) => cp.messageIndex === messageIndex);
          const hasAttachments = message.parts.some((part) => part.type === 'file');

          return (
            <React.Fragment key={message.id}>
              <div className='fade-in slide-in-from-bottom-10 animate-in duration-300'>
                {hasAttachments && (
                  <MessageAttachments className='mb-2'>
                    {message.parts
                      .filter((part) => part.type === 'file')
                      .map((part, i) => (
                        <MessageAttachment key={`${message.id}-attachment-${i}`} data={part} />
                      ))}
                  </MessageAttachments>
                )}

                {(() => {
                  const textParts = message.parts.filter((part) => part.type === 'text');
                  const reasoningParts = message.parts.filter((part) => part.type === 'reasoning');
                  const toolParts = message.parts.filter(
                    (part) =>
                      (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) &&
                      'state' in part &&
                      'input' in part
                  );

                  const isLatestAssistantMessage =
                    message.role === 'assistant' &&
                    messageIndex === messages.findLastIndex((m) => m.role === 'assistant');

                  return (
                    <React.Fragment>
                      {textParts.length > 0 && (
                        <React.Fragment>
                          {(() => {
                            const responseText = textParts.map((p) => p.text).join('\n');
                            const parsed = parseAnnotatedText(responseText);

                            return (
                              <Message from={message.role}>
                                <MessageContent className='!bg-transparent !text-gray-900 shadow-none'>
                                  <div className='inline-block w-full text-base leading-relaxed whitespace-pre-wrap'>
                                    {parsed.map((part, index) => {
                                      if (part.type === 'text') {
                                        return (
                                          <MessageResponse
                                            key={index}
                                            isAnimating={status === 'submitted' && message.role === 'assistant'}
                                          >
                                            {part.value}
                                          </MessageResponse>
                                        );
                                      }

                                      return (
                                        <button
                                          key={index}
                                          onClick={() => focusNode(part.id)}
                                          className='mx-1 inline-flex cursor-pointer rounded-full bg-blue-100 px-2 py-0.5 text-sm font-medium text-blue-700 transition hover:bg-blue-200 align-middle'
                                        >
                                          {part.label}
                                        </button>
                                      );
                                    })}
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

                              <MessageCopyAction text={textParts.map((p) => p.text).join('\n')} />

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

                      {reasoningParts.map((part, i) => (
                        <Reasoning
                          key={`${message.id}-reasoning-${i}`}
                          className='w-full'
                          isStreaming={status === 'streaming' && message.id === messages.at(-1)?.id}
                        >
                          <ReasoningTrigger />
                          <ReasoningContent className='rounded-md border p-2 text-black'>
                            {part.text}
                          </ReasoningContent>
                        </Reasoning>
                      ))}

                      {!isFastMode && message.role === 'assistant' && <ActivityTimeline toolParts={toolParts} />}

                      {!isFastMode && message.role === 'assistant' && (
                        <ExecutionPlan plan={isLatestAssistantMessage ? plan : null} toolParts={toolParts} />
                      )}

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
    const selectedModelData = LLM_MODELS.find((m) => m.id === model);

    return (
      <PromptInputProvider>
        <Dialog open={apiDialogOpen} onOpenChange={setApiDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>OpenAI API Key</DialogTitle>
              <DialogDescription>
                Please provide your OpenAI API key to use this model.
              </DialogDescription>
            </DialogHeader>
            <Input 
              type="password" 
              placeholder="API Key (Optional)" 
              value={apiKey} 
              onChange={(e) => setApiKey(e.target.value)}
            />
            <DialogFooter>
              <Button onClick={() => setApiDialogOpen(false)}>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <PromptInput globalDrop multiple onSubmit={handleSubmit} className='mx-2'>
          <PromptInputAttachments>
            {(attachment) => <PromptInputAttachment data={attachment} />}
          </PromptInputAttachments>
          <PromptInputBody>
            <PromptInputTextarea ref={textareaRef} disabled={status === 'error'} />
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
              
              <PromptInputButton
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
                  'transition-colors duration-200',
                  isFastMode && 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-700'
                )}
              >
                <ZapIcon className={cn('size-3.5 mr-1', isFastMode && 'fill-amber-500 text-amber-500 animate-pulse')} />
                <span>Fast Mode</span>
              </PromptInputButton>

              <ModelSelector onOpenChange={setModelSelectorOpen} open={modelSelectorOpen}>
                <ModelSelectorTrigger asChild>
                  <PromptInputButton>
                    {selectedModelData?.chefSlug && <ModelSelectorLogo provider={selectedModelData.chefSlug} />}
                    {selectedModelData && (
                      <ModelSelectorName className="flex items-center gap-1.5">
                        <span>{selectedModelData.name}</span>
                        {selectedModelData.isPremium && <CrownIcon className='size-3 text-green-600 dark:text-green-400' />}
                      </ModelSelectorName>
                    )}
                  </PromptInputButton>
                </ModelSelectorTrigger>
                <ModelSelectorContent>
                  <ModelSelectorInput placeholder='Search models...' />
                  <ModelSelectorList>
                    <ModelSelectorEmpty>No models found.</ModelSelectorEmpty>
                    {['OpenAI', 'DeepSeek AI', 'Meta'].map((chef) => (
                      <ModelSelectorGroup heading={chef} key={chef}>
                        {LLM_MODELS.filter((m) => m.chef === chef).map((m) => (
                          <ModelSelectorItem
                            key={m.id}
                            onSelect={() => {
                              setModel(m.id);
                              setModelSelectorOpen(false);
                              setApiDialogOpen(true);
                            }}
                            value={m.id}
                          >
                            <ModelSelectorLogo provider={m.chefSlug} />
                            <ModelSelectorName>
                              <div className='flex items-center gap-1.5'>
                                <span>{m.name}</span>
                                {m.isPremium && <CrownIcon className='size-3 text-green-600 dark:text-green-400' />}
                              </div>
                            </ModelSelectorName>
                            <ModelSelectorLogoGroup>
                              {m.providers.map((provider) => (
                                <ModelSelectorLogo key={provider} provider={provider} />
                              ))}
                            </ModelSelectorLogoGroup>
                            {model === m.id ? (
                              <CheckIcon className='ml-auto size-4' />
                            ) : (
                              <div className='ml-auto size-4' />
                            )}
                          </ModelSelectorItem>
                        ))}
                      </ModelSelectorGroup>
                    ))}
                  </ModelSelectorList>
                </ModelSelectorContent>
              </ModelSelector>
            </PromptInputTools>
            <PromptInputSubmit status={status} onClick={handleSubmitAction} />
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
          plan,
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