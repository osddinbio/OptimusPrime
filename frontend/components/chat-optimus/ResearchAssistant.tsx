'use client';

import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import React from 'react';
import type { GraphDebugStep, RetrievalPlanStep } from '@/lib/graph-agent-types';
import { cn } from '@/lib/utils';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';

/**
 * Optimus's plan is already typed (RetrievalPlanStep[]), so a step is "done" once
 * its id shows up in a `retrieval` debug step's executed batch — no text-matching
 * heuristics needed, unlike the freeform-plan version in chat/ResearchAssistant.tsx.
 */
function completedStepIds(debugSteps: GraphDebugStep[]): Set<string> {
  const done = new Set<string>();
  for (const step of debugSteps) {
    if (step.stage !== 'retrieval') continue;
    const batch = step.details?.batchPlan;
    if (!Array.isArray(batch)) continue;
    for (const entry of batch) {
      if (entry && typeof entry === 'object' && 'id' in entry) {
        done.add(String((entry as { id: unknown }).id));
      }
    }
  }
  return done;
}

interface ExecutionPlanProps {
  plan: RetrievalPlanStep[];
  debugSteps: GraphDebugStep[];
  defaultOpen?: boolean;
  className?: string;
}

export function ExecutionPlan({ plan, debugSteps, defaultOpen = false, className }: ExecutionPlanProps) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen);
  if (plan.length === 0) return null;

  const done = completedStepIds(debugSteps);

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={setIsOpen}
      className={cn('mt-2 ml-10 min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm', className)}
    >
      <CollapsibleTrigger className='flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-slate-700 text-sm transition-colors hover:bg-slate-50'>
        <span className='flex items-center gap-2 font-medium'>
          {isOpen ? <ChevronDownIcon className='size-4' /> : <ChevronRightIcon className='size-4' />}
          Execution Plan ({plan.length} step{plan.length === 1 ? '' : 's'})
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className='border-t bg-slate-50 px-3 py-2'>
        <ul className='space-y-2'>
          {plan.map((step) => {
            const completed = done.has(step.id);
            return (
              <li key={step.id} className='flex items-start gap-2 text-sm leading-snug'>
                {completed ? (
                  <CheckCircle2Icon className='mt-0.5 size-4 shrink-0 text-emerald-600' />
                ) : (
                  <CircleIcon className='mt-0.5 size-4 shrink-0 text-slate-300' />
                )}
                <span className={cn('min-w-0', completed ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900')}>
                  {step.description}
                  <span className='ml-1.5 text-slate-400 text-xs'>({step.operation})</span>
                </span>
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function stageStatusIcon(step: GraphDebugStep) {
  if (step.stage === 'replanning') return RefreshCwIcon;
  if (step.status === 'warning') return TriangleAlertIcon;
  return CheckCircle2Icon;
}

function stageStatusClass(step: GraphDebugStep) {
  if (step.stage === 'replanning') return 'text-amber-600';
  if (step.status === 'warning') return 'text-amber-600';
  return 'text-emerald-600';
}

const STAGE_LABELS: Partial<Record<GraphDebugStep['stage'], string>> = {
  routing: 'Routing',
  'graph-context': 'Graph Context',
  decomposition: 'Decomposition',
  extraction: 'Entity Extraction',
  intent: 'Intent',
  resolution: 'Entity Resolution',
  clarification: 'Clarification',
  planning: 'Planning',
  retrieval: 'Retrieval',
  validation: 'Validation',
  replanning: 'Replanning',
  interpretation: 'Interpretation',
  'tool-call': 'Tool Call',
  answer: 'Answer',
};

/** string/number/boolean, or an array of them joined - mirrors reasoning-agent.service.ts's serializeMetadata. */
function flattenDetailValue(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    const primitives = value.filter(
      (entry): entry is string | number | boolean =>
        typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean',
    );
    return primitives.length > 0 ? primitives.slice(0, 5).map(String).join(', ') : undefined;
  }
  return undefined;
}

function flattenDetails(details: Record<string, unknown>): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(details)) {
    const flat = flattenDetailValue(value);
    if (flat !== undefined) {
      entries.push([key, flat]);
    }
  }
  return entries.slice(0, 8);
}

function ReplanDetails({ details }: { details: Record<string, unknown> }) {
  const replanSteps = Array.isArray(details.replan) ? details.replan : [];
  if (replanSteps.length === 0) return null;

  return (
    <div className='space-y-1.5'>
      {typeof details.rationale === 'string' && <p className='text-slate-500 italic'>{details.rationale}</p>}
      <ul className='space-y-1'>
        {replanSteps.map((entry, index) => {
          const rstep = entry as { id?: string; description?: string; operation?: string };
          return (
            <li key={rstep.id ?? index} className='flex items-start gap-1.5 text-slate-700'>
              <RefreshCwIcon className='mt-0.5 size-3 shrink-0 text-amber-500' />
              <span>
                {rstep.description ?? 'Additional retrieval step'}
                {rstep.operation && <span className='ml-1 text-slate-400'>({rstep.operation})</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RetrievalDetails({ details }: { details: Record<string, unknown> }) {
  const warnings = Array.isArray(details.warnings)
    ? details.warnings.filter((value): value is string => typeof value === 'string')
    : [];

  return (
    <div className='space-y-1'>
      {typeof details.evidenceCount === 'number' && <p>Evidence items collected: {details.evidenceCount}</p>}
      {warnings.map((warning, index) => (
        <p key={index} className='text-amber-700'>
          {warning}
        </p>
      ))}
    </div>
  );
}

function ValidationDetails({ details }: { details: Record<string, unknown> }) {
  const reasons = Array.isArray(details.reasons)
    ? details.reasons.filter((value): value is string => typeof value === 'string')
    : [];
  const repairHints = Array.isArray(details.repairHints)
    ? details.repairHints.filter((value): value is string => typeof value === 'string')
    : [];
  if (reasons.length === 0 && repairHints.length === 0) return null;

  return (
    <div className='space-y-1'>
      {reasons.map((reason, index) => (
        <p key={index}>{reason}</p>
      ))}
      {repairHints.length > 0 && <p className='text-slate-400'>Suggested next step: {repairHints.join(', ')}</p>}
    </div>
  );
}

function StepDetails({ step }: { step: GraphDebugStep }) {
  const details = step.details;
  if (!details) return null;

  const content =
    step.stage === 'replanning' ? (
      <ReplanDetails details={details} />
    ) : step.stage === 'retrieval' ? (
      <RetrievalDetails details={details} />
    ) : step.stage === 'validation' ? (
      <ValidationDetails details={details} />
    ) : (
      (() => {
        const entries = flattenDetails(details);
        if (entries.length === 0) return null;
        return (
          <dl className='space-y-0.5'>
            {entries.map(([key, value]) => (
              <div key={key} className='flex gap-1'>
                <dt className='shrink-0 font-medium text-slate-500'>{key}:</dt>
                <dd className='min-w-0 break-words'>{value}</dd>
              </div>
            ))}
          </dl>
        );
      })()
    );

  if (!content) return null;
  return <div className='mt-1.5 border-slate-200 border-t pl-6 pt-1.5 text-slate-600 text-xs'>{content}</div>;
}

function TimelineStepItem({ step }: { step: GraphDebugStep }) {
  const [isOpen, setIsOpen] = React.useState(false);
  const StatusIcon = stageStatusIcon(step);
  const hasDetails = Boolean(step.details && Object.keys(step.details).length > 0);

  return (
    <li className='text-sm leading-snug'>
      <button
        type='button'
        onClick={() => hasDetails && setIsOpen((prev) => !prev)}
        className={cn('flex w-full items-start gap-2 text-left', hasDetails ? 'cursor-pointer' : 'cursor-default')}
      >
        <StatusIcon className={cn('mt-0.5 size-4 shrink-0', stageStatusClass(step))} />
        <span className='min-w-0 flex-1'>
          <span className='font-medium text-slate-900'>{STAGE_LABELS[step.stage] ?? step.stage}</span>
          {step.stage === 'replanning' && (
            <span className='ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 uppercase tracking-wide'>
              Replanning
            </span>
          )}
          <span className='block text-slate-600'>{step.summary}</span>
        </span>
        {hasDetails &&
          (isOpen ? (
            <ChevronDownIcon className='mt-0.5 size-3.5 shrink-0 text-slate-400' />
          ) : (
            <ChevronRightIcon className='mt-0.5 size-3.5 shrink-0 text-slate-400' />
          ))}
      </button>
      {isOpen && <StepDetails step={step} />}
    </li>
  );
}

interface ActivityTimelineProps {
  steps: GraphDebugStep[];
  defaultOpen?: boolean;
  className?: string;
}

export function ActivityTimeline({ steps, defaultOpen = false, className }: ActivityTimelineProps) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen);
  if (steps.length === 0) return null;

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={setIsOpen}
      className={cn('mt-2 ml-10 min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm', className)}
    >
      <CollapsibleTrigger className='flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-slate-700 text-sm transition-colors hover:bg-slate-50'>
        <span className='flex items-center gap-2 font-medium'>
          {isOpen ? <ChevronDownIcon className='size-4' /> : <ChevronRightIcon className='size-4' />}
          Activity Timeline ({steps.length})
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className='border-t bg-slate-50 px-3 py-2'>
        <ul className='space-y-2'>
          {steps.map((step) => (
            <TimelineStepItem key={step.id} step={step} />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
