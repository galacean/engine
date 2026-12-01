import { Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { ShaderData, ShaderProperty } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureUtils, TextureWrapMode } from "../texture";
import { LensFlareEffect } from "./effects/LensFlareEffect";

/** Extracts highlights and generates flare at low resolution from the composited camera color. @internal */
export class LensFlarePass {
  private static readonly _threshold = ShaderProperty.getByName("material_LensFlareThreshold");
  private static readonly _weights = ShaderProperty.getByName("material_LensFlareWeights");
  private static readonly _shape = ShaderProperty.getByName("material_LensFlareShape");
  private static readonly _halo = ShaderProperty.getByName("material_LensFlareHalo");
  private static readonly _streakStep = ShaderProperty.getByName("material_LensFlareStreakStep");
  private static readonly _streakTexture = ShaderProperty.getByName("material_LensFlareStreakTexture");

  private readonly _material: Material;
  private _outputTarget: RenderTarget | null = null;

  constructor(private readonly _engine: Engine) {
    const material = (this._material = new Material(_engine, Engine._builtinShaders.lensFlare));
    material.isGCIgnored = true;
    material.shaderData.setVector3(LensFlarePass._weights, new Vector3());
    material.shaderData.setVector4(LensFlarePass._shape, new Vector4());
    material.shaderData.setVector2(LensFlarePass._halo, new Vector2());
  }

  /** Generates the flare texture for the Uber blit. Release the output after compositing. */
  onRender(effect: LensFlareEffect, source: Texture2D, uberShaderData: ShaderData): void {
    const engine = this._engine;
    const material = this._material;
    const data = material.shaderData;
    const ghosts = effect.ghostIntensity.value;
    const halo = effect._haloWeight;
    const streaks = effect._streakWeight;
    const total = ghosts + halo + streaks;
    // Keep the mix within the source range and apply the overall gain in Uber.
    data.getVector3(LensFlarePass._weights).set(ghosts / total, halo / total, streaks / total);
    const aspect = source.width / source.height;
    data
      .getVector4(LensFlarePass._shape)
      .set(aspect, effect.ghostSpacing.value || 1, effect.chromaticAberration.value, effect.starburstIntensity.value);
    data.getVector2(LensFlarePass._halo).set(effect.haloRadius.value, effect.haloThickness.value);
    data.setFloat(LensFlarePass._threshold, effect.threshold.value);

    const pool = engine._renderTargetPool;
    const width = Math.max(1, Math.ceil(source.width / 4));
    const height = Math.max(1, Math.ceil(source.height / 4));
    const sourceFormat = source.format;
    // The flare contributes only RGB, so use the packed HDR format when available.
    const format =
      TextureUtils.isHDRFormat(sourceFormat) &&
      engine._hardwareRenderer.supportsRenderTargetColorFormat(TextureFormat.R11G11B10_UFloat)
        ? TextureFormat.R11G11B10_UFloat
        : sourceFormat;
    const isSRGB = source.isSRGBColorSpace;
    const target = (this._outputTarget = this._allocateTarget(width, height, format, isSRGB));
    const highlights = this._allocateTarget(width, height, format, isSRGB);
    let working: RenderTarget | null = null;
    let streakTarget: RenderTarget | null = null;
    try {
      Blitter.blitTexture(engine, source, highlights, 0, undefined, material, 0);

      const highlightTexture = highlights.getColorTexture(0) as Texture2D;
      working = this._allocateTarget(width, height, format, isSRGB);
      let synthesized = working;
      if (streaks > 0) {
        const radius = Math.min(effect.streakLength.value / aspect, 1);
        // A five-tap pass extends the support by twice its stride. Growing strides by five
        // lets the previous pass cover the next stride, with no gaps between the taps.
        const passes = Math.ceil(Math.log1p(2 * radius * width) / Math.log(5));
        let step = (2 * radius) / (5 ** passes - 1);
        streakTarget = this._allocateTarget(width, height, format, isSRGB);
        let input = highlightTexture;
        let output = streakTarget;
        for (let i = 0; i < passes; i++) {
          data.setFloat(LensFlarePass._streakStep, step);
          Blitter.blitTexture(engine, input, output, 0, undefined, material, 1);
          input = output.getColorTexture(0) as Texture2D;
          output = output === streakTarget ? working : streakTarget;
          step *= 5;
        }
        data.setTexture(LensFlarePass._streakTexture, input);
        synthesized = output;
      }
      Blitter.blitTexture(engine, highlightTexture, synthesized, 0, undefined, material, 2);
      Blitter.blitTexture(engine, synthesized.getColorTexture(0) as Texture2D, target, 0, undefined, material, 3);
    } finally {
      data.setTexture(LensFlarePass._streakTexture, null);
      pool.freeRenderTarget(highlights);
      if (working) {
        pool.freeRenderTarget(working);
      }
      if (streakTarget) {
        pool.freeRenderTarget(streakTarget);
      }
    }

    uberShaderData.setFloat(LensFlareEffect._intensityProp, effect.intensity.value * total);
    uberShaderData.setTexture(LensFlareEffect._textureProp, target.getColorTexture(0));
    uberShaderData.enableMacro(LensFlareEffect._enableMacro);
  }

  release(uberShaderData?: ShaderData): void {
    const target = this._outputTarget;
    if (target) {
      uberShaderData?.disableMacro(LensFlareEffect._enableMacro);
      uberShaderData?.setTexture(LensFlareEffect._textureProp, null);
      this._engine._renderTargetPool.freeRenderTarget(target);
      this._outputTarget = null;
    }
  }

  destroy(): void {
    this.release();
    this._material.destroy();
  }

  private _allocateTarget(width: number, height: number, format: TextureFormat, isSRGB: boolean): RenderTarget {
    return this._engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      format,
      null,
      false,
      false,
      isSRGB,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
  }
}
