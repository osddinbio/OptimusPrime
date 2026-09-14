'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import {
  ArrowRightIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  CrownIcon,
  DatabaseIcon,
  KeyRoundIcon,
  Loader2Icon,
  MessageCircleIcon,
  RefreshCcwIcon,
  Trash2Icon,
  CopyIcon,
  LightbulbIcon,
} from 'lucide-react';
import Link from 'next/link';
import React from 'react';
import { toast } from 'sonner';
import { saveGraphAgentHandoffSnapshot } from '@/lib/graph-agent-handoff';
import type {
  ConversationGraphState,
  GraphAction,
  GraphAgentUIMessage,
  GraphEvidenceBundle,
} from '@/lib/graph-agent-types';
import { useLlmModelSelector } from '@/lib/hooks/use-llm-model-selector';
import { generateSessionId, getUserId } from '@/lib/langfuse-tracking';
import { clearPersistedKnowledgeGraph } from '@/lib/optimuskg';
import { cn, envURL, llmApiBaseURL } from '@/lib/utils';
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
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
  usePromptInputController,
} from '../ai-elements/prompt-input';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '../ai-elements/reasoning';

import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';

const DEFAULT_EXPLORE_MODEL_ID = 'openai:gpt-4.1-mini';

type CheckpointType = {
  id: string;
  messageIndex: number;
  timestamp: Date;
  messageCount: number;
};

type BiomedicalAnswerNode = {
  name: string;
  nodeType: string;
};

type BiomedicalAnswerPayload = {
  answer: string;
  entities: BiomedicalAnswerNode[];
  concepts: BiomedicalAnswerNode[];
  intent: {
    primaryGoal: string;
    focusNodeTypes: string[];
    preferredExpansionTypes: string[];
  };
};

type ExploreChatDataParts = {
  biomedicalAnswer: BiomedicalAnswerPayload;
};

type ExploreChatMessage = UIMessage<never, ExploreChatDataParts>;

type PreparedTopCandidate = {
  id: string;
  displayName: string;
  typeCode: string;
  typeName: string;
  score: number;
  matchedOn: string[];
  aliases: string[];
  sourceIds: string[];
  sourceNames: string[];
  resolutionStage: 'exact' | 'alias' | 'synonym' | 'identifier' | 'semantic';
};

type ExtractedAnswerNode = {
  id: string;
  name: string;
  originalName?: string;
  canonicalName?: string;
  suggestedNodeType: string;
  confidence: number;
  kind: 'entity' | 'concept';
  mentionCount?: number;
};

type ExploreIntent = {
  primaryGoal: string;
  focusNodeTypes: string[];
  preferredExpansionTypes: string[];
};

type ExplorePreparedCandidate = {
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
  resolutionStage: 'exact' | 'alias' | 'synonym' | 'identifier' | 'semantic';
  candidateStage:
    | 'exact-typed'
    | 'alias-typed'
    | 'synonym-typed'
    | 'identifier-typed'
    | 'exact-any'
    | 'alias-any'
    | 'synonym-any'
    | 'identifier-any'
    | 'semantic'
    | 'fuzzy-typed'
    | 'fuzzy-any';
  typeMatchesExpected: boolean;
  degree?: number;
  fuzzyScore?: number;
};

type ExploreCandidateGroup = {
  extractedItemId: string;
  extractedName: string;
  suggestedNodeType: string;
  kind: 'entity' | 'concept';
  candidates: ExplorePreparedCandidate[];
};

type ExploreAcceptedSeed = {
  extractedItemId: string;
  extractedName: string;
  originalName?: string;
  canonicalName?: string;
  kind: 'primary' | 'related';
  id: string;
  displayName: string;
  typeCode: string;
  typeName: string;
  score: number;
  confidence: number;
  matchedOn: string[];
  candidateStage: ExplorePreparedCandidate['candidateStage'];
  typeMatchesExpected: boolean;
  mentionCount?: number;
  seedScore?: number;
  degree?: number;
};

type ExploreRejectedItem = {
  extractedItemId: string;
  name: string;
  suggestedNodeType: string;
  reason: 'no_match' | 'below_threshold' | 'ambiguous' | 'deprioritized';
  detail: string;
};

type GraphBuildTelemetry = {
  biomedicalAnswer?: BiomedicalAnswerPayload;
  extractedEntities: ExtractedAnswerNode[];
  llmEntities?: Array<Record<string, unknown>>;
  canonicalEntities?: Array<Record<string, unknown>>;
  matchedEntities: Array<Record<string, unknown>>;
  candidateMatches?: Array<Record<string, unknown>>;
  primarySeeds: ExploreAcceptedSeed[];
  relatedCandidates: ExploreAcceptedSeed[];
  resolvedSeeds: ExploreAcceptedSeed[];
  survivingSeeds: ExploreAcceptedSeed[];
  droppedSeeds: ExploreAcceptedSeed[];
  selectedSeeds?: ExploreAcceptedSeed[];
  focusNodeTypes: string[];
  preferredExpansionTypes: string[];
  expansionCandidates: Array<Record<string, unknown>>;
  selectedExpansionNodes: Array<Record<string, unknown>>;
  finalNodeTypeDistribution: Array<Record<string, unknown>>;
  graphValidationResult: Record<string, unknown>;
  graphValidation?: Record<string, unknown>;
  entitiesRejected: number;
};

type PrepareNetworkResponse = {
  preparationId: string;
  sessionId: string;
  candidateCount: number;
  topCandidates: PreparedTopCandidate[];
  extractedItems: ExtractedAnswerNode[];
  intent: ExploreIntent;
  candidateGroups: ExploreCandidateGroup[];
  primarySeeds: ExploreAcceptedSeed[];
  relatedCandidates: ExploreAcceptedSeed[];
  acceptedSeeds: ExploreAcceptedSeed[];
  rejectedItems: ExploreRejectedItem[];
  telemetry: GraphBuildTelemetry;
};

type BuildNetworkResponse = {
  sessionId: string;
  preparationId: string;
  graphEvidence: GraphEvidenceBundle;
  graphActions: GraphAction[];
  graphState: ConversationGraphState;
  seedNodeIds: string[];
};

type AssistantNetworkState = {
  status: 'preparing' | 'ready' | 'empty' | 'error' | 'building' | 'built';
  query: string;
  answer: string;
  preparationId?: string;
  candidateCount: number;
  seedLabels: string[];
  extractedLabels: string[];
  debugData?: PrepareNetworkResponse;
  errorMessage?: string;
};

function JsonDebugBlock(props: { value: unknown }) {
  return (
    <pre className='overflow-x-auto rounded-lg border bg-slate-950 px-3 py-3 text-[11px] text-slate-100'>
      {JSON.stringify(props.value, null, 2)}
    </pre>
  );
}

function graphAgentApiBaseUrl() {
  const backendBase = process.env.NEXT_PUBLIC_BACKEND_URL;
  if (backendBase) {
    return envURL(backendBase);
  }

  const llmBase = llmApiBaseURL();
  return llmBase.replace(/\/llm$/, '');
}

function formatGraphAgentErrorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message?.trim() : '';
  if (!message) {
    return fallback;
  }

  if (message.startsWith('{') || message.includes('"statusCode":400') || message.includes('Validation failed')) {
    return fallback;
  }

  return message;
}

async function postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${graphAgentApiBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(responseText || `Request failed with status ${response.status}`);
  }

  return responseText.trim().length > 0 ? (JSON.parse(responseText) as T) : (null as T);
}

function extractMessageText(message: UIMessage) {
  return message.parts
    .filter((part): part is Extract<(typeof message.parts)[number], { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('\n')
    .trim();
}

function extractBiomedicalAnswer(message: ExploreChatMessage) {
  const dataPart = message.parts.find(
    (part): part is Extract<(typeof message.parts)[number], { type: 'data-biomedicalAnswer' }> =>
      part.type === 'data-biomedicalAnswer',
  );
  return dataPart?.data;
}

function findLatestUserQuery(messages: ExploreChatMessage[], assistantMessageId: string) {
  const assistantIndex = messages.findIndex(message => message.id === assistantMessageId);
  if (assistantIndex === -1) {
    return '';
  }

  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') {
      continue;
    }

    const text = extractMessageText(message);
    if (text.length > 0) {
      return text;
    }
  }

  return '';
}

function toGraphAgentMessages(
  messages: ExploreChatMessage[],
  assistantMessageId: string,
  payload: BuildNetworkResponse,
): GraphAgentUIMessage[] {
  return messages.map(message => {
    const parts = message.parts.filter(
      part => part.type === 'text' || part.type === 'file' || part.type === 'reasoning',
    );

    if (message.id !== assistantMessageId || message.role !== 'assistant') {
      return {
        ...message,
        parts,
      } as GraphAgentUIMessage;
    }

    return {
      ...message,
      parts: [
        ...parts,
        {
          type: 'data-graphEvidence',
          id: `graph-evidence-${payload.preparationId}`,
          data: payload.graphEvidence,
        },
        {
          type: 'data-graphActions',
          id: `graph-actions-${payload.preparationId}`,
          data: payload.graphActions,
        },
        {
          type: 'data-graphState',
          id: `graph-state-${payload.preparationId}`,
          data: {
            sessionId: payload.sessionId,
            state: payload.graphState,
          },
        },
      ],
    } as GraphAgentUIMessage;
  });
}

function PromptInputValueSync({ value }: { value: string }) {
  const controller = usePromptInputController();

  React.useEffect(() => {
    if (controller.textInput.value !== value) {
      controller.textInput.setInput(value);
    }
  }, [controller, value]);

  return null;
}

const EXPLORE_EXAMPLE_PROMPTS = [
  'What is the role of BRCA1 in breast cancer?',
  "Find proteins associated with Alzheimer's disease.",
  'Which pathways involve TP53?',
  'Show me the drug targets for type 2 diabetes.',
  'What genes and proteins are linked to Parkinson’s disease?',
  'Which drugs target EGFR and what cancers are they used for?',
  'Explore the relationship between APOE and Alzheimer’s disease.',
  'What pathways connect inflammation to rheumatoid arthritis?',
  'Find biomarkers associated with lung cancer.',
  'Which genes are involved in the COVID-19 immune response?',
];

export function ExploreKGChat() {
  const [isChatOpen, setIsChatOpen] = React.useState(false);
  const [draftText, setDraftText] = React.useState('');
  const [promptsDialogOpen, setPromptsDialogOpen] = React.useState(false);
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
    openApiKeyDialog,
    pendingModelData,
    selectedModelData,
    selectModel,
    setApiKeyInput,
    setModelSelectorOpen,
  } = useLlmModelSelector(DEFAULT_EXPLORE_MODEL_ID);
  const [checkpoints, setCheckpoints] = React.useState<CheckpointType[]>([]);
  const [networkByMessageId, setNetworkByMessageId] = React.useState<Record<string, AssistantNetworkState>>({});
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const preparedAssistantIds = React.useRef(new Set<string>());
  const buildPromises = React.useRef(new Map<string, Promise<BuildNetworkResponse>>());
  const messagesRef = React.useRef<ExploreChatMessage[]>([]);

  const sessionId = React.useMemo(() => generateSessionId(), []);

  const { messages, setMessages, sendMessage, status, regenerate, stop, clearError } = useChat<ExploreChatMessage>({
    transport: new DefaultChatTransport({
      api: `${llmApiBaseURL()}/explore-chat`,
    }),
    onError(error) {
      toast.error('Failed to fetch response from LLM', {
        cancel: { label: 'Close', onClick() {} },
        description: formatGraphAgentErrorMessage(error, 'LLM server is not responding. Please try again later.'),
      });
    },
  });

  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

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
      setMessages(messages.slice(0, messageIndex + 1));
      setCheckpoints(prev => prev.filter(cp => cp.messageIndex <= messageIndex));
      toast.success('Checkpoint restored', {
        description: `Conversation restored to ${messageIndex + 1} messages`,
      });
    },
    [messages, setMessages],
  );

  React.useEffect(() => {
    const lastMessage = messages[messages.length - 1];
    if (status !== 'ready' || lastMessage?.role !== 'assistant') {
      return;
    }

    if (checkpoints.some(checkpoint => checkpoint.messageIndex === messages.length - 1)) {
      return;
    }

    createCheckpoint(messages.length - 1);
  }, [checkpoints, createCheckpoint, messages, status]);

  const ensureBuiltNetwork = React.useCallback(
    (preparationId: string) => {
      const cached = buildPromises.current.get(preparationId);
      if (cached) {
        return cached;
      }

      const promise = postJson<BuildNetworkResponse>('/graph-agent/explore/build-network', {
        preparationId,
        sessionId,
      });
      buildPromises.current.set(preparationId, promise);
      // drop failures so a later click retries instead of replaying the error
      promise.catch(() => buildPromises.current.delete(preparationId));
      return promise;
    },
    [sessionId],
  );

  const prepareAnswerNetwork = React.useCallback(
    async (assistantMessageId: string, query: string, answer: string, biomedicalAnswer?: BiomedicalAnswerPayload) => {
      try {
        const payload = await postJson<PrepareNetworkResponse>('/graph-agent/explore/prepare-network', {
          model,
          sessionId,
          query,
          answer,
          biomedicalAnswer,
        });

        setNetworkByMessageId(prev => ({
          ...prev,
          [assistantMessageId]: {
            ...prev[assistantMessageId],
            status: payload.primarySeeds.length > 0 ? 'ready' : 'empty',
            preparationId: payload.preparationId,
            candidateCount: payload.candidateCount,
            seedLabels: payload.primarySeeds.map(candidate => candidate.displayName).slice(0, 4),
            extractedLabels: payload.extractedItems.map(node => node.name).slice(0, 4),
            debugData: payload,
            errorMessage: undefined,
          },
        }));

        if (payload.primarySeeds.length > 0) {
          // only the latest prepared answer stays preloaded
          buildPromises.current.clear();
          void ensureBuiltNetwork(payload.preparationId).catch(() => {});
        }
      } catch (error) {
        setNetworkByMessageId(prev => ({
          ...prev,
          [assistantMessageId]: {
            ...prev[assistantMessageId],
            status: 'error',
            errorMessage: formatGraphAgentErrorMessage(error, 'Failed to prepare network.'),
          },
        }));
      }
    },
    [ensureBuiltNetwork, model, sessionId],
  );

  React.useEffect(() => {
    if (status === 'submitted' || status === 'streaming' || status === 'error') {
      return;
    }

    const latestAssistant = [...messages].reverse().find(message => message.role === 'assistant');
    if (!latestAssistant || preparedAssistantIds.current.has(latestAssistant.id)) {
      return;
    }

    const biomedicalAnswer = extractBiomedicalAnswer(latestAssistant);
    const answer = biomedicalAnswer?.answer?.trim() || extractMessageText(latestAssistant);
    const query = findLatestUserQuery(messages, latestAssistant.id);
    if (answer.length === 0 || query.length === 0) {
      return;
    }

    preparedAssistantIds.current.add(latestAssistant.id);
    setNetworkByMessageId(prev => ({
      ...prev,
      [latestAssistant.id]: {
        status: 'preparing',
        query,
        answer,
        candidateCount: 0,
        seedLabels: [],
        extractedLabels: [],
        debugData: undefined,
      },
    }));
    void prepareAnswerNetwork(latestAssistant.id, query, answer, biomedicalAnswer);
  }, [messages, prepareAnswerNetwork, status]);

  const handleSubmit = async (message: PromptInputMessage) => {
    const hasText = Boolean(message.text);
    const hasAttachments = Boolean(message.files?.length);

    if (!(hasText || hasAttachments)) {
      return;
    }

    if (selectedModelData?.requiresApiKey && !apiKeys[selectedModelData.chefSlug]) {
      openApiKeyDialog(model);
      toast.error('API key required', {
        description: `Add your ${selectedModelData.chef} API key to use ${selectedModelData.name}.`,
      });
      return;
    }

    setIsChatOpen(true);
    sendMessage(
      { text: message.text, files: message.files },
      {
        body: {
          model,
          sessionId,
          userId: getUserId(),
          apiKey: selectedModelData ? apiKeys[selectedModelData.chefSlug] || undefined : undefined,
        },
      },
    );
  };

  const handleDeleteMessages = () => {
    setMessages([]);
    setCheckpoints([]);
    setNetworkByMessageId({});
    preparedAssistantIds.current.clear();
    buildPromises.current.clear();
    setIsChatOpen(false);
  };

  const handleSubmitAction = () => {
    if (status === 'submitted' || status === 'streaming') {
      stop();
    } else if (status === 'error') {
      setMessages(messages.slice(0, -1));
      clearError();
    }
  };

  const handleBuildNetwork = React.useCallback(
    async (assistantMessageId: string) => {
      const prepared = networkByMessageId[assistantMessageId];
      if (!prepared?.preparationId) {
        return;
      }

      const alreadyBuilt = prepared.status === 'built';

      setNetworkByMessageId(prev => ({
        ...prev,
        [assistantMessageId]: {
          ...prev[assistantMessageId],
          status: 'building',
          errorMessage: undefined,
        },
      }));

      try {
        const payload = await ensureBuiltNetwork(prepared.preparationId);

        await clearPersistedKnowledgeGraph();

        const graphMessages = toGraphAgentMessages(messagesRef.current, assistantMessageId, payload);
        saveGraphAgentHandoffSnapshot({
          createdAt: new Date().toISOString(),
          sourceRoute: '/explore',
          sessionId: payload.sessionId,
          model,
          messages: graphMessages,
        });

        window.open('/knowledge-graph-optimus', '_blank', 'noopener,noreferrer');

        // 'built' both re-enables the button and flips it to "View Network" for reopening
        setNetworkByMessageId(prev => ({
          ...prev,
          [assistantMessageId]: {
            ...prev[assistantMessageId],
            status: 'built',
            errorMessage: undefined,
          },
        }));
      } catch (error) {
        setNetworkByMessageId(prev => ({
          ...prev,
          [assistantMessageId]: {
            ...prev[assistantMessageId],
            status: alreadyBuilt ? 'built' : 'ready',
            errorMessage: formatGraphAgentErrorMessage(error, 'Failed to build network.'),
          },
        }));
        toast.error('Failed to build the knowledge graph', {
          cancel: { label: 'Close', onClick() {} },
          description: formatGraphAgentErrorMessage(error, 'Network construction failed.'),
        });
      }
    },
    [ensureBuiltNetwork, model, networkByMessageId],
  );

  const renderPreparedNetworkAction = (message: UIMessage) => {
    if (message.role !== 'assistant') {
      return null;
    }

    const prepared = networkByMessageId[message.id];
    if (!prepared) {
      return null;
    }

    if (prepared.status === 'preparing') {
      return (
        <div className='mt-2 ml-10 flex items-center gap-2 text-slate-500 text-xs'>
          <Loader2Icon className='size-3 animate-spin' />
          Preparing network candidates from the answer...
        </div>
      );
    }

    if (prepared.status === 'error') {
      return null;
    }

    if (prepared.status === 'empty') {
      const extractedSummary =
        prepared.extractedLabels.length > 0
          ? `Extracted: ${prepared.extractedLabels.join(', ')}.`
          : 'No graph-ready biomedical entities were extracted from this answer.';
      return (
        <div className='mt-2 ml-10 space-y-2 text-xs'>
          <div className='text-slate-500'>{extractedSummary}</div>
          {prepared.debugData && renderDebugPanel(prepared.debugData)}
        </div>
      );
    }

    const seedSummary =
      prepared.seedLabels.length > 0
        ? prepared.seedLabels.join(', ')
        : `${prepared.candidateCount} prepared candidate${prepared.candidateCount === 1 ? '' : 's'}`;

    return (
      <div className='mt-3 ml-10 space-y-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            type='button'
            onClick={() => void handleBuildNetwork(message.id)}
            disabled={prepared.status === 'building'}
            className='bg-sky-700 text-white hover:bg-sky-800'
          >
            {prepared.status === 'building' ? (
              <Loader2Icon className='size-4 animate-spin' />
            ) : (
              <DatabaseIcon className='size-4' />
            )}
            {prepared.status === 'building'
              ? 'Building Network'
              : prepared.status === 'built'
                ? 'View Network'
                : 'Build Network'}
            <ArrowRightIcon className='size-4' />
          </Button>
          <span className='text-slate-500 text-xs'>Prepared from {seedSummary}</span>
        </div>
        {prepared.debugData && renderDebugPanel(prepared.debugData)}
      </div>
    );
  };

  const renderDebugPanel = (payload: PrepareNetworkResponse) => {
    const candidateSearchResults = Object.fromEntries(
      payload.candidateGroups.map(group => [
        group.extractedName,
        group.candidates.map(candidate => ({
          label: candidate.displayName,
          type: candidate.typeName,
          score: candidate.confidence,
          stage: candidate.candidateStage,
          matchedOn: candidate.matchedOn,
        })),
      ]),
    );

    return (
      <Collapsible className='rounded-lg border border-slate-200/80 bg-slate-50'>
        <CollapsibleTrigger className='flex w-full items-center justify-between px-3 py-2 text-left text-slate-700 text-xs hover:bg-slate-100'>
          <span>Preparation Debug</span>
          <ChevronDownIcon className='size-4' />
        </CollapsibleTrigger>
        <CollapsibleContent className='space-y-3 border-slate-200 border-t px-3 py-3'>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>LLM Extracted</div>
            <JsonDebugBlock value={payload.extractedItems} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>Intent</div>
            <JsonDebugBlock value={payload.intent} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>
              Candidate Search Results
            </div>
            <JsonDebugBlock value={candidateSearchResults} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>Primary Seeds</div>
            <JsonDebugBlock value={payload.primarySeeds} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>Related Candidates</div>
            <JsonDebugBlock value={payload.relatedCandidates} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>Rejected Entities</div>
            <JsonDebugBlock value={payload.rejectedItems} />
          </div>
          <div className='space-y-1'>
            <div className='font-medium text-[11px] uppercase tracking-wide text-slate-500'>Graph Build Telemetry</div>
            <JsonDebugBlock value={payload.telemetry} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  };

  const renderMessages = () => (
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
                      .map((part, index) => (
                        <MessageAttachment key={`${message.id}-attachment-${index}`} data={part} />
                      ))}
                  </MessageAttachments>
                )}

                {message.parts.map((part, index) => {
                  switch (part.type) {
                    case 'text':
                      return (
                        <React.Fragment key={`${message.id}-${index}`}>
                          <Message from={message.role}>
                            <MessageContent className='shadow-md'>
                              <MessageResponse
                                isAnimating={
                                  status !== 'ready' &&
                                  message.role === 'assistant' &&
                                  message.id === messages.at(-1)?.id
                                }
                              >
                                {part.text}
                              </MessageResponse>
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
                          {message.role === 'assistant' && renderPreparedNetworkAction(message)}
                        </React.Fragment>
                      );
                    case 'reasoning':
                      return (
                        <Reasoning
                          key={`${message.id}-${index}`}
                          className='w-full'
                          isStreaming={
                            status === 'streaming' &&
                            index === message.parts.length - 1 &&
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
              <Button onClick={handleSaveApiKey}>Save &amp; Use Model</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={promptsDialogOpen} onOpenChange={setPromptsDialogOpen}>
          <DialogContent className='max-w-xl'>
            <DialogHeader>
              <DialogTitle>Example Prompts</DialogTitle>
              <DialogDescription>
                Not sure where to start? Try one of these example prompts to explore the knowledge graph.
              </DialogDescription>
            </DialogHeader>
            <div className='max-h-[60vh] overflow-y-auto pr-1'>
              <div className='flex flex-col gap-2'>
                {EXPLORE_EXAMPLE_PROMPTS.map((prompt, idx) => (
                  <div key={idx} className='flex items-center justify-between rounded-md border p-3 hover:bg-slate-50'>
                    <span className='text-sm text-slate-700'>{prompt}</span>
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      onClick={() => {
                        setDraftText(prompt);
                        setPromptsDialogOpen(false);
                        textareaRef.current?.focus();
                      }}
                      title='Copy to input'
                    >
                      <CopyIcon className='size-4' />
                      <span className='ml-1 hidden sm:inline'>Use</span>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
            <DialogFooter>
              <Button type='button' variant='outline' onClick={() => setPromptsDialogOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <PromptInputValueSync value={draftText} />
        <PromptInput globalDrop multiple onSubmit={handleSubmit} className='mx-2'>
          <PromptInputAttachments>{attachment => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
          <PromptInputBody>
            <PromptInputTextarea
              ref={textareaRef}
              disabled={status === 'error'}
              onChange={e => setDraftText(e.target.value)}
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools>
              <PromptInputButton type='button' onClick={() => setPromptsDialogOpen(true)} title='Example Prompts'>
                <LightbulbIcon className='size-4' />
                <span className='hidden sm:inline'>#Examples</span>
              </PromptInputButton>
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
                                  onClick={e => {
                                    e.stopPropagation();
                                    openApiKeyDialog(entry.id);
                                  }}
                                >
                                  <KeyRoundIcon
                                    className={cn('size-3.5', !apiKeys[entry.chefSlug] && 'text-amber-500')}
                                  />
                                </button>
                              )}
                              {model === entry.id ? (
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

  return (
    <>
      <div className='flex h-full min-h-0 flex-col overflow-hidden rounded-lg border p-4 shadow-md'>
        <div className='min-h-0 flex-1 overflow-hidden p-2'>
          {isChatOpen ? (
            <div className='fade-in animate-in flex h-full min-h-0 flex-col space-y-2 duration-200'>
              <div className='flex shrink-0 justify-between border-b pb-2'>
                Explore Assistant
                <button type='button' onClick={handleDeleteMessages} className='text-gray-500 hover:text-gray-700'>
                  <Trash2Icon className='size-5' />
                </button>
              </div>
              <div className='min-h-0 flex-1 overflow-hidden'>{renderMessages()}</div>
            </div>
          ) : (
            <div className='flex h-full min-h-0 flex-col items-center justify-center gap-2 text-center text-gray-400'>
              <MessageCircleIcon className='size-8' />
              <p className='font-medium text-gray-500 text-sm'>Chat with the agent</p>
              <p className='max-w-[220px] text-gray-400 text-xs'>
                Ask a question below to explore the knowledge graph.
              </p>
            </div>
          )}
        </div>
        <div className='mt-2 shrink-0'>{renderPromptInput()}</div>
        <div className='mt-2 shrink-0'>
          <center className='ml-0.5 text-gray-500 text-sm'>
            This AI assistant may occasionally generate incorrect or misleading information. We are not responsible for
            any decisions made based on the generated content. By using this service, you agree to our{' '}
            <Link href='/docs/terms-of-use' className='font-medium underline underline-offset-4 hover:text-primary'>
              Terms of Use
            </Link>{' '}
            and{' '}
            <Link href='/docs/privacy-policy' className='font-medium underline underline-offset-4 hover:text-primary'>
              Privacy Policy
            </Link>
            .
          </center>
        </div>
      </div>
    </>
  );
}
