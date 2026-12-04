import { Entity, Matrix, Ray, ShaderData, ShaderDataGroup, Vector2, Vector4 } from "@galacean/engine";
import { UIMaskMode } from "../enums/UIMaskMode";
import type { UIMask } from "./advanced/UIMask";
import { containsMaskPoint, maskCanvasRect, MaskPlane } from "./mask/MaskPlane";

/** A shader slot maps the screen sample to the unit square of an effective mask rectangle. */
class RectSlot {
  readonly inverse = new Matrix();
  foldable = false;
  outside = false;

  /** Intersect in this slot's axes only if both projected rectangles have matching edge directions. */
  fold(plane: MaskPlane, insideBounds: Vector4): boolean {
    if (!this.foldable || !plane.rectangular || plane.outside) return false;
    const m = this.inverse.elements;
    const p = plane.corners;
    const projectX = (i: number) => (m[0] * p[i].x + m[4] * p[i].y + m[8] * p[i].w) / (m[10] * p[i].w);
    const projectY = (i: number) => (m[1] * p[i].x + m[5] * p[i].y + m[9] * p[i].w) / (m[10] * p[i].w);
    const x = projectX(0),
      y = projectY(0);
    const dx = projectX(1) - x,
      dy = projectY(1) - y,
      ex = projectX(2) - x,
      ey = projectY(2) - y;
    // Compare residuals relative to each coordinate's scale (the two slot axes can differ in length).
    if (
      !(Math.abs(dx) <= 1e-7 * Math.abs(ex) && Math.abs(ey) <= 1e-7 * Math.abs(dy)) &&
      !(Math.abs(ex) <= 1e-7 * Math.abs(dx) && Math.abs(dy) <= 1e-7 * Math.abs(ey))
    )
      return false;
    const left = Math.max(0, x + Math.min(dx, 0) + Math.min(ex, 0));
    const right = Math.min(1, x + Math.max(dx, 0) + Math.max(ex, 0));
    const bottom = Math.max(0, y + Math.min(dy, 0) + Math.min(ey, 0));
    const top = Math.min(1, y + Math.max(dy, 0) + Math.max(ey, 0));
    if (left >= right || bottom >= top) {
      // An empty intersection still fits this slot. Keep its axes for classifying deeper masks.
      insideBounds.set(Infinity, Infinity, -Infinity, -Infinity);
      return true;
    }
    for (let i = 0; i < 12; i += 4) {
      m[i] = (m[i] - left * m[i + 2]) / (right - left);
      m[i + 1] = (m[i + 1] - bottom * m[i + 2]) / (top - bottom);
    }
    return true;
  }
}

export class UIClipScope {
  private static _pickVersion = -1;
  private static _nextId = 0;
  static readonly empty = new UIClipScope(null);
  readonly id = UIClipScope._nextId++;
  readonly depth: number;
  readonly planes: MaskPlane[] = [];
  readonly insideBounds = new Vector4(-Infinity, -Infinity, Infinity, Infinity);
  readonly stencilInsideBounds = new Vector4(-Infinity, -Infinity, Infinity, Infinity);
  stencilCulledEnd = 0;
  stencilOverflow = false;
  private _stencilMasks?: UIMask[];
  shaderData: ShaderData | null = null;
  /** Exclusive renderer index after this branch in the canvas traversal. */
  subtreeEnd = 0;
  private readonly _plane = new MaskPlane();
  private readonly _slots: RectSlot[] = [];
  private readonly _directions = new Vector4();
  private _sprite: MaskPlane | null = null;
  private _planeVersion = -1;
  private _validPlane = false;
  private _version = -1;
  private _canvasVersion = -1;
  private _canvasUsesStencil = false;
  private _coplanar = false;
  private readonly _canvasBounds = new Vector4();
  private static readonly _maskRect = new Vector4();
  private _rectCount = 0;
  private _uploadedRectCount = 0;

  constructor(
    readonly parent: UIClipScope | null,
    private readonly _mask?: UIMask
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }

  resolve(vp: Matrix | null, aspect: number, version: number, overlayOrigin?: Vector2): void {
    if (this === UIClipScope.empty || this._version === version) return;
    this._version = version;
    const bounds = this.insideBounds;
    bounds.set(-Infinity, -Infinity, Infinity, Infinity);
    this.planes.length = 0;
    let culledEnd = 0;
    this.stencilCulledEnd = 0;
    this.stencilOverflow = false;
    const capped = this.stencilInsideBounds;
    capped.copyFrom(bounds);
    const active = this.depth > 8 ? (this._stencilMasks ??= []) : undefined;
    if (active) active.length = 0;
    this._sprite = null;
    this._rectCount = 0;
    let sprites = 0;
    const ancestors = traversal;
    for (let scope: UIClipScope = this; scope.parent; scope = scope.parent) ancestors.push(scope);
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const ancestor = ancestors[i];
      const plane = ancestor._plane;
      if (ancestor._planeVersion !== version) {
        ancestor._validPlane = plane.resolve(ancestor._mask!, vp, aspect, overlayOrigin);
        ancestor._planeVersion = version;
      }
      if (!ancestor._validPlane) {
        if (plane.outside) continue;
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        culledEnd ||= ancestor.subtreeEnd;
        if (this.planes.length < 8) {
          capped.copyFrom(bounds);
          this.stencilCulledEnd = ancestor.subtreeEnd;
          break;
        }
        this.stencilOverflow = true;
        continue;
      }
      this.planes.push(plane);
      if (!plane.outside) this._intersectInside(plane);
      if (this.planes.length <= 8) active?.push(ancestor._mask!);
      if (plane.texture) {
        this._sprite = plane;
        sprites++;
      } else {
        let folded = false;
        if (plane.rectangular && !plane.outside) {
          for (let i = 0; i < this._rectCount; i++) {
            if (this._slots[i].fold(plane, bounds)) {
              folded = true;
              break;
            }
          }
        }
        if (!folded) {
          const slot = (this._slots[this._rectCount++] ??= new RectSlot());
          slot.inverse.copyFrom(plane.inverse);
          slot.outside = plane.outside;
          slot.foldable = !slot.outside && plane.rectangular;
        }
      }
      if (bounds.x >= bounds.z || bounds.y >= bounds.w) {
        bounds.set(Infinity, Infinity, -Infinity, -Infinity);
        culledEnd ||= ancestor.subtreeEnd;
      }
      if (this.planes.length <= 8) {
        capped.copyFrom(bounds);
        if (culledEnd) {
          this.stencilCulledEnd = culledEnd;
          break;
        }
      } else {
        this.stencilOverflow = true;
        if (this._rectCount > 3 || sprites > 1) break;
      }
    }
    ancestors.length = 0;
    if ((culledEnd || this.planes.length) && this._rectCount <= 3 && sprites <= 1) {
      const data = (this.shaderData ??= new ShaderData(ShaderDataGroup.RenderElement));
      if (culledEnd) {
        // A stencil-only pass can still submit the first eight masks of an empty shader intersection.
        data.setMatrix(rectProperties[0], emptyRect);
        data.setVector4("renderElement_UIMaskDirections", this._directions.set(1, 0, 0, 0));
        data.setTexture("renderElement_UIMaskTexture", null);
      } else {
        this._updateShaderData(data);
      }
      const used = culledEnd ? 1 : this._rectCount;
      for (let i = used; i < this._uploadedRectCount; i++) data.setMatrix(rectProperties[i], null!);
      this._uploadedRectCount = used;
    } else {
      this.shaderData = null;
      this._uploadedRectCount = 0;
    }
  }

  private _intersectInside(plane: MaskPlane): void {
    const b = plane.bounds;
    const bounds = this.insideBounds;
    bounds.set(Math.max(bounds.x, b.x), Math.max(bounds.y, b.y), Math.min(bounds.z, b.z), Math.min(bounds.w, b.w));
  }

  private _updateShaderData(data: ShaderData): void {
    const direction = (index: number) => (index < this._rectCount ? (this._slots[index].outside ? -1 : 1) : 0);
    this._directions.set(direction(0), direction(1), direction(2), this._sprite ? (this._sprite.outside ? -1 : 1) : 0);
    for (let i = 0; i < this._rectCount; i++) {
      data.setMatrix(rectProperties[i], this._slots[i].inverse);
    }
    const sprite = this._sprite;
    if (sprite) {
      data.setMatrix("renderElement_UIMaskSprite", sprite.inverse);
      data.setVector4("renderElement_UIMaskUV", sprite.uv);
      data.setVector4("renderElement_UIMaskSampling", sprite.sampling);
    }
    data.setTexture("renderElement_UIMaskTexture", sprite?.texture ?? null);
    data.setVector4("renderElement_UIMaskDirections", this._directions);
  }

  isCoplanar(canvas: Matrix, receiver: Matrix): boolean {
    const c = canvas.elements;
    const nx = c[1] * c[6] - c[2] * c[5],
      ny = c[2] * c[4] - c[0] * c[6],
      nz = c[0] * c[5] - c[1] * c[4];
    const onCanvas = (plane: Matrix) => {
      const e = plane.elements;
      return (
        nx * e[0] + ny * e[1] + nz * e[2] === 0 &&
        nx * e[4] + ny * e[5] + nz * e[6] === 0 &&
        nx * (c[12] - e[12]) + ny * (c[13] - e[13]) + nz * (c[14] - e[14]) === 0
      );
    };
    return (
      this.planes.length > 0 &&
      (nx !== 0 || ny !== 0 || nz !== 0) &&
      onCanvas(receiver) &&
      this.planes.every((plane) => plane.outside || onCanvas(plane.world))
    );
  }

  /** Intersect with Inside ancestors in the same plane as the canvas and receiver. */
  clipCanvasRect(canvas: Entity, bounds: Vector4, usesStencil = !this.shaderData): boolean {
    if (this === UIClipScope.empty) return true;
    const clip = this._canvasBounds;
    const capped = usesStencil && this.stencilOverflow;
    if (this._canvasVersion !== this._version || this._canvasUsesStencil !== capped) {
      this._canvasUsesStencil = capped;
      this._canvasVersion = this._version;
      this._coplanar = true;
      clip.set(-Infinity, -Infinity, Infinity, Infinity);
      const rect = UIClipScope._maskRect;
      let scope: UIClipScope = this;
      for (let i = capped ? this._stencilMasks!.length : this.depth; i > 0; i--) {
        const mask = capped ? this._stencilMasks![i - 1] : scope._mask!;
        scope = scope.parent!;
        if (mask.mode === UIMaskMode.VisibleOutside) continue;
        if (!maskCanvasRect(mask, canvas, rect)) {
          this._coplanar = false;
          break;
        }
        clip.set(
          Math.max(clip.x, rect.x),
          Math.max(clip.y, rect.y),
          Math.min(clip.z, rect.z),
          Math.min(clip.w, rect.w)
        );
      }
    }
    if (!this._coplanar) return false;
    bounds.set(
      Math.max(bounds.x, clip.x),
      Math.max(bounds.y, clip.y),
      Math.min(bounds.z, clip.z),
      Math.min(bounds.w, clip.w)
    );
    return true;
  }

  contains(
    ray: Ray,
    overlay: boolean,
    maxDistance: number,
    vp?: Matrix,
    usesShaderMask = true,
    aspect = 1,
    overlayOrigin?: Vector2
  ): boolean {
    let capped: UIMask[] | undefined;
    if (this.depth > 8) {
      // Input runs before rendering. Reclassify this view with a version distinct from canvas traversals.
      this.resolve(vp ?? null, aspect, --UIClipScope._pickVersion, overlayOrigin);
      const stencil = !usesShaderMask || !this.shaderData;
      const bounds = stencil ? this.stencilInsideBounds : this.insideBounds;
      if (bounds.x > bounds.z || bounds.y > bounds.w) return false;
      if (stencil && this.stencilOverflow) capped = this._stencilMasks;
    }
    let scope: UIClipScope = this;
    for (let i = capped ? capped.length : this.depth; i > 0; i--) {
      const mask = capped ? capped[i - 1] : scope._mask!;
      scope = scope.parent!;
      if (
        containsMaskPoint(mask, ray, overlay, maxDistance, vp, overlayOrigin) ===
        (mask.mode === UIMaskMode.VisibleOutside)
      )
        return false;
    }
    return true;
  }
}

const traversal: UIClipScope[] = [];

// Every sample maps to (-1, 0, 1, 0), outside the left edge with zero gradient.
const emptyRect = new Matrix(0, 0, 0, 0, 0, 0, 0, 0, -1, 0, 1, 0, 0, 0, 0, 0);
const rectProperties = ["renderElement_UIMaskRect0", "renderElement_UIMaskRect1", "renderElement_UIMaskRect2"];
