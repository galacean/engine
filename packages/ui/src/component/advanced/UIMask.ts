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
 * Intersects descendant graphics and pointer hits with a shape on this entity's XY plane.
 *
 * @remarks Built-in Image and Text passes use Shader clipping with a Stencil fallback in Forward.
 * Custom passes opt into Shader clipping with `uiMask = "Shader"` and call `clipUI()` from
 * `ShaderLibrary/UI/MaskClip.glsl` under `RENDERER_UI_MASK`. Keep custom clips within three
 * effective rectangles and one Sprite mask. All transparent Forward passes of an Overlay
 * element share one clipping mode. See the engine-ui README for the integration steps.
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
  private _onSpriteChange?: (flag?: number) => void;
  private _alphaThreshold = 0.5;

  /** Sprite used for alpha clipping when `shape` is `UIMaskShape.Sprite`. */
  get sprite(): Sprite | null {
    return this._sprite;
  }

  set sprite(value: Sprite | null) {
    const previous = this._sprite;
    if (previous === value) return;
    if (previous) {
      previous._updateFlagManager.removeListener(this._onSpriteChange!);
      this._addResourceReferCount(previous, -1);
    }
    if (value) {
      this._retainOwnedResource(value);
      const onSpriteChange = (this._onSpriteChange ??= (flag) => {
        if (flag === SpriteModifyFlags.destroy) this.sprite = null;
      });
      value._updateFlagManager.addListener(onSpriteChange);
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
