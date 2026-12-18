import { IReferable } from "./asset/IReferable";
import type { ReferResource } from "./asset/ReferResource";
import { EngineObject } from "./base";
import { CloneMode, ignoreClone, registerDefaultCloneMode } from "./clone/CloneDecorators";
import { Entity } from "./Entity";
import { ActiveChangeFlag } from "./enums/ActiveChangeFlag";
import { Scene } from "./Scene";

/**
 * The base class of the components.
 */
export class Component extends EngineObject {
  /** @internal */
  _entity: Entity;

  /** @internal */
  @ignoreClone
  _awoken: boolean = false;

  @ignoreClone
  protected _phasedActiveInScene: boolean = false;

  @ignoreClone
  private _phasedActive: boolean = false;

  private _enabled: boolean = true;

  /**
   * Indicates whether the component is enabled.
   */
  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    if (this._destroyed || value === this._enabled) return;
    this._enabled = value;
    this._setActive(value, ActiveChangeFlag.All);
  }

  /**
   * The entity which the component belongs to.
   */
  get entity(): Entity {
    return this._entity;
  }

  /**
   * The owning entity's scene, or null/undefined if it is not in a scene.
   */
  get scene(): Scene | null | undefined {
    return this._entity.scene;
  }

  constructor(entity: Entity) {
    super(entity.engine);
    this._entity = entity;
  }

  /**
   * @internal
   */
  _onAwake(): void {}

  /**
   * @internal
   */
  _onEnable(): void {}

  /**
   * @internal
   */
  _onDisable(): void {}

  /**
   * @internal
   */
  _onEnableInScene(): void {}

  /**
   * @internal
   */
  _onDisableInScene(): void {}

  /**
   * @internal
   */
  _setActive(value: boolean, activeChangeFlag: ActiveChangeFlag): void {
    const entity = this._entity;
    if (!value) {
      // Only undo phases that actually ran. A callback may have destroyed or reactivated a queued component.
      if (activeChangeFlag & ActiveChangeFlag.Scene && this._phasedActiveInScene) {
        if (this._destroyed || !this._enabled || !entity._isActiveInScene) {
          this._phasedActiveInScene = false;
          this._onDisableInScene();
        }
      }
      if (activeChangeFlag & ActiveChangeFlag.Hierarchy && this._phasedActive) {
        if (this._destroyed || !this._enabled || !entity._isActiveInHierarchy) {
          this._phasedActive = false;
          this._onDisable();
        }
      }
      return;
    }

    if (this._destroyed) return;
    if (activeChangeFlag & ActiveChangeFlag.Scene) {
      if (!this._phasedActiveInScene && entity._isActiveInScene && this._enabled) {
        this._phasedActiveInScene = true;
        this._onEnableInScene();
      }
    }
    if (activeChangeFlag & ActiveChangeFlag.Hierarchy) {
      if (!this._awoken && entity._isActiveInHierarchy) {
        this._awoken = true;
        this._onAwake();
        if (this._destroyed) return;
      }
      if (!this._phasedActive && entity._isActiveInHierarchy && this._enabled) {
        this._phasedActive = true;
        this._onEnable();
      }
    }
  }

  /**
   * @internal
   */
  _retainOwnedResource(resource: ReferResource): void {
    const owner = this._entity._templateOwner;
    if (owner) {
      resource._associationSuperResource(owner);
    } else {
      resource._addReferCount(1);
    }
  }

  protected _addResourceReferCount(resource: IReferable, count: number): void {
    if (!this._entity._templateOwner) {
      resource._addReferCount(count);
    }
  }

  /**
   * @internal
   */
  protected override _onDestroy(): void {
    super._onDestroy();
    this._entity._removeComponent(this);
    this._setActive(false, ActiveChangeFlag.All);
  }
}

registerDefaultCloneMode(Component, CloneMode.Remap);
