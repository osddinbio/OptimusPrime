'use client';
import { useSigma } from '@react-sigma/core';
import type EventEmitter from 'events';
import { useCallback, useEffect, useRef } from 'react';
import { useKGStore } from '@/lib/hooks';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';
import { resetOptimusViewport } from '@/lib/optimuskg';

/** Sigma refreshes per force-layout tick batch. */
const TICKS_PER_REFRESH = 8;

export function KGForceLayout() {
  const sigma = useSigma<NodeAttributes, EdgeAttributes>();
  const workerRef = useRef<Worker | null>(null);
  const settings = useKGStore(state => state.forceSettings);
  const defaultNodeSize = useKGStore(state => state.defaultNodeSize);
  const tickCountRef = useRef(0);
  const nodeIndexRef = useRef<Map<string, number>>(new Map());

  const handleWorkerMessage = useCallback(
    (event: MessageEvent) => {
      const { type, positions, ids } = event.data;
      const graph = sigma.getGraph();
      if (!graph) return;

      if (type === 'tick' && positions) {
        // positions arrives as a transferred Float32Array of [x0, y0, x1, y1, ...] matching the
        // id order the worker sent at init. One updateEachNodeAttributes pass beats 2 * V
        // setNodeAttribute calls, each of which emits a graphology event sigma has to observe.
        if (ids) {
          const nodeIds = ids as string[];
          const index = new Map<string, number>();
          for (let i = 0; i < nodeIds.length; i += 1) index.set(nodeIds[i], i);
          nodeIndexRef.current = index;
        }
        const indexById = nodeIndexRef.current;

        graph.updateEachNodeAttributes((node, attr) => {
          const index = indexById.get(node);
          if (index === undefined) return attr;
          attr.x = positions[index * 2];
          attr.y = positions[index * 2 + 1];
          return attr;
        });

        tickCountRef.current += 1;
        if (tickCountRef.current % TICKS_PER_REFRESH === 0) {
          // Must be a full refresh: skipIndexation also skips the WebGL program indexation, and
          // a layout tick is precisely the case where x/y changed. Halving the refresh rate
          // (4 -> 8 ticks) is the saving available here.
          sigma.refresh();
        }
      }

      if (type === 'end') {
        sigma.refresh();
        // Single camera fit, once the layout has settled. The old code re-fit on a 220ms debounce
        // throughout the whole run, so an animated camera restarted ~4x/second and fought any
        // pan or zoom the user attempted while waiting.
        resetOptimusViewport(sigma);
      }
    },
    [sigma],
  );

  // Initialize worker and simulation
  // biome-ignore lint/correctness/useExhaustiveDependencies: not needed
  useEffect(() => {
    const handleLoaded = () => {
      const graph = sigma.getGraph();
      tickCountRef.current = 0;
      nodeIndexRef.current = new Map();

      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      // Create worker
      workerRef.current = new Worker(new URL('../../lib/force-layout.worker.ts', import.meta.url), { type: 'module' });

      workerRef.current.onmessage = handleWorkerMessage;

      // Prepare data for worker
      const nodes = graph.mapNodes(node => ({ ID: node }));
      const edges = graph.mapEdges((_edge, _attr, source, target) => ({
        source,
        target,
      }));

      // Initialize simulation in worker
      workerRef.current.postMessage({
        type: 'init',
        nodes,
        edges,
        settings: {
          linkDistance: settings.linkDistance,
          chargeStrength: -200,
          collideRadius: defaultNodeSize * 8,
        },
      });

      // Update store with worker controls
      useKGStore.setState({
        forceWorker: {
          start() {
            workerRef.current?.postMessage({ type: 'start' });
          },
          stop() {
            workerRef.current?.postMessage({ type: 'stop' });
          },
        },
      });
      window.setTimeout(() => {
        resetOptimusViewport(sigma);
      }, 80);
    };

    (sigma as EventEmitter).on('loaded', handleLoaded);

    // Cleanup
    return () => {
      (sigma as EventEmitter).off('loaded', handleLoaded);
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [sigma, handleWorkerMessage]);

  // Update settings
  // biome-ignore lint/correctness/useExhaustiveDependencies: not needed
  useEffect(() => {
    if (!workerRef.current) return;

    workerRef.current.postMessage({
      type: 'updateSettings',
      settings: {
        linkDistance: settings.linkDistance,
        chargeStrength: -200,
        collideRadius: defaultNodeSize * 8,
      },
    });
  }, [settings]);

  return null;
}
