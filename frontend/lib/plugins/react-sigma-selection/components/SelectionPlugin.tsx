'use client';

import { useSigma } from '@react-sigma/core';
import type { Quadtree } from 'd3-quadtree';
import type AbstractGraph from 'graphology-types';
import type { Attributes } from 'graphology-types';
import { useImperativeHandle, useRef, useState } from 'react';
import { createBoxSelectionHandlers } from '../createBoxSelectionHandlers';
import { createLassoSelectionHandlers } from '../createLassoSelectionHandlers';
import { buildSpatialIndex } from '../spatial-index';
import type {
  BoxSelectionState,
  LassoSelectionState,
  QuadtreeNodeData,
  SelectionEventHandlers,
  SelectionPluginConfig,
  SelectionPluginHandle,
} from '../types';

/**
 * SelectionPlugin - Orchestrates box and lasso selection for Sigma.js graphs
 * Provides imperative API for activating different selection modes
 */
export function SelectionPlugin(props: SelectionPluginConfig & { ref?: React.Ref<SelectionPluginHandle> }) {
  const { selectedNodeType = 'border', onSelectionChange, shouldIncludeNode, autoRegisterEvents = true, ref } = props;

  const sigma = useSigma<Attributes, Attributes>();
  const [activeMode, setActiveMode] = useState<'box' | 'lasso' | null>(null);
  const [_currentSelection, setCurrentSelection] = useState<string[]>([]);

  // Shared spatial index for both selection modes
  const spatialIndexRef = useRef<Quadtree<QuadtreeNodeData> | null>(null);

  // State refs for box selection
  const boxStateRef = useRef<BoxSelectionState>({
    isSelecting: false,
    selectionBox: null,
    selectedNodeIds: [],
    canvas: null,
    startPosition: null,
  });

  // State refs for lasso selection
  const lassoStateRef = useRef<LassoSelectionState>({
    isSelecting: false,
    lassoPath: [],
    canvas: null,
    startPosition: null,
  });

  const config: Required<SelectionPluginConfig> = {
    selectedNodeType,
    onSelectionChange,
    shouldIncludeNode: shouldIncludeNode || (() => true),
    autoRegisterEvents,
  };

  // The spatial index is only read while a box/lasso drag is in flight, so it is built on
  // mousedown (see getEventHandlers below) rather than rebuilt on every afterRender - the old
  // listener re-walked every node and re-built the quadtree on every frame of every pan, zoom
  // and layout tick, whether or not selection mode was even active.

  // Apply visual updates to selected nodes
  const applySelectionVisuals = (nodeIds: string[]) => {
    const graph = sigma.getGraph() as AbstractGraph<Attributes, Attributes>;

    // Clear previous selection visuals
    graph.updateEachNodeAttributes((_node, attrs) => {
      if (attrs.selectedByPlugin) {
        return {
          ...attrs,
          type: attrs.originalPluginType || 'circle',
          highlighted: false,
          selectedByPlugin: undefined,
          originalPluginType: undefined,
        };
      }
      return attrs;
    });

    // Apply new selection visuals
    for (const nodeId of nodeIds) {
      if (!graph.hasNode(nodeId)) continue;

      graph.updateNodeAttributes(nodeId, attrs => ({
        ...attrs,
        originalPluginType: attrs.type || 'circle',
        type: selectedNodeType,
        highlighted: true,
        selectedByPlugin: true,
      }));
    }

    sigma.refresh();
    setCurrentSelection(nodeIds);
  };

  // Expose imperative methods via ref
  useImperativeHandle(ref, () => ({
    activateBoxSelection: () => {
      setActiveMode('box');
      applySelectionVisuals([]);
      onSelectionChange([]);
    },

    activateLassoSelection: () => {
      setActiveMode('lasso');
      applySelectionVisuals([]);
      onSelectionChange([]);
    },

    clearSelection: () => {
      applySelectionVisuals([]);
      onSelectionChange([]);
    },

    deactivate: () => {
      setActiveMode(null);
      applySelectionVisuals([]);
      onSelectionChange([]);
    },

    isActive: () => {
      return activeMode !== null;
    },

    getEventHandlers: (): SelectionEventHandlers | null => {
      if (activeMode === null) return null;

      // Wrap onSelectionChange to apply visuals
      const wrappedConfig = {
        ...config,
        onSelectionChange: (nodeIds: string[]) => {
          applySelectionVisuals(nodeIds);
          config.onSelectionChange(nodeIds);
        },
      };

      const handlers =
        activeMode === 'box'
          ? createBoxSelectionHandlers(sigma, wrappedConfig, boxStateRef.current, spatialIndexRef)
          : activeMode === 'lasso'
            ? createLassoSelectionHandlers(sigma, wrappedConfig, lassoStateRef.current, spatialIndexRef)
            : null;

      if (!handlers) return null;

      // Build the quadtree once, at the start of the drag. Node positions do not change while a
      // selection drag is in flight (node dragging is disabled in selection mode), so one build
      // per drag is enough.
      return {
        ...handlers,
        mousedown: (e) => {
          spatialIndexRef.current = buildSpatialIndex(sigma.getGraph());
          handlers.mousedown(e);
        },
      };
    },
  }));

  // Note: When autoRegisterEvents is false, components don't render
  // Event handlers are accessed via getEventHandlers() method
  return null;
}
