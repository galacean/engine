import {
  BoundingBox,
  type Canvas,
  Component,
  DependentMode,
  Logger,
  MathUtil,
  Matrix,
  Sprite,
  SpriteModifyFlags,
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
import {
  cameraMaskEdgeTolerance,
  insideMaskEdge,
  intersectBounds,
  intersectScissorBounds,
  overlayMaskEdgeTolerance,
  projectBox,
  projectOverlayMask
} from "../UIBounds";

const maxStencilDepth = 8;
const unitQuad = new BoundingBox(null, new Vector3(1, 1, 0));
const projected = new Matrix();
const local = new Vector3();

/**
 * Clips descendant graphics and pointer hits to a shape on this entity's XY plane.
 * Axis-aligned Inside rectangles share a scissor. Up to eight other shapes can use stencil per chain.
 * Only Forward passes apply scissor or stencil clipping.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  /** @internal */
  _outside = false;
  /** @internal Nearest enabled ancestor, even when its shape is empty. */
  @ignoreClone
  _parentMask: UIMask | null = null;
  /** @internal Last contributing mask. Empty Outside shapes and excess stencil levels inherit the parent clip. */
  @ignoreClone
  _effectiveMask: UIMask | null = null;
  /** @internal Exclusive end of the masked subtree in canvas render order. */
  @ignoreClone
  _subtreeEnd = 0;
  /** @internal End of the outermost culled subtree, or zero when visible. */
  @ignoreClone
  _culledEnd = 0;
  /** @internal Conservative bounds for culling and sorting in the current view. */
  @ignoreClone
  readonly _renderBounds = new Vector4();
  /** @internal Only masks that write stencil, in bit order. */
  @ignoreClone
  readonly _stencilChain: UIMask[] = [];
  /** @internal Each active Inside mask requires a set bit, each Outside mask a clear bit. */
  @ignoreClone
  _stencilReference = 0;
  /** @internal Intersection of axis-aligned Inside rectangles, independent of stencil geometry. */
  @ignoreClone
  _scissorRect: Vector4 | null = null;

  // Cached geometry for this component. Descendants only store references to masks.
  /** @internal Maps the unit quad to world coordinates or to canvas pixels in Overlay mode. */
  @ignoreClone
  readonly _maskWorld = new Matrix();
  /** @internal Bounds of this shape in camera NDC or Overlay pixels. */
  @ignoreClone
  readonly _maskBounds = new Vector4();
  /** @internal An axis-aligned projected rectangle with constant clip-space W and no depth clipping. */
  @ignoreClone
  _isAxisAlignedRect = false;
  /** @internal Texture used for sprite alpha clipping. */
  @ignoreClone
  _maskTexture: Texture2D | null = null;
  /** @internal Packed UV endpoints for the trimmed sprite. */
  @ignoreClone
  _maskUV: Vector4 | null = null;

  @ignoreClone
  private readonly _basis = new Matrix();
  @ignoreClone
  private _nestedRect?: Vector4;
  @ignoreClone
  private _warnedStencilOverflow = false;
  @ignoreClone
  private _hasValidGeometry = false;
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
      this._hasValidGeometry = view instanceof Matrix ? this._resolveGeometry(view) : this._resolveGeometry(null, view);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.WorldVolume;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    }
    this._clipChanged = !!(this._dirtyUpdateFlag & UIMaskUpdateFlags.ClipState);
    if (this._clipChanged) {
      this._updateClipState(parent);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ClipState;
    }
  }

  /** @internal Recompute in parent-first order because a new target can reuse the same projection. */
  _updateRenderBounds(width: number, height: number, overlay: Canvas | null, flipY: boolean): void {
    const bounds = this._renderBounds;
    const parent = this._parentMask;
    if (parent) bounds.copyFrom(parent._renderBounds);
    else bounds.set(-Infinity, -Infinity, Infinity, Infinity);

    if (this._effectiveMask !== this || this._outside) return;
    if (this._isAxisAlignedRect) {
      intersectScissorBounds(bounds, this._scissorRect!, width, height, overlay, flipY);
    } else {
      intersectBounds(bounds, this._maskBounds);
    }
  }

  /** @internal Vertical overlay rays have the same projected XY at every depth. */
  _rejectsOverlayPoint(x: number, y: number): boolean {
    if (this._scissorRect) return !containsRect(this._scissorRect, x, y, null);
    return (
      this._shape === UIMaskShape.Rect &&
      this._hasValidGeometry &&
      !(this._dirtyUpdateFlag & UIMaskUpdateFlags.WorldVolume) &&
      this._containsPoint(x, y, null) === this._outside
    );
  }

  /** @internal Scissor chains share the draw bounds. Sprite hits use the trimmed quad without sampling alpha. */
  _contains(x: number, y: number, vp: Matrix | null): boolean {
    if (this._scissorRect && !containsRect(this._scissorRect, x, y, vp)) return false;
    const masks = this._stencilChain;
    for (let i = 0, n = masks.length; i < n; i++) {
      const mask = masks[i];
      if (mask._containsPoint(x, y, vp) === mask._outside) return false;
    }
    return true;
  }

  private _updateClipState(parent: UIMask | null): void {
    const masks = this._stencilChain;
    masks.length = 0;
    const inherited = parent?._effectiveMask ?? null;
    this._effectiveMask = null;
    this._scissorRect = null;
    this._culledEnd = parent?._culledEnd ?? 0;
    if (this._culledEnd) return;

    if (!this._hasValidGeometry) {
      if (this._outside) this._effectiveMask = inherited;
      else this._culledEnd = this._subtreeEnd;
      return;
    }
    const scissor = this._isAxisAlignedRect && !this._outside;
    const chain = inherited?._stencilChain;
    if (!scissor && chain?.length === maxStencilDepth) {
      this._effectiveMask = inherited;
      if (!this._warnedStencilOverflow) {
        Logger.warn(`UIMask supports ${maxStencilDepth} nested stencil masks. Ignoring this mask.`);
        this._warnedStencilOverflow = true;
      }
      return;
    }
    // Stencil geometry can cover samples in a scissor's edge pixel even when the shapes are disjoint.
    const parentRect = inherited?._scissorRect ?? null;
    const rect = scissor ? this._intersectScissor(parentRect) : parentRect;
    if (rect && (rect.x >= rect.z || rect.y >= rect.w)) {
      this._culledEnd = this._subtreeEnd;
      return;
    }

    this._scissorRect = rect;
    this._effectiveMask = this;
    if (chain) {
      for (let i = 0; i < chain.length; i++) masks[i] = chain[i];
    }
    this._stencilReference = inherited?._stencilReference ?? 0;
    if (!scissor) {
      if (!this._outside) this._stencilReference |= 1 << masks.length;
      masks.push(this);
    }
  }

  private _intersectScissor(parent: Vector4 | null): Vector4 {
    if (!parent) return this._maskBounds;
    const rect = (this._nestedRect ??= new Vector4());
    rect.copyFrom(parent);
    intersectBounds(rect, this._maskBounds);
    return rect;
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
    const fullyInsideDepthRange = affine || projectBox(unitQuad, matrix, !!vp, this._maskBounds);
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

    this._isAxisAlignedRect = false;
    if (!sprite && fullyInsideDepthRange && m[3] === 0 && m[7] === 0) {
      const tol = (vp ? 2e-7 : 4e-4) * Math.abs(m[15]);
      const horizontal = (dx: number, dy: number) => Math.abs(dy) <= Math.min(1e-7 * Math.abs(dx), tol);
      this._isAxisAlignedRect =
        (horizontal(m[0], m[1]) && horizontal(m[5], m[4])) || (horizontal(m[1], m[0]) && horizontal(m[4], m[5]));
    }
    return true;
  }

  private _containsPoint(x: number, y: number, vp: Matrix | null): boolean {
    const tx = vp ? cameraMaskEdgeTolerance(x) : overlayMaskEdgeTolerance;
    const ty = vp ? cameraMaskEdgeTolerance(y) : overlayMaskEdgeTolerance;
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
    this._stencilChain.length = 0;
    this._stencilReference = 0;
    this._maskTexture = null;
    this._dirtyUpdateFlag = UIMaskUpdateFlags.WorldVolumeAndUV | UIMaskUpdateFlags.ClipState;
    this._effectiveMask = null;
    this._scissorRect = null;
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

function containsRect(b: Vector4, x: number, y: number, vp: Matrix | null): boolean {
  const tx = vp ? cameraMaskEdgeTolerance(x) : overlayMaskEdgeTolerance;
  const ty = vp ? cameraMaskEdgeTolerance(y) : overlayMaskEdgeTolerance;
  return x >= b.x - tx && x < b.z - tx && (vp ? y > b.y + ty && y <= b.w + ty : y >= b.y - ty && y < b.w - ty);
}

const enum UIMaskUpdateFlags {
  WorldVolume = 0x1,
  UV = 0x2,
  ClipState = 0x4,
  Inverse = 0x8,
  WorldVolumeAndUV = WorldVolume | UV
}
