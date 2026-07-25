'use client';

import {
  ChevronDownIcon,
  ChevronUpIcon,
  DatabaseIcon,
  GitBranchPlusIcon,
  RouteIcon,
  SearchIcon,
  ShuffleIcon,
  Trash2Icon,
} from 'lucide-react';
import React from 'react';
import { toast } from 'sonner';
import { useKGStore } from '@/lib/hooks';
import {
  applyOptimusGraph,
  clearRenderedKnowledgeGraph,
  fetchOptimusExpansion,
  fetchOptimusNodeTypes,
  fetchOptimusShortestPath,
  fetchOptimusStats,
  fetchOptimusSubgraph,
  fetchRandomOptimusNode,
  highlightOptimusPath,
  resolveOptimusNodesBulk,
  searchOptimusNodes,
  type OptimusGraphStats,
  type OptimusSearchResult,
} from '@/lib/optimuskg';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { ScrollArea } from '../ui/scroll-area';
import { Spinner } from '../ui/spinner';
import { SeedResolveDialog } from './SeedResolveDialog';

type NetworkPresetKey = 'base' | 'expanded' | 'vast';

const NETWORK_PRESETS: Record<
  NetworkPresetKey,
  { label: string; description: string; radius: number; maxNodes: number; degreeLimit: number }
> = {
  base: {
    label: 'Base',
    description: 'Tight neighborhood, fast to load',
    radius: 1,
    maxNodes: 150,
    degreeLimit: 12,
  },
  expanded: {
    label: 'Expanded',
    description: 'Moderate multi-hop network',
    radius: 5,
    maxNodes: 500,
    degreeLimit: 18,
  },
  vast: {
    label: 'Vast',
    description: 'Large exploratory network',
    radius: 7,
    maxNodes: Number.MAX_SAFE_INTEGER,
    degreeLimit: Number.MAX_SAFE_INTEGER,
  },
};

function presetForSeedCount(_count: number): NetworkPresetKey {
  return 'vast';
}

export function OptimusGraphControls() {
  const sigmaInstance = useKGStore((state) => state.sigmaInstance);
  const selectedNodes = useKGStore((state) => state.selectedNodes);
  const [collapsed, setCollapsed] = React.useState(true);
  const [stats, setStats] = React.useState<OptimusGraphStats | null>(null);
  const [statsError, setStatsError] = React.useState<string | null>(null);
  const [statsLoading, setStatsLoading] = React.useState(false);
  const [nodeTypeOptions, setNodeTypeOptions] = React.useState<OptimusGraphStats['nodeTypes']>([]);
  const [selectedPreset, setSelectedPreset] = React.useState<NetworkPresetKey>('base');
  const [seedTypeFilter, setSeedTypeFilter] = React.useState('');
  const [bulkDialogOpen, setBulkDialogOpen] = React.useState(false);
  const [seedQuery, setSeedQuery] = React.useState('');
  const [seedSearchLoading, setSeedSearchLoading] = React.useState(false);
  const [seedSearchResults, setSeedSearchResults] = React.useState<OptimusSearchResult[]>([]);
  const [stagedSeeds, setStagedSeeds] = React.useState<OptimusSearchResult[]>([]);
  const [seedResolving, setSeedResolving] = React.useState(false);
  const [pathDepth, setPathDepth] = React.useState('6');
  const [pathSourceId, setPathSourceId] = React.useState('');
  const [pathTargetId, setPathTargetId] = React.useState('');
  const [pathSourceLoading, setPathSourceLoading] = React.useState(false);
  const [pathTargetLoading, setPathTargetLoading] = React.useState(false);
  const [pathSourceResults, setPathSourceResults] = React.useState<OptimusSearchResult[]>([]);
  const [pathTargetResults, setPathTargetResults] = React.useState<OptimusSearchResult[]>([]);
  const [working, setWorking] = React.useState(false);

  React.useEffect(() => {
    setStatsLoading(true);
    setStatsError(null);
    fetchOptimusStats()
      .then(setStats)
      .catch((error) => {
        console.error(error);
        setStatsError(error instanceof Error ? error.message : 'Unknown error');
      })
      .finally(() => {
        setStatsLoading(false);
      });
  }, []);

  React.useEffect(() => {
    fetchOptimusNodeTypes()
      .then(setNodeTypeOptions)
      .catch((error) => {
        console.error(error);
      });
  }, []);

  React.useEffect(() => {
    if (selectedNodes.length > 0) {
      setPathSourceId(selectedNodes[0]);
    }

    if (selectedNodes.length > 1) {
      setPathTargetId(selectedNodes[1]);
    } else if (selectedNodes.length <= 1) {
      setPathTargetId('');
    }
  }, [selectedNodes]);

  React.useEffect(() => {
    const trimmedQuery = seedQuery.trim();

    if (trimmedQuery.length < 2) {
      setSeedSearchResults([]);
      setSeedSearchLoading(false);
      return;
    }

    let cancelled = false;
    const timeout = window.setTimeout(() => {
      setSeedSearchLoading(true);
      searchOptimusNodes(trimmedQuery, 50, seedTypeFilter ? [seedTypeFilter] : [])
        .then((results) => {
          if (!cancelled) {
            setSeedSearchResults(results);
          }
        })
        .catch((error) => {
          console.error(error);
          if (!cancelled) {
            setSeedSearchResults([]);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setSeedSearchLoading(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [seedQuery, seedTypeFilter]);

  React.useEffect(() => {
    const trimmedQuery = pathSourceId.trim();

    if (trimmedQuery.length < 2) {
      setPathSourceResults([]);
      setPathSourceLoading(false);
      return;
    }

    let cancelled = false;
    const timeout = window.setTimeout(() => {
      setPathSourceLoading(true);
      searchOptimusNodes(trimmedQuery, 8)
        .then((results) => {
          if (!cancelled) {
            setPathSourceResults(results);
          }
        })
        .catch((error) => {
          console.error(error);
          if (!cancelled) {
            setPathSourceResults([]);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setPathSourceLoading(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [pathSourceId]);

  React.useEffect(() => {
    const trimmedQuery = pathTargetId.trim();

    if (trimmedQuery.length < 2) {
      setPathTargetResults([]);
      setPathTargetLoading(false);
      return;
    }

    let cancelled = false;
    const timeout = window.setTimeout(() => {
      setPathTargetLoading(true);
      searchOptimusNodes(trimmedQuery, 8)
        .then((results) => {
          if (!cancelled) {
            setPathTargetResults(results);
          }
        })
        .catch((error) => {
          console.error(error);
          if (!cancelled) {
            setPathTargetResults([]);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setPathTargetLoading(false);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [pathTargetId]);

  const activePreset = NETWORK_PRESETS[selectedPreset];
  const parsedPathDepth = React.useMemo(() => Math.max(1, Number.parseInt(pathDepth, 10) || 6), [pathDepth]);

  React.useEffect(() => {
    const currentOptions = useKGStore.getState().optimusQueryOptions;
    if (
      currentOptions.radius === activePreset.radius &&
      currentOptions.maxNodes === activePreset.maxNodes &&
      currentOptions.degreeLimit === activePreset.degreeLimit
    ) {
      return;
    }

    useKGStore.setState({
      optimusQueryOptions: {
        radius: activePreset.radius,
        maxNodes: activePreset.maxNodes,
        degreeLimit: activePreset.degreeLimit,
      },
    });
  }, [activePreset]);

  async function replaceWithSubgraph(nodeId: string) {
    if (!sigmaInstance) {
      toast.error('Graph renderer is not ready yet');
      return;
    }

    setWorking(true);
    try {
      const payload = await fetchOptimusSubgraph(nodeId, {
        radius: activePreset.radius,
        maxNodes: activePreset.maxNodes,
        degreeLimit: activePreset.degreeLimit,
      });

      await applyOptimusGraph(sigmaInstance, payload, 'replace', [nodeId]);
      toast.success('Loaded OptimusKG subgraph', {
        description: `${payload.nodes.length} nodes, ${payload.edges.length} edges`,
      });
    } catch (error) {
      console.error(error);
      toast.error('Failed to load OptimusKG subgraph', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function mergeExpansion(nodeIds: string[]) {
    if (!sigmaInstance) {
      toast.error('Graph renderer is not ready yet');
      return;
    }

    if (nodeIds.length === 0) {
      toast.error('Select or search at least one node to expand');
      return;
    }

    setWorking(true);
    try {
      const payload = await fetchOptimusExpansion(nodeIds, {
        hops: activePreset.radius,
        maxNodes: activePreset.maxNodes,
        degreeLimit: activePreset.degreeLimit,
      });

      await applyOptimusGraph(sigmaInstance, payload, 'merge', nodeIds);
      toast.success('Expanded OptimusKG graph', {
        description: `${payload.nodes.length} nodes, ${payload.edges.length} edges fetched`,
      });
    } catch (error) {
      console.error(error);
      toast.error('Failed to expand graph', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function seedNetworkFrom(nodeIds: string[]) {
    if (!sigmaInstance) {
      toast.error('Graph renderer is not ready yet');
      return;
    }

    if (nodeIds.length === 0) {
      toast.error('Add at least one seed node');
      return;
    }

    const seedPreset = NETWORK_PRESETS[presetForSeedCount(nodeIds.length)];

    setWorking(true);
    try {
      if (nodeIds.length === 1) {
        const payload = await fetchOptimusSubgraph(nodeIds[0], {
          radius: seedPreset.radius,
          maxNodes: seedPreset.maxNodes,
          degreeLimit: seedPreset.degreeLimit,
        });
        await applyOptimusGraph(sigmaInstance, payload, 'replace', nodeIds);
        toast.success('Seeded OptimusKG network', {
          description: `${payload.nodes.length} nodes, ${payload.edges.length} edges (${seedPreset.label} preset)`,
        });
        return;
      }

      const payload = await fetchOptimusExpansion(nodeIds, {
        hops: seedPreset.radius,
        maxNodes: seedPreset.maxNodes,
        degreeLimit: seedPreset.degreeLimit,
      });
      await applyOptimusGraph(sigmaInstance, payload, 'replace', nodeIds);
      toast.success('Seeded OptimusKG network', {
        description: `${payload.nodes.length} nodes, ${payload.edges.length} edges from ${nodeIds.length} seeds (${seedPreset.label} preset)`,
      });
    } catch (error) {
      console.error(error);
      toast.error('Failed to seed OptimusKG network', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function handleExpandSelected() {
    if (selectedNodes.length === 0) {
      toast.error('Select or search at least one node to expand');
      return;
    }

    await mergeExpansion(selectedNodes);
  }

  function mergeSeedResults(current: OptimusSearchResult[], incoming: OptimusSearchResult[]) {
    const merged = [...current];
    for (const result of incoming) {
      if (!merged.some((seed) => seed.id === result.id)) {
        merged.push(result);
      }
    }
    return merged;
  }

  function addSeedNode(result: OptimusSearchResult) {
    setStagedSeeds((current) => mergeSeedResults(current, [result]));
    setSeedQuery('');
    setSeedSearchResults([]);
  }

  function addAllSeedResults() {
    if (seedSearchResults.length === 0) {
      return;
    }
    setStagedSeeds((current) => mergeSeedResults(current, seedSearchResults));
    setSeedQuery('');
    setSeedSearchResults([]);
  }

  function removeSeedNode(nodeId: string) {
    setStagedSeeds((current) => current.filter((seed) => seed.id !== nodeId));
  }

  async function resolveSeedTokens(tokens: string[]): Promise<OptimusSearchResult[]> {
    const uniqueTokens = Array.from(new Set(tokens.map((token) => token.trim()).filter(Boolean)));

    let results: Array<{ query: string; match: OptimusSearchResult | null }> = [];
    try {
      results = await resolveOptimusNodesBulk(uniqueTokens, seedTypeFilter ? [seedTypeFilter] : []);
    } catch (error) {
      console.error(error);
    }

    const matchByToken = new Map(results.map((result) => [result.query, result.match]));

    return uniqueTokens.map(
      (token) =>
        matchByToken.get(token) ??
        ({
          id: token,
          typeCode: seedTypeFilter || '',
          typeName: seedTypeFilter || 'Unknown',
          displayName: token,
          matchedOn: [],
        } satisfies OptimusSearchResult),
    );
  }

  async function handleSeedSubmit() {
    const rawQuery = seedQuery.trim();
    let seeds = stagedSeeds;

    if (rawQuery) {
      setSeedResolving(true);
      try {
        const tokens = rawQuery.split(',');
        const resolved = await resolveSeedTokens(tokens);
        seeds = mergeSeedResults(stagedSeeds, resolved);
        setStagedSeeds(seeds);
        setSeedQuery('');
        setSeedSearchResults([]);
      } finally {
        setSeedResolving(false);
      }
    }

    if (seeds.length === 0) {
      toast.error('Add at least one seed node before pressing Enter');
      return;
    }

    await seedNetworkFrom(seeds.map((seed) => seed.id));
  }

  function highlightNodeInCurrentGraph(nodeId: string) {
    if (!sigmaInstance) {
      return false;
    }

    const graph = sigmaInstance.getGraph();
    if (!graph.hasNode(nodeId)) {
      return false;
    }

    useKGStore.setState({
      nodeSearchQuery: nodeId,
    });
    useKGStore.getState().setGraphSelection({ nodeIds: [nodeId], edgeIds: [] });
    sigmaInstance.refresh();
    return true;
  }

  async function handleRandomLoad() {
    setWorking(true);
    try {
      const node = await fetchRandomOptimusNode();
      if (!node) {
        toast.error('No OptimusKG nodes are available in Neo4j yet');
        return;
      }
      await replaceWithSubgraph(node.id);
    } catch (error) {
      console.error(error);
      toast.error('Failed to load a random OptimusKG neighborhood', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function handleClearNetwork() {
    if (!sigmaInstance) {
      toast.error('Graph renderer is not ready yet');
      return;
    }

    setWorking(true);
    try {
      await clearRenderedKnowledgeGraph(sigmaInstance);
      setSeedQuery('');
      setSeedSearchResults([]);
      setStagedSeeds([]);
      setPathSourceId('');
      setPathTargetId('');
      toast.success('Cleared the current knowledge graph');
    } catch (error) {
      console.error(error);
      toast.error('Failed to clear the current graph', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function loadPathBetween(sourceId: string, targetId: string) {
    if (!sigmaInstance) {
      toast.error('Graph renderer is not ready yet');
      return;
    }

    if (!sourceId || !targetId) {
      toast.error('Provide both source and target node IDs for path discovery');
      return;
    }

    setWorking(true);
    try {
      const response = await fetchOptimusShortestPath(sourceId.trim(), targetId.trim(), parsedPathDepth);
      if (!response.found) {
        return;
      }

      await applyOptimusGraph(
        sigmaInstance,
        response.graph,
        'merge',
        response.graph.nodes.map((node) => node.key),
      );
      highlightOptimusPath(
        sigmaInstance,
        response.graph.nodes.map((node) => node.key),
        response.graph.edges.map((edge) => edge.key),
      );
      toast.success('Loaded shortest path from OptimusKG', {
        description: `${response.graph.nodes.length} nodes, ${response.graph.edges.length} edges`,
      });
    } catch (error) {
      console.error(error);
      toast.error('Failed to load shortest path', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setWorking(false);
    }
  }

  async function handleLoadPath() {
    await loadPathBetween(pathSourceId, pathTargetId);
  }

  function handlePathNodeSelect(field: 'source' | 'target', result: OptimusSearchResult) {
    if (field === 'source') {
      setPathSourceId(result.id);
      setPathSourceResults([]);
      return;
    }

    setPathTargetId(result.id);
    setPathTargetResults([]);
  }

  function renderPathSearchResults(
    field: 'source' | 'target',
    results: OptimusSearchResult[],
    loading: boolean,
    currentValue: string,
  ) {
    if (currentValue.trim().length < 2) {
      return null;
    }

    return (
      <div className='rounded border border-gray-200 bg-white p-2'>
        {loading ? (
          <div className='flex items-center text-[11px] text-gray-500'>
            <Spinner size='small' />
            <span className='ml-2'>Searching nodes...</span>
          </div>
        ) : results.length > 0 ? (
          <ScrollArea className='h-24 [&_[data-slot=scroll-area-scrollbar]]:hidden'>
            <div className='space-y-1'>
              {results.map((result) => (
                <button
                  type='button'
                  key={`${field}-${result.id}`}
                  className='w-full rounded border border-gray-100 px-2 py-1 text-left text-[11px] transition hover:border-gray-200 hover:bg-gray-50'
                  onClick={() => handlePathNodeSelect(field, result)}
                >
                  <div className='truncate font-medium text-gray-900'>{result.displayName}</div>
                  <div className='truncate text-gray-500'>
                    {result.typeName} - {result.id}
                  </div>
                </button>
              ))}
            </div>
          </ScrollArea>
        ) : (
          <div className='text-[11px] text-gray-500'>No matching nodes found.</div>
        )}
      </div>
    );
  }

  return (
    <div className='mb-4 flex flex-col rounded-xl border border-gray-100 bg-white/95 p-4 shadow-md backdrop-blur-sm'>
      <div className='mb-3 flex items-start justify-between gap-2'>
        <div>
          <div className='flex items-center gap-2 font-bold text-gray-800 text-sm tracking-tight'>
            <DatabaseIcon className='size-4 text-gray-500' />
            OptimusKG Data
          </div>
        </div>
        <div className='flex items-center gap-2'>
          {(working || statsLoading) && <Spinner size='small' />}
          <Button
            type='button'
            size='icon'
            variant='ghost'
            className='size-7 transition-transform hover:scale-105 active:scale-95'
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronDownIcon className='size-4' /> : <ChevronUpIcon className='size-4' />}
          </Button>
        </div>
      </div>

      {!collapsed && stats && (
        <div className='mb-4 space-y-3'>
          <div className='grid grid-cols-2 gap-2'>
            <div className='rounded-lg border border-gray-100 bg-gradient-to-br from-gray-50 to-white px-3 py-2 shadow-xs transition-all hover:border-gray-200 hover:shadow-sm'>
              <div className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-0.5'>Nodes</div>
              <div className='text-sm font-bold text-gray-900'>{stats.nodeCount.toLocaleString()}</div>
            </div>
            <div className='rounded-lg border border-gray-100 bg-gradient-to-br from-gray-50 to-white px-3 py-2 shadow-xs transition-all hover:border-gray-200 hover:shadow-sm'>
              <div className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-0.5'>Edges</div>
              <div className='text-sm font-bold text-gray-900'>{stats.edgeCount.toLocaleString()}</div>
            </div>
            <div className='rounded-lg border border-gray-100 bg-gradient-to-br from-gray-50 to-white px-3 py-2 shadow-xs transition-all hover:border-gray-200 hover:shadow-sm'>
              <div className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-0.5'>Node Types</div>
              <div className='text-sm font-bold text-gray-900'>{stats.nodeTypes.length.toLocaleString()}</div>
            </div>
            <div className='rounded-lg border border-gray-100 bg-gradient-to-br from-gray-50 to-white px-3 py-2 shadow-xs transition-all hover:border-gray-200 hover:shadow-sm'>
              <div className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-0.5'>Relation Types</div>
              <div className='text-sm font-bold text-gray-900'>{stats.relationshipTypes.length.toLocaleString()}</div>
            </div>
          </div>

          <div className='rounded-xl border border-gray-100 bg-gray-50/50 p-3 shadow-xs'>
            <div className='mb-3 flex items-center justify-between'>
              <span className='font-bold text-gray-800 text-[11px] uppercase tracking-wider'>Node Type Breakdown</span>
              <span className='rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-gray-500 shadow-xs border border-gray-100'>{stats.nodeTypes.length}</span>
            </div>
            <ScrollArea className='h-28 [&_[data-slot=scroll-area-scrollbar]]:hidden'>
              <div className='space-y-1'>
                {stats.nodeTypes.map((nodeType) => (
                  <div key={`${nodeType.typeCode}-${nodeType.typeName}`} className='flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 transition-all hover:bg-white hover:border-gray-100 hover:shadow-xs'>
                    <div className='min-w-0 flex flex-col'>
                      <div className='truncate text-[11px] font-medium text-gray-900'>{nodeType.typeName}</div>
                      <div className='truncate text-[9px] uppercase tracking-wider text-gray-400'>{nodeType.typeCode}</div>
                    </div>
                    <div className='shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-700'>
                      {nodeType.count.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          </div>

          <div className='rounded-xl border border-gray-100 bg-gray-50/50 p-3 shadow-xs'>
            <div className='mb-3 flex items-center justify-between'>
              <span className='font-bold text-gray-800 text-[11px] uppercase tracking-wider'>Relationship Breakdown</span>
              <span className='rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-gray-500 shadow-xs border border-gray-100'>{stats.relationshipTypes.length}</span>
            </div>
            <ScrollArea className='h-24 [&_[data-slot=scroll-area-scrollbar]]:hidden'>
              <div className='space-y-1'>
                {stats.relationshipTypes.map((relation) => (
                  <div key={relation.relation} className='flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 transition-all hover:bg-white hover:border-gray-100 hover:shadow-xs'>
                    <div className='truncate text-[11px] font-medium text-gray-900'>{relation.relation}</div>
                    <div className='shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-700'>
                      {relation.count.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          </div>
        </div>
      )}

      {!collapsed && statsError && (
        <div className='mb-3 rounded border border-red-100 bg-red-50 px-2 py-1 text-[11px] text-red-700'>
          Stats unavailable: {statsError}
        </div>
      )}

      {(
        <>
      <div className='space-y-2 rounded border border-gray-200 bg-white p-3 shadow-sm'>
        <Label className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider'>Network Size</Label>
        <div className='grid grid-cols-3 gap-2'>
          {(Object.keys(NETWORK_PRESETS) as NetworkPresetKey[]).map((key) => {
            const preset = NETWORK_PRESETS[key];
            const active = selectedPreset === key;
            return (
              <button
                type='button'
                key={key}
                onClick={() => setSelectedPreset(key)}
                className={`min-w-0 rounded-lg border px-2 py-1.5 text-left transition ${
                  active
                    ? 'border-gray-800 bg-gray-900 text-white shadow-sm'
                    : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                }`}
              >
                <div className='truncate text-[11px] font-bold'>{preset.label}</div>
                <div className={`truncate text-[9px] leading-tight ${active ? 'text-gray-300' : 'text-gray-400'}`}>
                  {preset.description}
                </div>
              </button>
            );
          })}
        </div>
        <p className='text-[10px] text-gray-500 leading-tight'>
          {activePreset.label}: radius {activePreset.radius}, max nodes {activePreset.maxNodes.toLocaleString()},
          degree limit {activePreset.degreeLimit}.
        </p>
      </div>

      <div className='mt-3 flex flex-wrap gap-2'>
        <Button
          size='sm'
          className='flex-1 min-w-[70px] justify-center px-2 text-[11px]'
          onClick={handleRandomLoad}
          disabled={working}
        >
          <ShuffleIcon className='size-3 mr-1' />
          Random
        </Button>
        <Button
          size='sm'
          variant='outline'
          className='flex-1 min-w-[70px] justify-center px-2 text-[11px]'
          onClick={() => void handleExpandSelected()}
          disabled={working || selectedNodes.length === 0}
        >
          <GitBranchPlusIcon className='size-3 mr-1' />
          Expand
        </Button>
        <Button
          size='sm'
          variant='destructive'
          className='flex-1 min-w-[70px] justify-center px-2 text-[11px]'
          onClick={handleClearNetwork}
          disabled={working}
        >
          <Trash2Icon className='size-3 mr-1' />
          Clear
        </Button>
      </div>

      {selectedNodes.length === 2 && (
        <div className='mt-3 rounded border border-gray-200 bg-white px-3 py-2 text-[11px] text-gray-800'>
          <div className='font-medium'>Two nodes selected</div>
          <div className='mt-1 text-gray-500'>
            Suggestion: load the shortest path between <span className='font-medium'>{selectedNodes[0]}</span> and{' '}
            <span className='font-medium'>{selectedNodes[1]}</span>.
          </div>
          <Button
            size='sm'
            className='mt-2 h-7 px-2 text-[11px]'
            onClick={() => {
              setPathSourceId(selectedNodes[0]);
              setPathTargetId(selectedNodes[1]);
              void loadPathBetween(selectedNodes[0], selectedNodes[1]);
            }}
            disabled={working}
          >
            <RouteIcon className='size-3' />
            Load Suggested Path
          </Button>
        </div>
      )}

      <div className='mt-5 space-y-3 rounded border border-gray-200 bg-white p-3 shadow-sm'>
        <div className='flex items-center gap-2 font-semibold text-gray-800 text-[11px]'>
          <SearchIcon className='size-3 text-gray-600' />
          Seed Nodes
        </div>

        <div className='space-y-1'>
          <Label className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider'>Node Type</Label>
          <select
            value={seedTypeFilter}
            onChange={(e) => setSeedTypeFilter(e.target.value)}
            className='h-8 w-full rounded-md border border-gray-200 bg-transparent px-2 text-xs text-gray-700'
          >
            <option value=''>All types</option>
            {nodeTypeOptions.map((nodeType) => (
              <option key={nodeType.typeCode} value={nodeType.typeCode}>
                {nodeType.typeName}
              </option>
            ))}
          </select>
        </div>

        {stagedSeeds.length > 0 && (
          <div className='max-h-32 overflow-y-auto rounded border border-gray-100 bg-gray-50/50 p-1.5'>
            <div className='flex flex-wrap gap-1.5'>
              {stagedSeeds.map((seed) => (
                <span
                  key={seed.id}
                  className='inline-flex max-w-full items-center gap-1 rounded-full border border-gray-200 bg-gray-100 px-2 py-1 text-[11px] text-gray-800'
                >
                  <span className='max-w-40 truncate'>{seed.displayName}</span>
                  <button
                    type='button'
                    className='ml-0.5 shrink-0 text-gray-500 hover:text-gray-800'
                    onClick={() => removeSeedNode(seed.id)}
                    aria-label={`Remove ${seed.displayName}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        <Input
          value={seedQuery}
          onChange={(e) => setSeedQuery(e.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void handleSeedSubmit();
            }
          }}
          placeholder='Node ID or name, comma-separated (ENSG00000142168, SOD1, ...)'
          className='h-8 text-xs border-gray-200 bg-transparent w-full'
        />
        <p className='text-[10px] text-gray-500 leading-tight'>
          Search by Node ID or name, click a suggestion (or &quot;Select All&quot;) to stage it as a seed - or
          paste comma-separated Node IDs/names directly. Press Enter to build a network from your seed nodes.
          Network size is chosen automatically: up to 25 seeds uses Vast, up to 50 uses Expanded, more uses Base.
        </p>
      </div>

      {seedQuery.trim().length >= 2 && (
        <ScrollArea className='mt-2 h-36 rounded border border-gray-200 bg-white p-2 [&_[data-slot=scroll-area-scrollbar]]:hidden'>
          {seedSearchLoading ? (
            <div className='flex h-full items-center justify-center text-xs text-gray-500'>
              <Spinner size='small' />
              <span className='ml-2'>Searching OptimusKG...</span>
            </div>
          ) : seedSearchResults.length > 0 ? (
            <div className='space-y-2'>
              {seedSearchResults.length > 1 && (
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 w-full px-2 text-[11px]'
                  onClick={addAllSeedResults}
                  disabled={working}
                >
                  Select All ({seedSearchResults.length})
                </Button>
              )}
              {seedSearchResults.map((result) => (
                <div
                  key={result.id}
                  role='button'
                  tabIndex={0}
                  aria-disabled={working}
                  className='w-full cursor-pointer rounded border border-gray-100 bg-slate-50 p-2 text-left text-xs transition hover:border-gray-200 hover:bg-gray-50'
                  onClick={() => {
                    if (!working) {
                      addSeedNode(result);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (!working && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      addSeedNode(result);
                    }
                  }}
                >
                  <div className='font-medium text-gray-900'>{result.displayName}</div>
                  <div className='text-gray-500'>
                    {result.typeName} - {result.id}
                  </div>
                  {result.matchedOn.length > 0 && (
                    <div className='mt-1 text-[11px] text-gray-500'>Matched on: {result.matchedOn.join(', ')}</div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className='flex h-full items-center justify-center text-center text-xs text-gray-500'>
              No OptimusKG matches for &quot;{seedQuery.trim()}&quot;.
            </div>
          )}
        </ScrollArea>
      )}

      <div className='mt-2 flex flex-col gap-2'>
        <Button
          size='sm'
          className='w-full'
          onClick={() => void handleSeedSubmit()}
          disabled={working || seedResolving || (stagedSeeds.length === 0 && seedQuery.trim().length === 0)}
        >
          {seedResolving ? 'Resolving seeds...' : `Load Network from Seeds (${stagedSeeds.length})`}
        </Button>
        <Button
          size='sm'
          variant='outline'
          className='w-full'
          onClick={() => setBulkDialogOpen(true)}
          disabled={working}
        >
          Bulk Paste
        </Button>
      </div>

      <SeedResolveDialog
        open={bulkDialogOpen}
        onOpenChange={setBulkDialogOpen}
        nodeTypeFilter={seedTypeFilter}
        working={working}
        onSubmit={(matches) => {
          setStagedSeeds((current) => mergeSeedResults(current, matches));
          void seedNetworkFrom(mergeSeedResults(stagedSeeds, matches).map((seed) => seed.id));
        }}
      />

      {/* <div className='mt-4 space-y-3 rounded border border-gray-200 bg-white p-3 shadow-sm'>
        <div className='flex items-center gap-2 font-semibold text-gray-800 text-[11px]'>
          <RouteIcon className='size-3 text-gray-600' />
          Shortest Path
        </div>
        <div className='space-y-1'>
          <Label className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider block'>Source Node</Label>
          <Input
            value={pathSourceId}
            onChange={(e) => setPathSourceId(e.target.value)}
            placeholder='Search or paste source node ID'
            className='h-8 text-xs border-gray-200 bg-transparent w-full'
          />
          {renderPathSearchResults('source', pathSourceResults, pathSourceLoading, pathSourceId)}
        </div>
        <div className='space-y-1 mt-2'>
          <Label className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider block'>Target Node</Label>
          <Input
            value={pathTargetId}
            onChange={(e) => setPathTargetId(e.target.value)}
            placeholder='Search or paste target node ID'
            className='h-8 text-xs border-gray-200 bg-transparent w-full'
          />
          {renderPathSearchResults('target', pathTargetResults, pathTargetLoading, pathTargetId)}
        </div>
        <div className='flex flex-wrap gap-2 pt-2 items-end'>
          <div className='w-20'>
            <Label className='text-[10px] font-semibold text-gray-500 uppercase tracking-wider block mb-1'>Depth</Label>
            <Input
              value={pathDepth}
              onChange={(e) => setPathDepth(e.target.value)}
              placeholder='Max depth'
              className='h-8 text-xs border-gray-200 bg-transparent w-full'
            />
          </div>
          <Button size='sm' className='h-8 flex-1' onClick={handleLoadPath} disabled={working}>
            Load Path
          </Button>
        </div>
      </div> */}
        </>
      )}
    </div>
  );
}
