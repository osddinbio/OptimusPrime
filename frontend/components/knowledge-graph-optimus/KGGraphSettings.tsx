'use client';

import { useSetSettings, useSigma } from '@react-sigma/core';
import type EventEmitter from 'events';
import { useEffect, useRef, useState } from 'react';
import { FADED_EDGE_COLOR, HIGHLIGHTED_EDGE_COLOR } from '@/lib/data';
import { applySmartBorderTreatment, generateTypeColorMap, labelBudgetForNodeCount } from '@/lib/graph';
import { useKGStore } from '@/lib/hooks';
import type { EdgeAttributes, NodeAttributes } from '@/lib/interface';

const MAX_LABEL_LENGTH = 25;
// Fraction of nodes (by descending degree) whose labels stay visible without zooming in.
const TOP_LABEL_FRACTION = 0.15;

function truncateLabel(label: string | undefined) {
  if (!label) return label;
  return label.length > MAX_LABEL_LENGTH ? `${label.substring(0, MAX_LABEL_LENGTH)}...` : label;
}

/**
 * KnowledgeGraphSettings
 * Simplified settings for knowledge graph visualization
 * - Assigns x/y positions to nodes via nodeReducer
 * - Handles node/edge highlighting on hover
 */
export function KGGraphSettings({
  clickedNodesRef,
  highlightedNodesRef,
}: {
  clickedNodesRef?: React.RefObject<Set<string>>;
  highlightedNodesRef?: React.RefObject<Set<string>>;
}) {
  const sigma = useSigma<NodeAttributes, EdgeAttributes>();
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const setSettings = useSetSettings<NodeAttributes, EdgeAttributes>();
  const highlightNeighborNodes = useKGStore(state => state.highlightNeighborNodes);
  const graph = sigma.getGraph();

  // Track hovered node
  useEffect(() => {
    sigma.on('enterNode', e => setHoveredNode(e.node));
    sigma.on('leaveNode', () => setHoveredNode(null));
  }, [sigma]);

  const defaultLabelDensity = useKGStore(state => state.defaultLabelDensity);
  const defaultLabelThreshold = useKGStore(state => state.defaultLabelThreshold);

  // Highest-degree nodes (hubs) whose labels should stay visible by default, before the user
  // zooms in far enough to cross labelRenderedSizeThreshold.
  const topDegreeNodesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const computeTopDegreeNodes = () => {
      const g = sigma.getGraph();
      const nodeCount = Math.ceil(g.order * TOP_LABEL_FRACTION);
      const topNodes = g.nodes().sort((a, b) => g.degree(b) - g.degree(a)).slice(0, nodeCount);
      topDegreeNodesRef.current = new Set(topNodes);
      sigma.refresh();
    };

    (sigma as EventEmitter).on('loaded', computeTopDegreeNodes);
    return () => {
      (sigma as EventEmitter).off('loaded', computeTopDegreeNodes);
    };
  }, [sigma]);

  // Seed the label budget from graph size whenever a graph finishes loading. Sigma ships
  // defaults tuned for small graphs; at 400+ nodes they render an unreadable pile of overlapping
  // text. The right panel's Label Density slider overrides this and pins the manual value.
  useEffect(() => {
    const handleLoaded = () => {
      if (!useKGStore.getState().labelAutoTuned) return;
      const budget = labelBudgetForNodeCount(sigma.getGraph().order);
      useKGStore.setState({
        defaultLabelDensity: budget.labelDensity,
        defaultLabelThreshold: budget.labelRenderedSizeThreshold,
      });
    };

    (sigma as EventEmitter).on('loaded', handleLoaded);
    return () => {
      (sigma as EventEmitter).off('loaded', handleLoaded);
    };
  }, [sigma]);

  // Push the (auto or manual) label budget into Sigma.
  useEffect(() => {
    sigma.setSettings({
      labelDensity: defaultLabelDensity,
      labelRenderedSizeThreshold: defaultLabelThreshold,
    });
    sigma.refresh();
  }, [sigma, defaultLabelDensity, defaultLabelThreshold]);

  // Track active property nodeTypes for label hiding
  const activePropertyNodeTypes = useKGStore(state => state.activePropertyNodeTypes);

  useEffect(() => {
    if (!graph) return;

    const repaint = () => {
      if (graph.order === 0) return;
      const typeColorMap = generateTypeColorMap(graph);
      applySmartBorderTreatment(graph, activePropertyNodeTypes, typeColorMap);
    };

    repaint();
    // Expand/path/etc mutate the same graphology instance in place (no React re-render), so the
    // effect above alone never reruns for newly merged nodes - they'd stay stuck on the flat
    // 'border' type set by normalizeOptimusNodeAttributes instead of being repainted to the
    // glowing 'circle' type. Listen to the graph's own event instead.
    // Debounced: an expand adds many nodes synchronously and repaint() is a full-graph pass.
    let queued = false;
    const scheduleRepaint = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        repaint();
      });
    };
    (graph as unknown as EventEmitter).on('nodeAdded', scheduleRepaint);
    return () => {
      (graph as unknown as EventEmitter).off('nodeAdded', scheduleRepaint);
    };
  }, [graph, activePropertyNodeTypes]);

  // Node and edge reducers for positioning and highlighting
  // biome-ignore lint/correctness/useExhaustiveDependencies: graph is derived from the stable sigma instance
  useEffect(() => {
    // Resolve the hovered node's neighbourhood ONCE per hover instead of once per node per frame.
    // graph.neighbors()/graph.extremities() allocate a fresh array on every call, so calling them
    // inside the reducers made hovering a high-degree hub O(V * degree) allocations per frame.
    const neighborNodes = new Set<string>();
    const hoveredEdges = new Set<string>();

    if (hoveredNode && graph.hasNode(hoveredNode)) {
      graph.forEachNeighbor(hoveredNode, neighbor => {
        neighborNodes.add(neighbor);
      });
      graph.forEachEdge(hoveredNode, edge => {
        hoveredEdges.add(edge);
      });
    }

    setSettings({
      nodeReducer(node, data) {
        // Assign random x/y positions if not set (required for Sigma rendering).
        // Sigma hands the reducer a shallow copy, so this never persists - guard on the type
        // rather than falsiness, otherwise a node sitting at exactly x/y === 0 gets a brand new
        // random position on every single frame.
        if (typeof data.x !== 'number') data.x = Math.random() * 1000;
        if (typeof data.y !== 'number') data.y = Math.random() * 1000;

        const isHoveredOrClicked = node === hoveredNode || clickedNodesRef?.current.has(node);
        const isSearched = highlightedNodesRef?.current.has(node);
        const nodeType = (data.nodeType as string) || '';
        const originalLabel = data.originalLabel || data.label;

        // Hide labels for non-active node types when a property is applied (unless hovered/clicked/searched)
        // Note: Selection plugin handles its own visual updates via graph.updateNodeAttributes
        if (activePropertyNodeTypes.length > 0 && !isHoveredOrClicked && !isSearched && !data.selectedByPlugin) {
          // If this nodeType doesn't have any active property, hide its label
          if (!activePropertyNodeTypes.includes(nodeType)) {
            data.label = '';
          }
        }

        // Highlight logic
        if (hoveredNode) {
          if (isHoveredOrClicked) {
            // Clicked nodes - keep highlighted, show full label
            data.highlighted = true;
            data.label = originalLabel;
            data.forceLabel = true; // Force label to show
          } else if (!data.hidden && highlightNeighborNodes && neighborNodes.has(node)) {
            // Neighbors of hovered node - set to border type, show truncated label.
            // No forceLabel here: a 200-neighbour hub would force 200 node labels and, through
            // sigma's edgeLabelsToDisplayFromNodes, their edge labels too. The label grid picks
            // which of these actually fit.
            data.type = 'border';
            data.highlighted = true;
            data.label = truncateLabel(originalLabel);
          } else {
            // Fade other nodes
            data.color = '#E2E2E2';
            data.highlighted = false;
          }
        } else if (isSearched && activePropertyNodeTypes.length > 0) {
          // If node is searched but not currently hovered, restore its label (full label, no truncation)
          data.label = originalLabel;
          data.forceLabel = true;
        } else if (topDegreeNodesRef.current.has(node) && data.label) {
          // Hub nodes: keep the label visible by default instead of requiring a zoom-in.
          data.forceLabel = true;
        }

        // Keep canvas labels compact in every state. `forceLabel` controls whether Sigma draws
        // a label, not whether a long label may take over the graph. The full, untruncated
        // label remains available in the node hover card.
        if (data.label && node !== hoveredNode) {
          data.label = truncateLabel(data.label);
        }

        return data;
      },
      edgeReducer(edge, data) {
        // Highlight edges connected to hovered node
        if (hoveredNode) {
          if (hoveredEdges.has(edge)) {
            data.color = HIGHLIGHTED_EDGE_COLOR;
            data.zIndex = 100;
          } else {
            data.color = FADED_EDGE_COLOR;
          }
        }
        return data;
      },
    });
  }, [hoveredNode, setSettings, clickedNodesRef, highlightedNodesRef, activePropertyNodeTypes, highlightNeighborNodes]);

  return null;
}
