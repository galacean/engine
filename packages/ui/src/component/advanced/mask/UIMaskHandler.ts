import {
  CameraClearFlags,
  CompareFunction,
  Engine,
  Logger,
  Matrix,
  MeshTopology,
  ModelMesh,
  RenderStateElementKey as Key,
  RenderStateOverrideFlags,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  ShaderProperty,
  StencilOperation,
  TextureFilterMode,
  Vector3,
  Vector4,
  maskReadStates,
  maskWriteStates
} from "@galacean/engine";
import type { MaskHandler, RenderElement, RenderStateOverrides, ShaderPass } from "@galacean/engine";
import { cameraMaskEdgeTolerance } from "../../UIBounds";
import type { UIMask } from "../UIMask";
import type { UIRenderer } from "../../UIRenderer";

type RenderContext = Engine["_renderContext"];
const overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
const spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
const pointMacro = ShaderMacro.getByName("UI_MASK_STENCIL_POINT");
const fragCoordToMaskSpaceProperty = ShaderProperty.getByName("renderElement_UIFragCoordToMaskSpace");
const maskMVP = new Matrix();
const overlayVP = new Matrix();
const compileMacros = new ShaderMacroCollection();

/** First pixel center on or beyond an NDC edge. Shared by Scissor and single-sample Stencil. */
function pixelEdge(edge: number, pixels: number): number {
  if (edge <= -1 || pixels === 0) return 0;
  if (edge >= 1) return pixels;
  const pixel = Math.floor((edge + 1) * 0.5 * pixels);
  const center = Math.fround((pixel + 0.5 - 0.5 * pixels) * Math.fround(2 / pixels));
  const tolerance = Math.fround(cameraMaskEdgeTolerance(center));
  return center >= Math.fround(Math.fround(edge) - tolerance) ? pixel : pixel + 1;
}

function overlayEdge(edge: number, scale: number, pixels: number): number {
  return Math.max(0, Math.min(pixels, Math.ceil((edge - 1 / 1024) * scale - 0.5)));
}

/** @internal Clips a receiver with one scissor or draws its full mask chain into stencil. */
export class UIMaskHandler implements MaskHandler {
  private readonly _pixelRect = new Vector4();
  private readonly _fragCoordToMaskSpace = new Vector4();
  private readonly _read = maskReadStates(CompareFunction.Equal, 0, 0);
  private readonly _write = maskWriteStates(StencilOperation.Replace, 0, 0);
  private _stencilChain?: readonly UIMask[];
  private _quadMesh?: ModelMesh;
  private _stencilUniforms?: ShaderData;
  private _warnedAttachment = false;

  constructor(private readonly _engine: Engine) {}

  get quadMesh(): ModelMesh {
    if (this._quadMesh) return this._quadMesh;

    const mesh = new ModelMesh(this._engine);
    mesh.isGCIgnored = true;
    const positions = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(1, 1, 0)];
    const restoreContent = () => {
      mesh.setPositions(positions);
      mesh.uploadData(false);
    };
    restoreContent();
    mesh.addSubMesh(0, 4, MeshTopology.TriangleStrip);
    this._engine.resourceManager.addContentRestorer({ resource: mesh, restoreContent });
    return (this._quadMesh = mesh);
  }

  prepare(
    context: RenderContext,
    element: RenderElement,
    pass: ShaderPass,
    out: RenderStateOverrides
  ): RenderStateOverrideFlags | undefined {
    const mask = (element.component as UIRenderer)._mask;
    if (!mask) return RenderStateOverrideFlags.None;
    if (mask._canUseScissor) {
      if (!this._getPixelRect(context, mask._insideBounds, out.scissor)) return;
      return RenderStateOverrideFlags.Scissor;
    }
    // A custom stencil test cannot be replaced with the UI mask comparison.
    if (pass._renderState.stencilState._isEnabled(pass._renderStateDataMap, element.material.shaderData)) return;
    if (context.hasStencil) {
      out.stencil = this._read;
      return RenderStateOverrideFlags.Stencil;
    }
    if (!this._warnedAttachment) {
      Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
      this._warnedAttachment = true;
    }
  }

  exit(context: RenderContext): void {
    const chain = this._stencilChain;
    this.discard();
    if (context.canClearStencil) {
      this._engine._hardwareRenderer.clearRenderTarget(this._engine, CameraClearFlags.Stencil, null);
    } else if (chain) {
      this._drawBits(context, (1 << chain.length) - 1);
    }
  }

  discard(): void {
    this._stencilChain = undefined;
  }

  destroy(): void {
    this._quadMesh?.destroy();
  }

  drawMask(context: RenderContext, element: RenderElement): void {
    const masks = (element.component as UIRenderer)._mask!._activeChain;
    const previous = this._stencilChain;
    if (previous === masks) return;
    // Consecutive chains share their ancestor bits. Clear only the replaced or popped levels.
    let shared = 0;
    while (shared < masks.length && previous?.[shared] === masks[shared]) shared++;
    if (previous || !context.canClearStencil) {
      const changed = (1 << Math.max(previous?.length ?? 0, masks.length)) - (1 << shared);
      if (changed) this._drawBits(context, changed);
    }
    this._stencilChain = masks;

    // Test Inside bits for one and Outside bits for zero.
    let reference = 0;
    for (let i = 0; i < masks.length; i++) {
      const bit = 1 << i;
      if (i >= shared) this._drawBits(context, bit, masks[i]);
      if (!masks[i]._outside) reference |= bit;
    }
    this._read[Key.StencilStateMask] = (1 << masks.length) - 1;
    this._read[Key.StencilStateReferenceValue] = reference;
  }

  private _getPixelRect(context: RenderContext, b: Vector4, out: Vector4): boolean {
    const { x, y, z: width, w: height } = this._engine._hardwareRenderer.currentViewport;
    let left: number, right: number, bottom: number, top: number;
    if (context.camera._globalShaderMacro.isEnable(overlayMacro)) {
      // An external framebuffer can have a different resolution from the canvas.
      const { canvas } = this._engine;
      const sx = width / canvas.width;
      const sy = height / canvas.height;
      left = overlayEdge(b.x, sx, width);
      right = overlayEdge(b.z, sx, width);
      bottom = overlayEdge(b.y, sy, height);
      top = overlayEdge(b.w, sy, height);
    } else {
      left = pixelEdge(b.x, width);
      right = pixelEdge(b.z, width);
      bottom = pixelEdge(context.flipProjection ? -b.w : b.y, height);
      top = pixelEdge(context.flipProjection ? -b.y : b.w, height);
    }
    if (right <= left || top <= bottom) return false;
    out.set(x + left, y + bottom, right - left, top - bottom);
    return true;
  }

  private _getMaskMVP(context: RenderContext, mask: UIMask, overlay: boolean): Matrix | undefined {
    if (mask._isAxisAlignedRect && !overlay && context.singleSampleTarget) {
      // Snap the stencil quad to the same pixel centers as Scissor.
      const rect = this._pixelRect;
      if (!this._getPixelRect(context, mask._maskBounds, rect)) return;
      const { x, y, z: width, w: height } = this._engine._hardwareRenderer.currentViewport;
      const sx = 2 / width,
        sy = 2 / height;
      // prettier-ignore
      return maskMVP.set(
        rect.z * sx, 0, 0, 0,
        0, rect.w * sy, 0, 0,
        0, 0, 0, 0,
        (rect.x - x) * sx - 1, (rect.y - y) * sy - 1, 0, 1
      );
    }

    let vp = context.viewProjectionMatrix;
    if (overlay) {
      // Overlay mask geometry is already relative to the canvas origin.
      vp = overlayVP.copyFrom(context.projectionMatrix);
      vp.elements[12] = vp.elements[13] = -1;
    }
    Matrix.multiply(vp, mask._maskWorld, maskMVP);
    return maskMVP;
  }

  /** Map fragment coordinates to canvas pixels for Overlay and to NDC for camera views. */
  private _getFragCoordToMaskSpace(context: RenderContext, overlay: boolean): Vector4 {
    const vp = this._engine._hardwareRenderer.currentViewport;
    if (overlay) {
      const { canvas } = this._engine;
      return this._fragCoordToMaskSpace.set(canvas.width / vp.z, canvas.height / vp.w, 0, 0);
    }
    const sign = context.flipProjection ? -1 : 1;
    const sx = 2 / Math.max(1, vp.z),
      sy = (2 * sign) / Math.max(1, vp.w);
    return this._fragCoordToMaskSpace.set(sx, sy, vp.x + 0.5 * vp.z, vp.y + 0.5 * vp.w);
  }

  private _setSpriteData(context: RenderContext, mask: UIMask, overlay: boolean, data: ShaderData): void {
    const texture = mask._maskTexture!;
    compileMacros.enable(spriteMacro);
    if (texture.filterMode === TextureFilterMode.Point && (texture.width > 1 || texture.height > 1)) {
      compileMacros.enable(pointMacro);
      if (overlay) compileMacros.enable(overlayMacro);
      data.setVector4(fragCoordToMaskSpaceProperty, this._getFragCoordToMaskSpace(context, overlay));
      data.setMatrix("renderElement_UIMaskSprite", mask._inverse);
    }
    data.setVector4("renderElement_MaskUV", mask._maskUV!);
    data.setVector4("renderElement_MaskSampling", mask._sampling!);
  }

  /** Set the selected bits inside the mask, or clear them across the viewport when no mask is given. */
  private _drawBits(context: RenderContext, bits: number, mask?: UIMask): void {
    const engine = this._engine;
    const data = (this._stencilUniforms ??= new ShaderData(ShaderDataGroup.RenderElement));
    const texture = mask?._maskTexture;
    compileMacros.clear();
    compileMacros.unionCollection(engine._macroCollection);
    if (mask) {
      const overlay = context.camera._globalShaderMacro.isEnable(overlayMacro);
      const mvp = this._getMaskMVP(context, mask, overlay);
      if (!mvp) return;
      data.setMatrix("renderElement_MaskMVP", mvp);
      if (texture) this._setSpriteData(context, mask, overlay, data);
    }

    const pass = Engine._builtinShaders.uiMaskStencil.subShaders[0].passes[mask ? 0 : 1];
    const program = pass._getShaderProgram(engine, compileMacros);
    if (!program.isValid) return;
    program.bind();
    // The first assignment registers the sampler in the RenderElement uniform block.
    if (texture) data.setTexture("renderElement_MaskTexture", texture);
    program.regroupUniformBlocks();
    program.uploadAll(program.renderElementUniformBlock, data);
    program.uploadMultiGroupUniforms(undefined, undefined, undefined, undefined, data);
    if (texture) data.setTexture("renderElement_MaskTexture", null);

    this._write[Key.StencilStateWriteMask] = bits;
    this._write[Key.StencilStateReferenceValue] = mask ? bits : 0;
    pass._renderState._applyStates(engine, false, pass._renderStateDataMap, data, this._write, data);
    const mesh = mask ? this.quadMesh : engine._basicResources.blitMesh;
    engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
  }
}
