import { expect, it } from "vitest";
import { generateLayout, parseForestSeed } from "../../demos/forest-benchmark/ForestLayout";

it("reproduces the same mixed forest while allowing a different seed", () => {
  const first = generateLayout(1729);
  expect(generateLayout(1729)).toEqual(first);
  expect(generateLayout(1730).fingerprint).not.toBe(first.fingerprint);
  expect(first.trees).toHaveLength(1024);
  expect(Object.keys(first.speciesCounts).length).toBeGreaterThan(1);
  expect(first.appearances.every((look) => first.appearanceCounts[look.key] > 0)).toBe(true);
  expect(new Set(first.trees.map(({ x, z }) => `${x},${z}`)).size).toBe(1024);
  expect(first.trees.every((tree) => tree.height > 0 && tree.width > 0)).toBe(true);
});

it("preserves signed and wide seeds, and rejects malformed input", () => {
  expect(parseForestSeed(null)).toBe(1729);
  for (const seed of [-1729, 0, 4294967297]) {
    expect(parseForestSeed(String(seed))).toBe(seed);
    expect(generateLayout(seed)).toEqual(generateLayout(seed));
  }
  expect(generateLayout(4294967297).fingerprint).not.toBe(generateLayout(1).fingerprint);
  for (const value of ["", "1.5", "1729junk", "NaN", "9007199254740992"])
    expect(() => parseForestSeed(value)).toThrow();
});
