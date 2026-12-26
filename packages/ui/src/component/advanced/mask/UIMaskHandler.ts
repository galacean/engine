import {
  CameraClearFlags,
  CompareFunction,
  Engine,
  Logger,
  Matrix,
  MeshTopology,
  ModelMesh,
  RenderStateElementKey as Key,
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
import type { MaskHandler, RenderElement, RenderStateElementMap, ShaderPass } from "@galacean/engine";
import { cameraMaskEdgeTolerance } from "../../UIBounds";
import type { UIMask } from "../UIMask";
import { getEffectiveMask, getMaskPassPlan, uiMaskMacro, UIMaskPassPlan } from "./UIMaskPassPlan";

type RenderContext = Engine["_renderContext"];
const overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
const spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
const pointMacro = ShaderMacro.getByName("UI_MASK_STENCIL_POINT");
const fragCoordProperty = ShaderProperty.getByName("renderer_UIFragCoordToNDC");
const stencilFragCoordProperty = ShaderProperty.getByName("renderElement_UIFragCoordToNDC");
const maskMVP = new Matrix();
const overlayVP = new Matrix();
const compileMacros = new ShaderMacroCollection();

/** A matching lower and upper edge include and exclude the same first pixel center. */
function snappedEdge(edge: number, pixels: number): number {
  if (edge <= -1 || pixels === 0) return -1;
  if (edge >= 1) return 1;
  const pixel = Math.floor((edge + 1) * 0.5 * pixels);
  const center = (2 * pixel + 1) / pixels - 1;
  const boundary = center + cameraMaskEdgeTolerance(center) >= edge ? pixel : pixel + 1;
  return (2 * boundary) / pixels - 1;
}

/** @internal Sets target-dependent sample coordinates or renders the UI chain using one stencil bit per level. */
export class UIMaskHandler implements MaskHandler {
  private readonly _read = maskReadStates(CompareFunction.Equal, 0, 0);
  private readonly _write = maskWriteStates(StencilOperation.Replace, 0, 0);
  private _activeMasks?: readonly UIMask[];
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
    pass: ShaderPass
  ): ShaderMacro | RenderStateElementMap | false | undefined {
    const mask = getEffectiveMask(element);
    if (!mask) return;
    const renderer = element.component;
    const enabled = renderer.shaderData._macroCollection.isEnable(uiMaskMacro);
    const mode = enabled ? UIMaskPassPlan.Shader : getMaskPassPlan(pass, mask);
    if (mode === UIMaskPassPlan.Shader) {
      this._setSampleCoordinates(context, renderer.shaderData, fragCoordProperty);
      return enabled ? undefined : uiMaskMacro;
    }
    if (mode === UIMaskPassPlan.Skip) return false;
    if (mode === UIMaskPassPlan.None) return;
    if (context.hasStencil) return this._read;
    if (!this._warnedAttachment) {
      Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
      this._warnedAttachment = true;
    }
    return false;
  }

  exit(context: RenderContext): void {
    if (context.canClearStencil) {
      this._engine._hardwareRenderer.clearRenderTarget(this._engine, CameraClearFlags.Stencil, null);
    } else {
      this._drawBits(context, (1 << this._activeMasks!.length) - 1, 0);
    }
    this.discard();
  }

  discard(): void {
    this._activeMasks = undefined;
  }

  destroy(): void {
    this._quadMesh?.destroy();
  }

  drawMask(context: RenderContext, _stage: string, element: RenderElement): void {
    const masks = getEffectiveMask(element)!._masks;
    const previous = this._activeMasks;
    if (previous === masks) return;
    // Consecutive chains share their ancestor bits. Clear only the replaced or popped levels.
    let shared = 0;
    while (shared < masks.length && previous?.[shared] === masks[shared]) shared++;
    if (previous || !context.canClearStencil) {
      const changed = (1 << Math.max(previous?.length ?? 0, masks.length)) - (1 << shared);
      if (changed) this._drawBits(context, changed, 0);
    }
    this._activeMasks = masks;
    this._drawMasks(context, masks, shared);
  }

  /** Test Inside bits for one and Outside bits for zero. */
  private _drawMasks(context: RenderContext, masks: readonly UIMask[], shared: number): void {
    let reference = 0;
    for (let i = 0; i < masks.length; i++) {
      const bit = 1 << i;
      if (i >= shared) this._drawBits(context, bit, bit, masks[i]);
      if (!masks[i]._outside) reference |= bit;
    }
    const bits = (1 << masks.length) - 1;
    this._read[Key.StencilStateMask] = bits;
    this._read[Key.StencilStateReferenceValue] = reference;
  }

  private _setSampleCoordinates(context: RenderContext, data: ShaderData, property: ShaderProperty): void {
    const vp = context.pixelViewport;
    // Stencil tiles and cached receiver uniforms use different viewport origins.
    let fragCoord = data.getVector4(property);
    if (!fragCoord) data.setVector4(property, (fragCoord = new Vector4()));
    if (context.camera._globalShaderMacro.isEnable(overlayMacro)) {
      const { canvas } = this._engine;
      const sx = canvas.width / vp.z,
        sy = canvas.height / vp.w;
      fragCoord.set(sx, sy, -vp.x * sx, -vp.y * sy);
    } else {
      const sign = context.flipProjection ? -1 : 1;
      const sx = 2 / Math.max(1, vp.z),
        sy = (2 * sign) / Math.max(1, vp.w);
      fragCoord.set(sx, sy, -1 - vp.x * sx, -sign - vp.y * sy);
    }
  }

  private _drawBits(context: RenderContext, bits: number, reference: number, mask?: UIMask): void {
    const engine = this._engine;
    const data = (this._stencilUniforms ??= new ShaderData(ShaderDataGroup.RenderElement));
    const pass = Engine._builtinShaders.uiMaskStencil.subShaders[0].passes[mask ? 0 : 1];
    const texture = mask?._maskTexture;
    compileMacros.clear();
    compileMacros.unionCollection(engine._macroCollection);
    if (mask) {
      const overlay = context.camera._globalShaderMacro.isEnable(overlayMacro);
      if (mask._axisAligned && !overlay && context.singleSampleTarget) {
        const { z: width, w: height } = context.pixelViewport;
        const b = mask._maskBounds;
        const left = snappedEdge(b.x, width);
        const right = snappedEdge(b.z, width);
        const bottom = snappedEdge(context.flipProjection ? -b.w : b.y, height);
        const top = snappedEdge(context.flipProjection ? -b.y : b.w, height);
        // The stencil writer has no depth test. axisAligned guarantees the entire mask passes depth clipping.
        // prettier-ignore
        maskMVP.set(right - left, 0, 0, 0, 0, top - bottom, 0, 0, 0, 0, 0, 0, left, bottom, 0, 1);
      } else {
        let vp = context.viewProjectionMatrix;
        if (overlay) {
          vp = overlayVP.copyFrom(context.projectionMatrix);
          vp.elements[12] = vp.elements[13] = -1;
        }
        Matrix.multiply(vp, mask._maskWorld, maskMVP);
      }
      data.setMatrix("renderElement_MaskMVP", maskMVP);
      if (texture) {
        compileMacros.enable(spriteMacro);
        if (texture.filterMode === TextureFilterMode.Point && (texture.width > 1 || texture.height > 1)) {
          compileMacros.enable(pointMacro);
          if (overlay) compileMacros.enable(overlayMacro);
          this._setSampleCoordinates(context, data, stencilFragCoordProperty);
          data.setMatrix("renderElement_UIMaskSprite", mask._inverse);
        }
        data.setVector4("renderElement_MaskUV", mask._maskUV!);
        data.setVector4("renderElement_MaskSampling", mask._sampling!);
        data.setTexture("renderElement_MaskTexture", texture);
      }
    }
    const program = pass._getShaderProgram(engine, compileMacros);
    if (program.isValid) {
      program.bind();
      program.regroupUniformBlocks();
      program.uploadAll(program.renderElementUniformBlock, data);
      program.uploadMultiGroupUniforms(undefined, undefined, undefined, undefined, data);
      this._write[Key.StencilStateWriteMask] = bits;
      this._write[Key.StencilStateReferenceValue] = reference;
      pass._renderState._applyStates(engine, false, pass._renderStateDataMap, data, this._write, data);
      const mesh = mask ? this.quadMesh : engine._basicResources.blitMesh;
      engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    }
    if (texture) data.setTexture("renderElement_MaskTexture", null);
  }
}
