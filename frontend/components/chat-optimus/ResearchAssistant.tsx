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
  answer: 'Answer',
};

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
          {steps.map((step) => {
            const StatusIcon = stageStatusIcon(step);
            return (
              <li key={step.id} className='flex items-start gap-2 text-sm leading-snug'>
                <StatusIcon className={cn('mt-0.5 size-4 shrink-0', stageStatusClass(step))} />
                <span className='min-w-0'>
                  <span className='font-medium text-slate-900'>{STAGE_LABELS[step.stage] ?? step.stage}</span>
                  {step.stage === 'replanning' && (
                    <span className='ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800 uppercase tracking-wide'>
                      Replanning
                    </span>
                  )}
                  <span className='block text-slate-600'>{step.summary}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
