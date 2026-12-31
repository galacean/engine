import {
  type BoolUpdateFlag,
  BoundingBox,
  type Canvas,
  Component,
  DependentMode,
  Logger,
  MathUtil,
  Matrix,
  ShaderData,
  ShaderDataGroup,
  ShaderMacro,
  ShaderProperty,
  Sprite,
  SpriteModifyFlags,
  Vector2,
  Vector3,
  Vector4,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { UIMaskInteraction } from "../../enums/UIMaskInteraction";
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
  static readonly _mvpProperty = ShaderProperty.getByName("renderElement_MaskMVP");
  private static readonly _spriteMacro = ShaderMacro.getByName("UI_MASK_SPRITE");
  private static readonly _textureProperty = ShaderProperty.getByName("renderElement_MaskTexture");
  private static readonly _uvProperty = ShaderProperty.getByName("renderElement_MaskUV");
  private static readonly _alphaThresholdProperty = ShaderProperty.getByName("renderElement_MaskAlphaThreshold");

  // Mask settings.
  private _maskInteraction = UIMaskInteraction.VisibleInside;
  private _shape = UIMaskShape.Rect;
  @ignoreClone
  private _sprite: Sprite | null = null;
  private _alphaThreshold = 0.5;

  // Hierarchy assigned by UICanvas._walk.
  /** @internal Previous enabled mask on this entity, or the nearest mask on an ancestor. */
  @ignoreClone
  _parentMask: UIMask | null = null;
  /** @internal Exclusive end of the renderer subtree, set only on the last enabled mask on each entity. */
  @ignoreClone
  _depthEnd = 0;

  // Geometry of this mask in the current view, before applying the parent clip.
  /** @internal Maps the unit quad to world coordinates or to canvas pixels in Overlay mode. */
  @ignoreClone
  readonly _maskWorld = new Matrix();
  /** @internal Bounds of this shape in camera NDC or Overlay pixels. */
  @ignoreClone
  readonly _maskBounds = new Vector4();
  /** @internal An axis-aligned projected rectangle with constant clip-space W and no depth clipping. */
  @ignoreClone
  _isAxisAlignedRect = false;
  @ignoreClone
  private _hasValidGeometry = false;
  // Projected basis, inverted in place on first access to _inverse.
  @ignoreClone
  private _basis?: Matrix;

  // Clip state shared by picking and rendering, resolved from parent to child.
  /** @internal Last contributing mask. Empty Outside shapes and excess stencil levels inherit the parent clip. */
  @ignoreClone
  _effectiveMask: UIMask | null = null;
  /** @internal Whether the effective clip region is known to be empty. */
  @ignoreClone
  _isClipEmpty = false;
  /** @internal Intersection of axis-aligned Inside rectangles, independent of stencil geometry. */
  @ignoreClone
  _scissorRect: Vector4 | null = null;
  // Storage for the intersection when this mask and its parent both contribute a rectangle.
  @ignoreClone
  private _nestedRect?: Vector4;
  /** @internal Masks that write stencil, in bit order. Picking tests each shape in this chain. */
  @ignoreClone
  readonly _stencilChain: UIMask[] = [];
  @ignoreClone
  private _warnedStencilOverflow = false;

  // Rendering data for culling, sorting and stencil draws.
  @ignoreClone
  private _shaderData?: ShaderData;
  /** @internal Conservative bounds including whole pixels admitted by the scissor. */
  @ignoreClone
  readonly _renderBounds = new Vector4();
  /** @internal Each active Inside mask requires a set bit, each Outside mask a clear bit. */
  @ignoreClone
  _stencilReference = 0;

  // Update state.
  @ignoreClone
  private _dirtyUpdateFlag = UIMaskUpdateFlags.Geometry;
  // Set when this mask recomputes its clip so children can refresh theirs in the same traversal.
  @ignoreClone
  private _clipUpdated = false;
  @ignoreClone
  private _canvasMaskDirty?: BoolUpdateFlag;

  /** Which part of the mask shape is visible to descendants. */
  get maskInteraction(): UIMaskInteraction {
    return this._maskInteraction;
  }

  set maskInteraction(value: UIMaskInteraction) {
    if (this._maskInteraction !== value) {
      this._maskInteraction = value;
      this._setDirty(UIMaskUpdateFlags.ClipState);
    }
  }

  /** The shape used to clip descendants. */
  get shape(): UIMaskShape {
    return this._shape;
  }

  set shape(value: UIMaskShape) {
    if (this._shape !== value) {
      this._shape = value;
      if (this._shaderData) this._updateShapeShaderData(this._shaderData);
      this._setDirty(UIMaskUpdateFlags.Geometry);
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
    if (this._shape === UIMaskShape.Sprite) {
      this._shaderData?.setTexture(UIMask._textureProperty, value?.texture ?? null);
      this._updateUVs();
      this._setDirty(UIMaskUpdateFlags.Geometry);
    }
  }

  /** Minimum sprite alpha value considered covered when `shape` is `UIMaskShape.Sprite`. */
  get alphaThreshold(): number {
    return this._alphaThreshold;
  }

  set alphaThreshold(value: number) {
    value = Number.isNaN(value) ? 0.5 : MathUtil.clamp(value, 0, 1);
    if (this._alphaThreshold !== value) {
      this._alphaThreshold = value;
      if (this._shape === UIMaskShape.Sprite) this._shaderData?.setFloat(UIMask._alphaThresholdProperty, value);
    }
  }

  /** @internal Only masks drawn into the stencil buffer need shader data. */
  _getOrCreateShaderData(): ShaderData {
    let shaderData = this._shaderData;
    if (!shaderData) {
      shaderData = this._shaderData = new ShaderData(ShaderDataGroup.RenderElement);
      shaderData.setMatrix(UIMask._mvpProperty, new Matrix());
      this._updateShapeShaderData(shaderData);
    }
    return shaderData;
  }

  private _updateShapeShaderData(data: ShaderData): void {
    if (this._shape === UIMaskShape.Sprite) {
      data.enableMacro(UIMask._spriteMacro);
      data.setTexture(UIMask._textureProperty, this._sprite?.texture ?? null);
      data.setFloat(UIMask._alphaThresholdProperty, this._alphaThreshold);
      if (!data.getVector4(UIMask._uvProperty)) data.setVector4(UIMask._uvProperty, new Vector4());
      this._updateUVs();
    } else {
      data.disableMacro(UIMask._spriteMacro);
      data.setTexture(UIMask._textureProperty, null);
    }
  }

  private _updateUVs(): void {
    if (!this._shaderData || !this._sprite) return;
    const uv = this._sprite._getUVs();
    this._shaderData.getVector4(UIMask._uvProperty).set(uv[0].x, uv[0].y, uv[3].x, uv[3].y);
  }

  private get _inverse(): Matrix {
    // Affine Overlay masks already have their projected quad in canvas pixels.
    const basis = (this._basis ??= setBasis(new Matrix(), this._maskWorld.elements, false));
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.Inverse) {
      basis.invert();
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.Inverse;
    }
    return basis;
  }

  /** @internal A new canvas can project the same shape into a different view. */
  _setParentMask(parent: UIMask | null, canvasMaskDirty?: BoolUpdateFlag): void {
    if (this._canvasMaskDirty !== canvasMaskDirty) this._dirtyUpdateFlag |= UIMaskUpdateFlags.Geometry;
    if (this._parentMask !== parent) this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    this._parentMask = parent;
    this._canvasMaskDirty = canvasMaskDirty;
  }

  private _setDirty(flag: UIMaskUpdateFlags): void {
    this._dirtyUpdateFlag |= flag;
    this._canvasMaskDirty?.dispatch();
  }

  /** @internal Resolve each mask after its parent for both rendering and picking. */
  _resolve(vp: Matrix | null, overlayOrigin: Vector2 | undefined, viewChanged: boolean): void {
    const parent = this._parentMask;
    if (viewChanged) this._dirtyUpdateFlag |= UIMaskUpdateFlags.Geometry;
    if (parent?._clipUpdated) this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.Geometry && !parent?._isClipEmpty) {
      this._hasValidGeometry = this._resolveGeometry(vp, overlayOrigin);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.Geometry;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.ClipState;
    }
    this._clipUpdated = !!(this._dirtyUpdateFlag & UIMaskUpdateFlags.ClipState);
    if (this._clipUpdated) {
      this._updateClipState(parent);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ClipState;
      this._dirtyUpdateFlag |= UIMaskUpdateFlags.RenderBounds;
    }
  }

  /** @internal Picking can refresh the clip before rendering knows the viewport. */
  _updateRenderBounds(
    width: number,
    height: number,
    overlay: Canvas | null,
    flipY: boolean,
    viewportChanged: boolean
  ): void {
    if (this._isClipEmpty || (!viewportChanged && !(this._dirtyUpdateFlag & UIMaskUpdateFlags.RenderBounds))) return;
    this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.RenderBounds;
    const bounds = this._renderBounds;
    const parent = this._parentMask;
    if (parent) bounds.copyFrom(parent._renderBounds);
    else bounds.set(-Infinity, -Infinity, Infinity, Infinity);

    if (this._effectiveMask !== this || this._maskInteraction === UIMaskInteraction.VisibleOutside) return;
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
      !(this._dirtyUpdateFlag & UIMaskUpdateFlags.Geometry) &&
      this._containsPoint(x, y, null) !== (this._maskInteraction === UIMaskInteraction.VisibleInside)
    );
  }

  /** @internal Scissor chains share the draw bounds. Sprite hits use the trimmed quad without sampling alpha. */
  _contains(x: number, y: number, vp: Matrix | null): boolean {
    if (this._scissorRect && !containsRect(this._scissorRect, x, y, vp)) return false;
    const masks = this._stencilChain;
    for (let i = 0, n = masks.length; i < n; i++) {
      const mask = masks[i];
      if (mask._containsPoint(x, y, vp) !== (mask._maskInteraction === UIMaskInteraction.VisibleInside)) return false;
    }
    return true;
  }

  private _updateClipState(parent: UIMask | null): void {
    const masks = this._stencilChain;
    masks.length = 0;
    const inherited = parent?._effectiveMask ?? null;
    this._effectiveMask = null;
    this._scissorRect = null;
    this._isClipEmpty = parent?._isClipEmpty ?? false;
    if (this._isClipEmpty) return;

    const inside = this._maskInteraction === UIMaskInteraction.VisibleInside;
    if (!this._hasValidGeometry) {
      if (inside) this._isClipEmpty = true;
      else this._effectiveMask = inherited;
      return;
    }
    const scissor = this._isAxisAlignedRect && inside;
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
      this._isClipEmpty = true;
      return;
    }

    this._scissorRect = rect;
    this._effectiveMask = this;
    if (chain) {
      for (let i = 0; i < chain.length; i++) masks[i] = chain[i];
    }
    this._stencilReference = inherited?._stencilReference ?? 0;
    if (!scissor) {
      if (inside) this._stencilReference |= 1 << masks.length;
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

  private _resolveGeometry(vp: Matrix | null, overlayOrigin?: Vector2): boolean {
    const { size, pivot, worldMatrix } = this.entity.transform as UITransform;
    const sprite = this._shape === UIMaskShape.Sprite ? this._sprite : null;
    if (this._shape === UIMaskShape.Sprite && !sprite?.texture) return false;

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
    this._dirtyUpdateFlag |= UIMaskUpdateFlags.Inverse;
    // A plain Overlay scissor needs neither an inverse nor a second matrix.
    if (!affine || this._basis) setBasis((this._basis ??= new Matrix()), m, !!vp);
    if (!affine) {
      const det = Math.abs(this._basis!.determinant());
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
    this._setParentMask(null);
    this._stencilChain.length = 0;
    this._stencilReference = 0;
    this._dirtyUpdateFlag = UIMaskUpdateFlags.Geometry | UIMaskUpdateFlags.ClipState;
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
    this._setDirty(UIMaskUpdateFlags.Geometry);
  };

  @ignoreClone
  private readonly _onSpriteChange = (flag?: number) => {
    if (this._shape !== UIMaskShape.Sprite && flag !== SpriteModifyFlags.destroy) return;
    switch (flag) {
      case SpriteModifyFlags.region:
      case SpriteModifyFlags.atlasRegionOffset:
        this._updateUVs();
        this._setDirty(UIMaskUpdateFlags.Geometry);
        break;
      case SpriteModifyFlags.atlasRegion:
        this._updateUVs();
        break;
      case SpriteModifyFlags.texture:
        this._shaderData?.setTexture(UIMask._textureProperty, this._sprite!.texture);
        // Swapping two live textures only changes sampling. Losing or restoring one affects the shape.
        if (!this._sprite?.texture || !this._hasValidGeometry) this._setDirty(UIMaskUpdateFlags.Geometry);
        break;
      case SpriteModifyFlags.destroy:
        this.sprite = null;
        break;
    }
  };
}

// Inverting this basis maps (screenX, screenY, 1, 0) to (u/W, v/W, 1/W, clipZ/W).
function setBasis(out: Matrix, m: Float32Array, camera: boolean): Matrix {
  // prettier-ignore
  return out.set(
    m[0], m[1], m[3], camera ? -m[2] : 0,
    m[4], m[5], m[7], camera ? -m[6] : 0,
    m[12], m[13], m[15], camera ? -m[14] : 0,
    0, 0, 0, 1
  );
}

function containsRect(b: Vector4, x: number, y: number, vp: Matrix | null): boolean {
  const tx = vp ? cameraMaskEdgeTolerance(x) : overlayMaskEdgeTolerance;
  const ty = vp ? cameraMaskEdgeTolerance(y) : overlayMaskEdgeTolerance;
  return x >= b.x - tx && x < b.z - tx && (vp ? y > b.y + ty && y <= b.w + ty : y >= b.y - ty && y < b.w - ty);
}

const enum UIMaskUpdateFlags {
  Geometry = 0x1,
  ClipState = 0x2,
  Inverse = 0x4,
  RenderBounds = 0x8
}
