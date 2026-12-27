import {
  BoundingBox,
  Component,
  DependentMode,
  MathUtil,
  Matrix,
  type ShaderData,
  ShaderProperty,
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
import type { UIRenderer } from "../UIRenderer";
import { UITransform } from "../UITransform";
import { cameraMaskEdgeTolerance, insideMaskEdge, projectBox, projectOverlayMask } from "../UIBounds";

const unitQuad = new BoundingBox(null, new Vector3(1, 1, 0));
const projected = new Matrix();
const local = new Vector3();
const rectAxes = ["x", "y", "z"] as const;
const rectSlots = new Uint8Array(rectAxes.length);

/**
 * Clips descendant graphics and pointer hits to a shape on this entity's XY plane.
 * See the engine-ui README for integrating custom Forward and DepthOnly shader passes.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  private static readonly _rectsProps = [0, 1, 2].map((i) => ShaderProperty.getByName(`renderer_UIMaskRect${i}`));
  private static readonly _directionsProp = ShaderProperty.getByName("renderer_UIMaskDirections");
  private static readonly _fragCoordProp = ShaderProperty.getByName("renderer_UIFragCoordToNDC");
  private static readonly _boundsProp = ShaderProperty.getByName("renderer_UIMaskBounds");
  private static readonly _spriteProp = ShaderProperty.getByName("renderer_UIMaskSprite");
  private static readonly _uvProp = ShaderProperty.getByName("renderer_UIMaskUV");
  private static readonly _samplingProp = ShaderProperty.getByName("renderer_UIMaskSampling");
  private static readonly _textureProp = ShaderProperty.getByName("renderer_UIMaskTexture");

  /** @internal */
  _outside = false;
  /** @internal */
  @ignoreClone
  _parentMask: UIMask | null = null;
  /** @internal */
  @ignoreClone
  _depth = 1;
  /** @internal Range of descendant renderers in the canvas. */
  @ignoreClone
  _subtreeStart = 0;
  /** @internal */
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
  @ignoreClone
  private readonly _shaderDirections = new Vector4();
  /** @internal Shared by receivers and filled when the pass viewport is bound. */
  @ignoreClone
  readonly _fragCoordToNDC = new Vector4();
  @ignoreClone
  private readonly _shaderRects: (Matrix | null)[] = [];
  /** @internal */
  @ignoreClone
  _shaderBounds?: Vector4;
  @ignoreClone
  private _shaderSprite: UIMask | null = null;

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
  private _shaderClip = false;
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
    // Compact uniforms reference this vector directly, including on descendant masks.
    if (this._sampling) this._sampling.z = this._alphaThreshold;
  }

  /** @internal Shader clipping and picking share the inverse of the projected basis. */
  get _inverse(): Matrix {
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.Inverse) {
      this._basis.invert();
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.Inverse;
    }
    return this._basis;
  }

  /** @internal Only receivers that need shader clipping resolve the shared slot layout. */
  get _canUseShader(): boolean {
    if (this._culledEnd) return false;
    if (this._dirtyUpdateFlag & UIMaskUpdateFlags.ShaderClip) {
      this._shaderClip = this._updateShaderClip();
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ShaderClip;
    }
    return this._shaderClip;
  }

  /** @internal A single intersected rectangle can travel with the vertices of a batch. */
  get _clipRect(): Vector4 | null {
    const rects = this._shaderRects;
    return rects.length === 1 && rects[0] === null && !this._shaderSprite ? this._shaderBounds! : null;
  }

  /** @internal The shared clip values change in place. Only rebind references when their source changes. */
  _updateRendererShaderData(data: ShaderData): void {
    const directions = this._shaderDirections;
    if (data.getVector4(UIMask._directionsProp) !== directions) {
      data.setVector4(UIMask._directionsProp, directions);
      data.setVector4(UIMask._fragCoordProp, this._fragCoordToNDC);
    }
    const bounds = directions.x === 2 ? this._shaderBounds : null;
    if ((data.getVector4(UIMask._boundsProp) ?? null) !== bounds) data.setVector4(UIMask._boundsProp, bounds!);
    for (let i = 0; i < UIMask._rectsProps.length; i++) {
      const property = UIMask._rectsProps[i];
      const matrix = this._shaderRects[i] ?? null;
      if ((data.getMatrix(property) ?? null) !== matrix) data.setMatrix(property, matrix!);
    }
    const sprite = this._shaderSprite;
    const matrix = sprite?._inverse ?? null;
    if ((data.getMatrix(UIMask._spriteProp) ?? null) !== matrix) {
      data.setMatrix(UIMask._spriteProp, matrix!);
      data.setVector4(UIMask._uvProp, sprite?._maskUV ?? null!);
      data.setVector4(UIMask._samplingProp, sprite?._sampling ?? null!);
    }
    const texture = sprite?._maskTexture ?? null;
    if ((data.getTexture(UIMask._textureProp) ?? null) !== texture) data.setTexture(UIMask._textureProp, texture);
  }

  /** @internal Returns whether the renderer had a shader mask bound. */
  static _clearRendererShaderData(data: ShaderData): boolean {
    if (!data.getVector4(UIMask._directionsProp)) return false;
    data.setVector4(UIMask._directionsProp, null!);
    data.setVector4(UIMask._fragCoordProp, null!);
    if (data.getVector4(UIMask._boundsProp)) data.setVector4(UIMask._boundsProp, null!);
    for (const property of UIMask._rectsProps) {
      if (data.getMatrix(property)) data.setMatrix(property, null!);
    }
    if (data.getMatrix(UIMask._spriteProp)) {
      data.setMatrix(UIMask._spriteProp, null!);
      data.setVector4(UIMask._uvProp, null!);
      data.setVector4(UIMask._samplingProp, null!);
    }
    if (data.getTexture(UIMask._textureProp)) data.setTexture(UIMask._textureProp, null);
    return true;
  }

  /** @internal Resolve after the parent. Picking only needs the clip geometry. */
  _resolve(view: Matrix | Vector2 | undefined, viewChanged: boolean, renderers?: UIRenderer[]): void {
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
      const wasCulled = this._culledEnd;
      this._updateClipState(parent);
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ClipState;
      if (!wasCulled || !this._culledEnd) this._dirtyUpdateFlag |= UIMaskUpdateFlags.ShaderClip;
    }

    // Picking can resolve a collapsed mask first. Release its subtree only during rendering.
    if (renderers && this._culledEnd && !parent?._culledEnd && this._dirtyUpdateFlag & UIMaskUpdateFlags.ShaderClip) {
      for (let i = this._subtreeStart; i < this._subtreeEnd; i++) renderers[i]._clearMaskShaderData();
      this._dirtyUpdateFlag &= ~UIMaskUpdateFlags.ShaderClip;
    }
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
    return !this._culledEnd && this._masks.every((mask) => mask._containsPoint(x, y, vp) !== mask._outside);
  }

  private _updateClipState(parent: UIMask | null): void {
    const masks = this._masks;
    masks.length = 0;
    this._shaderRects.length = 0;
    this._shaderSprite = null;
    this._culledEnd = parent?._culledEnd ?? 0;
    if (this._culledEnd) return;

    const bounds = this._insideBounds;
    if (parent) bounds.copyFrom(parent._insideBounds);
    else bounds.set(-Infinity, -Infinity, Infinity, Infinity);
    if (!this._outside) {
      const b = this._maskBounds;
      bounds.set(Math.max(bounds.x, b.x), Math.max(bounds.y, b.y), Math.min(bounds.z, b.z), Math.min(bounds.w, b.w));
      if (!this._valid || bounds.x >= bounds.z || bounds.y >= bounds.w) {
        this._culledEnd = this._subtreeEnd;
        return;
      }
    }
    if (parent) masks.push(...parent._masks);
    if (this._valid) masks.push(this);
  }

  private _updateShaderClip(): boolean {
    const masks = this._masks;
    const rects = this._shaderRects;
    let rectCount = 0;
    let sprite: UIMask | undefined;
    let folded: Vector4 | undefined;
    for (let i = 0; i < masks.length; i++) {
      const mask = masks[i];
      if (mask._maskTexture) {
        if (sprite) return false;
        sprite = mask;
      } else if (mask._axisAligned && !mask._outside) {
        const b = mask._maskBounds;
        if (!folded) {
          folded = (this._shaderBounds ??= new Vector4()).copyFrom(b);
        } else {
          folded.set(
            Math.max(folded.x, b.x),
            Math.max(folded.y, b.y),
            Math.min(folded.z, b.z),
            Math.min(folded.w, b.w)
          );
        }
      } else {
        if (rectCount === rectSlots.length) return false;
        rectSlots[rectCount++] = i;
      }
    }
    if (!masks.length || (folded && rectCount === rectSlots.length)) return false;

    const directions = this._shaderDirections;
    // Slot zero uses mode 2 for intersected bounds. Matrix slots use +/-1 for Inside/Outside.
    directions.set(folded ? 2 : 0, 0, 0, sprite ? (sprite._outside ? -1 : 1) : 0);
    if (folded) rects.push(null);
    for (let i = 0; i < rectCount; i++) {
      const mask = masks[rectSlots[i]];
      directions[rectAxes[rects.length]] = mask._outside ? -1 : 1;
      rects.push(mask._inverse);
    }
    this._shaderSprite = sprite ?? null;
    return true;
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
    this._shaderClip = false;
    this._shaderSprite = null;
    this._shaderRects.length = 0;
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
  ShaderClip = 0x8,
  Inverse = 0x10,
  WorldVolumeAndUV = WorldVolume | UV
}
