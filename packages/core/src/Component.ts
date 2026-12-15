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
    if (this.destroyed || value === this._enabled) return;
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
  _setActive(requested: boolean, activeChangeFlag: ActiveChangeFlag): void {
    const entity = this._entity;

    // A previous callback may have invalidated this request or already applied it.
    if (activeChangeFlag & ActiveChangeFlag.Scene) {
      const active = !this.destroyed && this._enabled && entity._isActiveInScene;
      if (active === requested && active !== this._phasedActiveInScene) {
        this._phasedActiveInScene = active;
        if (active) this._onEnableInScene();
        else this._onDisableInScene();
      }
    }

    if (activeChangeFlag & ActiveChangeFlag.Hierarchy) {
      if (requested && !this._awoken && entity._isActiveInHierarchy && !this.destroyed) {
        this._awoken = true;
        this._onAwake();
      }
      // onAwake may disable or destroy the component.
      const active = !this.destroyed && this._enabled && entity._isActiveInHierarchy;
      if (active === requested && active !== this._phasedActive) {
        this._phasedActive = active;
        if (active) this._onEnable();
        else this._onDisable();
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
