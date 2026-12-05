import { Component, DependentMode, MathUtil, Sprite, dependentComponents, ignoreClone } from "@galacean/engine";
import { UIMaskMode } from "../../enums/UIMaskMode";
import { UIMaskShape } from "../../enums/UIMaskShape";
import { UIClipScope } from "../UIClipScope";
import { UICanvas } from "../UICanvas";
import { UITransform } from "../UITransform";

/** Intersects descendant graphics and pointer hits with a shape on this entity's XY plane. */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  /** Which part of the mask shape is visible to descendants. */
  mode = UIMaskMode.VisibleInside;
  /** The shape used to clip descendants. */
  shape = UIMaskShape.Rect;

  @ignoreClone
  private _clipScope: UIClipScope | null = null;
  @ignoreClone
  private _sprite: Sprite | null = null;
  private _alphaThreshold = 0.5;

  /** Sprite used for alpha clipping when `shape` is `UIMaskShape.Sprite`. */
  get sprite(): Sprite | null {
    return this._sprite;
  }

  set sprite(value: Sprite | null) {
    const previous = this._sprite;
    if (previous === value) return;
    if (previous) {
      this._addResourceReferCount(previous, -1);
    }
    if (value) {
      this._retainOwnedResource(value);
    }
    this._sprite = value;
  }

  /** Minimum sprite alpha value considered covered when `shape` is `UIMaskShape.Sprite`. */
  get alphaThreshold(): number {
    return this._alphaThreshold;
  }

  set alphaThreshold(value: number) {
    this._alphaThreshold = Number.isNaN(value) ? 0.5 : MathUtil.clamp(value, 0, 1);
  }

  /** @internal */
  _getClipScope(parent: UIClipScope): UIClipScope {
    if (this._clipScope?.parent !== parent) this._clipScope = new UIClipScope(parent, this);
    return this._clipScope;
  }

  /** @internal */
  _onClone(target: UIMask): void {
    target.sprite = this._sprite;
  }

  override _onEnableInScene(): void {
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  override _onDisableInScene(): void {
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  protected override _onDestroy(): void {
    this.sprite = null;
    this._clipScope = null;
    super._onDestroy();
  }
}
