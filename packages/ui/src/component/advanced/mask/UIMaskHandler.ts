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
  ShaderProperty,
  StencilOperation,
  TextureFilterMode,
  Vector4,
  maskReadStates,
  maskWriteStates
} from "@galacean/engine";
import type { MaskDrawState, MaskHandler, ModelMesh, RenderElement, Texture } from "@galacean/engine";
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
const extendedMacro = ShaderMacro.getByName("RENDERER_UI_MASK_EXTENDED");
const pairMacro = ShaderMacro.getByName("RENDERER_UI_ALPHA_PAIR", "1");
const clipMacro = ShaderMacro.getByName("RENDERER_UI_ALPHA_PAIR", "2");
clipMacro._vertexExtension = "GL_ANGLE_clip_cull_distance";
const edgeFillMacro = ShaderMacro.getByName("RENDERER_UI_SAMPLE_MASK", "2");
samplesMacro._fragmentExtension = edgeFillMacro._fragmentExtension = "GL_OES_sample_variables";
const fragCoordProperty = ShaderProperty.getByName("renderElement_UIFragCoordToNDC");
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
    const { clip } = mask;
    if (mode === UIMaskPassPlan.Shader) {
      const data = clip.shaderData!;
      this._setSampleCoordinates(context, data);
      return data.draw;
    }
    if (mode === UIMaskPassPlan.Skip) return false;
    if (mode === UIMaskPassPlan.None) return;
    if (mode === UIMaskPassPlan.Coverage && this._sampleDraw) {
      const draw = this._sampleDraw;
      const texture = element.texture;
      const solid =
        texture?.width === 1 &&
        texture.height === 1 &&
        element.material.shader === Engine._builtinShaders.ui &&
        element.component.constructor === Image;
      draw.shaderMacro = solid ? edgeFillMacro : samplesMacro;
      if (draw.scissor !== clip.sampleRect) {
        draw.uniformKey = draw.scissor = clip.sampleRect;
        draw.shaderData!.setVector2("renderElement_UISampleOffset", clip.sampleOffset!);
      }
      return draw;
    }
    if (mode === UIMaskPassPlan.PreferStencil) {
      if (!context.hasStencil && !context.camera._globalShaderMacro.isEnable(overlayMacro)) {
        if (!this._warnedAttachment)
          Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
        this._warnedAttachment = true;
        return false;
      }
      // Assign successive ancestors to the lowest free physical bits.
      const planes = clip.planes;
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
    }
    const data = (this._extended ??= new UIMaskShaderData(true));
    if (data.draw.uniformKey !== clip) {
      data.draw.uniformKey = clip;
      data.draw.shaderMacro =
        mode === UIMaskPassPlan.ClipPair ? clipMacro : mode === UIMaskPassPlan.AlphaPair ? pairMacro : extendedMacro;
      data.extended(clip.planes);
      this._setSampleCoordinates(context, data);
    }
    return data.draw;
  }

  /** Only the intersection of two Inside sprites can be expressed by eight clip distances. */
  selectSamplePlan(clip: UIMaskChain, clipDistance: boolean, padX: number, padY: number): UIMaskPassPlan {
    const { planes } = clip;
    if (planes.length === 2 && planes[0].sprite && planes[1].sprite) {
      if (clipDistance && !planes[0].outside && !planes[1].outside) return UIMaskPassPlan.ClipPair;
      if (clip.containsReceiverBounds(padX, padY)) return UIMaskPassPlan.AlphaPair;
    }
    return UIMaskPassPlan.Coverage;
  }

  clearStencil(context: RenderContext): void {
    this._drawBits(context, this._activeBits, 0);
    this.resetStencil();
  }

  resetStencil(): void {
    this._bitPlanes.length = this._activeBits = 0;
  }

  endView(): void {
    if (this._extended) {
      this._extended.clearTextures();
      this._extended.draw.uniformKey = undefined;
    }
    if (this._sampleDraw) {
      this._sampleDraw.shaderData!.setTexture("renderElement_UIMaskTexture", null);
      this._sampleDraw.scissor = this._sampleDraw.uniformKey = undefined;
    }
  }

  destroy(): void {
    if (this._quad) {
      const buffer = this._quad.vertexBufferBindings[0]!.buffer;
      this._quad.destroy(true);
      buffer.destroy(true);
    }
  }

  drawStencil(context: RenderContext, _stage: string, element: RenderElement, bits: number): void {
    const { planes } = (element._mask as UIMaskDraw).clip;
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

  /** Each tile starts at zero. Test Inside bits for one and Outside bits for zero. */
  drawCoverage(context: RenderContext, clip: UIMaskChain, samples: number): void {
    let reference = 0;
    let bit = 1;
    for (const plane of clip.planes) {
      this._drawBits(context, bit, bit, plane);
      if (!plane.outside) reference |= bit;
      bit <<= 1;
    }
    this._drawBits(context, bit - 1, reference, undefined, samples);
  }

  bindCoverage(texture: Texture | null): void {
    if (!texture) {
      this._sampleDraw = undefined;
      return;
    }
    const draw = (this._sampleDraw ??= { shaderData: new ShaderData(ShaderDataGroup.RenderElement) });
    draw.shaderData!.setTexture("renderElement_UIMaskTexture", texture);
    draw.scissor = undefined;
  }

  private _setSampleCoordinates(context: RenderContext, data: ShaderData): void {
    const vp = context.pixelViewport;
    // Stencil tiles and cached receiver uniforms use different viewport origins.
    let fragCoord = data.getVector4(fragCoordProperty);
    if (!fragCoord) data.setVector4(fragCoordProperty, (fragCoord = new Vector4()));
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
      this._read[Key.StencilStateReferenceValue] = reference;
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
