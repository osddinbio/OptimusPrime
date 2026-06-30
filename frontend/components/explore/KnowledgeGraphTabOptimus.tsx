'use client';

import { ArrowRightIcon, DatabaseIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';

/**
 * KnowledgeGraphTab - Entry point for the live knowledge graph explorer.
 */
export function KnowledgeGraphTabOptimus() {
  const router = useRouter();

  return (
    <div className='space-y-6'>
      <div className='rounded-lg border border-teal-100 bg-white p-6 shadow-md'>
        <div className='flex flex-col gap-4 md:flex-row md:items-center md:justify-between'>
          <div>
            <h3 className='flex items-center gap-2 font-semibold text-lg text-teal-900'>
              <DatabaseIcon className='size-5' />
              Open Knowledge Graph Explorer
            </h3>
            <p className='mt-1 text-gray-600 text-sm'>
              Open the live knowledge graph workspace directly and explore the loaded OptimusKG data.
            </p>
          </div>
          <Button type='button' onClick={() =>window.open('/knowledge-graph-optimus', '_blank', 'noopener,noreferrer')} className='bg-teal-600 text-white hover:bg-teal-700'>
            Open KG
            <ArrowRightIcon className='size-4' />
          </Button>
        </div>
      </div>

    </div>
  );
}
