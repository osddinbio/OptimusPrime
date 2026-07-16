'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { BookmarkIcon, CheckIcon, RefreshCcwIcon, CrownIcon, KeyRoundIcon } from 'lucide-react';
import React from 'react';
import { toast } from 'sonner';
import { LLM_MODELS } from '@/lib/data';
import { generateSessionId, getUserId } from '@/lib/langfuse-tracking';
import { useStore } from '@/lib/hooks';
import { cn, llmApiBaseURL } from '@/lib/utils';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../ui/dialog';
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

type CheckpointType = {
  id: string;
  messageIndex: number;
  timestamp: Date;
  messageCount: number;
};

const API_KEY_STORAGE_PREFIX = 'tbep:llm-api-key:';

function readStoredApiKey(provider: string): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(`${API_KEY_STORAGE_PREFIX}${provider}`) ?? '';
}

function writeStoredApiKey(provider: string, apiKey: string) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(`${API_KEY_STORAGE_PREFIX}${provider}`, apiKey);
}

function removeStoredApiKey(provider: string) {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(`${API_KEY_STORAGE_PREFIX}${provider}`);
}

export interface ChatBaseProps {
  onChatOpen?: (isOpen: boolean) => void;
  children?: (props: ChatBaseRenderProps) => React.ReactNode;
}

export interface ChatBaseRenderProps {
  // State
  model: string;

  // Chat data
  messages: ReturnType<typeof useChat>['messages'];
  status: ReturnType<typeof useChat>['status'];
  checkpoints: CheckpointType[];

  // Handlers
  handleSubmit: (message: PromptInputMessage) => Promise<void>;
  handleDeleteMessages: () => void;
  handleSubmitAction: () => void;
  setModel: (model: (typeof LLM_MODELS)[number]['id']) => void;
  regenerate: () => void;
  createCheckpoint: (messageIndex: number) => void;
  restoreToCheckpoint: (messageIndex: number) => void;

  // Components
  renderMessages: (alert?: { component: React.ReactNode; show: boolean }) => React.ReactNode;
  renderPromptInput: () => React.ReactNode;
}

export function ChatBase({ onChatOpen, children }: ChatBaseProps) {
  const [model, setModel] = React.useState<(typeof LLM_MODELS)[number]['id']>(LLM_MODELS[0].id);
  const [modelSelectorOpen, setModelSelectorOpen] = React.useState(false);
  const [apiDialogOpen, setApiDialogOpen] = React.useState(false);
  const [checkpoints, setCheckpoints] = React.useState<CheckpointType[]>([]);
  // API keys are stored per-provider (e.g. "openai") so switching models doesn't lose a previously entered key
  const [apiKeys, setApiKeys] = React.useState<Record<string, string>>({});
  const [pendingModelId, setPendingModelId] = React.useState<(typeof LLM_MODELS)[number]['id'] | null>(null);
  const [apiKeyInput, setApiKeyInput] = React.useState('');
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  // Load any previously saved API keys from this browser on mount
  React.useEffect(() => {
    const loaded: Record<string, string> = {};
    for (const m of LLM_MODELS) {
      const stored = readStoredApiKey(m.chefSlug);
      if (stored) loaded[m.chefSlug] = stored;
    }
    setApiKeys(loaded);
  }, []);

  const pendingModelData = LLM_MODELS.find(m => m.id === pendingModelId);

  const openApiKeyDialog = React.useCallback((modelId: (typeof LLM_MODELS)[number]['id']) => {
    const target = LLM_MODELS.find(m => m.id === modelId);
    if (!target) return;
    setPendingModelId(modelId);
    setApiKeyInput(apiKeys[target.chefSlug] ?? '');
    setModelSelectorOpen(false);
    setApiDialogOpen(true);
  }, [apiKeys]);

  const selectModel = React.useCallback((modelId: (typeof LLM_MODELS)[number]['id']) => {
    const target = LLM_MODELS.find(m => m.id === modelId);
    if (!target) return;
    if (target.requiresApiKey && !apiKeys[target.chefSlug]) {
      openApiKeyDialog(modelId);
      return;
    }
    setModel(modelId);
    setModelSelectorOpen(false);
  }, [apiKeys, openApiKeyDialog]);

  const handleSaveApiKey = () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      toast.error('API key required', {
        description: `Enter a valid ${pendingModelData?.chef ?? ''} API key to use this model.`,
      });
      return;
    }
    const provider = pendingModelData?.chefSlug;
    if (!provider) return;

    writeStoredApiKey(provider, trimmed);
    setApiKeys(prev => ({ ...prev, [provider]: trimmed }));
    if (pendingModelId) setModel(pendingModelId);
    setApiDialogOpen(false);
    setPendingModelId(null);
    toast.success('API key saved', { description: 'Your key is stored only in this browser.' });
  };

  const handleApiDialogOpenChange = (open: boolean) => {
    setApiDialogOpen(open);
    if (!open) setPendingModelId(null);
  };

  const handleDeleteApiKey = React.useCallback(() => {
    const provider = pendingModelData?.chefSlug;
    if (!provider) return;

    removeStoredApiKey(provider);
    setApiKeys(prev => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    setApiKeyInput('');

    // Fall back to the default (no-key) model if the removed key belonged to the active model
    setModel(current => {
      const currentModelData = LLM_MODELS.find(m => m.id === current);
      return currentModelData?.chefSlug === provider ? LLM_MODELS[0].id : current;
    });

    setApiDialogOpen(false);
    setPendingModelId(null);
    toast.success('API key removed');
  }, [pendingModelData]);

  // Generate unique IDs for Langfuse session tracking
  const sessionId = React.useMemo(() => generateSessionId(), []);

  const parseAnnotatedText = React.useCallback((text: string) => {
    const regex = /\[node:(.*?):(.*?)\]/g;
    const parts: Array<{ type: 'text'; value: string } | { type: 'node'; id: string; label: string }> = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    const sanitizeText = (value: string) =>
      value
        .replace(/\*\*/g, '')
        .replace(/\s*\|\s*\|\s*/g, '\n\n- ')
        .replace(/\s*\|\s*/g, ' - ');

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
  }, []);

  const focusNode = React.useCallback((rawNodeId: string, fallbackLabel?: string) => {
    const { sigmaInstance, geneNameToID } = useStore.getState();
    if (!sigmaInstance) {
      toast.error('Graph not loaded');
      return;
    }

    const graph = sigmaInstance.getGraph();
    const resolvedNodeId = graph.hasNode(rawNodeId)
      ? rawNodeId
      : geneNameToID.get(rawNodeId.toUpperCase()) || (fallbackLabel ? geneNameToID.get(fallbackLabel.toUpperCase()) : undefined);

    if (!resolvedNodeId || !graph.hasNode(resolvedNodeId)) {
      toast.error('Node not found in the current network');
      return;
    }

    graph.updateNodeAttributes(resolvedNodeId, (attrs) => ({
      ...attrs,
      highlighted: true,
      type: 'highlight',
      zIndex: 100,
    }));

    useStore.setState({
      selectedNodes: [
        {
          Gene_Name: (graph.getNodeAttribute(resolvedNodeId, 'label') as string) || fallbackLabel || resolvedNodeId,
          ID: resolvedNodeId,
          Description: (graph.getNodeAttribute(resolvedNodeId, 'description') as string) || '',
        },
      ],
    });

    const pos = sigmaInstance.getNodeDisplayData(resolvedNodeId);
    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
      sigmaInstance.getCamera().animate({ x: pos.x, y: pos.y, ratio: 0.5 }, { duration: 500 });
    }

    sigmaInstance.refresh();
  }, []);

  const { messages, setMessages, sendMessage, status, regenerate, stop, clearError } = useChat({
    transport: new DefaultChatTransport({
      api: `${llmApiBaseURL()}/chat`,
    }),
    onError(error) {
      toast.error('Failed to fetch response from LLM', {
        cancel: { label: 'Close', onClick() {} },
        description: error.message || 'LLM server is not responding. Please try again later.',
      });
    },
  });

  // Checkpoint management functions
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
      // Restore messages to checkpoint state
      setMessages(messages.slice(0, messageIndex + 1));
      // Remove checkpoints after this point
      setCheckpoints(prev => prev.filter(cp => cp.messageIndex <= messageIndex));
      toast.success('Checkpoint restored', {
        description: `Conversation restored to ${messageIndex + 1} messages`,
      });
    },
    [messages, setMessages],
  );

  const handleSubmit = async (message: PromptInputMessage) => {
    const hasText = Boolean(message.text);
    const hasAttachments = Boolean(message.files?.length);

    if (!(hasText || hasAttachments)) {
      return;
    }

    const selectedModelData = LLM_MODELS.find(m => m.id === model);
    if (selectedModelData?.requiresApiKey && !apiKeys[selectedModelData.chefSlug]) {
      openApiKeyDialog(model);
      toast.error('API key required', {
        description: `Add your ${selectedModelData.chef} API key to use ${selectedModelData.name}.`,
      });
      return;
    }

    onChatOpen?.(true);

    // Extract network graph context from store
    const { diseaseName, selectedNodes, networkStatistics } = useStore.getState();
    const selectedNodeContext = selectedNodes?.map(node => ({
      id: node.ID,
      label: node.Gene_Name,
    })) ?? [];

    // Build body with optional network context
    const body: any = {
      model,
      sessionId,
      userId: getUserId(),
      apiKey: selectedModelData ? apiKeys[selectedModelData.chefSlug] || undefined : undefined,
    };
    if (diseaseName) body.diseaseName = diseaseName;
    if (networkStatistics && Object.keys(networkStatistics).length > 0) {
      body.networkStatistics = {
        totalNodes: networkStatistics.totalNodes,
        totalEdges: networkStatistics.totalEdges,
        avgDegree: networkStatistics.avgDegree,
        density: networkStatistics.density,
      };
    }
    if (selectedNodeContext.length > 0) body.selectedNodeContext = selectedNodeContext;
    
    sendMessage({ text: message.text }, { body });
  };

  const handleDeleteMessages = () => {
    setMessages([]);
    setCheckpoints([]);
    onChatOpen?.(false);
  };

  React.useEffect(() => {
    const lastMessage = messages[messages.length - 1];
    if (messages.length > 0 && lastMessage?.role === 'assistant' && status === 'submitted') {
      createCheckpoint(messages.length - 1);
    }
  }, [messages, status, createCheckpoint]);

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

                {message.parts.map((part, i) => {
                  switch (part.type) {
                    case 'text':
                      {
                        const parsed = parseAnnotatedText(part.text);

                      return (
                        <React.Fragment key={`${message.id}-${i}`}>
                          <Message from={message.role}>
                            <MessageContent className='!bg-transparent !text-gray-900 shadow-none'>
                              <div className='inline-block w-full text-base leading-relaxed whitespace-pre-wrap'>
                                {parsed.map((segment, segmentIndex) => {
                                  if (segment.type === 'text') {
                                    return (
                                      <MessageResponse
                                        key={`${message.id}-${i}-${segmentIndex}`}
                                        isAnimating={status === 'submitted' && message.role === 'assistant'}
                                      >
                                        {segment.value}
                                      </MessageResponse>
                                    );
                                  }

                                  return (
                                    <button
                                      key={`${message.id}-${i}-${segmentIndex}`}
                                      type='button'
                                      onClick={() => focusNode(segment.id, segment.label)}
                                      className='mx-1 inline-flex cursor-pointer rounded-full bg-blue-100 px-2 py-0.5 align-middle text-sm font-medium text-blue-700 transition hover:bg-blue-200'
                                    >
                                      {segment.label}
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
                          {message.role === 'assistant' && (
                            <MessageActions className='-mt-2 pl-10'>
                              {messages.length - 1 === messageIndex && (
                                <MessageAction onClick={() => regenerate()} label='Retry'>
                                  <RefreshCcwIcon className='size-3' />
                                </MessageAction>
                              )}
                              <MessageCopyAction text={part.text} />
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
                      );
                      }
                    case 'reasoning':
                      return (
                        <Reasoning
                          key={`${message.id}-${i}`}
                          className='w-full'
                          isStreaming={
                            status === 'streaming' &&
                            i === message.parts.length - 1 &&
                            message.id === messages.at(-1)?.id
                          }
                        >
                          <ReasoningTrigger />
                          <ReasoningContent>{part.text}</ReasoningContent>
                        </Reasoning>
                      );
                    case 'file':
                      return null;
                    default:
                      return null;
                  }
                })}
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
    const selectedModelData = LLM_MODELS.find(m => m.id === model);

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
              type="password"
              placeholder="Enter API key"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              onKeyDown={(e) => {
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
              <Button onClick={handleSaveApiKey}>Save &amp; Use Model</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <PromptInput globalDrop multiple onSubmit={handleSubmit}>
          <PromptInputAttachments>{attachment => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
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
              <ModelSelector onOpenChange={setModelSelectorOpen} open={modelSelectorOpen}>
                <ModelSelectorTrigger asChild>
                  <PromptInputButton>
                    {selectedModelData?.chefSlug && <ModelSelectorLogo provider={selectedModelData.chefSlug} />}
                    {selectedModelData && (
                      <ModelSelectorName className="flex items-center gap-1.5">
                        <span>{selectedModelData.name}</span>
                        {selectedModelData.isPremium && <CrownIcon className='size-3 text-green-600 dark:text-green-400' />}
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
                    {['NVIDIA', 'OpenAI'].map(chef => (
                      <ModelSelectorGroup heading={chef} key={chef}>
                        {LLM_MODELS.filter(m => m.chef === chef).map(m => (
                          <ModelSelectorItem
                            key={m.id}
                            onSelect={() => selectModel(m.id)}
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
                              {m.providers.map(provider => (
                                <ModelSelectorLogo key={provider} provider={provider} />
                              ))}
                            </ModelSelectorLogoGroup>
                            {m.requiresApiKey && (
                              <button
                                type='button'
                                className='ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
                                title={apiKeys[m.chefSlug] ? 'Update API key' : 'API key required'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openApiKeyDialog(m.id);
                                }}
                              >
                                <KeyRoundIcon className={cn('size-3.5', !apiKeys[m.chefSlug] && 'text-amber-500')} />
                              </button>
                            )}
                            {model === m.id ? (
                              <CheckIcon className='ml-1 size-4' />
                            ) : (
                              <div className='ml-1 size-4' />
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
