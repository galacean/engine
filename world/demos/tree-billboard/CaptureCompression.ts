import { GLCapabilityType, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "@galacean/engine";
import type { EncodeRequest, EncodeResult } from "./CaptureCompression.worker";
import { mipmappedBlockTextureBytes, mipmappedTextureBytes } from "./TextureMemory";

type Compression = Omit<EncodeResult, "id" | "levels" | "preview"> & {
  gpuFormat: string;
  gpuBytes: number;
  mipLevels: number;
  colorSpace: "srgb" | "linear";
  readbackMs: number;
  workerMs: number;
  uploadMs: number;
  totalMs: number;
};
const compressed = new WeakMap<Texture2D, { info: Compression; preview: Uint8Array }>();
let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, { resolve(value: EncodeResult): void; reject(error: Error): void }>();

function encode(request: Omit<EncodeRequest, "id">): Promise<EncodeResult> {
  if (!worker) {
    worker = new Worker(new URL("./CaptureCompression.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<EncodeResult & { error?: string }>) => {
      const job = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data);
    };
    worker.onerror = (event) => {
      for (const job of pending.values()) job.reject(new Error(event.message || "KTX2 encoder worker failed."));
      pending.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker!.postMessage({ ...request, id }, [request.pixels.buffer]);
  });
}

export function captureTextureInfo(texture?: Texture2D) {
  return texture ? compressed.get(texture)?.info : undefined;
}

/** Includes the partial 4x4 blocks of the smallest mip levels. */
export function captureTextureBytes(width: number, height: number, texture?: Texture2D, uncompressedBytesPerPixel = 4) {
  const info = captureTextureInfo(texture);
  return info && texture!.format !== TextureFormat.R8G8B8A8_UNorm
    ? mipmappedBlockTextureBytes(width, height, 4, 4, 16)
    : mipmappedTextureBytes(width, height, uncompressedBytesPerPixel);
}

export function captureTexturePixels(texture: Texture2D) {
  const cached = compressed.get(texture);
  if (cached) return cached.preview.slice();
  const pixels = new Uint8Array(texture.width * texture.height * 4);
  texture.getPixelBuffer(pixels);
  return pixels;
}

/** The caller swaps the material and destroys its uncompressed capture after success. */
export async function compressCaptureTexture(source: Texture2D) {
  if (compressed.has(source)) return source;
  if (source.format !== TextureFormat.R8G8B8A8_UNorm) throw new Error("KTX2 capture encoding requires RGBA8 input.");
  const start = performance.now();
  const srgb = source.isSRGBColorSpace;
  const renderer = source.engine._hardwareRenderer;
  const candidates = [
    { format: TextureFormat.ASTC_4x4, target: 10, name: "ASTC 4x4" },
    { format: TextureFormat.BC7, target: 7, name: "BC7" },
    { format: TextureFormat.ETC2_RGBA8, target: 1, name: "ETC2 RGBA8" },
    { format: TextureFormat.BC3, target: 3, name: "BC3" },
    { format: TextureFormat.R8G8B8A8_UNorm, target: 13, name: "RGBA8 fallback" }
  ];
  const target = candidates.find(
    ({ format }) =>
      renderer.supportsTextureFormat(format) &&
      (format !== TextureFormat.BC3 || !srgb || renderer.canIUse(GLCapabilityType.s3tc_srgb))
  )!;
  const pixels = captureTexturePixels(source);
  const readbackMs = performance.now() - start;
  const workerStart = performance.now();
  const result = await encode({
    pixels,
    width: source.width,
    height: source.height,
    target: target.target,
    srgb
  });
  const workerMs = performance.now() - workerStart;
  const uploadStart = performance.now();
  const texture = new Texture2D(source.engine, source.width, source.height, target.format, true, srgb);
  try {
    for (let mip = 0; mip < result.levels.length; mip++) texture.setPixelBuffer(result.levels[mip], mip);
    texture.filterMode = TextureFilterMode.Trilinear;
    texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Clamp;
    texture.name = `${source.name || "Tree capture"} · KTX2/UASTC`;
    compressed.set(texture, {
      preview: result.preview,
      info: {
        gpuFormat: target.name,
        gpuBytes: result.levels.reduce((sum, level) => sum + level.byteLength, 0),
        mipLevels: result.levels.length,
        colorSpace: srgb ? "srgb" : "linear",
        ktx2Bytes: result.ktx2Bytes,
        encodeMs: result.encodeMs,
        transcodeMs: result.transcodeMs,
        readbackMs,
        workerMs,
        uploadMs: performance.now() - uploadStart,
        totalMs: performance.now() - start
      }
    });
    return texture;
  } catch (error) {
    texture.destroy();
    throw error;
  }
}
