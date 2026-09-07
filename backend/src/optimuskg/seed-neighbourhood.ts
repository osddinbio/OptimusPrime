/**
 * Picks which neighbours of a seed node are "highly connected" enough to keep.
 *
 * Ranking is by the neighbour's own degree in the KG. How large a slice of the neighbourhood
 * survives depends on how busy the seed is: hub seeds keep a small top percentage, quiet seeds
 * keep a large one, and the result is always clamped to [SEED_MIN_KEEP, SEED_MAX_KEEP].
 */

export type SeedNeighbourRow = {
  seedId: string;
  id: string;
  typeName: string;
  degree: number;
};

export const SEED_MIN_KEEP = 15;
export const SEED_MAX_KEEP = 150;

// [minimum neighbour count, fraction kept] — first matching row wins, so keep it descending.
export const SEED_KEEP_TIERS: Array<[number, number]> = [
  [2000, 0.1],
  [800, 0.15],
  [200, 0.2],
  [50, 0.25],
  [0, 0.5],
];

export function seedKeepFraction(neighbourCount: number) {
  return SEED_KEEP_TIERS.find(([minimum]) => neighbourCount >= minimum)?.[1] ?? 0.5;
}

export function seedKeepBudget(neighbourCount: number) {
  const wanted = Math.round(neighbourCount * seedKeepFraction(neighbourCount));
  return Math.min(SEED_MAX_KEEP, Math.max(Math.min(SEED_MIN_KEEP, neighbourCount), wanted));
}

/**
 * Spreads each seed's budget across the preferred node types (top-degree first inside each type),
 * then spends whatever quota those types could not fill on the remaining neighbours by degree.
 * With no preferred types this degrades to a plain degree ranking.
 */
export function selectSeedNeighbours(rows: SeedNeighbourRow[], preferredTypes: string[] = []) {
  const bySeed = new Map<string, SeedNeighbourRow[]>();
  for (const row of rows) {
    const seedRows = bySeed.get(row.seedId);
    if (seedRows) {
      seedRows.push(row);
    } else {
      bySeed.set(row.seedId, [row]);
    }
  }

  const selected: SeedNeighbourRow[] = [];
  for (const [, seedRows] of bySeed) {
    const ranked = [...seedRows].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
    const budget = seedKeepBudget(ranked.length);
    const kept = new Set<string>();

    if (preferredTypes.length > 0) {
      const quota = Math.ceil(budget / preferredTypes.length);
      for (const typeName of preferredTypes) {
        let taken = 0;
        for (const row of ranked) {
          if (taken >= quota || kept.size >= budget) {
            break;
          }
          if (row.typeName === typeName && !kept.has(row.id)) {
            kept.add(row.id);
            selected.push(row);
            taken += 1;
          }
        }
      }
    }

    // Unused quota (types with too few neighbours) goes to the best of the rest: other preferred
    // types first, since the highest-degree leftovers are hub terms nobody asked for.
    const preferred = new Set(preferredTypes);
    const fillPasses = preferredTypes.length > 0 ? [preferred, null] : [null];
    for (const restrictTo of fillPasses) {
      for (const row of ranked) {
        if (kept.size >= budget) {
          break;
        }
        if (restrictTo && !restrictTo.has(row.typeName)) {
          continue;
        }
        if (!kept.has(row.id)) {
          kept.add(row.id);
          selected.push(row);
        }
      }
    }
  }

  return selected;
}
