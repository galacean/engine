import { Vector2, Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Material } from "../material";
import { Blitter } from "../RenderPipeline/Blitter";
import { ShaderProperty } from "../shader";
import { RenderTarget, Texture2D, TextureFilterMode, TextureFormat, TextureWrapMode } from "../texture";
import type { LensFlareEffect } from "./effects/LensFlareEffect";

/** Extracts highlights and generates flare at low resolution from the composited camera color. @internal */
export class ScreenSpaceLensFlareRenderer {
  private static readonly _colorParams = ShaderProperty.getByName("material_ScreenSpaceLensFlareColorParams");
  private static readonly _weights = ShaderProperty.getByName("material_ScreenSpaceLensFlareWeights");

  private readonly _material: Material;

  constructor(private readonly _engine: Engine) {
    const material = (this._material = new Material(_engine, Engine._builtinShaders.screenSpaceLensFlare));
    material.isGCIgnored = true;
    material.shaderData.setVector4(ScreenSpaceLensFlareRenderer._colorParams, new Vector4());
    material.shaderData.setVector2(ScreenSpaceLensFlareRenderer._weights, new Vector2());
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
      const max = halfFloat ? (2 - 2 ** -10) * 2 ** 15 : (2 - 2 ** -23) * 2 ** 127;
      out.set(value, max, max, max);
    }
  }

  render(effect: LensFlareEffect, source: Texture2D, target: RenderTarget): number {
    const engine = this._engine;
    const material = this._material;
    const data = material.shaderData;
    const ghosts = effect.screenSpaceGhostIntensity.value;
    const streaks = effect.screenSpaceStreakIntensity.value;
    const total = ghosts + streaks;
    // Keep the ghost and streak mix in the source range and apply the overall gain in Uber.
    data.getVector2(ScreenSpaceLensFlareRenderer._weights).set(ghosts / total, streaks / total);
    ScreenSpaceLensFlareRenderer.setColorParams(
      data.getVector4(ScreenSpaceLensFlareRenderer._colorParams),
      effect.screenSpaceThreshold.value,
      source.format
    );

    const pool = engine._renderTargetPool;
    const highlights = pool.allocateRenderTarget(
      target.width,
      target.height,
      source.format,
      null,
      false,
      false,
      source.isSRGBColorSpace,
      1,
      TextureWrapMode.Clamp,
      TextureFilterMode.Bilinear
    );
    try {
      Blitter.blitTexture(engine, source, highlights, 0, undefined, material, 0);
      Blitter.blitTexture(engine, highlights.getColorTexture(0) as Texture2D, target, 0, undefined, material, 1);
    } finally {
      pool.freeRenderTarget(highlights);
    }

    return effect.screenSpaceIntensity.value * total;
  }

  destroy(): void {
    this._material.destroy();
  }
}
