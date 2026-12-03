import { Vector4 } from "@galacean/engine-math";
import { Engine } from "../Engine";
import { Material } from "../material";
import { RenderBufferLoadAction } from "../renderingHardwareInterface";
import { ShaderProperty } from "../shader";
import { Shader } from "../shader/Shader";
import { ShaderData } from "../shader/ShaderData";
import { ShaderMacroCollection } from "../shader/ShaderMacroCollection";
import { ShaderDataGroup } from "../shader/enums/ShaderDataGroup";
import { RenderTarget, Texture2D } from "../texture";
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
   * Blit source mip level 0 over the full destination viewport using a material.
   *
   * @remarks
   * Use {@link RenderBufferLoadAction.DontCare} only when the fragment shader overwrites every pixel and color
   * channel of a single-color offscreen target (no blending, full `ColorWriteMask`, no `discard`); unwritten pixels
   * are undefined. Rendering to the backbuffer or an MRT target automatically falls back to
   * {@link RenderBufferLoadAction.Load}.
   *
   * @param engine - Engine
   * @param source - Source texture
   * @param destination - Destination render target, or `null` for the backbuffer
   * @param material - Material used to draw the blit
   * @param passIndex - Material shader pass index, defaults to 0
   * @param colorLoadAction - Color attachment load action, defaults to {@link RenderBufferLoadAction.Load}
   */
  static blitTexture(
    engine: Engine,
    source: Texture2D,
    destination: RenderTarget | null,
    material: Material,
    passIndex?: number,
    colorLoadAction?: RenderBufferLoadAction
  ): void;

  /**
   * Blit a source texture to a destination render target using a full-screen triangle.
   *
   * @remarks
   * Pass {@link RenderBufferLoadAction.DontCare} only for a full-viewport `(0, 0, 1, 1)` blit to a single-color
   * offscreen target when the fragment shader overwrites every pixel and color channel (no blending, full
   * `ColorWriteMask`, no `discard`); unwritten pixels are undefined. Rendering to the backbuffer, an MRT target, or
   * a partial viewport automatically falls back to {@link RenderBufferLoadAction.Load}.
   *
   * @param engine - Engine
   * @param source - Source texture
   * @param destination - Destination render target, or `null` for the backbuffer
   * @param mipLevel - Source texture mip level to sample, defaults to 0
   * @param viewport - Normalized destination viewport `(x, y, width, height)` in `[0, 1]`, defaults to full target
   * @param material - Material used to draw the blit, or `null` for the built-in copy material
   * @param passIndex - Pass index within the material shader, defaults to 0
   * @param sourceScaleOffset - Scale `(x, y)` and offset `(z, w)` applied to sampled source UVs
   * @param colorLoadAction - Color attachment load action, defaults to {@link RenderBufferLoadAction.Load}
   */
  static blitTexture(
    engine: Engine,
    source: Texture2D,
    destination: RenderTarget | null,
    mipLevel?: number,
    viewport?: Vector4,
    material?: Material | null,
    passIndex?: number,
    sourceScaleOffset?: Vector4,
    colorLoadAction?: RenderBufferLoadAction
  ): void;

  static blitTexture(
    engine: Engine,
    source: Texture2D,
    destination: RenderTarget | null,
    mipLevelOrMaterial: number | Material = 0,
    viewportOrPassIndex: Vector4 | number = PipelineUtils.defaultViewport,
    materialOrLoadAction: Material | RenderBufferLoadAction | null = null,
    passIndex = 0,
    sourceScaleOffset?: Vector4,
    colorLoadAction: RenderBufferLoadAction = RenderBufferLoadAction.Load
  ): void {
    let mipLevel: number;
    let viewport: Vector4;
    let material: Material | null;

    if (mipLevelOrMaterial instanceof Material) {
      mipLevel = 0;
      viewport = PipelineUtils.defaultViewport;
      material = mipLevelOrMaterial;
      passIndex = typeof viewportOrPassIndex === "number" ? viewportOrPassIndex : 0;
      colorLoadAction = typeof materialOrLoadAction === "number" ? materialOrLoadAction : RenderBufferLoadAction.Load;
    } else {
      mipLevel = mipLevelOrMaterial;
      viewport = viewportOrPassIndex as Vector4;
      material = materialOrLoadAction as Material | null;
    }

    const basicResources = engine._basicResources;
    const blitMesh = destination ? basicResources.flipYBlitMesh : basicResources.blitMesh;
    const blitMaterial = material || basicResources.blitMaterial;
    const rhi = engine._hardwareRenderer;
    const context = engine._renderContext;
    const camera = context.camera;

    // We not use projection matrix when blit, but we must modify flipProjection to make front face correct
    context.flipProjection = !!destination;

    const isFullViewport = viewport.x === 0 && viewport.y === 0 && viewport.z === 1 && viewport.w === 1;
    const resolvedLoadAction =
      colorLoadAction === RenderBufferLoadAction.DontCare &&
      destination &&
      destination.colorTextureCount === 1 &&
      isFullViewport
        ? RenderBufferLoadAction.DontCare
        : RenderBufferLoadAction.Load;
    context.setRenderTarget(destination, viewport, 0, undefined, resolvedLoadAction);

    const rendererShaderData = Blitter._rendererShaderData;

    rendererShaderData.setTexture(Blitter._blitTextureProperty, source);
    rendererShaderData.setFloat(Blitter._blitMipLevelProperty, mipLevel);
    Blitter._texelSize.set(1 / source.width, 1 / source.height, source.width, source.height);
    rendererShaderData.setVector4(Blitter._blitTexelSizeProperty, Blitter._texelSize);
    rendererShaderData.setVector4(Blitter._sourceScaleOffsetProperty, sourceScaleOffset ?? Blitter._defaultScaleOffset);

    const pass = blitMaterial.shader.subShaders[0].passes[passIndex];
    const compileMacros = Shader._compileMacros;

    ShaderMacroCollection.unionCollection(
      camera._globalShaderMacro,
      blitMaterial.shaderData._macroCollection,
      compileMacros
    );

    ShaderMacroCollection.unionCollection(compileMacros, engine._macroCollection, compileMacros);

    const program = pass._getShaderProgram(engine, compileMacros);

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

    rhi.drawPrimitive(blitMesh._primitive, blitMesh.subMesh, program);
    rendererShaderData.setTexture(Blitter._blitTextureProperty, null);
  }
}
