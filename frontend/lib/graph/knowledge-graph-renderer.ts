/**
 * Knowledge Graph Renderer Utility
 * Applies styling to knowledge graph nodes and edges based on their types
 */

import type Graph from 'graphology';
import type { Attributes } from 'graphology-types';
import type { EdgeAttributes, NodeAttributes } from '../interface';

/**
 * Predefined color palette for common node types
 * These take priority over auto-generated colors
 */
export const PREDEFINED_TYPE_COLORS: Record<string, string> = {
  Gene: '#34A853',        // Google Green
  Disease: '#EA4335',     // Google Red
  Protein: '#00ACC1',     // Material Cyan
  Pathways: '#FFCE44',    // Google Yellow
  Drug: '#FB8C00',        // Material Orange
  Phenotypes: '#8E24AA',  // Material Deep Purple
  Tissue: '#795548',      // Material Brown
  CellType: '#7CB342',    // Material Lime
};

/**
 * Color palette for dynamic type assignment (50 distinct colors)
 * Generated from various hue ranges to ensure visual distinction
 */
export const DYNAMIC_COLOR_PALETTE = [
  '#FF0000', // Red
  '#00FF00', // Lime
  '#0000FF', // Blue
  '#FFFF00', // Yellow
  '#FF00FF', // Magenta
  '#00FFFF', // Cyan
  '#FFA500', // Orange
  '#800080', // Purple
  '#008000', // Green
  '#800000', // Maroon
  '#000080', // Navy
  '#808000', // Olive
  '#008080', // Teal
  '#FF1493', // Deep Pink
  '#DC143C', // Crimson
  '#00CED1', // Dark Turquoise
  '#32CD32', // Lime Green
  '#FFD700', // Gold
  '#FF4500', // Orange Red
  '#4B0082', // Indigo
  '#7FFF00', // Chartreuse
  '#1E90FF', // Dodger Blue
  '#FF69B4', // Hot Pink
  '#00FA9A', // Medium Spring Green
  '#8A2BE2', // Blue Violet
  '#FF6347', // Tomato
  '#40E0D0', // Turquoise
  '#B22222', // Firebrick
  '#ADFF2F', // Green Yellow
  '#FF8C00', // Dark Orange
  '#6A5ACD', // Slate Blue
  '#20B2AA', // Light Sea Green
  '#C71585', // Medium Violet Red
  '#4682B4', // Steel Blue
  '#9ACD32', // Yellow Green
  '#D2691E', // Chocolate
  '#00BFFF', // Deep Sky Blue
  '#9932CC', // Dark Orchid
  '#FFB300', // Amber
  '#2E8B57', // Sea Green
  '#E91E63', // Pink
  '#3F51B5', // Indigo Blue
  '#CDDC39', // Lime Yellow
  '#009688', // Material Teal
  '#795548', // Brown
  '#673AB7', // Deep Purple
  '#F44336', // Material Red
  '#03A9F4', // Light Blue
  '#8BC34A', // Light Green
  '#FFC107', // Material Amber
];

/**
 * Default visual settings
 */
export const DEFAULT_NODE_SIZE = 5;
export const DEFAULT_NODE_COLOR = '#6b7280'; // gray-500
export const DEFAULT_EDGE_COLOR = '#d1d5db'; // gray-300
export const DEFAULT_NODE_TYPE = 'general';

/**
 * Curvature calculation for parallel edges
 * Uses exponential scaling to prevent excessive curves
 * Based on Sigma.js storybook implementation
 */
const AMPLITUDE = 3.5;
const DEFAULT_EDGE_CURVATURE = 0.15;

export function getCurvature(index: number, maxIndex: number): number {
  if (maxIndex <= 0) return 0;

  // Exponential scaling formula
  const scale = (1 - Math.exp(-maxIndex / AMPLITUDE)) / maxIndex;
  return AMPLITUDE * scale * DEFAULT_EDGE_CURVATURE * index;
}

/**
 * Generate dynamic color mapping for all node types in the graph
 * - Predefined types use their assigned colors
 * - Top 50 types by count get colors from the dynamic palette
 * - Remaining types get the default color
 */
/**
 * Memo for generateTypeColorMap. The map only changes when the set of nodeTypes in the graph
 * changes (a load, or a community-detection reset), but the function was being called on hot
 * paths - most damagingly from restoreNodeType(), which runs once per neighbour on deselect and
 * twice per edge on every leaveEdge, making each of those O(V).
 */
const typeColorMapCache = new WeakMap<object, Map<string, string>>();

/** Drop the cached type -> color map for a graph after its node types change. */
export function invalidateTypeColorMap(graph: Graph<NodeAttributes, EdgeAttributes, Attributes>): void {
  typeColorMapCache.delete(graph);
}

export function generateTypeColorMap(
  graph: Graph<NodeAttributes, EdgeAttributes, Attributes>,
): Map<string, string> {
  const cached = typeColorMapCache.get(graph);
  if (cached) return cached;

  // Count occurrences of each type
  const typeCounts = new Map<string, number>();
  graph.forEachNode((_, attributes) => {
    const nodeType = (attributes.nodeType as string) || 'Unknown';
    typeCounts.set(nodeType, (typeCounts.get(nodeType) || 0) + 1);
  });

  // Sort types by count (descending)
  const sortedTypes = Array.from(typeCounts.entries()).sort((a, b) => b[1] - a[1]);

  // Assign colors
  const colorMap = new Map<string, string>();
  let dynamicColorIndex = 0;

  for (const [nodeType] of sortedTypes) {
    // Check if predefined color exists
    if (PREDEFINED_TYPE_COLORS[nodeType]) {
      colorMap.set(nodeType, PREDEFINED_TYPE_COLORS[nodeType]);
    } else if (dynamicColorIndex < DYNAMIC_COLOR_PALETTE.length) {
      // Assign from dynamic palette (up to 50 types)
      colorMap.set(nodeType, DYNAMIC_COLOR_PALETTE[dynamicColorIndex]);
      dynamicColorIndex++;
    } else {
      // Beyond 50 types, use default color
      colorMap.set(nodeType, DEFAULT_NODE_COLOR);
    }
  }

  typeColorMapCache.set(graph, colorMap);
  return colorMap;
}

/**
 * Apply knowledge graph styling to nodes and edges
 * - Sets node colors based on nodeType attribute with dynamic color assignment
 * - Analyzes parallel edges and sets edge type (straight/curved)
 * - Calculates curvature for parallel edges
 */
export async function applyKnowledgeGraphStyling(
  graph: Graph<NodeAttributes, EdgeAttributes, Attributes>,
): Promise<void> {
  // A load or merge can introduce new node types, so drop the memo before rebuilding it.
  invalidateTypeColorMap(graph);

  // Generate dynamic color mapping for all node types
  const typeColorMap = generateTypeColorMap(graph);

  // Apply node styling
  graph.forEachNode((node, attributes) => {
    const nodeType = (attributes.nodeType as string) || 'Unknown';
    const assignedColor = typeColorMap.get(nodeType) || DEFAULT_NODE_COLOR;

    graph.setNodeAttribute(node, 'color', attributes.color || assignedColor);
    graph.setNodeAttribute(node, 'size', attributes.size || DEFAULT_NODE_SIZE);

    // Store original label for restoration when hovering/clicking
    if (attributes.label && !attributes.originalLabel) {
      graph.setNodeAttribute(node, 'originalLabel', attributes.label);
    }
  });

  // Index parallel edges (CRITICAL: must be done before edge styling)

  const indexParallelEdgesIndex = await import('@sigma/edge-curve').then(mod => mod.indexParallelEdgesIndex);
  indexParallelEdgesIndex(graph);

  // Apply edge styling based on parallel edge analysis
  graph.forEachEdge((edge, attributes) => {
    const parallelIndex = attributes.parallelIndex as number | undefined;
    const parallelMinIndex = attributes.parallelMinIndex as number | undefined;
    const parallelMaxIndex = attributes.parallelMaxIndex as number | undefined;
    const isUndirected = attributes.undirected === true;
    const relationshipLabel =
      typeof attributes.label === 'string' && attributes.label
        ? attributes.label
        : typeof attributes.edgeType === 'string' && attributes.edgeType
          ? attributes.edgeType
          : typeof attributes.relationship === 'string' && attributes.relationship
            ? attributes.relationship
            : undefined;

    let edgeType: string;
    let curvature = 0;

    // Determine if edge has parallel edges
    const hasParallelEdges = parallelIndex !== undefined && parallelIndex > 0;
    const isBidirectional = parallelMinIndex !== undefined;

    if (isUndirected) {
      // Undirected edges
      if (hasParallelEdges || isBidirectional) {
        // Multiple undirected edges between same nodes
        edgeType = 'curvedUndirected';
        if (isBidirectional && parallelIndex !== 0) {
          curvature = getCurvature(parallelIndex ?? 0, parallelMaxIndex ?? 0);
        } else if (hasParallelEdges) {
          curvature = getCurvature(parallelIndex, parallelMaxIndex ?? 0);
        }
      } else {
        // Single undirected edge
        edgeType = 'rectangle';
      }
    } else {
      // Directed edges
      if (isBidirectional) {
        // Bidirectional edges - first edge in each direction stays straight, rest curve
        if (parallelIndex !== 0) {
          edgeType = 'curved';
          curvature = getCurvature(parallelIndex ?? 0, parallelMaxIndex ?? 0);
        } else {
          edgeType = 'straight';
        }
      } else if (hasParallelEdges) {
        // Same-direction parallel edges - first edge stays straight, rest curve
        edgeType = 'curved';
        curvature = getCurvature(parallelIndex, parallelMaxIndex ?? 0);
      } else {
        // Single directed edge
        edgeType = 'straight';
      }
    }

    // biome-ignore lint/suspicious/noExplicitAny: Dynamic attribute setting requires any type
    graph.setEdgeAttribute(edge, 'type', edgeType as any);
    graph.setEdgeAttribute(edge, 'curvature', curvature);
    // Clear any `forceLabel` baked into a previously-persisted graph (see the note below).
    if (attributes.forceLabel) {
      graph.removeEdgeAttribute(edge, 'forceLabel');
    }

    if (relationshipLabel) {
      // NOTE: deliberately no `forceLabel` here. Sigma's renderEdgeLabels() appends every
      // force-labelled edge to the draw list unconditionally, with no viewport cull, so forcing
      // all of them cost a canvas fillText plus three object spreads per edge per frame.
      // Without it Sigma falls back to edgeLabelsToDisplayFromNodes(): edge labels show for the
      // hovered/highlighted node's edges, and the Label Density control actually governs them.
      graph.setEdgeAttribute(edge, 'label', relationshipLabel);
    }

    // Set default color if not present
    if (!attributes.color) {
      graph.setEdgeAttribute(edge, 'color', DEFAULT_EDGE_COLOR);
    }
  });
}

/**
 * Extract node types from the graph for legend generation
 */
export function extractNodeTypes<
  NodeAttributes extends Attributes = Attributes,
  EdgeAttributes extends Attributes = Attributes,
  GraphAttributes extends Attributes = Attributes,
>(graph: Graph<NodeAttributes, EdgeAttributes, GraphAttributes>): Map<string, number> {
  const typeCounts = new Map<string, number>();

  graph.forEachNode((_, attributes) => {
    const nodeType = (attributes.nodeType as string) || 'Unknown';
    typeCounts.set(nodeType, (typeCounts.get(nodeType) || 0) + 1);
  });

  return typeCounts;
}

/**
 * Faded color for inactive nodes when property is applied
 */
export const FADED_NODE_COLOR = '#E2E2E2';

/**
 * Apply smart border treatment based on active color and size properties
 * Only affects nodes that don't have either property applied
 * Preserves original colors from typeColorMap
 *
 * @param graph - The graph instance
 * @param activePropertyNodeTypes - Array of nodeTypes with properties applied
 * @param typeColorMap - Map of nodeType to their original colors (from generateTypeColorMap)
 */
export function applySmartBorderTreatment(
  graph: Graph<NodeAttributes, EdgeAttributes, Attributes>,
  activePropertyNodeTypes: string[],
  typeColorMap: Map<string, string>,
): void {
  // If no properties applied, restore all to normal
  if (activePropertyNodeTypes.length === 0) {
    graph.updateEachNodeAttributes((_node, attr) => {
      const nodeType = (attr.nodeType as string) || 'Unknown';
      attr.type = 'circle';
      attr.borderColor = undefined;
      // Restore original color from typeColorMap
      attr.color = typeColorMap.get(nodeType) || DEFAULT_NODE_COLOR;
      return attr;
    });
    return;
  }

  // Convert array to Set for fast lookups
  const allActiveNodeTypes = new Set(activePropertyNodeTypes);
  // Active nodeTypes get highlighted border; inactive nodeTypes get faded circles
  graph.updateEachNodeAttributes((_node, attr) => {
    const nodeType = (attr.nodeType as string) || 'Unknown';

    if (allActiveNodeTypes.has(nodeType)) {
      // Active nodeType (e.g. Gene) - highlight with border ring
      attr.type = 'border';
      // Use type color as the border ring
      attr.borderColor = typeColorMap.get(nodeType) || DEFAULT_NODE_COLOR;
      // Preserve existing property-mapped color; restore only if still faded
      if (!attr.color || attr.color === FADED_NODE_COLOR) {
        attr.color = typeColorMap.get(nodeType) || DEFAULT_NODE_COLOR;
      }
    } else {
      // Inactive nodeType - fade to plain circle
      attr.type = 'circle';
      attr.borderColor = undefined;
      attr.color = FADED_NODE_COLOR;
    }

    return attr;
  });
}

/**
 * Label budget derived from graph size.
 *
 * Sigma's label grid keeps roughly `labelDensity` labels per grid cell and skips any node whose
 * rendered size is under `labelRenderedSizeThreshold`. Both defaults were tuned for the small
 * graphs the KG view originally shipped with; at 400+ nodes they produce an unreadable pile of
 * overlapping text and a full canvas text pass every frame. These tiers are the starting point -
 * the right-panel Label Density slider still overrides them.
 */
export const LABEL_DENSITY_TIERS: Array<{
  maxNodes: number;
  labelDensity: number;
  labelRenderedSizeThreshold: number;
}> = [
  { maxNodes: 150, labelDensity: 2.5, labelRenderedSizeThreshold: 3 },
  { maxNodes: 400, labelDensity: 2.0, labelRenderedSizeThreshold: 4 },
  { maxNodes: 800, labelDensity: 1.5, labelRenderedSizeThreshold: 6 },
  { maxNodes: Number.POSITIVE_INFINITY, labelDensity: 1.0, labelRenderedSizeThreshold: 8 },
];

export function labelBudgetForNodeCount(nodeCount: number) {
  const tier = LABEL_DENSITY_TIERS.find(({ maxNodes }) => nodeCount <= maxNodes);
  return tier ?? LABEL_DENSITY_TIERS[LABEL_DENSITY_TIERS.length - 1];
}
