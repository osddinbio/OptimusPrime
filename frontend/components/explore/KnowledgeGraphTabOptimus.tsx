'use client';

import { ArrowRightIcon, DatabaseIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * KnowledgeGraphTab - Entry point for the live knowledge graph explorer.
 */
export function KnowledgeGraphTabOptimus() {
  if (process.env.NEXT_PUBLIC_SHOW_OPTIMUS_KG !== 'true') {
    return null;
  }

  return (
    <Button
      type='button'
      onClick={() => window.open('/knowledge-graph-optimus', '_blank', 'noopener,noreferrer')}
      className='w-full justify-center gap-2 bg-teal-600 text-white hover:bg-teal-700'
    >
      <DatabaseIcon className='size-4' />
      Open Knowledge Graph Explorer
      <ArrowRightIcon className='size-4' />
    </Button>
  );
}
