function hslToHex(h, s, l) {
  l /= 100;
  const a = (s * Math.min(l, 1 - l)) / 100;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function runLouvainCommunityDetection(graph, options = {}, providers) {
  const { resolution = 1, weighted = false, minCommunitySize = 5 } = options;
  const { toUndirected, runDetailedLouvain } = providers;

  if (typeof toUndirected !== 'function' || typeof runDetailedLouvain !== 'function') {
    throw new Error('toUndirected and runDetailedLouvain providers are required');
  }

  const undirectedGraph = toUndirected(graph, (currentAttr, nextAttr) => {
    if (weighted && currentAttr.score && nextAttr.score) {
      return {
        ...currentAttr,
        score: currentAttr.score + nextAttr.score,
      };
    }
    return currentAttr;
  });

  const result = runDetailedLouvain(undirectedGraph, {
    resolution: +resolution,
    getEdgeWeight: weighted ? 'score' : null,
  });

  const communityMap = {};
  let count = 0;

  for (const [nodeId, communityId] of Object.entries(result.communities)) {
    if (!communityMap[communityId]) {
      const colorIndex = count + 1;
      communityMap[communityId] = {
        communityId: String(communityId),
        name: `Community ${colorIndex}`,
        color: hslToHex(colorIndex * 137.508, 75, 50),
        nodeIds: [],
      };
      count++;
    }
    communityMap[communityId].nodeIds.push(nodeId);
  }

  return {
    modularity: Number(result.modularity),
    communities: Object.values(communityMap)
      .filter((community) => community.nodeIds.length >= +minCommunitySize)
      .map((community) => ({
        ...community,
        size: community.nodeIds.length,
      })),
  };
}
