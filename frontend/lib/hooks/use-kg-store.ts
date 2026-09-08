import type Sigma from 'sigma';
import { create } from 'zustand';
import type { EdgeAttributes, NodeAttributes } from '../interface';
import { Trie } from '../trie';

function arraysShallowEqual(left: string[], right: string[]) {
  if (left === right) {
    return true;
  }
  if (left.length !== right.length) {
    return false;
  }

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }

  return true;
}

/**
 * Knowledge Graph Store - Zustand store for KG visualization state
 * Simplified from GraphStore, removing gene-specific logic
 */
export interface KGStore {
  /**
   * Trie mapping node names to IDs for fast lookup
   */
  nodeNameToIdTrie: Trie<{ key: string; value: string }>;
  /**
   * Node suggestions for search auto-complete
   */
  nodeSuggestions: string[];
  /**
   * Node search query string
   */
  nodeSearchQuery: string;
  /**
   * Skip one automatic camera jump when highlights are applied programmatically
   */
  skipNextNodeSearchNavigation: boolean;
  /**
   * Sigma instance reference for direct graph access
   */
  sigmaInstance: Sigma<NodeAttributes, EdgeAttributes> | null;

  /**
   * Active properties tracking which nodeTypes have properties applied
   * Array of nodeTypes that have color or size properties applied
   */
  activePropertyNodeTypes: string[];

  /**
   * Force Layout worker
   */
  forceWorker: {
    start: () => void;
    stop: () => void;
  };

  /**
   * Force Layout settings
   */
  forceSettings: {
    linkDistance: number;
    charge?: number;
    gravity?: number;
  };

  /**
   * Default base node size (used for proportional sizing)
   */
  defaultNodeSize: number;

  /**
   * Default label rendered size threshold
   */
  defaultLabelDensity: number;

  /**
   * Minimum rendered node size for a label to be drawn (sigma's labelRenderedSizeThreshold)
   */
  defaultLabelThreshold: number;

  /**
   * True while defaultLabelDensity/defaultLabelThreshold are derived from graph size.
   * Flipped to false the moment the user touches the Label Density control, so their value sticks.
   */
  labelAutoTuned: boolean;

  /**
   * Default label size of the graph
   */
  defaultLabelSize: number;

  /**
   * Selected node IDs in the graph
   */
  selectedNodes: string[];

  /**
   * Selected edge IDs in the graph
   */
  selectedEdges: string[];

  /**
   * Node currently opened in the details panel
   */
  inspectedNodeId: string | null;

  /**
   * Edge currently opened in the details panel
   */
  inspectedEdgeId: string | null;

  /**
   * Active OptimusKG query controls so other UI surfaces can reuse the same expansion settings
   */
  optimusQueryOptions: {
    radius: number;
    maxNodes: number;
    degreeLimit: number;
  };

  /**
   * Selected radio button for node coloring
   */
  selectedRadioNodeColor: string | undefined;

  /**
   * Selected radio button for node sizing
   */
  selectedRadioNodeSize: string | undefined;

  /**
   * Whether to show edge colors
   */
  showEdgeColor: boolean;

  /**
   * Proportional node sizing based on degree
   */
  proportionalSizing: boolean;

  /**
   * Network Statistics
   */
  networkStatistics: {
    totalNodes: number;
    totalEdges: number;
    avgDegree: number;
    density: number;
    diameter: number;
    averageClusteringCoefficient: number;
    degreeDistribution: Array<{ degree: number; count: number }> | null;
    edgeScoreDistribution: Array<{ score: number; count: number }> | null;
    top10ByDegree: Array<Record<'id' | 'label' | 'nodeType' | 'degree', string>> | null;
    top10ByBetweenness: Array<Record<'id' | 'label' | 'nodeType' | 'betweenness', string>> | null;
    top10ByCloseness: Array<Record<'id' | 'label' | 'nodeType' | 'closeness', string>> | null;
    top10ByEigenvector: Array<Record<'id' | 'label' | 'nodeType' | 'eigenvector', string>> | null;
    top10ByPageRank: Array<Record<'id' | 'label' | 'nodeType' | 'pagerank', string>> | null;
  };

  /**
   * Set Network Statistics
   */
  setNetworkStatistics: (stats: Partial<KGStore['networkStatistics']>) => void;

  /**
   * Update graph selection in one place so node and edge selection stay consistent
   */
  setGraphSelection: (selection: { nodeIds: string[]; edgeIds: string[] }) => void;

  /**
   * Update the currently inspected node
   */
  setInspectedNodeId: (nodeId: string | null) => void;

  /**
   * Update the currently inspected edge
   */
  setInspectedEdgeId: (edgeId: string | null) => void;

  /**
   * Flag to track if statistics have been computed
   */
  statisticsComputed: boolean;

  /**
   * Radial Analysis settings (node filtering)
   */
  radialAnalysis: {
    edgeWeightCutOff: number;
    candidatePrioritizationCutOff: number;
    seedNodeProximityCutOff: number;
    nodeDegreeProperty: string;
  };

  /**
   * Full node metadata by id (aliases, source arrays, ontology, transcripts, `extra`, ...).
   * Kept out of the graph so Sigma never copies it during indexation. Read it through
   * getNodeMetadata() in lib/graph/kg-node-store, which falls back to graph attributes.
   */
  nodeMetadata: Record<string, Record<string, unknown>>;

  /**
   * Full edge metadata by id. See nodeMetadata.
   */
  edgeMetadata: Record<string, Record<string, unknown>>;

  /**
   * Node property data: nodeId -> propertyName -> value
   * Stores both file-uploaded and backend-fetched properties for non-Gene nodes
   */
  nodePropertyData: Record<string, Record<string, number | string>>;

  /**
   * Available properties for non-Gene nodes with metadata
   * For Gene nodes, use useStore().radioOptions instead
   */
  kgPropertyOptions: Record<
    string,
    {
      targetNodeType: string;
      source: 'file' | 'backend';
    }
  >;

  /**
   * Selected Node Size Property name
   */
  selectedNodeSizeProperty: string;

  /**
   * Selected Node Color Property name
   */
  selectedNodeColorProperty: string;

  /**
   * Edge Opacity
   */
  edgeOpacity: number;

  /**
   * Edge width control
   */
  edgeWidth: number;

  /**
   * Highlight Neighbor Nodes on hover
   */
  highlightNeighborNodes: boolean;

  /**
   * Tool calls made by the latest assistant chat message.
   * Mirrored here so the left sidebar can render Activity Timeline / Tool Details
   * without being mounted inside the chat window's render tree.
   */
  chatToolParts: unknown[];

  /**
   * Execution plan for the latest assistant chat message (see chatToolParts)
   */
  chatPlan: string | null;
}

export const useKGStore = create<KGStore>(set => ({
  nodeSuggestions: [],
  nodeSearchQuery: '',
  skipNextNodeSearchNavigation: false,
  // Sigma instance
  sigmaInstance: null,

  // Active property tracking
  activePropertyNodeTypes: [],

  forceWorker: {
    start() {},
    stop() {},
  },
  forceSettings: {
    linkDistance: 30,
  },
  defaultNodeSize: 5,
  defaultLabelDensity: 1.5,
  defaultLabelThreshold: 3,
  labelAutoTuned: true,
  defaultLabelSize: 8,
  selectedNodes: [],
  selectedEdges: [],
  inspectedNodeId: null,
  inspectedEdgeId: null,
  optimusQueryOptions: {
    radius: 1,
    maxNodes: 250,
    degreeLimit: 12,
  },
  selectedRadioNodeColor: undefined,
  selectedRadioNodeSize: undefined,
  showEdgeColor: false,
  proportionalSizing: false,
  nodeNameToIdTrie: new Trie<{ key: string; value: string }>(),
  networkStatistics: {
    totalNodes: 0,
    totalEdges: 0,
    avgDegree: 0,
    density: 0,
    diameter: 0,
    averageClusteringCoefficient: 0,
    degreeDistribution: null,
    edgeScoreDistribution: null,
    top10ByDegree: null,
    top10ByBetweenness: null,
    top10ByCloseness: null,
    top10ByEigenvector: null,
    top10ByPageRank: null,
  },
  setNetworkStatistics: (stats: Partial<KGStore['networkStatistics']>) => {
    set(state => ({
      networkStatistics: {
        ...state.networkStatistics,
        ...stats,
      },
    }));
  },
  setGraphSelection: selection => {
    set(state => {
      if (
        arraysShallowEqual(state.selectedNodes, selection.nodeIds) &&
        arraysShallowEqual(state.selectedEdges, selection.edgeIds)
      ) {
        return state;
      }

      return {
        selectedNodes: selection.nodeIds,
        selectedEdges: selection.edgeIds,
      };
    });
  },
  setInspectedNodeId: nodeId => {
    set({ inspectedNodeId: nodeId, inspectedEdgeId: null });
  },
  setInspectedEdgeId: edgeId => {
    set({ inspectedEdgeId: edgeId, inspectedNodeId: null });
  },
  statisticsComputed: false,
  radialAnalysis: {
    edgeWeightCutOff: 0,
    candidatePrioritizationCutOff: 0,
    seedNodeProximityCutOff: 0,
    nodeDegreeProperty: 'Node Degree',
  },
  nodeMetadata: {},
  edgeMetadata: {},
  nodePropertyData: {},
  kgPropertyOptions: {},
  selectedNodeSizeProperty: '',
  selectedNodeColorProperty: '',
  edgeOpacity: 1,
  edgeWidth: 1,
  highlightNeighborNodes: false,
  chatToolParts: [],
  chatPlan: null,
}));
