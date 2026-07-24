export function rankPaths(paths) {
  return [...paths].sort((a, b) => a.length - b.length || a.labels.join('|').localeCompare(b.labels.join('|')));
}

export function findAllPathsWithProvider(graph, source, target, options = {}) {
  const { maxDepth = 5, maxPaths = 1000, allSimplePaths } = options;

  if (typeof allSimplePaths !== 'function') {
    throw new Error('allSimplePaths provider is required');
  }
  if (!graph.hasNode(source)) {
    throw new Error(`Source node "${source}" not found in graph`);
  }
  if (!graph.hasNode(target)) {
    throw new Error(`Target node "${target}" not found in graph`);
  }

  const pathsIterator = allSimplePaths(graph, source, target, { maxDepth });
  const allPaths = [];

  for (const path of pathsIterator) {
    allPaths.push(path);
    if (allPaths.length >= maxPaths) {
      break;
    }
  }

  return rankPaths(
    allPaths.map((path) => ({
      path,
      labels: path.map((node) => (graph.hasNode(node) ? graph.getNodeAttribute(node, 'label') || node : node)),
      length: path.length - 1,
      nodeTypes: path.map((node) =>
        graph.hasNode(node) ? graph.getNodeAttribute(node, 'nodeType') || 'Unknown' : 'Unknown',
      ),
      exists: true,
    })),
  );
}

export function findPathWithMetapath(graph, source, target, metapath, options = {}) {
  const { maxPaths = 10 } = options;

  if (!graph.hasNode(source)) {
    throw new Error(`Source node "${source}" not found in graph`);
  }
  if (!graph.hasNode(target)) {
    throw new Error(`Target node "${target}" not found in graph`);
  }

  const foundPaths = [];
  const visited = new Set();

  function dfs(current, pathIndex, path) {
    if (foundPaths.length >= maxPaths) {
      return;
    }

    if (pathIndex === metapath.length - 1) {
      if (current === target) {
        foundPaths.push([...path]);
      }
      return;
    }

    const expectedType = metapath[pathIndex + 1];

    try {
      const neighbors = graph.neighbors(current);
      for (const neighbor of neighbors) {
        const nodeType = graph.getNodeAttribute(neighbor, 'nodeType');
        if (nodeType !== expectedType || visited.has(neighbor)) {
          continue;
        }
        visited.add(neighbor);
        path.push(neighbor);
        dfs(neighbor, pathIndex + 1, path);
        path.pop();
        visited.delete(neighbor);
      }
    } catch {
      return;
    }
  }

  visited.add(source);
  dfs(source, 0, [source]);

  return rankPaths(
    foundPaths.map((path) => ({
      path,
      labels: path.map((node) => (graph.hasNode(node) ? graph.getNodeAttribute(node, 'label') || node : node)),
      length: path.length - 1,
      nodeTypes: path.map((node) =>
        graph.hasNode(node) ? graph.getNodeAttribute(node, 'nodeType') || 'Unknown' : 'Unknown',
      ),
      exists: true,
    })),
  );
}
