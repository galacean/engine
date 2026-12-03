import { expect, it } from "vitest";
import { Texture2D, TextureFormat, WebGLEngine } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import {
  captureColorBytes,
  captureColorInfo,
  captureColorPixels,
  compressCaptureColor
} from "../../demos/tree-billboard/CaptureCompression";

it("encodes real KTX2, retains alpha/mips and uploads the supported albedo format", async () => {
  const canvas = document.createElement("canvas");
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  const source = new Texture2D(engine, 16, 8, TextureFormat.R8G8B8A8_UNorm, true, true);
  let compressed: Texture2D | undefined;
  try {
    const pixels = new Uint8Array(16 * 8 * 4);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) pixels.set([40, 150, 70, 255], (y * 16 + x) * 4);
    source.setPixelBuffer(pixels);
    source.generateMipmaps();
    compressed = await compressCaptureColor(source);
    const info = captureColorInfo(compressed)!;
    expect(info.ktx2Bytes).toBeGreaterThan(80);
    expect(info.mipLevels).toBe(5);
    expect(info.gpuBytes).toBe(captureColorBytes(16, 8, compressed));
    expect(compressed._memorySize).toBe(info.gpuBytes);
    expect(await compressCaptureColor(compressed)).toBe(compressed);
    const decoded = captureColorPixels(compressed);
    for (const [x, alpha] of [
      [2, 255],
      [13, 0]
    ]) {
      const offset = (4 * 16 + x) * 4;
      expect(Math.abs(decoded[offset + 3] - alpha)).toBeLessThanOrEqual(3);
      if (alpha)
        [40, 150, 70].forEach((value, channel) => expect(Math.abs(decoded[offset + channel] - value)).toBeLessThan(8));
    }
    expect(canvas.getContext("webgl2")!.getError()).toBe(0);
  } finally {
    compressed?.destroy();
    source.destroy();
    engine.destroy();
  }
});
