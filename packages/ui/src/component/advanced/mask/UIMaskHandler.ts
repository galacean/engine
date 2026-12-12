import {
  CompareFunction,
  Engine,
  Logger,
  Matrix,
  RenderStateElementKey as Key,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  StencilOperation,
  Vector4,
  maskReadStates,
  maskWriteStates
} from "@galacean/engine";
import type { MaskDrawState, MaskHandler, ModelMesh, RenderElement } from "@galacean/engine";
import { cameraMaskEdgeTolerance, type ResolvedUIMask } from "./ResolvedUIMask";
import { UIMaskPassPlan, type UIMaskDraw } from "./UIMaskPassPlan";
import { UIMaskShaderData } from "./UIMaskShaderData";

type RenderContext = Engine["_renderContext"];
const overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
const spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
const fragCoord = new Vector4();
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

/** @internal Selects the shader variant or renders the UI chain into its granted stencil bits. */
export class UIMaskHandler implements MaskHandler {
  private readonly _read = maskReadStates(CompareFunction.Equal, 0, 0);
  private readonly _write = maskWriteStates(StencilOperation.Replace, 0, 0);
  private readonly _stencilDraw: MaskDrawState = { renderStates: this._read };
  private readonly _bitPlanes: (ResolvedUIMask | undefined)[] = [];
  private _activeBits = 0;
  private _quad?: ModelMesh;
  private _stencilUniforms?: ShaderData;
  private _extended?: UIMaskShaderData;
  private _warnedAttachment = false;

  constructor(private readonly _engine: Engine) {}

  get quad(): ModelMesh {
    return (this._quad ??= this._engine._basicResources._createBlitMesh(
      this._engine,
      new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0])
    ));
  }

  prepare(
    context: RenderContext,
    element: RenderElement,
    passIndex: number,
    available: number
  ): MaskDrawState | false | undefined {
    const mask = element._mask as UIMaskDraw | undefined;
    if (!mask) return;
    const mode = mask.passPlans?.[passIndex] ?? mask.forwardPlan;
    let data = mask.clip.shaderData;
    if (mode === UIMaskPassPlan.PreferStencil) {
      if (!context.hasStencil && !context.camera._globalShaderMacro.isEnable(overlayMacro)) {
        if (!this._warnedAttachment)
          Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
        this._warnedAttachment = true;
        return false;
      }
      // Assign successive ancestors to the lowest free physical bits.
      const planes = mask.clip.planes;
      let rest = available;
      let depth = 0;
      while (rest && depth < planes.length) {
        rest &= rest - 1;
        depth++;
      }
      if (depth === planes.length) {
        const bits = available ^ rest;
        this._read[Key.StencilStateMask] = bits;
        this._read[Key.StencilStateReferenceValue] = bits;
        this._stencilDraw.stencilBits = bits;
        return this._stencilDraw;
      }
      data = (this._extended ??= new UIMaskShaderData(true)).extended(planes);
    } else if (mode !== UIMaskPassPlan.Shader) {
      return mode === UIMaskPassPlan.Skip ? false : undefined;
    }

    const vp = context.pixelViewport;
    if (context.camera._globalShaderMacro.isEnable(overlayMacro)) {
      const { canvas } = this._engine;
      fragCoord.set(canvas.width / vp.z, canvas.height / vp.w, 0, 0);
    } else {
      const sign = context.flipProjection ? -1 : 1;
      const sx = 2 / Math.max(1, vp.z),
        sy = (2 * sign) / Math.max(1, vp.w);
      fragCoord.set(sx, sy, -1 - vp.x * sx, -sign - vp.y * sy);
    }
    data!.setVector4("renderElement_UIFragCoordToNDC", fragCoord);
    return data!.draw;
  }

  drawStencil(context: RenderContext, _stage: string, element: RenderElement, bits: number): void {
    const planes = (element._mask as UIMaskDraw).clip.planes;
    // Each bit stores one plane's coverage, independent of the other ancestors.
    let changed = this._activeBits & ~bits;
    let outside = 0;
    let rest = bits;
    for (const plane of planes) {
      const bit = rest & -rest;
      if (!(this._activeBits & bit) || this._bitPlanes[bit] !== plane) {
        changed |= bit;
        if (plane.outside) outside |= bit;
        this._bitPlanes[bit] = plane;
      }
      rest ^= bit;
    }
    this._activeBits = bits;
    if (!changed) return;
    this._drawBits(context, changed, outside);
    for (rest = bits & changed; rest; rest &= rest - 1) {
      const bit = rest & -rest;
      this._drawBits(context, bit, bit & ~outside, this._bitPlanes[bit]);
    }
  }

  clearStencil(context: RenderContext): void {
    this._drawBits(context, this._activeBits, 0);
    this.resetStencil();
  }

  resetStencil(): void {
    this._bitPlanes.length = this._activeBits = 0;
  }

  endView(): void {
    this._extended?.clearTextures();
  }

  destroy(): void {
    if (this._quad) {
      const buffer = this._quad.vertexBufferBindings[0]!.buffer;
      this._quad.destroy(true);
      buffer.destroy(true);
    }
  }

  private _drawBits(context: RenderContext, bits: number, reference: number, plane?: ResolvedUIMask): void {
    const engine = this._engine;
    const data = (this._stencilUniforms ??= new ShaderData(ShaderDataGroup.RenderElement));
    const pass = Engine._builtinShaders.uiMaskStencil.subShaders[0].passes[plane ? 0 : 1];
    const sprite = plane?.sprite;
    compileMacros.clear();
    compileMacros.unionCollection(engine._macroCollection);
    if (plane) {
      const overlay = context.camera._globalShaderMacro.isEnable(overlayMacro);
      if (plane.axisAligned && !overlay && context.singleSampleTarget) {
        const { z: width, w: height } = context.pixelViewport;
        const b = plane.bounds;
        const left = snappedEdge(b.x, width);
        const right = snappedEdge(b.z, width);
        const bottom = snappedEdge(context.flipProjection ? -b.w : b.y, height);
        const top = snappedEdge(context.flipProjection ? -b.y : b.w, height);
        // The stencil writer has no depth test. axisAligned guarantees the entire plane passes depth clipping.
        // prettier-ignore
        maskMVP.set(right - left, 0, 0, 0, 0, top - bottom, 0, 0, 0, 0, 0, 0, left, bottom, 0, 1);
      } else {
        let vp = context.viewProjectionMatrix;
        if (overlay) {
          vp = overlayVP.copyFrom(context.projectionMatrix);
          vp.elements[12] = vp.elements[13] = -1;
        }
        Matrix.multiply(vp, plane.world, maskMVP);
      }
      data.setMatrix("renderElement_MaskMVP", maskMVP);
      if (sprite) {
        compileMacros.enable(spriteMacro);
        data.setVector4("renderElement_MaskUV", sprite.uv);
        data.setVector4("renderElement_MaskSampling", sprite.sampling);
        data.setTexture("renderElement_MaskTexture", sprite.texture);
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
      const mesh = plane ? this.quad : engine._basicResources.blitMesh;
      engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    }
    if (sprite) data.setTexture("renderElement_MaskTexture", null);
  }
}
