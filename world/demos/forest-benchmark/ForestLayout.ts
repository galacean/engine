import {
  PLANT_TREE_SPECIES,
  PLANT_BARK_VARIATIONS,
  PLANT_FOLIAGE_VARIATIONS
} from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesCatalog";
import { vegetationColorVariation } from "@galacean/engine-vegetation/world/VegetationColorVariation";
import { vegetationKeyHash, vegetationRank } from "@galacean/engine-vegetation/world/VegetationRandom";

export const FOREST_SIZE = 1024;
export const DEFAULT_SEED = 1729;
const looksPerModel = 4;
export function parseForestSeed(value: string | null) {
  if (value === null) return DEFAULT_SEED;
  if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("Enter a safe integer seed.");
  }
  return Number(value);
}

export function generateLayout(inputSeed: number) {
  // Addressed vegetation randomness uses 32 bits. Mix wider or signed seeds before drawing samples.
  const seed = inputSeed >= 0 && inputSeed <= 0xffffffff ? inputSeed : vegetationKeyHash(0, String(inputSeed));
  const models = [...PLANT_TREE_SPECIES].sort((a, b) => a.assetId.localeCompare(b.assetId, "en"));
  const species = [...new Set(models.map((m) => m.speciesGroup))].sort();
  const appearances = models.flatMap(({ assetId, speciesGroup }) =>
    Array.from({ length: looksPerModel }, (_, i) => {
      const key = `${assetId}/${i}`;
      const rank = (field: string) => vegetationRank(seed, `forest/look/${key}/${field}`);
      const region = { regionId: key, neighborRegionId: key, regionBlendWeight: 0 };
      function color(role: "bark" | "foliage") {
        const rules = role === "bark" ? PLANT_BARK_VARIATIONS : PLANT_FOLIAGE_VARIATIONS;
        const rule = rules.get(assetId);
        return rule && vegetationColorVariation(seed, speciesGroup, key, region, rule, role);
      }
      return {
        key,
        assetId,
        speciesGroup,
        bark: color("bark"),
        foliage: color("foliage"),
        leafDensity: 0.68 + 0.32 * rank("leaf-density"),
        leafSize: 0.8 + 0.37 * rank("leaf-size"),
        branchLength: 0.92 + 0.17 * rank("branch-length"),
        branchDensity: 0.84 + 0.16 * rank("branch-density"),
        branchCurvature: 0.045 * rank("branch-curvature"),
        branchDirection: rank("branch-direction")
      };
    })
  );
  const options = species.map((group) =>
    appearances.map((a, i) => (a.speciesGroup === group ? i : -1)).filter((i) => i >= 0)
  );
  const ids = Array.from({ length: FOREST_SIZE }, (_, i) => i);
  // Seeded permutation reserves one placement for every appearance, then fills the rest by species.
  const ranked = ids
    .map((i) => ({ i, rank: vegetationRank(seed, `forest/coverage/${i}`) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i);
  const reserved = new Map(appearances.map((_, j) => [ranked[j].i, j]));
  const trees = ids.map((i) => {
    const rank = (field: string) => vegetationRank(seed, `forest/${i}/${field}`);
    const groupOptions = options[Math.floor(rank("species") * options.length)];
    const appearance = reserved.get(i) ?? groupOptions[Math.floor(rank("model-and-look") * groupOptions.length)];
    const cell = (i * 389) % FOREST_SIZE,
      col = cell % 32,
      row = Math.floor(cell / 32);
    const x = (col - 15.5 + (rank("x") - 0.5) * 0.8) * 4.2 + (col < 16 ? -5 : 5);
    const z = (row - 15.5 + (rank("z") - 0.5) * 0.8) * 4.2;
    const height = 0.74 + 0.5 * rank("height");
    return {
      i,
      appearance,
      x,
      z,
      yaw: rank("yaw") * 360,
      height,
      width: height * (0.8 + 0.4 * rank("crown-width")),
      gain: 0.86 + 0.18 * rank("exposure")
    };
  });
  const count = (key: (a: (typeof appearances)[number]) => string) => {
    const totals: Record<string, number> = {};
    for (const tree of trees) {
      const id = key(appearances[tree.appearance]);
      totals[id] = (totals[id] ?? 0) + 1;
    }
    return totals;
  };
  const xs = trees.map((t) => t.x),
    zs = trees.map((t) => t.z);
  return {
    seed: inputSeed,
    appearances,
    trees,
    speciesCounts: count((a) => a.speciesGroup),
    modelCounts: count((a) => a.assetId),
    appearanceCounts: count((a) => a.key),
    fingerprint: vegetationKeyHash(0, JSON.stringify([appearances, trees]))
      .toString(16)
      .padStart(8, "0"),
    center: { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 }
  };
}
export type ForestAppearance = ReturnType<typeof generateLayout>["appearances"][number];
export type TreePlacement = ReturnType<typeof generateLayout>["trees"][number];
