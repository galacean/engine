import { Engine } from "../Engine";
import { Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";

const ATLAS_GRID = 8;
const SLICE_SIZE = 32;
const ATLAS_SIZE = ATLAS_GRID * SLICE_SIZE; // 256 x 256 (64 packed 3D slices, 0 Texture3D dependency)
const ATLAS_DEPTH = ATLAS_GRID * ATLAS_GRID;
const WEATHER_SIZE = 128;
const MS_LUT_W = 16;
const MS_LUT_H = 8;

const HASH_X = 1597334673;
const HASH_Y = 3812015801;
const HASH_Z = 2798796415;
const UINT_MAX = 0xffffffff;

const _halfFloat = new Float32Array(1);
const _halfInt = new Int32Array(_halfFloat.buffer);

function toHalf(value: number): number {
  _halfFloat[0] = value;
  const encoded = _halfInt[0];
  const bits = (encoded >> 16) & 0x8000;
  let mantissa = (encoded >> 12) & 0x07ff;
  const exponent = (encoded >> 23) & 0xff;
  if (exponent < 103) return bits;
  if (exponent > 142) return bits | 0x7c00;
  if (exponent < 113) {
    mantissa |= 0x0800;
    return bits | ((mantissa >> (114 - exponent)) + ((mantissa >> (113 - exponent)) & 1));
  }
  return (bits | ((exponent - 112) << 10) | (mantissa >> 1)) + (mantissa & 1);
}

function wrapMod(v: number, m: number): number {
  const r = v % m;
  return r < 0 ? r + m : r;
}

function buildHashField3D(freq: number): Float32Array {
  const f = new Float32Array(freq * freq * freq * 3);
  for (let z = 0; z < freq; z++) {
    for (let y = 0; y < freq; y++) {
      for (let x = 0; x < freq; x++) {
        const h = (Math.imul(x, HASH_X) ^ Math.imul(y, HASH_Y) ^ Math.imul(z, HASH_Z)) >>> 0;
        const dst = ((z * freq + y) * freq + x) * 3;
        f[dst] = (Math.imul(h, HASH_X) >>> 0) / UINT_MAX;
        f[dst + 1] = (Math.imul(h, HASH_Y) >>> 0) / UINT_MAX;
        f[dst + 2] = (Math.imul(h, HASH_Z) >>> 0) / UINT_MAX;
      }
    }
  }
  return f;
}

function gradNoise3D(u: number, v: number, w: number, freq: number, f: Float32Array): number {
  const px = u * freq;
  const py = v * freq;
  const pz = w * freq;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const z0 = Math.floor(pz);
  const fx = px - x0;
  const fy = py - y0;
  const fz = pz - z0;
  const tx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const ty = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const tz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const dot = (dx: number, dy: number, dz: number): number => {
    const i = ((wrapMod(z0 + dz, freq) * freq + wrapMod(y0 + dy, freq)) * freq + wrapMod(x0 + dx, freq)) * 3;
    return (f[i] * 2 - 1) * (fx - dx) + (f[i + 1] * 2 - 1) * (fy - dy) + (f[i + 2] * 2 - 1) * (fz - dz);
  };
  const x00 = dot(0, 0, 0) + (dot(1, 0, 0) - dot(0, 0, 0)) * tx;
  const x10 = dot(0, 1, 0) + (dot(1, 1, 0) - dot(0, 1, 0)) * tx;
  const x01 = dot(0, 0, 1) + (dot(1, 0, 1) - dot(0, 0, 1)) * tx;
  const x11 = dot(0, 1, 1) + (dot(1, 1, 1) - dot(0, 1, 1)) * tx;
  const y0v = x00 + (x10 - x00) * ty;
  const y1v = x01 + (x11 - x01) * ty;
  return y0v + (y1v - y0v) * tz;
}

function worley3D(u: number, v: number, w: number, freq: number, f: Float32Array): number {
  const px = u * freq;
  const py = v * freq;
  const pz = w * freq;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const z0 = Math.floor(pz);
  const fx = px - x0;
  const fy = py - y0;
  const fz = pz - z0;
  let minSq = 9.0;
  for (let dz = -1; dz <= 1; dz++) {
    const wz = wrapMod(z0 + dz, freq) * freq;
    for (let dy = -1; dy <= 1; dy++) {
      const wy = (wz + wrapMod(y0 + dy, freq)) * freq;
      for (let dx = -1; dx <= 1; dx++) {
        const i = (wy + wrapMod(x0 + dx, freq)) * 3;
        const a = fx - (f[i] + dx);
        const b = fy - (f[i + 1] + dy);
        const c = fz - (f[i + 2] + dz);
        const sq = a * a + b * b + c * c;
        if (sq < minSq) minSq = sq;
      }
    }
  }
  return Math.max(0, Math.min(1, 1 - Math.sqrt(minSq)));
}

function bakeNoiseAtlasBytes(): Uint8Array {
  const f4 = buildHashField3D(4);
  const f8 = buildHashField3D(8);
  const f16 = buildHashField3D(16);
  const pixels = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  const invSlice = 1 / (SLICE_SIZE - 1);

  for (let z = 0; z < ATLAS_DEPTH; z++) {
    const tileX = (z % ATLAS_GRID) * SLICE_SIZE;
    const tileY = Math.floor(z / ATLAS_GRID) * SLICE_SIZE;
    const w = z / ATLAS_DEPTH;
    for (let y = 0; y < SLICE_SIZE; y++) {
      const v = y * invSlice;
      const rowBase = (tileY + y) * ATLAS_SIZE + tileX;
      for (let x = 0; x < SLICE_SIZE; x++) {
        const u = x * invSlice;
        const wLow = worley3D(u, v, w, 4, f4);
        const wMid = worley3D(u, v, w, 8, f8);
        const wHigh = worley3D(u, v, w, 16, f16);
        const wFbm = wLow * 0.625 + wMid * 0.25 + wHigh * 0.125;
        const pFbm =
          gradNoise3D(u, v, w, 4, f4) * 0.55 + gradNoise3D(u, v, w, 8, f8) * 0.3 + gradNoise3D(u, v, w, 16, f16) * 0.15;
        const billow = Math.min(1, Math.abs(pFbm * 1.65 + 0.5));
        const perlinWorley = wFbm + (1 - wFbm) * billow * 0.6;
        const dst = (rowBase + x) * 4;
        pixels[dst] = Math.round(Math.max(0, Math.min(1, perlinWorley)) * 255);
        pixels[dst + 1] = Math.round(wLow * 255);
        pixels[dst + 2] = Math.round(wMid * 255);
        pixels[dst + 3] = Math.round(wHigh * 255);
      }
    }
  }
  return pixels;
}

function bakeWeatherMapBytes(): Uint8Array {
  const f3 = buildHashField3D(3);
  const f6 = buildHashField3D(6);
  const f12 = buildHashField3D(12);
  const pixels = new Uint8Array(WEATHER_SIZE * WEATHER_SIZE * 4);
  for (let y = 0; y < WEATHER_SIZE; y++) {
    const v = y / WEATHER_SIZE;
    for (let x = 0; x < WEATHER_SIZE; x++) {
      const u = x / WEATHER_SIZE;
      // High-contrast macro cumulus patches with clean blue-sky gaps for dramatic cloud shadows
      const macro =
        gradNoise3D(u, v, 0.13, 3, f3) * 0.56 +
        gradNoise3D(u, v, 0.37, 6, f6) * 0.3 +
        gradNoise3D(u, v, 0.71, 12, f12) * 0.14;
      const cell = worley3D(u, v, 0.25, 3, f3) * 0.6 + worley3D(u, v, 0.5, 6, f6) * 0.4;
      const raw = macro * 1.15 + (cell - 0.58) * 1.35 + 0.46;
      const cov = Math.max(0, Math.min(1, raw));
      const cType = Math.max(0, Math.min(1, gradNoise3D(u, v, 0.83, 3, f3) * 1.1 + 0.5));
      const dst = (y * WEATHER_SIZE + x) * 4;
      pixels[dst] = Math.round(cov * 255);
      pixels[dst + 1] = Math.round(cType * 255);
      pixels[dst + 2] = Math.round(cell * 255);
      pixels[dst + 3] = 255;
    }
  }
  return pixels;
}

function hgPhase(cosTheta: number, g: number): number {
  const g2 = g * g;
  return (1 - g2) / (4 * Math.PI * Math.pow(Math.max(1 + g2 - 2 * g * cosTheta, 1e-4), 1.5));
}

function createMultiScatteringLUT(engine: Engine): { texture: Texture2D; decodeScale: number } {
  const values = new Float32Array(MS_LUT_W * MS_LUT_H);
  const maxOD = 12.0;
  let maxVal = 1e-4;
  for (let y = 0; y < MS_LUT_H; y++) {
    const cosT = (y / (MS_LUT_H - 1)) * 2 - 1;
    for (let x = 0; x < MS_LUT_W; x++) {
      const od = (x / (MS_LUT_W - 1)) * maxOD;
      let s = 0;
      let a = 0.55;
      let b = 0.5;
      let c = 0.55;
      for (let oct = 1; oct <= 4; oct++) {
        const phase = hgPhase(cosT, 0.78 * c) * 0.75 + hgPhase(cosT, -0.32 * c) * 0.25;
        s += a * Math.exp(-od * b) * phase;
        a *= 0.55;
        b *= 0.5;
        c *= 0.55;
      }
      values[y * MS_LUT_W + x] = s;
      if (s > maxVal) maxVal = s;
    }
  }

  const rhi = engine._hardwareRenderer;
  const useHalf = rhi.supportsTextureFormat(TextureFormat.R16G16B16A16_SFloat);
  const texture = new Texture2D(
    engine,
    MS_LUT_W,
    MS_LUT_H,
    useHalf ? TextureFormat.R16G16B16A16_SFloat : TextureFormat.R8G8B8A8_UNorm,
    false,
    false
  );
  texture.isGCIgnored = true;
  texture.wrapModeU = texture.wrapModeV = TextureWrapMode.Clamp;
  texture.filterMode = TextureFilterMode.Bilinear;

  if (useHalf) {
    const buf = new Uint16Array(MS_LUT_W * MS_LUT_H * 4);
    for (let i = 0; i < values.length; i++) {
      buf[i * 4] = toHalf(values[i]);
      buf[i * 4 + 3] = toHalf(1);
    }
    texture.setPixelBuffer(buf);
    return { texture, decodeScale: 1.0 };
  }

  const buf = new Uint8Array(MS_LUT_W * MS_LUT_H * 4);
  for (let i = 0; i < values.length; i++) {
    buf[i * 4] = Math.round(Math.min(1, values[i] / maxVal) * 255);
    buf[i * 4 + 3] = 255;
  }
  texture.setPixelBuffer(buf);
  return { texture, decodeScale: maxVal };
}

/**
 * Shared engine-scoped procedural noise atlas, weather map, and multi-scattering LUT for VolumetricCloud.
 * Ref-counted so GPU memory drops to 0 bytes as soon as no VolumetricCloud is active.
 * @internal
 */
export class VolumetricCloudSharedResources {
  private static readonly _cache = new WeakMap<Engine, VolumetricCloudSharedResources>();

  readonly noiseAtlas: Texture2D;
  readonly defaultWeatherMap: Texture2D;
  readonly multiScatterLUT: Texture2D;
  readonly multiScatterDecodeScale: number;

  private readonly _engine: Engine;
  private _refCount = 0;

  static acquire(engine: Engine): VolumetricCloudSharedResources {
    let res = VolumetricCloudSharedResources._cache.get(engine);
    if (!res) {
      res = new VolumetricCloudSharedResources(engine);
      VolumetricCloudSharedResources._cache.set(engine, res);
    }
    res._refCount++;
    return res;
  }

  private constructor(engine: Engine) {
    this._engine = engine;

    const noise = new Texture2D(engine, ATLAS_SIZE, ATLAS_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    noise.isGCIgnored = true;
    noise.wrapModeU = noise.wrapModeV = TextureWrapMode.Clamp;
    noise.filterMode = TextureFilterMode.Bilinear;
    noise.setPixelBuffer(bakeNoiseAtlasBytes());
    this.noiseAtlas = noise;

    const weather = new Texture2D(engine, WEATHER_SIZE, WEATHER_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    weather.isGCIgnored = true;
    weather.wrapModeU = weather.wrapModeV = TextureWrapMode.Repeat;
    weather.filterMode = TextureFilterMode.Bilinear;
    weather.setPixelBuffer(bakeWeatherMapBytes());
    this.defaultWeatherMap = weather;

    const ms = createMultiScatteringLUT(engine);
    this.multiScatterLUT = ms.texture;
    this.multiScatterDecodeScale = ms.decodeScale;
  }

  release(): void {
    this._refCount--;
    if (this._refCount <= 0) {
      VolumetricCloudSharedResources._cache.delete(this._engine);
      this.noiseAtlas.destroy(true);
      this.defaultWeatherMap.destroy(true);
      this.multiScatterLUT.destroy(true);
    }
  }
}
