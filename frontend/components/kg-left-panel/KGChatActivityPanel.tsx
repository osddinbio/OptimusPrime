'use client';

import { ActivityIcon } from 'lucide-react';
import React from 'react';
import { useKGStore } from '@/lib/hooks';
import { ActivityTimeline, ExecutionPlan, ToolDrawer } from '../chat/ResearchAssistant';

/**
 * KGChatActivityPanel - Shows the KG chat's latest Activity Timeline, Execution Plan,
 * and Tool Details in the left sidebar (populated by KGChat via the KG store).
 */
export function KGChatActivityPanel() {
  const toolParts = useKGStore(state => state.chatToolParts);
  const plan = useKGStore(state => state.chatPlan);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const hasContent = toolParts.length > 0 || Boolean(plan);
  const wasEmpty = React.useRef(true);

  React.useEffect(() => {
    if (hasContent && wasEmpty.current) {
      containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    wasEmpty.current = !hasContent;
  }, [hasContent]);

  if (!hasContent) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className='mb-4 flex min-w-0 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white p-3 shadow-sm'
    >
      <div className='mb-2 flex items-center gap-2 px-0.5'>
        <ActivityIcon className='size-4 shrink-0 text-teal-600' />
        <h3 className='truncate text-sm font-bold text-gray-800 tracking-tight'>Chat Activity</h3>
      </div>
      <div className='min-w-0 space-y-1'>
        <ActivityTimeline toolParts={toolParts as any[]} />
        <ExecutionPlan plan={plan} toolParts={toolParts as any[]} />
        <ToolDrawer toolParts={toolParts as any[]} />
      </div>
    </div>
  );
}
