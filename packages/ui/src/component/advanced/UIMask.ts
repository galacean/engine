import {
  BoundingBox,
  Component,
  DependentMode,
  type Material,
  MathUtil,
  Matrix,
  PipelineStage,
  RenderQueueType,
  ShaderTagKey,
  Sprite,
  SpriteModifyFlags,
  type SubShader,
  type Texture2D,
  Vector2,
  Vector3,
  Vector4,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { UIMaskMode } from "../../enums/UIMaskMode";
import { UIMaskShape } from "../../enums/UIMaskShape";
import { UICanvas } from "../UICanvas";
import { UITransform } from "../UITransform";
import { cameraMaskEdgeTolerance, insideMaskEdge, projectBox, projectOverlayMask } from "../UIBounds";

const pipelineStage = ShaderTagKey.getByName("pipelineStage");
const unitQuad = new BoundingBox(null, new Vector3(1, 1, 0));
const projected = new Matrix();
const local = new Vector3();

/**
 * Clips descendant graphics and pointer hits to a shape on this entity's XY plane.
 * See the engine-ui README for integrating custom Forward and DepthOnly shader passes.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  /** @internal */
  _outside = false;
  /** @internal */
  @ignoreClone
  _parentMask: UIMask | null = null;
  /** @internal */
  @ignoreClone
  _depth = 1;
  /** @internal Exclusive end of the masked subtree in canvas render order. */
  @ignoreClone
  _subtreeEnd = 0;
  /** @internal End of the outermost culled subtree, or zero when visible. */
  @ignoreClone
  _culledEnd = 0;
  /** @internal */
  @ignoreClone
  readonly _insideBounds = new Vector4();
  /** @internal Effective masks in ancestor order for the current view. */
  @ignoreClone
  readonly _masks: UIMask[] = [];
  /** @internal The entire effective chain clips to the intersection in _insideBounds. */
  @ignoreClone
  _canUseScissor = false;

  // Cached geometry for this component. Descendants only store references to masks.
  /** @internal */
  @ignoreClone
  readonly _maskWorld = new Matrix();
  /** @internal */
  @ignoreClone
  readonly _maskBounds = new Vector4();
  /** @internal */
  @ignoreClone
  _axisAligned = false;
  /** @internal A texture always has matching UV and sampling vectors after resolution. */
  @ignoreClone
  _maskTexture: Texture2D | null = null;
  /** @internal */
  @ignoreClone
  _maskUV: Vector4 | null = null;
  /** @internal */
  @ignoreClone
  _sampling: Vector4 | null = null;

  @ignoreClone
  private readonly _basis = new Matrix();
  @ignoreClone
  private _valid = false;
  @ignoreClone
  private _dirtyUpdateFlag = UIMaskUpdateFlags.WorldVolumeAndUV;
  @ignoreClone
  private _clipChanged = false;
  @ignoreClone
  private _sprite: Sprite | null = null;
  private _shape = UIMaskShape.Rect;
  private _alphaThreshold = 0.5;

  /** Which part of the mask shape is visible to descendants. */
  get mode(): UIMaskMode {
    return this._outside ? UIMaskMode.VisibleOutside : UIMaskMode.VisibleInside;
  }

  set mode(value: UIMaskMode) {
    const outside = value === UIMaskMode.VisibleOutside;
    if (this._outside !== outside) {
      this._outside = outside;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    }
  }

  /** The shape used to clip descendants. */
  get shape(): UIMaskShape {
    return this._shape;
  }

  set shape(value: UIMaskShape) {
    if (this._shape !== value) {
      this._shape = value;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolumeAndUV;
    }
  }

  /** Sprite used for alpha clipping when `shape` is `UIMaskShape.Sprite`. */
  get sprite(): Sprite | null {
    return this._sprite;
  }

  set sprite(value: Sprite | null) {
    const previous = this._sprite;
    if (previous === value) return;
    if (previous) {
      previous._updateFlagManager.removeListener(this._onSpriteChange);
      this._addResourceReferCount(previous, -1);
    }
    if (value) {
      this._retainOwnedResource(value);
      value._updateFlagManager.addListener(this._onSpriteChange);
    }
    this._sprite = value;
    if (this._shape === UIMaskShape.Sprite) this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolumeAndUV;
  }

  /** Minimum sprite alpha value considered covered when `shape` is `UIMaskShape.Sprite`. */
  get alphaThreshold(): number {
    return this._alphaThreshold;
  }

  set alphaThreshold(value: number) {
    this._alphaThreshold = Number.isNaN(value) ? 0.5 : MathUtil.clamp(value, 0, 1);
    if (this._sampling) this._sampling.z = this._alphaThreshold;
  }

  /** @internal An empty Outside mask inherits the last effective ancestor. */
  get _effectiveMask(): UIMask | undefined {
    return this._masks[this._masks.length - 1];
  }

  /** @internal Point-filtered stencil sprites and picking share the inverse of the projected basis. */
  get _inverse(): Matrix {
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.Inverse) {
      this._basis.invert();
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.Inverse;
    }
    return this._basis;
  }

  /** @internal Resolve each mask after its parent for both rendering and picking. */
  _resolve(view: Matrix | Vector2 | undefined, viewChanged: boolean): void {
    const parent = this._parentMask;
    if (viewChanged) this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolume;
    if (parent?._clipChanged) this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.UV) this._updateUVs();
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.WorldVolume && !parent?._culledEnd) {
      this._valid = view instanceof Matrix ? this._resolveGeometry(view) : this._resolveGeometry(null, view);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.WorldVolume;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    }
    this._clipChanged = !!(this._dirtyUpdateFlag & UIMaskUpdateFlags.ClipState);
    if (this._clipChanged) {
      this._updateClipState(parent);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ClipState;
    }
  }

  /** @internal Check the selected passes before allocating stencil or accepting a hit. */
  _hasPass(subShader: SubShader, material: Material, stage: PipelineStage, overlay = false): boolean {
    const data = material.shaderData;
    for (const pass of subShader.passes) {
      if (pass.getTagValue(pipelineStage) !== stage) continue;
      const { _renderState: state, _renderStateDataMap: bindings } = pass;
      if (!this._canUseScissor && state.stencilState._isEnabled(bindings, data)) continue;
      if (!overlay && stage === PipelineStage.Forward) return true;
      // Overlay draws transparent passes, DepthOnly draws opaque and alpha-tested passes.
      const queue = state._getRenderQueueByShaderData(bindings, data);
      if (overlay === (queue === RenderQueueType.Transparent)) return true;
    }
    return false;
  }

  /** @internal Vertical overlay rays have the same projected XY at every depth. */
  _rejectsOverlayPoint(x: number, y: number): boolean {
    return (
      this._shape === UIMaskShape.Rect &&
      this._valid &&
      !(this._dirtyUpdateFlag & UIMaskUpdateFlags.WorldVolume) &&
      this._containsPoint(x, y, null) === this._outside
    );
  }

  /** @internal Picking uses the trimmed Sprite geometry. */
  _contains(x: number, y: number, vp: Matrix | null): boolean {
    return this._masks.every((mask) => mask._containsPoint(x, y, vp) !== mask._outside);
  }

  private _updateClipState(parent: UIMask | null): void {
    const masks = this._masks;
    masks.length = 0;
    this._canUseScissor = false;
    this._culledEnd = parent?._culledEnd ?? 0;
    if (this._culledEnd) return;

    const inherited = parent?._effectiveMask;
    const bounds = this._insideBounds;
    if (inherited) bounds.copyFrom(inherited._insideBounds);
    else bounds.set(-Infinity, -Infinity, Infinity, Infinity);
    if (!this._outside) {
      const b = this._maskBounds;
      bounds.set(Math.max(bounds.x, b.x), Math.max(bounds.y, b.y), Math.min(bounds.z, b.z), Math.min(bounds.w, b.w));
      if (!this._valid || bounds.x >= bounds.z || bounds.y >= bounds.w) {
        this._culledEnd = this._subtreeEnd;
        return;
      }
    }
    if (inherited) masks.push(...inherited._masks);
    if (this._valid) {
      masks.push(this);
      this._canUseScissor = this._axisAligned && !this._outside && (!inherited || inherited._canUseScissor);
    }
  }

  private _updateUVs(): void {
    const sprite = this._shape === UIMaskShape.Sprite ? this._sprite : null;
    const texture = sprite?.texture ?? null;
    if (texture !== this._maskTexture) {
      if (!texture || !this._maskTexture) this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolume;
      this._maskTexture = texture;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    }
    if (texture) {
      const uv = sprite!._getUVs();
      (this._maskUV ??= new Vector4()).set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
      (this._sampling ??= new Vector4()).set(0.5 / texture.width, 0.5 / texture.height, this._alphaThreshold, 0);
    }
    this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.UV;
  }

  private _resolveGeometry(vp: Matrix | null, overlayOrigin?: Vector2): boolean {
    const { size, pivot, worldMatrix } = this.entity.transform as UITransform;
    const sprite = this._shape === UIMaskShape.Sprite ? this._sprite : null;
    if (this._shape === UIMaskShape.Sprite && !this._maskTexture) return false;

    const positions = sprite?._getPositions();
    const left = positions?.[0].x ?? 0,
      bottom = positions?.[0].y ?? 0;
    const width = ((positions?.[3].x ?? 1) - left) * size.x;
    const height = ((positions?.[3].y ?? 1) - bottom) * size.y;
    if (!(width > 0 && height > 0)) return false;
    const world = this._maskWorld.copyFrom(worldMatrix);
    if (overlayOrigin) {
      world.elements[12] -= overlayOrigin.x;
      world.elements[13] -= overlayOrigin.y;
    }
    world.translate(local.set((left - pivot.x) * size.x, (bottom - pivot.y) * size.y, 0));
    world.scale(local.set(width, height, 1));
    if (vp) Matrix.multiply(vp, world, projected);
    const matrix = vp ? projected : world;
    const affine = !vp && projectOverlayMask(matrix.elements, this._maskBounds);
    const flat = affine || projectBox(unitQuad, matrix, !!vp, this._maskBounds);
    const { x, y, z, w } = this._maskBounds;
    if (!(x <= z && y <= w)) return false;

    const m = matrix.elements;
    // Map (u/W, v/W, 1/W, clipZ/W) to (screenX, screenY, 1, 0).
    // Inverting this single basis gives both the UV transform and the projected depth.
    const basis = this._basis;
    // prettier-ignore
    basis.set(
      m[0], m[1], m[3], vp ? -m[2] : 0,
      m[4], m[5], m[7], vp ? -m[6] : 0,
      m[12], m[13], m[15], vp ? -m[14] : 0,
      0, 0, 0, 1
    );
    this._dirtyUpdateFlag |= UIMaskUpdateFlags.Inverse;
    if (!affine) {
      const det = Math.abs(basis.determinant());
      const c0 = Math.hypot(m[0], m[1], m[3]);
      const c1 = Math.hypot(m[4], m[5], m[7]);
      const c2 = Math.hypot(m[12], m[13], m[15]);
      const maxCofactor = Math.max(c0 * c1, c1 * c2, c0 * c2);
      const floatLimit = 3e38 * det;
      if (!(det > 1e-12 * c0 * c1 * c2) || maxCofactor > floatLimit) return false;
      // The projected depth row also includes clip Z. Check the exact inverse only if its bound could overflow.
      if (vp && maxCofactor * (Math.abs(m[2]) + Math.abs(m[6]) + Math.abs(m[14])) > floatLimit) {
        if (!this._inverse.elements.every(Number.isFinite)) return false;
      }
    }

    this._axisAligned = false;
    if (!sprite && flat && m[3] === 0 && m[7] === 0) {
      const tol = (vp ? 2e-7 : 4e-4) * Math.abs(m[15]);
      const horizontal = (dx: number, dy: number) => Math.abs(dy) <= Math.min(1e-7 * Math.abs(dx), tol);
      this._axisAligned =
        (horizontal(m[0], m[1]) && horizontal(m[5], m[4])) || (horizontal(m[1], m[0]) && horizontal(m[4], m[5]));
    }
    return true;
  }

  private _containsPoint(x: number, y: number, vp: Matrix | null): boolean {
    const tx = vp ? cameraMaskEdgeTolerance(x) : 1 / 1024;
    const ty = vp ? cameraMaskEdgeTolerance(y) : 1 / 1024;
    if (this._axisAligned && !this._outside) {
      const b = this._maskBounds;
      return x >= b.x - tx && x < b.z - tx && (vp ? y > b.y + ty && y <= b.w + ty : y >= b.y - ty && y < b.w - ty);
    }
    const m = this._inverse.elements;
    const u = m[0] * x + m[4] * y + m[8];
    const v = m[1] * x + m[5] * y + m[9];
    const w = m[2] * x + m[6] * y + m[10];
    if (vp && (w <= 0 || Math.abs(m[3] * x + m[7] * y + m[11]) > 1)) return false;
    return (
      insideMaskEdge(u, m[0], m[4], tx, ty, !!vp) &&
      insideMaskEdge(w - u, m[2] - m[0], m[6] - m[4], tx, ty, !!vp) &&
      insideMaskEdge(v, m[1], m[5], tx, ty, !!vp) &&
      insideMaskEdge(w - v, m[2] - m[1], m[6] - m[5], tx, ty, !!vp)
    );
  }

  /** @internal */
  _onClone(target: UIMask): void {
    target.sprite = this._sprite;
  }

  override _onEnableInScene(): void {
    this.entity._updateFlagManager.addListener(this._onTransformChanged);
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  override _onDisableInScene(): void {
    this.entity._updateFlagManager.removeListener(this._onTransformChanged);
    this._parentMask = null;
    this._masks.length = 0;
    this._maskTexture = null;
    this._dirtyUpdateFlag = UIMaskUpdateFlags.WorldVolumeAndUV | UIMaskUpdateFlags.ClipState;
    this._canUseScissor = false;
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  protected override _onDestroy(): void {
    this.sprite = null;
    super._onDestroy();
  }

  @ignoreClone
  private readonly _onTransformChanged = () => {
    this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolume;
  };

  @ignoreClone
  private readonly _onSpriteChange = (flag?: number) => {
    if (this._shape !== UIMaskShape.Sprite && flag !== SpriteModifyFlags.destroy) return;
    switch (flag) {
      case SpriteModifyFlags.region:
      case SpriteModifyFlags.atlasRegionOffset:
        this._dirtyUpdateFlag |= UIMaskUpdateFlags.WorldVolumeAndUV;
        break;
      case SpriteModifyFlags.texture:
      case SpriteModifyFlags.atlasRegion:
        this._dirtyUpdateFlag |= UIMaskUpdateFlags.UV;
        break;
      case SpriteModifyFlags.destroy:
        this.sprite = null;
        break;
    }
  };
}

const enum UIMaskUpdateFlags {
  WorldVolume = 0x1,
  UV = 0x2,
  ClipState = 0x4,
  Inverse = 0x8,
  WorldVolumeAndUV = WorldVolume | UV
}
