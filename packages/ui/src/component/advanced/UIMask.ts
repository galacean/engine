import {
  Component,
  DependentMode,
  Entity,
  Sprite,
  SpriteModifyFlags,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { UIMaskMode } from "../../enums/UIMaskMode";
import { UIClipScope } from "../UIClipScope";
import { UICanvas } from "../UICanvas";
import { UITransform } from "../UITransform";
import { RectMaskShape } from "../mask/RectMaskShape";
import { SpriteMaskShape } from "../mask/SpriteMaskShape";
import { UIMaskShape } from "../mask/UIMaskShape";

/** Intersects descendant graphics and pointer hits with a shape on this entity's XY plane. */
@dependentComponents(UITransform, DependentMode.AutoAdd)
export class UIMask extends Component {
  mode = UIMaskMode.VisibleInside;
  @ignoreClone
  private _clipScope: UIClipScope | null = null;
  private _shape: UIMaskShape;

  constructor(entity: Entity) {
    super(entity);
    this._shape = new RectMaskShape();
    this._shape._mask = this;
    this._onSpriteChange = this._onSpriteChange.bind(this);
  }

  /** @internal */
  _getClipScope(parent: UIClipScope): UIClipScope {
    if (this._clipScope?.parent !== parent) this._clipScope = new UIClipScope(parent, this);
    return this._clipScope;
  }

  get shape(): UIMaskShape {
    return this._shape;
  }

  set shape(value: UIMaskShape) {
    if (value === this._shape) return;
    if (!(value instanceof UIMaskShape) || value._mask) {
      throw new Error("A UIMask requires a non-null shape owned by a single component.");
    }
    const previous = this._shape;
    this._changeSprite(
      previous instanceof SpriteMaskShape ? previous.sprite : null,
      value instanceof SpriteMaskShape ? value.sprite : null
    );
    previous._mask = null;
    this._shape = value;
    value._mask = this;
  }

  /** @internal */
  _changeSprite(previous: Sprite | null, next: Sprite | null): void {
    if (previous === next) return;
    if (previous) {
      previous._updateFlagManager.removeListener(this._onSpriteChange);
      this._addResourceReferCount(previous, -1);
    }
    if (next) {
      this._retainOwnedResource(next);
      next._updateFlagManager.addListener(this._onSpriteChange);
    }
  }

  /** @internal */
  _onClone(target: UIMask): void {
    const shape = target._shape;
    shape._mask = target;
    if (shape instanceof SpriteMaskShape) target._changeSprite(null, shape.sprite);
  }

  override _onEnableInScene(): void {
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  override _onDisableInScene(): void {
    this.entity._updateUIHierarchyVersion(UICanvas._hierarchyCounter);
  }

  protected override _onDestroy(): void {
    const shape = this._shape;
    if (shape instanceof SpriteMaskShape) this._changeSprite(shape.sprite, null);
    shape._mask = null;
    this._clipScope = null;
    super._onDestroy();
  }

  @ignoreClone
  private _onSpriteChange(flag: SpriteModifyFlags): void {
    // Geometry, UVs and texture are read again for every view.
    if (flag === SpriteModifyFlags.destroy) (this._shape as SpriteMaskShape).sprite = null;
  }
}
