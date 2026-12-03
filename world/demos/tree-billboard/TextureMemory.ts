/** Uncompressed texel storage for every allocated mip level, excluding driver overhead. */
export function mipmappedTextureBytes(width: number, height: number, bytesPerPixel: number): number {
  let bytes = 0;
  for (;;) {
    bytes += width * height * bytesPerPixel;
    if (width === 1 && height === 1) return bytes;
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
  }
}

export function mipmappedBlockTextureBytes(
  width: number,
  height: number,
  blockWidth: number,
  blockHeight: number,
  bytesPerBlock: number
): number {
  let bytes = 0;
  for (;;) {
    bytes += Math.ceil(width / blockWidth) * Math.ceil(height / blockHeight) * bytesPerBlock;
    if (width === 1 && height === 1) return bytes;
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
  }
}
