import { expect, it } from "vitest";
import { mipmappedBlockTextureBytes } from "../../demos/tree-billboard/TextureMemory";

it("counts padded blocks in every compressed mip, including rectangular and tiny levels", () => {
  expect(mipmappedBlockTextureBytes(16, 8, 4, 4, 16)).toBe(128 + 32 + 16 + 16 + 16);
  expect(mipmappedBlockTextureBytes(3, 5, 4, 4, 16)).toBe(32 + 16 + 16);
  expect(mipmappedBlockTextureBytes(1, 1, 4, 4, 16)).toBe(16);
});
