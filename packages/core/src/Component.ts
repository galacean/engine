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

  @ignoreClone
  private _activeCallbackDepth = 0;

  private _enabled: boolean = true;

  /**
   * Indicates whether the component is enabled.
   */
  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    if (value === this._enabled) return;

    // Allow one reversal, but never re-enter a callback still on the stack.
    if (this._activeCallbackDepth >= 2) {
      console.error(`Cannot change enabled while both onEnable and onDisable are running on "${this._entity.name}".`);
      return;
    }

    this._enabled = value;
    const entity = this._entity;
    let flags = ActiveChangeFlag.None;
    if (entity._isActiveInScene) flags |= ActiveChangeFlag.Scene;
    // Before Awake, the pending hierarchy pass will deliver the initial onEnable.
    if (this._awoken && entity._isActiveInHierarchy) flags |= ActiveChangeFlag.Hierarchy;
    if (flags) this._setActive(value, flags);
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

    // Process active in scene, precautions are the same as below
    if (activeChangeFlag & ActiveChangeFlag.Scene) {
      if (value) {
        if (!this._phasedActiveInScene && entity._isActiveInScene && this._enabled) {
          this._phasedActiveInScene = true;
          this._onEnableInScene();
        }
      } else {
        if (this._phasedActiveInScene && !(entity._isActiveInScene && this._enabled)) {
          this._phasedActiveInScene = false;
          this._onDisableInScene();
        }
      }
    }

    // Process active in hierarchy
    if (activeChangeFlag & ActiveChangeFlag.Hierarchy) {
      if (value) {
        // Awake condition is un awake && current entity is active in hierarchy
        if (!this._awoken && entity._isActiveInHierarchy) {
          this._awoken = true;
          this._onAwake();
        }
        // Developer maybe do `isActive = false` in `onAwake` method
        // Enable condition is phased active state is false && current component is active in hierarchy
        if (!this._phasedActive && entity._isActiveInHierarchy && this._enabled) {
          this._setHierarchyActive(true);
        }
      } else {
        // Disable condition is phased active state is true && current component is inActive in hierarchy
        if (this._phasedActive && !(entity._isActiveInHierarchy && this._enabled)) {
          this._setHierarchyActive(false);
        }
      }
    }
  }

  private _setHierarchyActive(active: boolean): void {
    this._phasedActive = active;
    this._activeCallbackDepth++;
    if (active) this._onEnable();
    else this._onDisable();
    this._activeCallbackDepth--;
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
    if (this._phasedActiveInScene) {
      this._phasedActiveInScene = false;
      this._onDisableInScene();
    }
    if (this._phasedActive) {
      this._setHierarchyActive(false);
    }
  }
}

registerDefaultCloneMode(Component, CloneMode.Remap);
