'use client';

import type { ColumnDef } from '@tanstack/react-table';
import React from 'react';
import { toast } from 'sonner';
import { resolveOptimusNodesBulk, type OptimusSearchResult } from '@/lib/optimuskg';
import { distinct } from '@/lib/utils';
import { Button } from '../ui/button';
import { DataTable } from '../ui/data-table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Spinner } from '../ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { Textarea } from '../ui/textarea';

interface MatchedRow {
  input: string;
  id: string;
  displayName: string;
  typeName: string;
}

interface UnmatchedRow {
  input: string;
}

const matchedColumns: ColumnDef<MatchedRow>[] = [
  { accessorKey: 'input', header: 'Input' },
  { accessorKey: 'displayName', header: 'Display Name' },
  { accessorKey: 'id', header: 'Node ID' },
  { accessorKey: 'typeName', header: 'Type' },
];

const unmatchedColumns: ColumnDef<UnmatchedRow>[] = [{ accessorKey: 'input', header: 'Input' }];

interface SeedResolveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodeTypeFilter: string;
  working: boolean;
  onSubmit: (matches: OptimusSearchResult[]) => void;
}

export function SeedResolveDialog({ open, onOpenChange, nodeTypeFilter, working, onSubmit }: SeedResolveDialogProps) {
  const [rawText, setRawText] = React.useState('');
  const [resolving, setResolving] = React.useState(false);
  const [matched, setMatched] = React.useState<MatchedRow[]>([]);
  const [unmatched, setUnmatched] = React.useState<UnmatchedRow[]>([]);
  const [hasResolved, setHasResolved] = React.useState(false);

  async function handleResolve() {
    const tokens = distinct(
      rawText
        .split(/[,|\n]/)
        .map((token) => token.trim())
        .filter(Boolean),
    );

    if (tokens.length === 0) {
      toast.error('Paste at least one Node ID or name');
      return;
    }

    setResolving(true);
    try {
      const results = await resolveOptimusNodesBulk(tokens, nodeTypeFilter ? [nodeTypeFilter] : []);
      const matchedRows: MatchedRow[] = [];
      const unmatchedRows: UnmatchedRow[] = [];

      for (const result of results) {
        if (result.match) {
          matchedRows.push({
            input: result.query,
            id: result.match.id,
            displayName: result.match.displayName,
            typeName: result.match.typeName,
          });
        } else {
          unmatchedRows.push({ input: result.query });
        }
      }

      setMatched(matchedRows);
      setUnmatched(unmatchedRows);
      setHasResolved(true);
    } catch (error) {
      console.error(error);
      toast.error('Failed to resolve seed nodes', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setResolving(false);
    }
  }

  function handleSubmit() {
    if (matched.length === 0) {
      toast.error('No matched nodes to load');
      return;
    }

    const seenIds = new Set<string>();
    const seeds: OptimusSearchResult[] = [];
    for (const row of matched) {
      if (seenIds.has(row.id)) {
        continue;
      }
      seenIds.add(row.id);
      seeds.push({
        id: row.id,
        displayName: row.displayName,
        typeName: row.typeName,
        typeCode: row.typeName,
        matchedOn: ['bulk-resolve'],
      });
    }

    onSubmit(seeds);
    onOpenChange(false);
    setRawText('');
    setMatched([]);
    setUnmatched([]);
    setHasResolved(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='flex max-h-[85vh] max-w-2xl flex-col overflow-hidden'>
        <DialogHeader>
          <DialogTitle>Bulk Resolve Seed Nodes</DialogTitle>
          <DialogDescription>
            Paste a comma or newline-separated list of Node IDs or names, then resolve and review matches before
            loading the network.
          </DialogDescription>
        </DialogHeader>

        <div className='min-h-0 flex-1 overflow-y-auto'>
          {!hasResolved ? (
            <Textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder='ENSG00000142168, SOD1, ENSG00000185013, ...'
              className='field-sizing-fixed block h-64 max-h-64 w-full resize-none overflow-x-hidden overflow-y-auto text-xs'
              style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word' }}
            />
          ) : (
            <Tabs defaultValue='matched'>
              <TabsList>
                <TabsTrigger value='matched'>Matched ({matched.length})</TabsTrigger>
                <TabsTrigger value='unmatched'>Not Found ({unmatched.length})</TabsTrigger>
              </TabsList>
              <TabsContent value='matched'>
                <div className='max-h-[50vh] overflow-y-auto'>
                  <DataTable columns={matchedColumns} data={matched} filterColumnName='displayName' />
                </div>
              </TabsContent>
              <TabsContent value='unmatched'>
                <div className='max-h-[50vh] overflow-y-auto'>
                  <DataTable columns={unmatchedColumns} data={unmatched} filterColumnName='input' />
                </div>
              </TabsContent>
            </Tabs>
          )}
        </div>

        <DialogFooter className='shrink-0'>
          {hasResolved && (
            <Button
              type='button'
              variant='outline'
              onClick={() => {
                setHasResolved(false);
                setMatched([]);
                setUnmatched([]);
              }}
              disabled={resolving || working}
            >
              Back
            </Button>
          )}
          {!hasResolved ? (
            <Button type='button' onClick={() => void handleResolve()} disabled={resolving}>
              {resolving ? (
                <>
                  <Spinner size='small' />
                  <span className='ml-2'>Resolving...</span>
                </>
              ) : (
                'Resolve'
              )}
            </Button>
          ) : (
            <Button type='button' onClick={handleSubmit} disabled={working || matched.length === 0}>
              Submit
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
