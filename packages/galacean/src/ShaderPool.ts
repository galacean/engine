import { BuiltinShaders, Shader, ShaderFactory } from "@galacean/engine-core";
import {
  shaderLibrary,
  PBRSource,
  BlinnPhongSource,
  UnlitSource,
  SpriteSource,
  SpriteMaskSource,
  TextSource,
  TextSDFSource,
  TrailSource,
  UIDefaultSource,
  SpineSource,
  SkyboxSource,
  BackgroundTextureSource,
  SkyProceduralSource,
  DepthOnlySource,
  ShadowCasterSource,
  GBufferSource,
  DeferredLightingSource,
  BlitSource,
  BlitScreenSource,
  ParticleSource,
  ParticleFeedbackSource,
  UberSource,
  LensFlareSource,
  FinalSRGBSource,
  FinalAntiAliasingSource,
  BloomSource,
  ScalableAmbientOcclusionSource
} from "@galacean/engine-shader";

/**
 * @internal
 */
export class ShaderPool {
  static init(): void {
    // Register every entry of the built-in shader library so `#include` can resolve them.
    for (const item of shaderLibrary) {
      ShaderFactory.registerInclude(item.path, item.source);
    }
  }

static createShaders(): BuiltinShaders {
    // Pipeline / Blit shaders must be created first — material shaders UsePass from them
    Shader._createFromPrecompiled(BlitSource);
    Shader._createFromPrecompiled(BlitScreenSource);
    Shader._createFromPrecompiled(ShadowCasterSource);
    Shader._createFromPrecompiled(DepthOnlySource);
    Shader._createFromPrecompiled(GBufferSource);
    Shader._createFromPrecompiled(DeferredLightingSource);

    return {
      blit: Shader._createFromPrecompiled(BlitSource),
      blitScreen: Shader._createFromPrecompiled(BlitScreenSource),
      pbr: Shader._createFromPrecompiled(PBRSource),
      blinnPhong: Shader._createFromPrecompiled(BlinnPhongSource),
      unlit: Shader._createFromPrecompiled(UnlitSource),
      skybox: Shader._createFromPrecompiled(SkyboxSource),
      skyProcedural: Shader._createFromPrecompiled(SkyProceduralSource),
      backgroundTexture: Shader._createFromPrecompiled(BackgroundTextureSource),
      sprite: Shader._createFromPrecompiled(SpriteSource),
      spriteMask: Shader._createFromPrecompiled(SpriteMaskSource),
      text: Shader._createFromPrecompiled(TextSource),
      textSDF: Shader._createFromPrecompiled(TextSDFSource),
      trail: Shader._createFromPrecompiled(TrailSource),
      ui: Shader._createFromPrecompiled(UIDefaultSource),
      spine: Shader._createFromPrecompiled(SpineSource),
      particle: Shader._createFromPrecompiled(ParticleSource),
      particleFeedback: Shader._createFromPrecompiled(ParticleFeedbackSource),
      uber: Shader._createFromPrecompiled(UberSource),
      lensFlare: Shader._createFromPrecompiled(LensFlareSource),
      finalSRGB: Shader._createFromPrecompiled(FinalSRGBSource),
      finalAntiAliasing: Shader._createFromPrecompiled(FinalAntiAliasingSource),
      bloom: Shader._createFromPrecompiled(BloomSource),
      scalableAmbientOcclusion: Shader._createFromPrecompiled(ScalableAmbientOcclusionSource)
    };
  }
}
