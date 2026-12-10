import { Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { RenderContext } from "../RenderPipeline/RenderContext";
import { Scene } from "../Scene";
import { Material } from "../material/Material";
import { ShaderProperty } from "../shader/ShaderProperty";
import {
  RenderTarget,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode
} from "../texture";
import { drawEnvironmentFullscreen, selectEnvironmentColorFormat } from "./AtmospherePass";
import { EnvironmentQuality } from "./enums/EnvironmentQuality";

const PASS_SKY_CAPTURE = 0;
const PASS_DIFFUSE_SH = 1;
const PASS_SPECULAR_PREFILTER = 2;
const SH_TEX_WIDTH = 9;
const SH_FALLBACK_RANGE = 4.0;

// Per-quality mobile/desktop budgets: [specCubeSize, specSamplesBase, maxDrawsPerFrame]
const IBL_PRESETS: ReadonlyArray<readonly [number, number, number]> = [
  [32, 16, 6], // Low: 32^2x6 spec + 9x1 SH (~0.10 MB), 6 draws/frame across 8 frames
  [64, 24, 9], // Medium: 64^2x6 spec + 9x1 SH (~0.42 MB), 9 draws/frame across 6 frames
  [128, 36, 14] // High: 128^2x6 spec + 9x1 SH (~1.67 MB), 14 draws/frame across 4 frames
];

interface CubemapPair {
  texture: TextureCube;
  target: RenderTarget;
}

interface SHPair {
  texture: Texture2D;
  target: RenderTarget;
}

function createCubeTarget(engine: Engine, size: number, format: TextureFormat, mipmap: boolean): CubemapPair {
  const texture = new TextureCube(engine, size, format, mipmap, false);
  texture.isGCIgnored = true;
  texture.filterMode = mipmap ? TextureFilterMode.Trilinear : TextureFilterMode.Bilinear;
  const target = new RenderTarget(engine, size, size, texture, null, 1);
  target.isGCIgnored = true;
  target.autoGenerateMipmaps = false;
  return { texture, target };
}

function createSHTarget(engine: Engine, format: TextureFormat): SHPair {
  const texture = new Texture2D(engine, SH_TEX_WIDTH, 1, format, false, false);
  texture.isGCIgnored = true;
  texture.filterMode = TextureFilterMode.Point;
  texture.wrapModeU = TextureWrapMode.Clamp;
  texture.wrapModeV = TextureWrapMode.Clamp;
  const target = new RenderTarget(engine, SH_TEX_WIDTH, 1, texture, null, 1);
  target.isGCIgnored = true;
  target.autoGenerateMipmaps = false;
  return { texture, target };
}

function destroyCubePair(pair: CubemapPair): void {
  pair.target.destroy(true);
  pair.texture.destroy(true);
}

function destroySHPair(pair: SHPair): void {
  pair.target.destroy(true);
  pair.texture.destroy(true);
}

/**
 * Progressive, double-buffered realtime Sky + VolumetricCloud IBL generator.
 * @remarks
 * Frame 1 performs an instant synchronous warmup into the front buffers so there are no dark startup frames.
 * Subsequent sun/cloud updates time-slice sky capture (6 faces), pure-GPU L2 SH diffuse projection (1 draw into
 * a 9x1 RGBA16F texture), and GGX specular prefiltering into back buffers according to `AmbientLight.skyQuality`
 * and atomically swap upon completion (zero mid-bake tearing, zero CPU readback, WebGL2 & WebGPU compatible).
 * @internal
 */
export class SkyIBLPass {
  private static readonly _skyViewLUTProp = ShaderProperty.getByName("material_SkyViewLUT");
  private static readonly _cloudCacheProp = ShaderProperty.getByName("material_CloudCache");
  private static readonly _sourceCubeProp = ShaderProperty.getByName("material_SourceCube");
  private static readonly _paramsProp = ShaderProperty.getByName("material_SkyIBLParams");

  private readonly _scene: Scene;
  private readonly _material: Material;
  private readonly _params = new Vector4();
  private readonly _shDecode = new Vector4(1, 0, 0, 0);

  private _source: CubemapPair | null = null;
  private _diffuseSH: [SHPair, SHPair] | null = null;
  private _specular: [CubemapPair, CubemapPair] | null = null;
  private _shUsesNormalizedEncoding = false;
  private _frontIndex = 0;
  private _allocatedQuality: EnvironmentQuality | -1 = -1;

  // Progressive multi-frame state machine (total steps = 6 capture + 1 GPU SH + 6 * mipCount specular)
  private _hasPublished = false;
  private _baking = false;
  private _stepCursor = 0;
  private _pendingSkyTex: Texture2D | null = null;
  private _pendingCloudTex: Texture2D | null = null;
  private _lastSkyTex: Texture2D | null = null;
  private _lastSkyRev = -1;
  private _lastCloudTex: Texture2D | null = null;
  private _lastCloudRev = -1;
  private _destroyed = false;

  get diffuseSHTexture(): Texture2D | null {
    return this._hasPublished && this._diffuseSH ? this._diffuseSH[this._frontIndex].texture : null;
  }

  get specularTexture(): TextureCube | null {
    return this._hasPublished && this._specular ? this._specular[this._frontIndex].texture : null;
  }

  constructor(scene: Scene) {
    this._scene = scene;
    const mat = new Material(scene.engine, Engine._builtinShaders.skyIBL);
    mat.isGCIgnored = true;
    mat._addReferCount(1);
    mat.shaderData.setVector4(SkyIBLPass._paramsProp, this._params);
    this._material = mat;
  }

  onRender(
    context: RenderContext,
    skyViewTexture: Texture2D | null,
    skyViewRevision: number,
    cloudCacheTexture: Texture2D | null,
    cloudRevision: number,
    quality: EnvironmentQuality
  ): void {
    const engine = this._scene.engine;
    const [cubeSize, specBase, maxDraws] = IBL_PRESETS[quality];

    if (this._allocatedQuality !== quality || !this._source) {
      this._releaseTargets();
      const cubeFmt = selectEnvironmentColorFormat(engine, false, true);
      const shFmt = selectEnvironmentColorFormat(engine, true);
      this._shUsesNormalizedEncoding = shFmt === TextureFormat.R8G8B8A8_UNorm;
      if (this._shUsesNormalizedEncoding) {
        this._shDecode.set(SH_FALLBACK_RANGE * 2.0, -SH_FALLBACK_RANGE, 0, 0);
      } else {
        this._shDecode.set(1.0, 0.0, 0, 0);
      }
      this._source = createCubeTarget(engine, cubeSize, cubeFmt, true);
      this._diffuseSH = [createSHTarget(engine, shFmt), createSHTarget(engine, shFmt)];
      this._specular = [
        createCubeTarget(engine, cubeSize, cubeFmt, true),
        createCubeTarget(engine, cubeSize, cubeFmt, true)
      ];
      this._frontIndex = 0;
      this._allocatedQuality = quality;
      this._hasPublished = false;
      this._baking = false;
      this._stepCursor = 0;
    }

    const contextLost =
      this._source.texture._isContentLost ||
      this._diffuseSH![this._frontIndex].texture._isContentLost ||
      this._specular![this._frontIndex].texture._isContentLost;

    const sourceChanged =
      !this._hasPublished ||
      contextLost ||
      this._lastSkyTex !== skyViewTexture ||
      this._lastSkyRev !== skyViewRevision ||
      this._lastCloudTex !== cloudCacheTexture ||
      this._lastCloudRev !== cloudRevision;

    if (sourceChanged) {
      this._lastSkyTex = skyViewTexture;
      this._lastSkyRev = skyViewRevision;
      this._lastCloudTex = cloudCacheTexture;
      this._lastCloudRev = cloudRevision;
      this._pendingSkyTex = skyViewTexture;
      this._pendingCloudTex = cloudCacheTexture;
      if (!this._baking) {
        this._baking = true;
        this._stepCursor = 0;
      }
    }

    if (this._baking) {
      const mipCount = this._specular![0].texture.mipmapCount;
      const totalSteps = 7 + mipCount * 6;
      // Instant synchronous warmup on first publish, quality switch, or context loss; progressive time-slicing afterwards
      const budget = !this._hasPublished || contextLost ? totalSteps : maxDraws;
      const writeIndex = !this._hasPublished || contextLost ? this._frontIndex : 1 - this._frontIndex;
      this._advanceBake(context, writeIndex, budget, cubeSize, specBase, mipCount);
    }

    if (this._hasPublished) {
      this._scene.ambientLight._bindSkyIBL(
        this._scene,
        this._diffuseSH![this._frontIndex].texture,
        this._shDecode,
        this._specular![this._frontIndex].texture
      );
    }
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    const scene = this._scene;
    if (!scene.destroyed) {
      scene.ambientLight._unbindSkyIBL(scene);
    } else {
      scene.ambientLight._clearSkyIBLBindings(scene);
    }

    const msd = this._material.shaderData;
    msd.setTexture(SkyIBLPass._skyViewLUTProp, null);
    msd.setTexture(SkyIBLPass._cloudCacheProp, null);
    msd.setTexture(SkyIBLPass._sourceCubeProp, null);
    this._releaseTargets();
    this._material._addReferCount(-1);
    this._material.destroy(true);
  }

  private _advanceBake(
    context: RenderContext,
    writeIndex: number,
    budget: number,
    cubeSize: number,
    specBase: number,
    mipCount: number
  ): void {
    const engine = this._scene.engine;
    const mat = this._material;
    const msd = mat.shaderData;
    const white = engine._basicResources.whiteTexture2D;
    const skyTex = this._pendingSkyTex;
    const cloudTex = this._pendingCloudTex;
    const hasSky = skyTex ? 1.0 : 0.0;
    const hasCloud = cloudTex ? 1.0 : 0.0;
    const invCloudSize = cloudTex ? 1.0 / Math.max(cloudTex.width, 1) : 0.0;
    const maxMip = Math.max(1, mipCount - 1);
    const diffSrcLod = Math.max(0.0, Math.log2(cubeSize / 16));
    const totalSteps = 7 + mipCount * 6;

    let remaining = budget;
    while (remaining > 0 && this._stepCursor < totalSteps) {
      const step = this._stepCursor;
      if (step < 6) {
        // Stage A: Capture sky + volumetric clouds into 6 faces of source cubemap
        msd.setTexture(SkyIBLPass._sourceCubeProp, null);
        msd.setTexture(SkyIBLPass._skyViewLUTProp, skyTex ?? white);
        msd.setTexture(SkyIBLPass._cloudCacheProp, cloudTex ?? white);
        this._params.set(step, hasSky, hasCloud, invCloudSize);
        drawEnvironmentFullscreen(
          context,
          this._source!.target,
          mat,
          PASS_SKY_CAPTURE,
          0,
          TextureCubeFace.PositiveX + step
        );
        if (step === 5) {
          this._source!.texture._isContentLost = false;
          this._source!.texture.generateMipmaps();
        }
      } else if (step === 6) {
        // Stage B: Single-draw GPU L2 Spherical Harmonics projection into 9x1 texture (zero readPixels)
        msd.setTexture(SkyIBLPass._skyViewLUTProp, null);
        msd.setTexture(SkyIBLPass._cloudCacheProp, null);
        msd.setTexture(SkyIBLPass._sourceCubeProp, this._source!.texture);
        const encInvRange = this._shUsesNormalizedEncoding ? 0.5 / SH_FALLBACK_RANGE : 0.0;
        const encBias = this._shUsesNormalizedEncoding ? 0.5 : 0.0;
        this._params.set(diffSrcLod, encInvRange, encBias, 0.0);
        drawEnvironmentFullscreen(context, this._diffuseSH![writeIndex].target, mat, PASS_DIFFUSE_SH);
      } else {
        // Stage C: GGX specular prefilter across all mip levels
        const specStep = step - 7;
        const mip = Math.floor(specStep / 6);
        const face = specStep % 6;
        const roughness = mip / maxMip;
        const sampleCount =
          mip === 0 ? 1 : mip >= maxMip - 1 ? 12 : Math.min(48, mip === 1 ? Math.round(specBase * 0.65) : specBase);
        msd.setTexture(SkyIBLPass._skyViewLUTProp, null);
        msd.setTexture(SkyIBLPass._cloudCacheProp, null);
        msd.setTexture(SkyIBLPass._sourceCubeProp, this._source!.texture);
        this._params.set(face, roughness, cubeSize, sampleCount);
        drawEnvironmentFullscreen(
          context,
          this._specular![writeIndex].target,
          mat,
          PASS_SPECULAR_PREFILTER,
          mip,
          TextureCubeFace.PositiveX + face
        );
      }
      this._stepCursor++;
      remaining--;
    }

    msd.setTexture(SkyIBLPass._sourceCubeProp, null);

    if (this._stepCursor >= totalSteps) {
      this._diffuseSH![writeIndex].texture._isContentLost = false;
      this._specular![writeIndex].texture._isContentLost = false;
      this._frontIndex = writeIndex;
      this._hasPublished = true;
      this._baking = false;
      this._stepCursor = 0;
    }
  }

  private _releaseTargets(): void {
    if (this._source) {
      destroyCubePair(this._source);
      this._source = null;
    }
    if (this._diffuseSH) {
      destroySHPair(this._diffuseSH[0]);
      destroySHPair(this._diffuseSH[1]);
      this._diffuseSH = null;
    }
    if (this._specular) {
      destroyCubePair(this._specular[0]);
      destroyCubePair(this._specular[1]);
      this._specular = null;
    }
  }
}
