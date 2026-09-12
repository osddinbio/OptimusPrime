'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { BookmarkIcon, BugIcon, CheckIcon, ChevronDownIcon, CrownIcon, KeyRoundIcon, LightbulbIcon, Loader2Icon, RefreshCcwIcon, CopyIcon } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import React from 'react';
import { toast } from 'sonner';
import { Streamdown } from 'streamdown';
import {
  clearGraphAgentHandoffSnapshot,
  loadGraphAgentHandoffSnapshot,
  saveGraphAgentHandoffSnapshot,
  type GraphAgentHandoffSnapshot,
} from '@/lib/graph-agent-handoff';
import type {
  GraphAction,
  GraphDebugStep,
  GraphAgentUIMessage,
  ConversationGraphState,
  GraphEvidenceBundle,
  GraphNetworkContext,
  GraphSelectionEdgeContext,
  GraphSelectionNodeContext,
} from '@/lib/graph-agent-types';
import { useLlmModelSelector } from '@/lib/hooks/use-llm-model-selector';
import { useKGStore } from '@/lib/hooks/use-kg-store';
import { generateSessionId, getUserId } from '@/lib/langfuse-tracking';
import {
  applyOptimusGraph,
  clearPreviewOptimusNode,
  focusOptimusNodes,
  highlightOptimusPath,
  previewOptimusNode,
} from '@/lib/optimuskg';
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
import { ActivityTimeline, ExecutionPlan } from './ResearchAssistant';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Input } from '../ui/input';

type CheckpointType = {
  id: string;
  messageIndex: number;
  timestamp: Date;
  messageCount: number;
};

type GraphAgentPart = GraphAgentUIMessage['parts'][number];
type GraphEvidencePart = { type: 'data-graphEvidence'; id?: string; data: GraphEvidenceBundle };
type GraphActionsPart = { type: 'data-graphActions'; id?: string; data: GraphAction[] };
type GraphStatePart = {
  type: 'data-graphState';
  id?: string;
  data: {
    sessionId: string;
    state: ConversationGraphState;
  };
};
type GraphDebugPart = { type: 'data-graphDebug'; id?: string; data: GraphDebugStep[] };

type GraphAgentDebugPayload = {
  query: string;
  model: string;
  sessionId: string;
  selectedNodeContext: GraphSelectionNodeContext[];
  selectedEdgeContext: GraphSelectionEdgeContext[];
  networkContext?: GraphNetworkContext;
  createdAt: string;
};

const GRAPH_AGENT_DEBUG_ENABLED = /^(1|true|yes|on)$/i.test(
  process.env.NEXT_PUBLIC_GRAPH_AGENT_DEBUG ?? '',
);

function formatGraphAgentErrorMessage(error: Error) {
  const message = error.message?.trim();
  if (!message) {
    return 'Graph agent server is not responding. Please try again later.';
  }

  if (message.startsWith('{') || message.includes('"statusCode":400') || message.includes('Validation failed')) {
    return 'Unable to process that graph agent request. Please try again.';
  }

  return message;
}

function sanitizeMessageParts(parts: GraphAgentPart[]): GraphAgentPart[] {
  return parts.filter((part) => part.type === 'text' || part.type === 'file');
}

function buildMinimalGraphAgentMessages(messages: GraphAgentUIMessage[]): GraphAgentUIMessage[] {
  const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user');

  if (!latestUserMessage) {
    return [];
  }

  return [
    {
      ...latestUserMessage,
      parts: sanitizeMessageParts(latestUserMessage.parts),
    },
  ];
}

function isGraphEvidencePart(part: GraphAgentPart): part is GraphEvidencePart {
  return part.type === 'data-graphEvidence';
}

function isGraphActionsPart(part: GraphAgentPart): part is GraphActionsPart {
  return part.type === 'data-graphActions';
}

function isGraphStatePart(part: GraphAgentPart): part is GraphStatePart {
  return part.type === 'data-graphState';
}

function isGraphDebugPart(part: GraphAgentPart): part is GraphDebugPart {
  return part.type === 'data-graphDebug';
}

function graphAgentApiBaseUrl() {
  const backendBase = process.env.NEXT_PUBLIC_BACKEND_URL;
  if (backendBase) {
    return envURL(backendBase);
  }

  const llmBase = llmApiBaseURL();
  return llmBase.replace(/\/llm$/, '');
}

export interface KGChatProps {
  onChatOpen?: (isOpen: boolean) => void;
  children?: (props: KGChatRenderProps) => React.ReactNode;
}

export interface KGChatRenderProps {
  model: string;
  messages: ReturnType<typeof useChat<GraphAgentUIMessage>>['messages'];
  status: ReturnType<typeof useChat<GraphAgentUIMessage>>['status'];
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
  renderDebugPanel: () => React.ReactNode;
}

function GraphEvidencePanel({ bundle }: { bundle: GraphEvidenceBundle }) {
  const confidence = Number.isFinite(bundle.confidence) ? bundle.confidence : 0;
  const confidenceLabel = bundle.confidenceLabel ?? 'low';
  const assessmentRationale =
    bundle.assessment?.rationale ??
    (bundle.warnings.length > 0
      ? bundle.warnings.join(' ')
      : bundle.insufficientEvidence
        ? 'Evidence is partial or insufficient for a fully grounded answer.'
        : 'Evidence was grounded from retrieved graph results.');

  return (
    <div className='mt-2 ml-10 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm shadow-sm'>
      <div className='flex items-center justify-between gap-2'>
        <span className='font-semibold text-slate-900'>Graph Evidence</span>
        {bundle.insufficientEvidence ? (
          <span className='rounded-full bg-amber-100 px-2 py-0.5 text-amber-800 text-xs'>Partial</span>
        ) : (
          <span className='rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800 text-xs'>Grounded</span>
        )}
      </div>

      <div className='mt-2 text-slate-700'>
        <span className='font-medium'>Confidence:</span>{' '}
        {confidenceLabel} ({Math.round(confidence * 100)}%)
      </div>

      {bundle.resolvedEntities.length > 0 && (
        <div className='mt-2 text-slate-700'>
          <span className='font-medium'>Resolved:</span>{' '}
          {bundle.resolvedEntities.map((entity) => `${entity.displayName} (${entity.typeName})`).join(', ')}
        </div>
      )}

      {bundle.items.length > 0 && (
        <div className='mt-3 space-y-2'>
          {bundle.items.slice(0, 6).map((item) => (
            <div key={item.id} className='rounded-md border border-slate-200 bg-white p-2'>
              <div className='font-medium text-slate-900'>{item.title}</div>
              <div className='whitespace-pre-wrap text-slate-600'>{item.summary}</div>
            </div>
          ))}
        </div>
      )}

      {bundle.warnings.length > 0 && (
        <div className='mt-3 rounded-md bg-amber-50 p-2 text-amber-900 text-xs'>
          {bundle.warnings.join(' ')}
        </div>
      )}

      <div className='mt-3 rounded-md bg-slate-100 p-2 text-slate-700 text-xs'>
        {assessmentRationale}
      </div>
    </div>
  );
}

function GraphActionsPanel({ actions }: { actions: GraphAction[] }) {
  if (actions.length === 0) {
    return null;
  }

  return (
    <div className='mt-2 ml-10 rounded-lg border border-slate-200 bg-white p-3 text-slate-700 text-sm shadow-sm'>
      <div className='font-semibold text-slate-900'>Graph Actions</div>
      <div className='mt-2 flex flex-wrap gap-2'>
        {actions.map((action) => (
          <span key={action.id} className='rounded-full bg-sky-100 px-2 py-0.5 text-sky-800 text-xs'>
            {action.type}
          </span>
        ))}
      </div>
    </div>
  );
}

type GraphEntityCandidate = {
  id: string;
  label: string;
  nodeType?: string;
};

function PromptInputValueSync({
  value,
}: {
  value: string;
}) {
  const controller = usePromptInputController();

  React.useEffect(() => {
    if (controller.textInput.value !== value) {
      controller.textInput.setInput(value);
    }
  }, [controller, value]);

  return null;
}

function collectGraphCandidates(
  message: GraphAgentUIMessage,
  sigmaInstance: ReturnType<typeof useKGStore.getState>['sigmaInstance'],
) {
  const graph = sigmaInstance?.getGraph();
  const evidencePart = message.parts.find((part): part is GraphEvidencePart => isGraphEvidencePart(part));
  const candidates = new Map<string, GraphEntityCandidate>();

  for (const entity of evidencePart?.data.resolvedEntities ?? []) {
    if (!graph?.hasNode(entity.id)) {
      continue;
    }
    candidates.set(entity.id, {
      id: entity.id,
      label: entity.displayName,
      nodeType: entity.typeName,
    });
  }

  if (graph && evidencePart) {
    for (const item of evidencePart.data.items) {
      for (const nodeId of item.nodeIds) {
        if (!graph.hasNode(nodeId)) {
          continue;
        }
        candidates.set(nodeId, {
          id: nodeId,
          label: String(graph.getNodeAttribute(nodeId, 'label') ?? nodeId),
          nodeType:
            String(graph.getNodeAttribute(nodeId, 'nodeType') ?? graph.getNodeAttribute(nodeId, 'typeCode') ?? '') ||
            undefined,
        });
      }
    }
  }

  if (graph) {
    for (const nodeId of graph.nodes()) {
      if (graph.getNodeAttribute(nodeId, 'hidden') === true) {
        continue;
      }

      const label = String(graph.getNodeAttribute(nodeId, 'label') ?? nodeId).trim();
      if (label.length < 3) {
        continue;
      }

      candidates.set(nodeId, {
        id: nodeId,
        label,
        nodeType:
          String(graph.getNodeAttribute(nodeId, 'nodeType') ?? graph.getNodeAttribute(nodeId, 'typeCode') ?? '') ||
          undefined,
      });
    }
  }

  return [...candidates.values()]
    .filter((candidate) => candidate.label.trim().length >= 3)
    .sort((a, b) => b.label.length - a.label.length || a.label.localeCompare(b.label))
    .slice(0, 600);
}

function findEntityMatchesInString(text: string, candidates: GraphEntityCandidate[]) {
  const matches: Array<{ start: number; end: number; candidate: GraphEntityCandidate }> = [];
  const lowerText = text.toLowerCase();
  let cursor = 0;

  while (cursor < text.length) {
    let bestMatch:
      | {
          start: number;
          end: number;
          candidate: GraphEntityCandidate;
        }
      | undefined;

    for (const candidate of candidates) {
      const index = lowerText.indexOf(candidate.label.toLowerCase(), cursor);
      if (index === -1) {
        continue;
      }

      if (
        !bestMatch ||
        index < bestMatch.start ||
        (index === bestMatch.start && candidate.label.length > bestMatch.candidate.label.length)
      ) {
        bestMatch = {
          start: index,
          end: index + candidate.label.length,
          candidate,
        };
      }
    }

    if (!bestMatch) {
      break;
    }

    matches.push(bestMatch);
    cursor = bestMatch.end;
  }

  return matches;
}

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

function splitHastTextNode(node: HastNode, candidates: GraphEntityCandidate[]): HastNode[] {
  const value = node.value ?? '';
  const matches = findEntityMatchesInString(value, candidates);
  if (matches.length === 0) {
    return [node];
  }

  const out: HastNode[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) {
      out.push({ type: 'text', value: value.slice(cursor, match.start) });
    }
    out.push({
      type: 'element',
      tagName: 'mark',
      properties: { 'data-entity-id': match.candidate.id, 'data-entity-label': match.candidate.label },
      children: [{ type: 'text', value: value.slice(match.start, match.end) }],
    });
    cursor = match.end;
  }
  if (cursor < value.length) {
    out.push({ type: 'text', value: value.slice(cursor) });
  }

  return out;
}

function walkAndHighlight(node: HastNode, candidates: GraphEntityCandidate[]): void {
  if (node.tagName === 'code' || node.tagName === 'pre' || node.tagName === 'a') {
    return;
  }
  if (!node.children) {
    return;
  }

  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') {
      return splitHastTextNode(child, candidates);
    }
    walkAndHighlight(child, candidates);
    return [child];
  });
}

function rehypeHighlightEntities(candidates: GraphEntityCandidate[]) {
  return (tree: HastNode) => {
    walkAndHighlight(tree, candidates);
  };
}

function GraphAwareText({
  text,
  message,
  sigmaInstance,
}: {
  text: string;
  message: GraphAgentUIMessage;
  sigmaInstance: ReturnType<typeof useKGStore.getState>['sigmaInstance'];
}) {
  const candidates = React.useMemo(() => collectGraphCandidates(message, sigmaInstance), [message, sigmaInstance]);

  const components = React.useMemo(
    () => ({
      mark: (props: React.PropsWithChildren<{ node?: HastNode } & Record<string, unknown>>) => {
        const entityId = (props.node?.properties?.['data-entity-id'] ?? props['data-entity-id']) as
          | string
          | undefined;

        return (
          <button
            type='button'
            className='inline rounded bg-sky-100 px-1 py-0.5 font-medium text-sky-900 underline-offset-2 hover:bg-sky-200 hover:underline'
            onMouseEnter={() => {
              if (!sigmaInstance || !entityId) return;
              previewOptimusNode(sigmaInstance, entityId);
            }}
            onMouseLeave={() => {
              if (!sigmaInstance || !entityId) return;
              clearPreviewOptimusNode(sigmaInstance, entityId);
            }}
            onClick={() => {
              if (!sigmaInstance || !entityId) return;
              focusOptimusNodes(sigmaInstance, [entityId]);
              useKGStore.getState().setGraphSelection({ nodeIds: [entityId], edgeIds: [] });
              useKGStore.getState().setInspectedNodeId(entityId);
            }}
          >
            {props.children}
          </button>
        );
      },
    }),
    [sigmaInstance],
  );

  if (candidates.length === 0) {
    return (
      <Streamdown className='size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0' isAnimating={false}>
        {text}
      </Streamdown>
    );
  }

  return (
    <Streamdown
      className='size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
      isAnimating={false}
      rehypePlugins={[[rehypeHighlightEntities, candidates]] as never}
      components={components as never}
    >
      {text}
    </Streamdown>
  );
}

function buildFollowUpSuggestions(params: {
  message: GraphAgentUIMessage;
  previousQueries: string[];
  liveContext: {
    selectedNodeContext: GraphSelectionNodeContext[];
    selectedEdgeContext: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
  };
}) {
  const evidencePart = params.message.parts.find((part): part is GraphEvidencePart => isGraphEvidencePart(part));
  if (!evidencePart) {
    return [];
  }

  const { bundle } = { bundle: evidencePart.data };
  if ((bundle.followUpSuggestions?.length ?? 0) > 0) {
    return bundle.followUpSuggestions ?? [];
  }
  const contextLabels = [
    ...params.liveContext.selectedNodeContext.map((node) => node.label),
    ...(params.liveContext.networkContext?.visibleNodeContext ?? []).slice(0, 12).map((node) => node.label),
    ...bundle.resolvedEntities.map((entity) => entity.displayName),
  ].filter((label, index, all) => label.trim().length > 0 && all.findIndex((candidate) => candidate === label) === index);
  const primaryLabels = contextLabels.slice(0, 3);
  const joinedPrimaryLabels = primaryLabels.join(', ');
  const primaryEntityType =
    bundle.resolvedEntities[0]?.typeName ??
    params.liveContext.selectedNodeContext[0]?.nodeType ??
    params.liveContext.networkContext?.topNodeTypes?.[0]?.type ??
    'entity';
  const resolvedTypes = new Set(bundle.resolvedEntities.map((entity) => entity.typeName.toLowerCase()));
  const planOps = new Set(bundle.plan.map((step) => step.operation));
  const suggestions: string[] = [];

  if (primaryLabels.length > 0) {
    suggestions.push(
      primaryLabels.length > 1
        ? `How are ${joinedPrimaryLabels} connected within the current network?`
        : `What is the local network neighborhood around ${primaryLabels[0]}?`,
    );
  }
  if (params.liveContext.selectedNodeContext.length > 1) {
    suggestions.push(
      `What pathways connect ${joinedPrimaryLabels || 'these selected nodes'}?`,
    );
  }
  if ([...resolvedTypes].some((type) => /gene|protein/.test(type)) || /gene|protein/i.test(primaryEntityType)) {
    suggestions.push(
      primaryLabels.length > 0
        ? `Which diseases are linked to ${joinedPrimaryLabels}?`
        : 'What diseases are associated with these genes?',
    );
    suggestions.push(
      primaryLabels.length > 0
        ? `Which approved drugs target pathways connected to ${joinedPrimaryLabels}?`
        : 'Which approved drugs target these proteins?',
    );
  }
  if ([...resolvedTypes].some((type) => /disease|phenotype|syndrome|disorder/.test(type)) || /disease|phenotype|syndrome|disorder/i.test(primaryEntityType)) {
    suggestions.push(
      primaryLabels.length > 0
        ? `Which genes are most central around ${joinedPrimaryLabels}?`
        : 'Which genes are most central to this disease module?',
    );
    suggestions.push(
      primaryLabels.length > 0
        ? `What pathways connect the entities surrounding ${joinedPrimaryLabels}?`
        : 'What pathways connect these disease-linked entities?',
    );
  }
  if (planOps.has('summarize-selected-nodes') || planOps.has('summarize-visible-subgraph')) {
    suggestions.push('Which nodes are the main hubs in this graph?');
    suggestions.push(
      primaryLabels.length > 0
        ? `Which adjacent nodes around ${joinedPrimaryLabels} would be most informative to expand next?`
        : 'Which adjacent regions of this network are most informative to expand next?',
    );
  }
  if (planOps.has('compare-nodes') || planOps.has('find-shared-pathways')) {
    suggestions.push(
      primaryLabels.length > 0
        ? `Which shared pathways or diseases best explain the overlap between ${joinedPrimaryLabels}?`
        : 'Which diseases share these biomarkers?',
    );
  }
  if (planOps.has('build-gene-network') || planOps.has('build-multi-entity-network') || planOps.has('expand-subgraph')) {
    suggestions.push(
      primaryLabels.length > 0
        ? `Which nearby pathways, drugs, or phenotypes should I add next around ${joinedPrimaryLabels}?`
        : 'Which nearby pathways, drugs, or phenotypes should I add next in this graph?',
    );
  }
  if (bundle.query.trim().length > 0) {
    suggestions.push(`What is the strongest biological interpretation of the network built for "${bundle.query}"?`);
  }

  return suggestions.filter((suggestion, index, all) => {
    const normalized = suggestion.trim().toLowerCase();
    return (
      normalized.length > 0 &&
      all.findIndex((candidate) => candidate.trim().toLowerCase() === normalized) === index &&
      !params.previousQueries.some((query) => query.trim().toLowerCase() === normalized)
    );
  }).slice(0, 3);
}

function ReasoningEvidenceDisclosure(props: {
  message: GraphAgentUIMessage;
  evidence: GraphEvidenceBundle | null;
  actions: GraphAction[];
  reasoningParts: string[];
  debugSteps: GraphDebugStep[];
}) {
  const { evidence, actions, reasoningParts, debugSteps } = props;
  if (!evidence && actions.length === 0 && reasoningParts.length === 0 && debugSteps.length === 0) {
    return null;
  }

  return (
    <Collapsible className='mt-2 ml-10 rounded-lg border border-slate-200 bg-white shadow-sm'>
      <CollapsibleTrigger className='flex w-full items-center justify-between px-3 py-2 text-left text-slate-700 text-sm'>
        <span className='font-medium'>Show Reasoning &amp; Evidence</span>
        <ChevronDownIcon className='size-4' />
      </CollapsibleTrigger>
      <CollapsibleContent className='space-y-2 border-t bg-slate-50 px-2 py-2'>
        {evidence && evidence.plan.length > 0 && (
          <ExecutionPlan plan={evidence.plan} debugSteps={debugSteps} className='mt-0 ml-0' />
        )}
        {debugSteps.length > 0 && <ActivityTimeline steps={debugSteps} className='mt-0 ml-0' />}
        {reasoningParts.length > 0 && (
          <div className='mb-2 rounded-md border border-slate-200 bg-white p-2'>
            <div className='mb-1 font-semibold text-slate-900 text-sm'>Reasoning</div>
            {reasoningParts.map((reasoning, index) => (
              <Reasoning key={`reasoning-${index}`} className='w-full'>
                <ReasoningTrigger />
                <ReasoningContent className='rounded-md border p-2 text-black'>{reasoning}</ReasoningContent>
              </Reasoning>
            ))}
          </div>
        )}
        {evidence && <GraphEvidencePanel bundle={evidence} />}
        {actions.length > 0 && <GraphActionsPanel actions={actions} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

function FollowUpSuggestions(props: {
  suggestions: string[];
  onPick: (suggestion: string) => void;
}) {
  if (props.suggestions.length === 0) {
    return null;
  }

  return (
    <div className='mt-2 ml-10 rounded-lg border border-slate-200 bg-white p-3 shadow-sm'>
      <div className='mb-2 flex items-center gap-2 font-semibold text-slate-900 text-sm'>
        <LightbulbIcon className='size-4 text-amber-500' />
        Suggested Follow-Up Questions
      </div>
      <div className='flex flex-wrap gap-2'>
        {props.suggestions.map((suggestion) => (
          <button
            key={suggestion}
            type='button'
            className='rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-sky-900 text-sm hover:bg-sky-100'
            onClick={() => props.onPick(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}

function DebugSection({
  title,
  value,
  tone = 'slate',
}: {
  title: string;
  value: React.ReactNode;
  tone?: 'slate' | 'amber' | 'emerald';
}) {
  const toneClass =
    tone === 'amber'
      ? 'border-amber-200 bg-amber-50'
      : tone === 'emerald'
        ? 'border-emerald-200 bg-emerald-50'
        : 'border-slate-200 bg-slate-50';

  return (
    <div className={`rounded-md border p-3 ${toneClass}`}>
      <div className='mb-1 font-medium text-slate-900 text-xs uppercase tracking-wide'>{title}</div>
      <div className='text-slate-700 text-sm'>{value}</div>
    </div>
  );
}

function DebugCode({ value }: { value: unknown }) {
  return (
    <pre className='max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-950 p-2 text-[11px] text-slate-100'>
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function graphDebugStatusClass(status: GraphDebugStep['status']) {
  if (status === 'success') {
    return 'border-emerald-200 bg-emerald-50';
  }
  if (status === 'warning') {
    return 'border-amber-200 bg-amber-50';
  }
  return 'border-slate-200 bg-slate-50';
}

function GraphDebugStepCard({ step }: { step: GraphDebugStep }) {
  return (
    <div className={`rounded-md border p-3 ${graphDebugStatusClass(step.status)}`}>
      <div className='flex items-start justify-between gap-2'>
        <div>
          <div className='font-medium text-slate-900 text-sm'>{step.title}</div>
          <div className='text-slate-500 text-[11px] uppercase tracking-wide'>{step.stage}</div>
        </div>
        <div className='text-slate-500 text-xs'>{new Date(step.createdAt).toLocaleTimeString()}</div>
      </div>
      <div className='mt-2 text-slate-700 text-sm'>{step.summary}</div>
      {step.llm?.used && step.llm.deductions.length > 0 && (
        <div className='mt-2 rounded-md border border-sky-200 bg-sky-50 p-2'>
          <div className='mb-1 flex items-center gap-1 font-medium text-sky-900 text-xs uppercase tracking-wide'>
            <LightbulbIcon className='size-3' />
            LLM Deductions ({step.llm.mode})
          </div>
          <ul className='space-y-1 text-sky-950 text-xs'>
            {step.llm.deductions.slice(0, 6).map((deduction, index) => (
              <li key={`${step.id}-deduction-${index}`}>{deduction}</li>
            ))}
          </ul>
        </div>
      )}
      {step.details && (
        <details className='mt-2'>
          <summary className='cursor-pointer text-slate-600 text-xs'>Details</summary>
          <div className='mt-2'>
            <DebugCode value={step.details} />
          </div>
        </details>
      )}
    </div>
  );
}

function GraphAgentDebugPanel(props: {
  liveContext: {
    selectedNodeContext: GraphSelectionNodeContext[];
    selectedEdgeContext: GraphSelectionEdgeContext[];
    networkContext?: GraphNetworkContext;
  };
  lastPayload: GraphAgentDebugPayload | null;
  latestEvidence: GraphEvidenceBundle | null;
  latestDebugSteps: GraphDebugStep[];
  latestGraphState: GraphStatePart['data'] | null;
  status: ReturnType<typeof useChat<GraphAgentUIMessage>>['status'];
}) {
  const { liveContext, lastPayload, latestEvidence, latestDebugSteps, latestGraphState, status } = props;
  const liveSummary = {
    selectedNodes: liveContext.selectedNodeContext.length,
    selectedEdges: liveContext.selectedEdgeContext.length,
    totalNodes: liveContext.networkContext?.totalNodes ?? 0,
    totalEdges: liveContext.networkContext?.totalEdges ?? 0,
  };
  const latestWarnings = latestEvidence?.warnings ?? [];
  const backendState = latestGraphState?.state;
  const llmDeductions = latestDebugSteps.flatMap((step) =>
    step.llm?.used
      ? step.llm.deductions.map((deduction) => ({
          id: `${step.id}-${deduction}`,
          stage: step.title,
          deduction,
        }))
      : [],
  );

  return (
    <aside className='flex h-full w-[360px] shrink-0 flex-col border-l bg-white'>
      <div className='flex items-center gap-2 border-b px-4 py-3'>
        <BugIcon className='size-4 text-slate-500' />
        <div>
          <div className='font-semibold text-sm text-slate-900'>Graph Agent Debug</div>
          <div className='text-slate-500 text-xs'>Live context, streamed execution steps, and LLM deductions</div>
        </div>
      </div>
      <div className='flex-1 space-y-3 overflow-y-auto p-3'>
        <DebugSection
          title='Live Context'
          tone={liveSummary.selectedNodes > 0 ? 'emerald' : 'amber'}
          value={
            <div className='space-y-1'>
              <div>Selected nodes: {liveSummary.selectedNodes}</div>
              <div>Selected edges: {liveSummary.selectedEdges}</div>
              <div>Visible network: {liveSummary.totalNodes} nodes / {liveSummary.totalEdges} edges</div>
            </div>
          }
        />
        <DebugSection
          title='Selected Nodes'
          value={
            liveContext.selectedNodeContext.length > 0 ? (
              <DebugCode value={liveContext.selectedNodeContext} />
            ) : (
              <span className='text-slate-500'>No nodes currently selected.</span>
            )
          }
        />
        <DebugSection
          title='Selected Edges'
          value={
            liveContext.selectedEdgeContext.length > 0 ? (
              <DebugCode value={liveContext.selectedEdgeContext} />
            ) : (
              <span className='text-slate-500'>No selected-edge context derived from the current selection.</span>
            )
          }
        />
        <DebugSection
          title='Network Context'
          value={
            liveContext.networkContext ? (
              <DebugCode value={liveContext.networkContext} />
            ) : (
              <span className='text-slate-500'>Sigma graph is not available yet.</span>
            )
          }
        />
        <DebugSection
          title='Last Sent Payload'
          tone={lastPayload ? 'emerald' : 'amber'}
          value={
            lastPayload ? (
              <DebugCode value={lastPayload} />
            ) : (
              <span className='text-slate-500'>No request has been sent in this session yet.</span>
            )
          }
        />
        <DebugSection
          title='Processing Steps'
          tone={latestDebugSteps.some((step) => step.status === 'warning') ? 'amber' : latestDebugSteps.length > 0 ? 'emerald' : 'slate'}
          value={
            latestDebugSteps.length > 0 ? (
              <div className='space-y-2'>
                {latestDebugSteps.map((step) => (
                  <GraphDebugStepCard key={step.id} step={step} />
                ))}
              </div>
            ) : (
              <span className='text-slate-500'>No streamed backend debug steps received yet.</span>
            )
          }
        />
        <DebugSection
          title='LLM Deductions'
          tone={llmDeductions.length > 0 ? 'emerald' : 'slate'}
          value={
            llmDeductions.length > 0 ? (
              <div className='space-y-2'>
                {llmDeductions.map((item) => (
                  <div key={item.id} className='rounded-md border border-sky-200 bg-sky-50 p-2'>
                    <div className='font-medium text-sky-900 text-xs uppercase tracking-wide'>{item.stage}</div>
                    <div className='mt-1 text-sky-950 text-sm'>{item.deduction}</div>
                  </div>
                ))}
              </div>
            ) : (
              <span className='text-slate-500'>No LLM-assisted deductions were emitted for the latest response.</span>
            )
          }
        />
        <DebugSection
          title='Latest Evidence'
          tone={latestEvidence?.insufficientEvidence ? 'amber' : latestEvidence ? 'emerald' : 'slate'}
          value={
            latestEvidence ? (
              <div className='space-y-2'>
                <div>Status: {latestEvidence.insufficientEvidence ? 'Partial / insufficient' : 'Grounded'}</div>
                <div>
                  Confidence: {latestEvidence.confidenceLabel ?? 'low'} ({Math.round((latestEvidence.confidence ?? 0) * 100)}%)
                </div>
                <div>Resolved entities: {latestEvidence.resolvedEntities.length}</div>
                <div>Evidence items: {latestEvidence.items.length}</div>
                <div>Plan steps: {latestEvidence.plan.length}</div>
                <div>Replan attempts: {latestEvidence.assessment?.replanAttempts ?? 0}</div>
                {latestWarnings.length > 0 && <DebugCode value={latestWarnings} />}
              </div>
            ) : (
              <span className='text-slate-500'>No graph evidence received yet.</span>
            )
          }
        />
        <DebugSection
          title='Latest Backend State'
          value={
            latestGraphState ? (
              <div className='space-y-2'>
                <div>Session: {latestGraphState.sessionId}</div>
                <div>Updated: {new Date(latestGraphState.state.updatedAt).toLocaleTimeString()}</div>
                <DebugCode
                  value={{
                    activeEntities: backendState?.activeEntities ?? [],
                    selectedNodeIds: backendState?.selectedNodeIds ?? [],
                    selectedEdgeIds: backendState?.selectedEdgeIds ?? [],
                    visibleNodeIds: backendState?.visibleNodeIds?.slice(0, 24) ?? [],
                    visibleEdgeIds: backendState?.visibleEdgeIds?.slice(0, 24) ?? [],
                    lastPlan: backendState?.lastPlan ?? [],
                  }}
                />
              </div>
            ) : (
              <span className='text-slate-500'>No backend graph state received yet.</span>
            )
          }
        />
        <DebugSection title='Chat Status' value={<div>{status}</div>} />
      </div>
    </aside>
  );
}

function buildGraphAgentContext(
  selectedNodes: string[],
  selectedEdges: string[],
  sigmaInstance: ReturnType<typeof useKGStore.getState>['sigmaInstance'],
) {
  const graph = sigmaInstance?.getGraph();
  const visibleNodeIds = graph ? graph.filterNodes((nodeId) => graph.getNodeAttribute(nodeId, 'hidden') !== true) : [];
  const visibleNodeIdSet = new Set(visibleNodeIds);
  const visibleEdgeIds = graph
    ? graph.filterEdges((edgeId) => {
        if (graph.getEdgeAttribute(edgeId, 'hidden') === true) {
          return false;
        }

        const source = graph.source(edgeId);
        const target = graph.target(edgeId);
        return visibleNodeIdSet.has(source) && visibleNodeIdSet.has(target);
      })
    : [];
  const validSelectedEdgeIds = (graph ? selectedEdges : []).filter((edgeId) => graph?.hasEdge(edgeId));
  const selectedNodeIdSet = new Set((graph ? selectedNodes.filter((nodeId) => graph.hasNode(nodeId)) : []) as string[]);
  validSelectedEdgeIds.forEach((edgeId) => {
    const source = graph?.source(edgeId);
    const target = graph?.target(edgeId);
    if (source && graph?.hasNode(source)) {
      selectedNodeIdSet.add(source);
    }
    if (target && graph?.hasNode(target)) {
      selectedNodeIdSet.add(target);
    }
  });
  const validSelectedNodeIds = [...selectedNodeIdSet];

  const selectedNodeContext: GraphSelectionNodeContext[] = validSelectedNodeIds.map((nodeId) => {
    const label = graph?.hasNode(nodeId) ? String(graph.getNodeAttribute(nodeId, 'label') ?? nodeId) : nodeId;
    const nodeType =
      String(
        graph?.hasNode(nodeId)
          ? graph.getNodeAttribute(nodeId, 'nodeType') ?? graph.getNodeAttribute(nodeId, 'typeCode') ?? ''
          : '',
      ) ||
      undefined;
    return { id: nodeId, label, nodeType };
  });
  const selectedEdgeContext: GraphSelectionEdgeContext[] = validSelectedEdgeIds
    .slice(0, 128)
    .map((edgeId) => ({
      id: edgeId,
      source: graph!.source(edgeId),
      target: graph!.target(edgeId),
      relation:
        typeof graph!.getEdgeAttribute(edgeId, 'relation') === 'string'
          ? graph!.getEdgeAttribute(edgeId, 'relation')
          : typeof graph!.getEdgeAttribute(edgeId, 'label') === 'string'
            ? graph!.getEdgeAttribute(edgeId, 'label')
            : undefined,
    }));

  const networkContext: GraphNetworkContext | undefined = graph
    ? {
        totalNodes: visibleNodeIds.length,
        totalEdges: visibleEdgeIds.length,
        selectedNodeIds: validSelectedNodeIds,
        selectedEdgeIds: validSelectedEdgeIds,
        visibleNodeIds,
        visibleEdgeIds,
        visibleNodeContext: visibleNodeIds.map((nodeId) => ({
            id: nodeId,
            label: String(graph.getNodeAttribute(nodeId, 'label') ?? nodeId),
            nodeType:
              String(graph.getNodeAttribute(nodeId, 'nodeType') ?? graph.getNodeAttribute(nodeId, 'typeCode') ?? '') ||
              undefined,
          })),
        topNodeTypes: (() => {
          const counts = new Map<string, number>();
          visibleNodeIds.forEach((nodeId) => {
            const nodeType = String(
              graph.getNodeAttribute(nodeId, 'nodeType') ?? graph.getNodeAttribute(nodeId, 'typeCode') ?? 'Entity',
            );
            counts.set(nodeType, (counts.get(nodeType) ?? 0) + 1);
          });

          return [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 12)
            .map(([type, count]) => ({ type, count }));
        })(),
      }
    : undefined;

  return {
    selectedNodeContext,
    selectedEdgeContext,
    networkContext,
  };
}

const EXAMPLE_PROMPTS = [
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

export function KGChat({ onChatOpen, children }: KGChatProps) {
  const router = useRouter();
  const pathname = usePathname();
  const isKnowledgeGraphRoute = pathname === '/knowledge-graph' || pathname === '/knowledge-graph-optimus';
  const [checkpoints, setCheckpoints] = React.useState<CheckpointType[]>([]);
  const [draftText, setDraftText] = React.useState('');
  const [promptsDialogOpen, setPromptsDialogOpen] = React.useState(false);
  const [handoffState, setHandoffState] = React.useState<null | { message: string }>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const processedActionIds = React.useRef<Set<string>>(new Set());
  const handoffTriggered = React.useRef(false);
  const restoredHandoffSnapshot = React.useRef(false);
  const pendingHandoffSnapshot = React.useRef<GraphAgentHandoffSnapshot | null>(null);
  const sigmaInstance = useKGStore((state) => state.sigmaInstance);
  const setGraphSelection = useKGStore((state) => state.setGraphSelection);
  const selectedNodes = useKGStore((state) => state.selectedNodes);
  const selectedEdges = useKGStore((state) => state.selectedEdges);
  const totalNodes = useKGStore((state) => state.networkStatistics.totalNodes);
  const totalEdges = useKGStore((state) => state.networkStatistics.totalEdges);
  const [lastDebugPayload, setLastDebugPayload] = React.useState<GraphAgentDebugPayload | null>(null);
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
    setModel,
    setModelSelectorOpen,
  } = useLlmModelSelector();

  const [sessionId, setSessionId] = React.useState(() => generateSessionId());
  const liveContext = React.useMemo(
    () => buildGraphAgentContext(selectedNodes, selectedEdges, sigmaInstance),
    [selectedNodes, selectedEdges, sigmaInstance, totalNodes, totalEdges],
  );

  const { messages, setMessages, sendMessage, status, regenerate, stop, clearError } = useChat<GraphAgentUIMessage>({
    transport: new DefaultChatTransport({
      api: `${graphAgentApiBaseUrl()}/graph-agent/chat`,
      prepareSendMessagesRequest({ body, messages }) {
        return {
          body: {
            ...body,
            messages: buildMinimalGraphAgentMessages(messages),
          },
        };
      },
    }),
    onError(error) {
      toast.error('Failed to fetch response from graph agent', {
        cancel: { label: 'Close', onClick() {} },
        description: formatGraphAgentErrorMessage(error),
      });
    },
  });

  React.useEffect(() => {
    if (restoredHandoffSnapshot.current || !isKnowledgeGraphRoute) {
      return;
    }

    restoredHandoffSnapshot.current = true;
    const snapshot = loadGraphAgentHandoffSnapshot();
    if (!snapshot) {
      return;
    }

    pendingHandoffSnapshot.current = snapshot;
    processedActionIds.current.clear();
    setSessionId(snapshot.sessionId);
    if (availableModels.some((candidate) => candidate.id === snapshot.model)) {
      setModel(snapshot.model);
    }
    setMessages(snapshot.messages);
    onChatOpen?.(true);
  }, [availableModels, isKnowledgeGraphRoute, onChatOpen, setMessages, setModel]);

  React.useEffect(() => {
    if (!isKnowledgeGraphRoute) {
      return;
    }

    const snapshot = pendingHandoffSnapshot.current;
    if (!snapshot) {
      return;
    }

    const hasHydratedMessages = messages.length >= snapshot.messages.length && snapshot.messages.length > 0;
    if (!hasHydratedMessages) {
      setMessages(snapshot.messages);
      return;
    }

    pendingHandoffSnapshot.current = null;
    clearGraphAgentHandoffSnapshot();
  }, [isKnowledgeGraphRoute, messages, setMessages]);
  const latestEvidence = React.useMemo(() => {
    for (const message of [...messages].reverse()) {
      for (const part of [...message.parts].reverse()) {
        if (isGraphEvidencePart(part)) {
          return part.data;
        }
      }
    }
    return null;
  }, [messages]);
  const latestDebugSteps = React.useMemo(() => {
    const latestAssistantMessage = [...messages]
      .reverse()
      .find((message) => message.role === 'assistant' && message.parts.some((part) => isGraphDebugPart(part)));

    if (!latestAssistantMessage) {
      return [];
    }

    return latestAssistantMessage.parts.flatMap((part) => (isGraphDebugPart(part) ? part.data : []));
  }, [messages]);
  const latestGraphState = React.useMemo(() => {
    for (const message of [...messages].reverse()) {
      for (const part of [...message.parts].reverse()) {
        if (isGraphStatePart(part)) {
          return part.data;
        }
      }
    }
    return null;
  }, [messages]);

  const handleSuggestionPick = React.useCallback((suggestion: string) => {
    setDraftText(suggestion);
    onChatOpen?.(true);
    window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(suggestion.length, suggestion.length);
    }, 0);
  }, [onChatOpen]);

  React.useEffect(() => {
    if (!sigmaInstance) {
      return;
    }

    const applyActions = async () => {
      for (const message of messages) {
        if (message.role !== 'assistant') {
          continue;
        }

        for (const part of message.parts) {
          if (!isGraphActionsPart(part)) {
            continue;
          }

          const actionBatchId = part.id ?? `${message.id}-graphActions`;
          if (processedActionIds.current.has(actionBatchId)) {
            continue;
          }

          processedActionIds.current.add(actionBatchId);

          for (const action of part.data) {
            if (action.type === 'load-subgraph') {
              await applyOptimusGraph(
                sigmaInstance,
                action.graph,
                action.mode,
                action.highlightNodeIds ?? [],
                action.focusMode ?? 'highlighted',
              );
              if ((action.highlightNodeIds ?? []).length > 0) {
                setGraphSelection({
                  nodeIds: action.highlightNodeIds ?? [],
                  edgeIds: [],
                });
              }
            } else if (action.type === 'highlight-path') {
              highlightOptimusPath(sigmaInstance, action.nodeIds, action.edgeIds);
              setGraphSelection({
                nodeIds: action.nodeIds,
                edgeIds: action.edgeIds,
              });
            } else if (action.type === 'focus-nodes') {
              focusOptimusNodes(sigmaInstance, action.nodeIds);
              setGraphSelection({
                nodeIds: action.nodeIds,
                edgeIds: [],
              });
            }
          }
        }
      }
    };

    void applyActions();
  }, [messages, setGraphSelection, sigmaInstance]);

  React.useEffect(() => {
    if (pathname !== '/explore' || handoffTriggered.current) {
      return;
    }
    if (status === 'submitted' || status === 'streaming') {
      return;
    }

    const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
    if (!latestAssistant) {
      return;
    }

    const actionsPart = [...latestAssistant.parts].reverse().find(isGraphActionsPart);
    const statePart = [...latestAssistant.parts].reverse().find(isGraphStatePart);
    if (!actionsPart || !statePart) {
      return;
    }

    const generatedGraphAction = actionsPart.data.find(
      (action) =>
        action.type === 'load-subgraph' &&
        (action.graph.nodes.length > 1 || action.graph.edges.length > 0),
    );
    if (!generatedGraphAction) {
      return;
    }

    handoffTriggered.current = true;
    saveGraphAgentHandoffSnapshot({
      createdAt: new Date().toISOString(),
      sourceRoute: '/explore',
      sessionId: statePart.data.sessionId || sessionId,
      model,
      messages,
    });
    setHandoffState({ message: 'Generating your graph...' });
    onChatOpen?.(true);

    const transitionTimeout = window.setTimeout(() => {
      router.push('/knowledge-graph');
    }, 180);

    return () => {
      window.clearTimeout(transitionTimeout);
    };
  }, [messages, model, onChatOpen, pathname, router, sessionId, status]);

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
    [messages, setMessages],
  );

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

    onChatOpen?.(true);
    const { selectedNodeContext, selectedEdgeContext, networkContext } = liveContext;
    setLastDebugPayload({
      query: message.text,
      model,
      sessionId,
      selectedNodeContext,
      selectedEdgeContext,
      networkContext,
      createdAt: new Date().toISOString(),
    });

    sendMessage(
      { text: message.text, files: message.files },
      {
        body: {
          model,
          sessionId,
          userId: getUserId(),
          apiKey: selectedModelData ? apiKeys[selectedModelData.chefSlug] || undefined : undefined,
          selectedNodeContext,
          selectedEdgeContext,
          networkContext,
        },
      },
    );
    setDraftText('');
  };

  const handleDeleteMessages = () => {
    setMessages([]);
    setCheckpoints([]);
    processedActionIds.current.clear();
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
          const hasTextPart = message.parts.some((part) => part.type === 'text');
          const evidencePart = message.parts.find((part): part is GraphEvidencePart => isGraphEvidencePart(part)) ?? null;
          const actionsPart = message.parts.find((part): part is GraphActionsPart => isGraphActionsPart(part)) ?? null;
          // Streaming updates may repeat a step in several data parts. The timeline
          // should show each activity only once, using its latest payload.
          const debugSteps = Array.from(
            message.parts
              .filter(isGraphDebugPart)
              .flatMap((part) => part.data)
              .reduce((stepsById, step) => stepsById.set(step.id, step), new Map<string, GraphDebugStep>())
              .values(),
          );
          const reasoningParts = message.parts
            .filter((part): part is Extract<GraphAgentPart, { type: 'reasoning' }> => part.type === 'reasoning')
            .map((part) => part.text);
          const previousQueries = messages
            .slice(0, messageIndex)
            .filter((candidate) => candidate.role === 'user')
            .flatMap((candidate) =>
              candidate.parts
                .filter((part): part is Extract<GraphAgentPart, { type: 'text' }> => part.type === 'text')
                .map((part) => part.text),
            );
          const suggestions =
            message.role === 'assistant'
              ? buildFollowUpSuggestions({
                  message,
                  previousQueries,
                  liveContext,
                })
              : [];
          const isAssistantDataOnlyMessage =
            message.role === 'assistant' &&
            !hasTextPart &&
            !hasAttachments &&
            debugSteps.length === 0 &&
            !evidencePart;
          const hasLaterAssistantText = messages.slice(messageIndex + 1).some(
            (candidate) =>
              candidate.role === 'assistant' && candidate.parts.some((part) => part.type === 'text' && part.text.trim()),
          );
          const isSupersededDebugMessage =
            message.role === 'assistant' &&
            !hasTextPart &&
            !hasAttachments &&
            debugSteps.length > 0 &&
            !evidencePart &&
            hasLaterAssistantText;

          if (isAssistantDataOnlyMessage || isSupersededDebugMessage) {
            return null;
          }

          return (
            <React.Fragment key={message.id}>
              <div className='fade-in slide-in-from-bottom-10 animate-in duration-300'>
                {/* Live progress while the agent is still working: no answer text yet, so this is
                    the only thing to show. Once text starts, the same data moves into the
                    collapsed "Show Reasoning & Evidence" section below instead of staying open
                    here too - otherwise it looks like the timeline repeats after the answer. */}
                {message.role === 'assistant' && !hasTextPart && debugSteps.length > 0 && (
                  <>
                    <ExecutionPlan plan={evidencePart?.data.plan ?? []} debugSteps={debugSteps} defaultOpen />
                    <ActivityTimeline steps={debugSteps} defaultOpen />
                  </>
                )}
                {hasAttachments && (
                  <MessageAttachments className='mb-2'>
                    {message.parts
                      .filter((part) => part.type === 'file')
                      .map((part, i) => (
                        <MessageAttachment key={`${message.id}-attachment-${i}`} data={part} />
                      ))}
                  </MessageAttachments>
                )}

                {message.parts.map((part, i) => {
                  switch (part.type) {
                    case 'text':
                      return (
                        <React.Fragment key={`${message.id}-${i}`}>
                          <Message from={message.role}>
                            <MessageContent
                              className={cn(
                                'border border-border/40 shadow-sm backdrop-blur-sm',
                                message.role === 'user' ? '!bg-primary/10 !text-foreground' : '!bg-secondary/55',
                              )}
                            >
                              {message.role === 'assistant' ? (
                                <GraphAwareText text={part.text} message={message} sigmaInstance={sigmaInstance} />
                              ) : (
                                <MessageResponse isAnimating={status === 'submitted'}>{part.text}</MessageResponse>
                              )}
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
                    case 'reasoning':
                      return null;
                    case 'file':
                      return null;
                    case 'data-graphEvidence':
                      return null;
                    case 'data-graphActions':
                      return null;
                    case 'data-graphDebug':
                      return null;
                    case 'data-graphState':
                      if (!isGraphStatePart(part)) {
                        return null;
                      }
                      return (
                        <div key={`${message.id}-${i}`} className='mt-2 ml-10 text-slate-500 text-xs'>
                          Session: {part.data.sessionId} • Updated {new Date(part.data.state.updatedAt).toLocaleTimeString()}
                        </div>
                      );
                    default:
                      return null;
                  }
                })}
                {/* Mirror of the live block above: exactly one of the two is mounted, so the
                    timeline never appears twice for the same message. */}
                {message.role === 'assistant' && hasTextPart && (
                  <>
                    <ReasoningEvidenceDisclosure
                      message={message}
                      evidence={evidencePart?.data ?? null}
                      actions={actionsPart?.data ?? []}
                      reasoningParts={reasoningParts}
                      debugSteps={debugSteps}
                    />
                    {/* <FollowUpSuggestions suggestions={suggestions} onPick={handleSuggestionPick} /> */}
                  </>
                )}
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
        {(status === 'submitted' || status === 'streaming') &&
          (() => {
            const lastMessage = messages.at(-1);
            const lastAssistantHasText =
              lastMessage?.role === 'assistant' && lastMessage.parts.some((part) => part.type === 'text');

            if (lastAssistantHasText) {
              return null;
            }

            return (
              <Message from='assistant'>
                <MessageContent className='border border-border/40 !bg-secondary/55 shadow-sm backdrop-blur-sm'>
                  <div className='flex items-center gap-2 text-slate-600 text-sm'>
                    <Loader2Icon className='size-4 animate-spin' />
                    <span>Thinking over the graph context...</span>
                  </div>
                </MessageContent>
                <MessageAvatar className='p-1 shadow' src='/image/logo.svg' name='AI' />
              </Message>
            );
          })()}
        {alert?.show && alert.component}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );

  const renderPromptInput = () => {
    const modelGroups = ['NVIDIA', 'OpenAI', ...new Set(availableModels.map((entry) => entry.chef))].filter(
      (chef, index, all) => all.indexOf(chef) === index && availableModels.some((entry) => entry.chef === chef),
    );

    return (
      <PromptInputProvider>
        <Dialog open={apiDialogOpen} onOpenChange={handleApiDialogOpenChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{pendingModelData?.chef ?? 'Provider'} API Key</DialogTitle>
              <DialogDescription>
                {pendingModelData
                  ? `An API key is required to use ${pendingModelData.name}. Your key is stored only in this browser and sent directly with your requests.`
                  : 'Please provide your API key to use this model.'}
              </DialogDescription>
            </DialogHeader>
            <Input
              type='password'
              placeholder='Enter API key'
              value={apiKeyInput}
              onChange={(event) => setApiKeyInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  handleSaveApiKey();
                }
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
                {EXAMPLE_PROMPTS.map((prompt, idx) => (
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
                      title='Use this prompt'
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
          <PromptInputAttachments>{(attachment) => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
          <PromptInputBody>
            <PromptInputTextarea
              ref={textareaRef}
              disabled={status === 'error'}
              onChange={(event) => setDraftText(event.target.value)}
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools>
              <PromptInputButton type='button' onClick={() => setPromptsDialogOpen(true)} title='Example Prompts'>
                <LightbulbIcon className='size-4' />
                <span>#Examples</span>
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
                    {modelGroups.map((chef) => (
                      <ModelSelectorGroup heading={chef} key={chef}>
                        {availableModels.filter((entry) => entry.chef === chef).map((entry) => (
                          <ModelSelectorItem
                            key={entry.id}
                            onSelect={() => selectModel(entry.id)}
                            value={entry.id}
                          >
                            <ModelSelectorLogo provider={entry.chefSlug} />
                            <ModelSelectorName>
                              <div className='flex items-center gap-1.5'>
                                <span>{entry.name}</span>
                                {entry.isPremium && <CrownIcon className='size-3 text-green-600 dark:text-green-400' />}
                              </div>
                            </ModelSelectorName>
                            <ModelSelectorLogoGroup>
                              {entry.providers.map((provider) => (
                                <ModelSelectorLogo key={provider} provider={provider} />
                              ))}
                            </ModelSelectorLogoGroup>
                            {entry.requiresApiKey && (
                              <button
                                type='button'
                                className='ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
                                title={apiKeys[entry.chefSlug] ? 'Update API key' : 'API key required'}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openApiKeyDialog(entry.id);
                                }}
                              >
                                <KeyRoundIcon className={cn('size-3.5', !apiKeys[entry.chefSlug] && 'text-amber-500')} />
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
            <PromptInputSubmit status={status} onClick={handleSubmitAction} />
          </PromptInputFooter>
        </PromptInput>
      </PromptInputProvider>
    );
  };

  const renderDebugPanel = () => {
    if (!GRAPH_AGENT_DEBUG_ENABLED) {
      return null;
    }

    return (
      <GraphAgentDebugPanel
        liveContext={liveContext}
        lastPayload={lastDebugPayload}
        latestEvidence={latestEvidence}
        latestDebugSteps={latestDebugSteps}
        latestGraphState={latestGraphState}
        status={status}
      />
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
          renderDebugPanel,
        })}
        {handoffState && (
          <div className='fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/65 backdrop-blur-sm'>
            <div className='flex min-w-[280px] flex-col items-center gap-3 rounded-2xl border border-sky-200/20 bg-slate-900 px-8 py-7 text-center text-white shadow-2xl'>
              <Loader2Icon className='size-8 animate-spin text-sky-300' />
              <div className='font-semibold text-lg'>Loading Knowledge Graph</div>
              <div className='text-sm text-slate-300'>{handoffState.message}</div>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
