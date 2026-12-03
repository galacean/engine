export interface TextureAllocation {
  readonly id: number;
  readonly bytes: number;
}

/** Partition one resident snapshot by texture identity; mesh LODs often share the same textures. */
export function forestTextureMemory(
  selected: readonly TextureAllocation[],
  modes: readonly (readonly TextureAllocation[])[],
  residentTextureBytes: number
) {
  const used = new Map(selected.map((texture) => [texture.id, texture.bytes]));
  const all = new Map(modes.flat().map((texture) => [texture.id, texture.bytes]));
  for (const [id, bytes] of used) all.set(id, bytes);
  const treeTextureBytes = Array.from(used.values()).reduce((sum, bytes) => sum + bytes, 0);
  let otherModeTextureBytes = 0;
  for (const [id, bytes] of all) if (!used.has(id)) otherModeTextureBytes += bytes;
  const otherLabTextureBytes = residentTextureBytes - treeTextureBytes - otherModeTextureBytes;
  if (otherLabTextureBytes < 0) throw new Error("Classified tree textures exceed the engine's resident texture bytes.");
  return { treeTextureBytes, otherModeTextureBytes, otherLabTextureBytes, residentTextureBytes };
}
