import {
  CameraClearFlags,
  Color,
  CompareFunction,
  Engine,
  GLCapabilityType,
  Logger,
  Matrix,
  RenderBufferStoreAction,
  RenderStateElementKey as Key,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderMacroCollection,
  StencilOperation,
  TextureFilterMode,
  Vector2,
  Vector4,
  maskReadStates,
  maskWriteStates
} from "@galacean/engine";
import type { MaskDrawState, MaskHandler, ModelMesh, RenderElement } from "@galacean/engine";
import type { UIRenderer } from "../../UIRenderer";
import { Image } from "../Image";
import { cameraMaskEdgeTolerance, type ResolvedUIMask } from "./ResolvedUIMask";
import type { UIMaskChain } from "./UIMaskChain";
import { UIMaskPassPlan, type UIMaskDraw } from "./UIMaskPassPlan";
import { UIMaskShaderData } from "./UIMaskShaderData";

type RenderContext = Engine["_renderContext"];
const overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
const spriteMacro = ShaderMacro.getByName("UI_MASK_STENCIL_SPRITE");
const pointMacro = ShaderMacro.getByName("UI_MASK_STENCIL_POINT");
const samplesMacro = ShaderMacro.getByName("RENDERER_UI_SAMPLE_MASK", "1");
const pairMacro = ShaderMacro.getByName("RENDERER_UI_ALPHA_PAIR");
const edgeFillMacro = ShaderMacro.getByName("RENDERER_UI_SAMPLE_MASK", "2");
samplesMacro._fragmentExtension = edgeFillMacro._fragmentExtension = "GL_OES_sample_variables";
const viewport = new Vector4(0, 0, 1, 1);
const clearColor = new Color(0, 0, 0, 0);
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
  private readonly _sampleClips = new Set<UIMaskChain>();
  private _pairData?: UIMaskShaderData;
  private _sampleDraw?: MaskDrawState;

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
      if (
        !context.hasStencil &&
        mask.clip.receiverCount > 1 &&
        context.targetSamples > 1 &&
        context.targetSamples <= 8 &&
        this._engine._hardwareRenderer.canIUse(GLCapabilityType.sampleVariables)
      ) {
        const clip = mask.clip;
        if (this._sampleClips.has(clip) || this._renderSampleMasks(context, element)) {
          if (clip.alphaPair) {
            const pair = (this._pairData ??= new UIMaskShaderData(true));
            if (pair.draw.uniformKey !== clip) {
              pair.draw.uniformKey = clip;
              pair.draw.shaderMacro = pairMacro;
              pair.extended(clip.planes);
              this._setSampleCoordinates(context, pair);
            }
            return pair.draw;
          }
          const draw = this._sampleDraw!;
          const texture = element.texture;
          const solid =
            texture?.width === 1 &&
            texture.height === 1 &&
            element.material.shader === Engine._builtinShaders.ui &&
            element.component.constructor === Image;
          draw.shaderMacro = solid ? edgeFillMacro : samplesMacro;
          if (draw.scissor !== clip.sampleRect) {
            draw.uniformKey = draw.scissor = clip.sampleRect;
            draw.shaderData!.setVector4("renderElement_UISampleRect", clip.sampleRect!);
            draw.shaderData!.setVector2("renderElement_UISampleOffset", clip.sampleOffset!);
          }
          return draw;
        }
      }
      data = (this._extended ??= new UIMaskShaderData(true)).extended(planes);
    } else if (mode !== UIMaskPassPlan.Shader) {
      return mode === UIMaskPassPlan.Skip ? false : undefined;
    }

    this._setSampleCoordinates(context, data!);
    return data!.draw;
  }

  drawStencil(context: RenderContext, _stage: string, element: RenderElement, bits: number): void {
    this._drawPlanes(context, (element._mask as UIMaskDraw).clip, bits);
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
    if (this._pairData) {
      this._pairData.clearTextures();
      this._pairData.draw.uniformKey = undefined;
    }
    this._sampleClips.clear();
    this._sampleDraw?.shaderData!.setTexture("renderElement_UIMaskTexture", null);
  }

  destroy(): void {
    if (this._quad) {
      const buffer = this._quad.vertexBufferBindings[0]!.buffer;
      this._quad.destroy(true);
      buffer.destroy(true);
    }
  }

  private _drawPlanes(context: RenderContext, clip: UIMaskChain, bits: number): void {
    const { planes } = clip;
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
    if (!changed) return;
    // Overlay layers start with a cleared stencil. Only reused bits and Outside planes need initialization.
    if (this._activeBits || outside || !context.camera._globalShaderMacro.isEnable(overlayMacro)) {
      this._drawBits(context, changed, outside);
    }
    this._activeBits = bits;
    for (rest = bits & changed; rest; rest &= rest - 1) {
      const bit = rest & -rest;
      this._drawBits(context, bit, bit & ~outside, this._bitPlanes[bit]);
    }
  }

  /** Pack upcoming clips into a screen-sized budget. Resolve once and blend receivers on the original samples. */
  private _renderSampleMasks(context: RenderContext, first: RenderElement): boolean {
    const engine = this._engine;
    const rhi = engine._hardwareRenderer;
    const { z: width, w: height } = context.pixelViewport;
    const sx = width / engine.canvas.width,
      sy = height / engine.canvas.height;
    const clips = this._sampleClips;
    clips.clear();
    // UICanvas stores the batch index in subDistancePriority. Look ahead without changing draw order.
    const elements = (first.component as UIRenderer)._getRootCanvas()!._batchedRenderElements;
    let x = 0,
      y = 0,
      usedWidth = 0,
      usedHeight = 0;
    for (let i = first.subDistancePriority; i < elements.length; i++) {
      const mask = elements[i]._mask as UIMaskDraw | undefined;
      if (mask?.forwardPlan !== UIMaskPassPlan.PreferStencil) continue;
      const clip = mask.clip;
      if (clip.receiverCount < 2 || clips.has(clip)) continue;
      const b = clip.receiverBounds!;
      // Leave a pixel beyond the rounded bounds so no mask edge can cut through an MSAA sample.
      clip.alphaPair = clip.canSampleSpritePair(2 / sx, 2 / sy);
      if (clip.alphaPair) {
        clips.add(clip);
        continue;
      }
      const left = Math.max(0, Math.floor(b.x * sx) - 1),
        bottom = Math.max(0, Math.floor(b.y * sy) - 1);
      const w = Math.max(1, Math.min(width, Math.ceil(b.z * sx) + 1) - left);
      const h = Math.max(1, Math.min(height, Math.ceil(b.w * sy) + 1) - bottom);
      if (x + w > width) {
        x = 0;
        y = usedHeight;
      }
      if (y + h > height) break;
      (clip.sampleRect ??= new Vector4()).set(left, bottom, w, h);
      (clip.sampleOffset ??= new Vector2()).set(x, y);
      clips.add(clip);
      x += w;
      usedWidth = Math.max(usedWidth, x);
      usedHeight = Math.max(usedHeight, y + h);
    }
    if (!usedWidth) return true;
    const samples = context.targetSamples;
    const { target } = engine._uiOverlayPass!.getLayer(usedWidth, usedHeight, samples);
    // A driver can round the requested sample count up for a particular color format.
    if (target._platformRenderTarget.samples !== samples) {
      clips.clear();
      context.setRenderTarget(null, viewport);
      return false;
    }
    context.setRenderTarget(target, viewport);
    rhi.clearRenderTarget(engine, CameraClearFlags.Color | CameraClearFlags.Stencil, clearColor);
    for (const clip of clips) {
      if (clip.alphaPair) continue;
      // Integer translation retains the screen's projection and sample positions.
      const r = clip.sampleRect!,
        offset = clip.sampleOffset!;
      context.pixelViewport.set(offset.x - r.x, offset.y - r.y, width, height);
      rhi.viewport(offset.x - r.x, offset.y - r.y, width, height);
      rhi.scissor(offset.x, offset.y, r.z, r.w);
      const bits = (1 << clip.planes.length) - 1;
      this._drawPlanes(context, clip, bits);
      this._drawBits(context, bits, bits, undefined, samples);
      this.resetStencil();
    }
    rhi.finishRenderTarget(target, RenderBufferStoreAction.Resolve, RenderBufferStoreAction.Discard);
    context.setRenderTarget(null, viewport);
    const draw = (this._sampleDraw ??= {
      shaderData: new ShaderData(ShaderDataGroup.RenderElement)
    });
    draw.shaderData!.setTexture("renderElement_UIMaskTexture", target.getColorTexture(0));
    return true;
  }

  private _setSampleCoordinates(context: RenderContext, data: ShaderData): void {
    const vp = context.pixelViewport;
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
    data.setVector4("renderElement_UIFragCoordToNDC", fragCoord);
  }

  private _drawBits(
    context: RenderContext,
    bits: number,
    reference: number,
    plane?: ResolvedUIMask,
    samples = 0
  ): void {
    const engine = this._engine;
    const data = (this._stencilUniforms ??= new ShaderData(ShaderDataGroup.RenderElement));
    const pass = Engine._builtinShaders.uiMaskStencil.subShaders[0].passes[plane ? 0 : 1];
    const sprite = plane?.sprite;
    compileMacros.clear();
    compileMacros.unionCollection(engine._macroCollection);
    if (samples) {
      compileMacros.enable(samplesMacro);
      data.setFloat("renderElement_UISamples", samples);
      this._read[Key.StencilStateMask] = bits;
      this._read[Key.StencilStateReferenceValue] = bits;
    }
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
        const { texture } = sprite;
        if (texture.filterMode === TextureFilterMode.Point && (texture.width > 1 || texture.height > 1)) {
          compileMacros.enable(pointMacro);
          if (overlay) compileMacros.enable(overlayMacro);
          this._setSampleCoordinates(context, data);
          data.setMatrix("renderElement_UIMaskSprite", plane.inverse);
        }
        data.setVector4("renderElement_MaskUV", sprite.uv);
        data.setVector4("renderElement_MaskSampling", sprite.sampling);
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
      pass._renderState._applyStates(
        engine,
        false,
        pass._renderStateDataMap,
        data,
        samples ? this._read : this._write,
        data
      );
      const mesh = plane ? this.quad : engine._basicResources.blitMesh;
      engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
    }
    if (sprite) data.setTexture("renderElement_MaskTexture", null);
  }
}
