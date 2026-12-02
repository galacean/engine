import { Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Material } from "../material";
import { ShaderProperty } from "../shader";
import { Shader } from "../shader/Shader";
import { ShaderData } from "../shader/ShaderData";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ShaderDataGroup } from "../shader/enums/ShaderDataGroup";
import { RenderTarget, Texture2D, TextureUsage } from "../texture";
import { PipelineUtils } from "./PipelineUtils";

/**
 * A helper class to blit texture to destination render target.
 */
export class Blitter {
  private static _blitTextureProperty = ShaderProperty.getByName("renderer_BlitTexture");
  private static _blitMipLevelProperty = ShaderProperty.getByName("renderer_BlitMipLevel");
  private static _blitTexelSizeProperty = ShaderProperty.getByName("renderer_texelSize"); // x: 1/width, y: 1/height, z: width, w: height
  private static _sourceScaleOffsetProperty = ShaderProperty.getByName("renderer_SourceScaleOffset");

  private static _rendererShaderData = new ShaderData(ShaderDataGroup.Renderer);
  private static _texelSize = new Vector4();
  private static _defaultScaleOffset = new Vector4(1, 1, 0, 0);

  /**
   * Blit texture to destination render target using a triangle.
   * @remarks Supports same-texture cross-mip blits on single-sample immutable textures (`usage !== TextureUsage.Dynamic`)
   * when `mipLevel !== destMipLevel`, temporarily restricting the texture's mip sampling range to `[mipLevel, mipLevel]`
   * and exposing `renderer_BlitMipLevel = 0` (relative to `TEXTURE_BASE_LEVEL`).
   * For multisampled render targets (`effective antiAliasing > 1`), draws write into an independent multisample
   * renderbuffer rather than the color texture directly; callers must explicitly resolve (`_blitRenderTarget()`)
   * before sampling the newly written mip level.
   * @param engine - Engine
   * @param source - Source texture
   * @param destination - Destination render target
   * @param mipLevel - Source mip level to sample
   * @param viewport - Viewport
   * @param material - The material to use when blit
   * @param passIndex - Pass index to use of the provided material
   * @param sourceScaleOffset - Source scale and offset
   * @param destMipLevel - Destination mip level to render into
   */
  static blitTexture(
    engine: Engine,
    source: Texture2D,
    destination: RenderTarget | null,
    mipLevel: number = 0,
    viewport: Vector4 = PipelineUtils.defaultViewport,
    material: Material | null = null,
    passIndex = 0,
    sourceScaleOffset?: Vector4,
    destMipLevel: number = 0
  ): void {
    if (!Number.isInteger(destMipLevel) || destMipLevel < 0) {
      throw new RangeError(`Blitter.blitTexture destMipLevel must be a non-negative integer, got ${destMipLevel}.`);
    }

    const rhi = engine._hardwareRenderer;
    let isSameTexture = false;
    if (destination && Math.min(destination.antiAliasing, rhi.capability.maxAntiAliasing) <= 1) {
      for (let i = 0, n = destination.colorTextureCount; i < n; i++) {
        if (destination.getColorTexture(i) === source) {
          isSameTexture = true;
          break;
        }
      }
      if (!isSameTexture && destination.depthTexture === source) {
        isSameTexture = true;
      }
    }

    if (isSameTexture) {
      if (
        !Number.isInteger(mipLevel) ||
        mipLevel < 0 ||
        mipLevel >= source.mipmapCount ||
        destMipLevel >= source.mipmapCount
      ) {
        throw new RangeError(
          `Blitter.blitTexture mip level out of range: mipLevel=${mipLevel}, destMipLevel=${destMipLevel}, mipmapCount=${source.mipmapCount}.`
        );
      }
      if (mipLevel === destMipLevel) {
        throw new Error(
          `Blitter.blitTexture cannot sample and render to the same mip level (${mipLevel}) of the same texture.`
        );
      }
      if (source.usage === TextureUsage.Dynamic) {
        throw new Error(
          "Blitter.blitTexture cross-mip feedback isolation requires an immutable texture (usage !== TextureUsage.Dynamic)."
        );
      }
    }

    const basicResources = engine._basicResources;
    const blitMesh = destination ? basicResources.flipYBlitMesh : basicResources.blitMesh;
    const blitMaterial = material || basicResources.blitMaterial;
    const context = engine._renderContext;
    const camera = context.camera;
    const pass = blitMaterial.shader.subShaders[0].passes[passIndex];

    // We not use projection matrix when blit, but we must modify flipProjection to make front face correct
    const previousFlipProjection = context.flipProjection;
    context.flipProjection = !!destination;

    context.setRenderTarget(destination, viewport, destMipLevel);

    const compileMacros = Shader._compileMacros;

    ShaderMacroCollection.unionCollection(
      camera._globalShaderMacro,
      blitMaterial.shaderData._macroCollection,
      compileMacros
    );

    ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);

    const program = pass._getShaderProgram(engine, compileMacros);

    const rendererShaderData = Blitter._rendererShaderData;
    const sourceWidth = Math.max(1, source.width >> mipLevel);
    const sourceHeight = Math.max(1, source.height >> mipLevel);

    rendererShaderData.setTexture(Blitter._blitTextureProperty, source);
    rendererShaderData.setFloat(Blitter._blitMipLevelProperty, isSameTexture ? 0 : mipLevel);
    Blitter._texelSize.set(1 / sourceWidth, 1 / sourceHeight, sourceWidth, sourceHeight);
    rendererShaderData.setVector4(Blitter._blitTexelSizeProperty, Blitter._texelSize);
    rendererShaderData.setVector4(Blitter._sourceScaleOffsetProperty, sourceScaleOffset ?? Blitter._defaultScaleOffset);

    if (isSameTexture) {
      source._platformTexture.setMipLevelRange(mipLevel, mipLevel);
    }

    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.sceneUniformBlock, camera.scene!.shaderData);
    program.uploadAll(program.cameraUniformBlock, camera.shaderData);
    program.uploadAll(program.rendererUniformBlock, rendererShaderData);
    program.uploadAll(program.materialUniformBlock, blitMaterial.shaderData);
    program.uploadMultiGroupUniforms(
      camera.scene!.shaderData,
      camera.shaderData,
      rendererShaderData,
      blitMaterial.shaderData,
      undefined
    );
    program.uploadUnGroupTextures();

    const renderState = pass._renderState;
    renderState._applyStates(engine, false, pass._renderStateDataMap, blitMaterial.shaderData);
    context.flipProjection = previousFlipProjection;

    rhi.drawPrimitive(blitMesh._primitive, blitMesh.subMesh, program);

    if (isSameTexture) {
      source._platformTexture.setMipLevelRange(0, source.mipmapCount - 1);
    }
    rendererShaderData.setTexture(Blitter._blitTextureProperty, null);
  }
}
