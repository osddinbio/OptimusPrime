function computeMetapathDegrees(graph, metapath) {
  const degrees = new Map();
  const metapathTypes = new Set(metapath);

  graph.forEachNode((node, attributes) => {
    const nodeType = attributes.nodeType;
    if (!nodeType || !metapathTypes.has(nodeType)) {
      degrees.set(node, 0);
      return;
    }

    let degree = 0;
    try {
      const neighbors = graph.neighbors(node);
      for (const neighbor of neighbors) {
        const neighborType = graph.getNodeAttribute(neighbor, 'nodeType');
        if (neighborType && metapathTypes.has(neighborType)) {
          degree++;
        }
      }
    } catch {
      degree = 0;
    }

    degrees.set(node, degree);
  });

  return degrees;
}

function computePathWeight(path, metapathDegrees, damping) {
  let weight = 1;

  for (let i = 1; i < path.length - 1; i++) {
    const node = path[i];
    const degree = metapathDegrees.get(node) || 1;
    if (degree === 0) {
      return 0;
    }
    weight *= degree ** -damping;
  }

  return weight;
}

export function computeDWPCWithProvider(graph, options, providers) {
  const { source, target, maxHops, damping = 0.4, maxPaths = 10000, timeout = 30000 } = options;
  const { allSimplePaths } = providers;

  if (typeof allSimplePaths !== 'function') {
    throw new Error('allSimplePaths provider is required');
  }
  if (!graph.hasNode(source)) {
    throw new Error(`Source node "${source}" not found in graph`);
  }
  if (!graph.hasNode(target)) {
    throw new Error(`Target node "${target}" not found in graph`);
  }
  if (maxHops < 2) {
    throw new Error('Maximum hops must be at least 2');
  }

  const startTime = Date.now();
  let timedOut = false;

  let allPaths;
  try {
    allPaths = allSimplePaths(graph, source, target, { maxDepth: maxHops });
  } catch (error) {
    throw new Error(`Failed to find paths: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }

  if (allPaths.length === 0) {
    let minHopsNeeded = maxHops + 1;
    for (let hops = maxHops + 1; hops <= maxHops + 3; hops++) {
      const testPaths = allSimplePaths(graph, source, target, { maxDepth: hops });
      if (testPaths.length > 0) {
        minHopsNeeded = testPaths[0].length - 1;
        break;
      }
    }

    return {
      dwpcScore: 0,
      pathCount: 0,
      paths: [],
      allMetapaths: [],
      damping,
      timedOut: false,
      minHopsNeeded,
    };
  }

  const metapathSet = new Set();
  const pathsWithMetapaths = [];

  for (const path of allPaths.slice(0, maxPaths)) {
    if (Date.now() - startTime > timeout) {
      timedOut = true;
      break;
    }

    const nodeTypes = path.map((node) => graph.getNodeAttribute(node, 'nodeType'));
    metapathSet.add(nodeTypes.join('|'));
    pathsWithMetapaths.push({ nodes: path, nodeTypes });
  }

  const allMetapaths = Array.from(metapathSet).map((metapath) => metapath.split('|'));
  const primaryMetapath = allMetapaths[0] || [];
  const metapathDegrees = computeMetapathDegrees(graph, primaryMetapath);

  const pathsWithWeights = pathsWithMetapaths.map(({ nodes, nodeTypes }) => ({
    nodes,
    labels: nodes.map((node) => graph.getNodeAttribute(node, 'label') || node),
    nodeTypes,
    weight: computePathWeight(nodes, metapathDegrees, damping),
  }));

  return {
    dwpcScore: pathsWithWeights.reduce((sum, path) => sum + path.weight, 0),
    pathCount: pathsWithWeights.length,
    paths: pathsWithWeights,
    allMetapaths,
    damping,
    timedOut,
  };
}

export function estimatePathCount(graph, metapath) {
  if (metapath.length < 2) {
    return 0;
  }

  const typeDegrees = {};

  graph.forEachNode((node, attributes) => {
    const nodeType = attributes.nodeType;
    if (!nodeType || !metapath.includes(nodeType)) {
      return;
    }

    if (!typeDegrees[nodeType]) {
      typeDegrees[nodeType] = [];
    }

    try {
      typeDegrees[nodeType].push(graph.neighbors(node).length);
    } catch {
      typeDegrees[nodeType].push(0);
    }
  });

  let avgDegree = 0;
  let count = 0;

  for (const degrees of Object.values(typeDegrees)) {
    if (degrees.length === 0) {
      continue;
    }
    avgDegree += degrees.reduce((a, b) => a + b, 0) / degrees.length;
    count++;
  }

  if (count === 0) {
    return 0;
  }

  avgDegree /= count;
  return avgDegree ** (metapath.length - 1);
}
