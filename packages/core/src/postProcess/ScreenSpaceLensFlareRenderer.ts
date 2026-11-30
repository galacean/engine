import { Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { ShaderProperty } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import type { LensFlareEffect } from "./effects/LensFlareEffect";

/** Extracts highlights and generates flare at low resolution from the composited camera color. @internal */
export class ScreenSpaceLensFlareRenderer {
  private static readonly _maxFloat32 = (2 - 2 ** -23) * 2 ** 127;
  private static readonly _colorParams = ShaderProperty.getByName("material_ScreenSpaceLensFlareColorParams");
  private static readonly _weights = ShaderProperty.getByName("material_ScreenSpaceLensFlareWeights");
  private static readonly _shape = ShaderProperty.getByName("material_ScreenSpaceLensFlareShape");
  private static readonly _halo = ShaderProperty.getByName("material_ScreenSpaceLensFlareHalo");
  private static readonly _streakStep = ShaderProperty.getByName("material_ScreenSpaceLensFlareStreakStep");
  private static readonly _streakTexture = ShaderProperty.getByName("material_ScreenSpaceLensFlareStreakTexture");

  private readonly _material: Material;

  constructor(private readonly _engine: Engine) {
    const material = (this._material = new Material(_engine, Engine._builtinShaders.screenSpaceLensFlare));
    material.isGCIgnored = true;
    material.shaderData.setVector4(ScreenSpaceLensFlareRenderer._colorParams, new Vector4());
    material.shaderData.setVector3(ScreenSpaceLensFlareRenderer._weights, new Vector3());
    material.shaderData.setVector4(ScreenSpaceLensFlareRenderer._shape, new Vector4());
    material.shaderData.setVector2(ScreenSpaceLensFlareRenderer._halo, new Vector2());
  }

  static setColorParams(out: Vector4, value: number, format?: TextureFormat): void {
    if (format === TextureFormat.R11G11B10_UFloat) {
      // The packed unsigned float has five exponent bits and six or five fraction bits.
      const rgMax = (2 - 2 ** -6) * 2 ** 15;
      const bMax = (2 - 2 ** -5) * 2 ** 15;
      out.set(value, rgMax, rgMax, bMax);
    } else {
      const halfFloat =
        format === TextureFormat.R16G16B16A16_SFloat ||
        format === TextureFormat.R16G16_SFloat ||
        format === TextureFormat.R16_SFloat;
      const max = halfFloat ? (2 - 2 ** -10) * 2 ** 15 : ScreenSpaceLensFlareRenderer._maxFloat32;
      out.set(value, max, max, max);
    }
  }

  allocateTarget(
    source: Texture2D,
    width = Math.max(1, Math.ceil(source.width / 4)),
    height = Math.max(1, Math.ceil(source.height / 4))
  ): RenderTarget {
    return this._engine._renderTargetPool.allocateRenderTarget(
      width,
      height,
      source.format,
      null,
      false,
      false,
      source.isSRGBColorSpace,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
  }

  render(effect: LensFlareEffect, source: Texture2D, target: RenderTarget): number {
    const engine = this._engine;
    const material = this._material;
    const data = material.shaderData;
    const ghosts = effect.screenSpaceGhostIntensity.value;
    const halo = effect._haloWeight;
    const streaks = effect._streakWeight;
    const total = ghosts + halo + streaks;
    // Keep the mix within the source range and apply the overall gain in Uber.
    data.getVector3(ScreenSpaceLensFlareRenderer._weights).set(ghosts / total, halo / total, streaks / total);
    const aspect = source.width / source.height;
    data
      .getVector4(ScreenSpaceLensFlareRenderer._shape)
      .set(
        aspect,
        effect.screenSpaceGhostSpacing.value || 1,
        effect.screenSpaceChromaticAberration.value,
        effect.screenSpaceStarburstIntensity.value
      );
    data
      .getVector2(ScreenSpaceLensFlareRenderer._halo)
      .set(effect.screenSpaceHaloRadius.value, effect.screenSpaceHaloThickness.value);
    const colorParams = data.getVector4(ScreenSpaceLensFlareRenderer._colorParams);
    ScreenSpaceLensFlareRenderer.setColorParams(colorParams, effect.screenSpaceThreshold.value, source.format);
    // A half-threshold knee is dark below half the threshold. Preserve that range for very high values.
    colorParams.x = Math.min(
      colorParams.x,
      2 * Math.max(colorParams.y, colorParams.z, colorParams.w),
      ScreenSpaceLensFlareRenderer._maxFloat32
    );

    const pool = engine._renderTargetPool;
    const { width, height } = target;
    const highlights = this.allocateTarget(source, width, height);
    let working: RenderTarget | null = null;
    let streakTarget: RenderTarget | null = null;
    try {
      Blitter.blitTexture(engine, source, highlights, 0, undefined, material, 0);

      const highlightTexture = highlights.getColorTexture(0) as Texture2D;
      working = this.allocateTarget(source, width, height);
      let synthesized = working;
      if (streaks > 0) {
        const radius = Math.min(effect.screenSpaceStreakLength.value / aspect, 1);
        // A five-tap pass extends the support by twice its stride. Growing strides by five
        // lets the previous pass cover the next stride, with no gaps between the taps.
        const passes = Math.ceil(Math.log1p(2 * radius * width) / Math.log(5));
        let step = (2 * radius) / (5 ** passes - 1);
        streakTarget = this.allocateTarget(source, width, height);
        let input = highlightTexture;
        let output = streakTarget;
        for (let i = 0; i < passes; i++) {
          data.setFloat(ScreenSpaceLensFlareRenderer._streakStep, step);
          Blitter.blitTexture(engine, input, output, 0, undefined, material, 1);
          input = output.getColorTexture(0) as Texture2D;
          output = output === streakTarget ? working : streakTarget;
          step *= 5;
        }
        data.setTexture(ScreenSpaceLensFlareRenderer._streakTexture, input);
        synthesized = output;
      }
      Blitter.blitTexture(engine, highlightTexture, synthesized, 0, undefined, material, 2);
      Blitter.blitTexture(engine, synthesized.getColorTexture(0) as Texture2D, target, 0, undefined, material, 3);
    } finally {
      data.setTexture(ScreenSpaceLensFlareRenderer._streakTexture, null);
      pool.freeRenderTarget(highlights);
      if (working) {
        pool.freeRenderTarget(working);
      }
      if (streakTarget) {
        pool.freeRenderTarget(streakTarget);
      }
    }

    return effect.screenSpaceIntensity.value * total;
  }

  destroy(): void {
    this._material.destroy();
  }
}
