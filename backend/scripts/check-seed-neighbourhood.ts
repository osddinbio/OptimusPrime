/**
 * Self-check for the seed neighbourhood budget/quota policy.
 * Run: npx tsx scripts/check-seed-neighbourhood.ts
 */
import assert from 'node:assert/strict';
import {
  SEED_MAX_KEEP,
  SEED_MIN_KEEP,
  seedKeepBudget,
  seedKeepFraction,
  selectSeedNeighbours,
  type SeedNeighbourRow,
} from '../src/optimuskg/seed-neighbourhood';

function rows(seedId: string, count: number, typeName = 'Gene', offset = 0): SeedNeighbourRow[] {
  return Array.from({ length: count }, (_, index) => ({
    seedId,
    id: `${typeName}-${offset + index}`,
    typeName,
    degree: count - index, // first row is the highest degree
  }));
}

// tier boundaries
assert.equal(seedKeepFraction(2000), 0.1);
assert.equal(seedKeepFraction(1999), 0.15);
assert.equal(seedKeepFraction(800), 0.15);
assert.equal(seedKeepFraction(799), 0.2);
assert.equal(seedKeepFraction(200), 0.2);
assert.equal(seedKeepFraction(199), 0.25);
assert.equal(seedKeepFraction(50), 0.25);
assert.equal(seedKeepFraction(49), 0.5);

// budget: percentage, then floor and cap
assert.equal(seedKeepBudget(400), 80);
assert.equal(seedKeepBudget(120), 30);
assert.equal(seedKeepBudget(60), 15); // 25% of 60 lands on the floor
assert.equal(seedKeepBudget(20), SEED_MIN_KEEP); // floor lifts a small seed
assert.equal(seedKeepBudget(8), 8); // ...but never above what exists
assert.equal(seedKeepBudget(0), 0);
assert.equal(seedKeepBudget(6127), SEED_MAX_KEEP); // TP53-class hub hits the cap
assert.equal(seedKeepBudget(3860), SEED_MAX_KEEP); // APOE

// highest degree wins, budget respected
const ranked = selectSeedNeighbours(rows('APOE', 3860));
assert.equal(ranked.length, SEED_MAX_KEEP);
assert.equal(ranked[0].degree, 3860);
assert.ok(ranked.every((row) => row.degree > 3860 - SEED_MAX_KEEP));

// quota spreads the budget instead of letting one type flood it
const mixed = [...rows('APOE', 2992, 'Disease'), ...rows('APOE', 81, 'Gene'), ...rows('APOE', 787, 'Anatomy')];
const balanced = selectSeedNeighbours(mixed, ['Gene', 'Disease', 'Anatomy']);
assert.equal(balanced.length, SEED_MAX_KEEP);
const perType = new Map<string, number>();
for (const row of balanced) {
  perType.set(row.typeName, (perType.get(row.typeName) ?? 0) + 1);
}
assert.equal(perType.get('Gene'), 50);
assert.equal(perType.get('Disease'), 50);
assert.equal(perType.get('Anatomy'), 50);

// a type with too few neighbours gives its leftover quota back
const thin = [...rows('TREM2', 3, 'Drug'), ...rows('TREM2', 300, 'Disease')];
const redistributed = selectSeedNeighbours(thin, ['Drug', 'Disease']);
assert.equal(redistributed.length, 61); // 20% of 303
assert.equal(redistributed.filter((row) => row.typeName === 'Drug').length, 3);

// leftover quota stays inside the preferred types before touching anything else
const withHubs = [
  ...rows('TREM2', 4, 'Gene'),
  ...rows('TREM2', 400, 'Disease'),
  ...rows('TREM2', 300, 'Anatomy').map((row) => ({ ...row, degree: 50_000 })),
];
const preferFirst = selectSeedNeighbours(withHubs, ['Gene', 'Disease']);
assert.equal(preferFirst.filter((row) => row.typeName === 'Anatomy').length, 0);
assert.equal(preferFirst.filter((row) => row.typeName === 'Gene').length, 4);

// ...but non-preferred neighbours still fill a budget the preferred types cannot
const spill = [...rows('CD33', 2, 'Gene'), ...rows('CD33', 100, 'Anatomy')];
const spilled = selectSeedNeighbours(spill, ['Gene']);
assert.equal(spilled.length, 26); // 25% of 102
assert.equal(spilled.filter((row) => row.typeName === 'Anatomy').length, 24);

// a preferred type absent from the neighbourhood costs nothing
const missingType = selectSeedNeighbours(rows('CD33', 100, 'Disease'), ['Pathway', 'Disease']);
assert.equal(missingType.length, 25); // 25% of 100

// each seed gets its own budget, and a shared neighbour is returned once per seed
const shared: SeedNeighbourRow[] = [
  ...rows('TREM2', 60, 'Gene'),
  ...rows('CD33', 60, 'Gene'),
  { seedId: 'TREM2', id: 'shared', typeName: 'Gene', degree: 9999 },
  { seedId: 'CD33', id: 'shared', typeName: 'Gene', degree: 9999 },
];
const multiSeed = selectSeedNeighbours(shared);
assert.equal(multiSeed.length, 30); // 15 per seed
assert.equal(multiSeed.filter((row) => row.id === 'shared').length, 2);
assert.equal(new Set(multiSeed.filter((row) => row.seedId === 'TREM2').map((row) => row.id)).size, 15);

// no neighbours at all
assert.deepEqual(selectSeedNeighbours([]), []);

console.log('seed-neighbourhood: all checks passed');
