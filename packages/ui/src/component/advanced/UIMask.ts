import {
  Component,
  DependentMode,
  MathUtil,
  Sprite,
  SpriteModifyFlags,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { UIMaskMode } from "../../enums/UIMaskMode";
import { UIMaskShape } from "../../enums/UIMaskShape";
import { UIMaskChain } from "./mask/UIMaskChain";
import { UICanvas } from "../UICanvas";
import { UITransform } from "../UITransform";

/**
 * Clips descendant graphics and pointer hits to a shape on this entity's XY plane.
 * See the engine-ui README for integrating custom Forward and DepthOnly shader passes.
 */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  /** Which part of the mask shape is visible to descendants. */
  mode = UIMaskMode.VisibleInside;
  /** The shape used to clip descendants. */
  shape = UIMaskShape.Rect;

  @ignoreClone
  private _chain: UIMaskChain | null = null;
  @ignoreClone
  private _sprite: Sprite | null = null;
  @ignoreClone
  private readonly _onSpriteChange = (flag?: number) => {
    if (flag === SpriteModifyFlags.destroy) this.sprite = null;
  };
  private _alphaThreshold = 0.5;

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
  }

  /** Minimum sprite alpha value considered covered when `shape` is `UIMaskShape.Sprite`. */
  get alphaThreshold(): number {
    return this._alphaThreshold;
  }

  set alphaThreshold(value: number) {
    this._alphaThreshold = Number.isNaN(value) ? 0.5 : MathUtil.clamp(value, 0, 1);
  }

  /** @internal */
  _getMaskChain(parent: UIMaskChain): UIMaskChain {
    if (this._chain?.parent !== parent) this._chain = new UIMaskChain(parent, this);
    return this._chain;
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
    this._chain = null;
    super._onDestroy();
  }
}
