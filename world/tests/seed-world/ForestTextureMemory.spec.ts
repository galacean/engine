import { expect, it } from "vitest";
import { forestTextureMemory } from "../../demos/forest-benchmark/TextureMemory";

it("deduplicates shared mesh LOD textures and excludes selected/shared textures from other modes", () => {
  const shared = { id: 1, bytes: 10 },
    mesh = { id: 2, bytes: 20 },
    atlas = { id: 3, bytes: 40 };
  const meshTextures = [shared, mesh, mesh];
  const cards = [shared, atlas];
  const allModes = [meshTextures, meshTextures, meshTextures, cards];
  expect(forestTextureMemory(cards, allModes, 100)).toEqual({
    treeTextureBytes: 50,
    otherModeTextureBytes: 20,
    otherLabTextureBytes: 30,
    residentTextureBytes: 100
  });
  expect(forestTextureMemory(meshTextures, allModes, 100)).toEqual({
    treeTextureBytes: 30,
    otherModeTextureBytes: 40,
    otherLabTextureBytes: 30,
    residentTextureBytes: 100
  });
});

it("does not silently label inconsistent accounting as zero overhead", () => {
  expect(() => forestTextureMemory([{ id: 1, bytes: 20 }], [], 10)).toThrow("exceed");
});
