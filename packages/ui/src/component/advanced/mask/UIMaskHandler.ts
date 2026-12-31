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
  Vector3,
  Vector4
} from "@galacean/engine";
import type { MaskHandler, RenderElement, RenderStateElementMap, ShaderPass } from "@galacean/engine";
import { getScissorBounds } from "../../UIBounds";
import { UIMask } from "../UIMask";
import type { UIRenderer } from "../../UIRenderer";

type RenderContext = Engine["_renderContext"];
const overlayMacro = ShaderMacro.getByName("CAMERA_UI_OVERLAY");
const stencilRect = new Vector4();
const overlayVP = new Matrix();
const compileMacros = new ShaderMacroCollection();

/** @internal Combines a single scissor with stencil tests for the remaining shapes. */
export class UIMaskHandler implements MaskHandler {
  // Up to eight active masks. Chains with the same depth and Inside bits share one stencil test.
  private static readonly _readStates: Readonly<RenderStateElementMap>[][] = [];

  private static _getReadStates(mask: UIMask): Readonly<RenderStateElementMap> {
    const depth = mask._stencilChain.length;
    const reference = mask._stencilReference;
    const states = (UIMaskHandler._readStates[depth] ??= []);
    return (states[reference] ??= {
      [Key.StencilStateEnabled]: true,
      [Key.StencilStateWriteMask]: 0,
      [Key.StencilStateMask]: (1 << depth) - 1,
      [Key.StencilStateReferenceValue]: reference,
      [Key.StencilStateCompareFunctionFront]: CompareFunction.Equal,
      [Key.StencilStateCompareFunctionBack]: CompareFunction.Equal
    });
  }

  private readonly _pixelRect = new Vector4();
  private _stencilChain?: readonly UIMask[];
  private _quadMesh?: ModelMesh;
  private _clearData?: ShaderData;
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
    out: { scissor?: Readonly<Vector4>; customRenderStates?: Readonly<RenderStateElementMap> }
  ): boolean {
    const mask = (element.component as UIRenderer)._mask;
    if (!mask) return true;
    if (mask._scissorRect) {
      if (!this._getPixelRect(context, mask._scissorRect, this._pixelRect)) return false;
      out.scissor = this._pixelRect;
    }
    if (!mask._stencilChain.length) return true;
    // A custom stencil test cannot be replaced with the UI mask comparison.
    if (pass._renderState.stencilState._isEnabled(pass._renderStateDataMap, element.material.shaderData)) return false;
    if (context.hasStencil) {
      out.customRenderStates = UIMaskHandler._getReadStates(mask);
      return true;
    }
    if (!this._warnedAttachment) {
      Logger.warn("UI stencil clipping requires a stencil attachment on the camera render target.");
      this._warnedAttachment = true;
    }
    return false;
  }

  drawMask(context: RenderContext, element: RenderElement): void {
    this._setMaskChain(context, (element.component as UIRenderer)._mask!._stencilChain);
  }

  exit(context: RenderContext): void {
    const chain = this._stencilChain;
    this.discard();
    if (context.canClearStencil) {
      this._engine._hardwareRenderer.clearRenderTarget(this._engine, CameraClearFlags.Stencil, null);
    } else if (chain) {
      this._clearBits(context, (1 << chain.length) - 1);
    }
  }

  discard(): void {
    this._stencilChain = undefined;
  }

  destroy(): void {
    this._quadMesh?.destroy();
  }

  private _setMaskChain(context: RenderContext, masks: readonly UIMask[]): void {
    const previous = this._stencilChain;
    if (previous === masks) return;
    // Consecutive chains share their ancestor bits. Clear only the replaced or popped levels.
    let shared = 0;
    while (shared < masks.length && previous?.[shared] === masks[shared]) shared++;
    // On a cleared target, unused levels are already zero. Shared targets may contain other writers' bits.
    const previousDepth = previous?.length ?? 0;
    const clearDepth = context.canClearStencil ? previousDepth : Math.max(previousDepth, masks.length);
    if (clearDepth > shared) this._clearBits(context, (1 << clearDepth) - (1 << shared));
    this._stencilChain = masks;

    for (let i = shared; i < masks.length; i++) {
      this._setBit(context, masks[i], 1 << i);
    }
  }

  private _getPixelRect(context: RenderContext, b: Vector4, out: Vector4): boolean {
    const { x, y, z: width, w: height } = this._engine._hardwareRenderer.currentViewport;
    const overlay = context.camera._globalShaderMacro.isEnable(overlayMacro) ? this._engine.canvas : null;
    getScissorBounds(b, width, height, overlay, !!context.flipProjection, out);
    const { x: left, y: bottom, z: right, w: top } = out;
    if (right <= left || top <= bottom) return false;
    out.set(x + left, y + bottom, right - left, top - bottom);
    return true;
  }

  private _updateMaskMVP(context: RenderContext, mask: UIMask, out: Matrix): boolean {
    if (mask._isAxisAlignedRect) {
      // Keep Outside complementary to the Inside scissor, even with MSAA.
      const rect = stencilRect;
      if (!this._getPixelRect(context, mask._maskBounds, rect)) return false;
      const { x, y, z: width, w: height } = this._engine._hardwareRenderer.currentViewport;
      const sx = 2 / width,
        sy = 2 / height;
      // prettier-ignore
      out.set(
        rect.z * sx, 0, 0, 0,
        0, rect.w * sy, 0, 0,
        0, 0, 0, 0,
        (rect.x - x) * sx - 1, (rect.y - y) * sy - 1, 0, 1
      );
      return true;
    }

    let vp = context.viewProjectionMatrix;
    if (context.camera._globalShaderMacro.isEnable(overlayMacro)) {
      // Overlay mask geometry is already relative to the canvas origin.
      vp = overlayVP.copyFrom(context.projectionMatrix);
      vp.elements[12] = vp.elements[13] = -1;
    }
    Matrix.multiply(vp, mask._maskWorld, out);
    return true;
  }

  /** Set one stencil bit inside the mask shape. */
  private _setBit(context: RenderContext, mask: UIMask, bit: number): void {
    const engine = this._engine;
    const data = mask._getOrCreateShaderData();
    if (!this._updateMaskMVP(context, mask, data.getMatrix(UIMask._mvpProperty))) return;

    ShaderMacroCollection.unionCollection(engine._macroCollection, data._macroCollection, compileMacros);
    const pass = Engine._builtinShaders.uiMask.subShaders[0].passes[0];
    const program = pass._getShaderProgram(engine, compileMacros);
    if (!program.isValid) return;
    program.bind();
    program.regroupUniformBlocks();
    program.uploadAll(program.renderElementUniformBlock, data);
    program.uploadMultiGroupUniforms(undefined, undefined, undefined, undefined, data);

    context.camera.scene!._maskManager.applyStencilWrite(pass, data, bit, bit);
    const mesh = this.quadMesh;
    engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
  }

  /** Clear only the selected stencil bits across the viewport. */
  private _clearBits(context: RenderContext, bits: number): void {
    const engine = this._engine;
    const pass = Engine._builtinShaders.uiMask.subShaders[0].passes[1];
    const program = pass._getShaderProgram(engine, engine._macroCollection);
    if (!program.isValid) return;
    program.bind();

    const data = (this._clearData ??= new ShaderData(ShaderDataGroup.RenderElement));
    context.camera.scene!._maskManager.applyStencilWrite(pass, data, bits, 0);
    const mesh = engine._basicResources.blitMesh;
    engine._hardwareRenderer.drawPrimitive(mesh._primitive, mesh.subMesh, program);
  }
}
