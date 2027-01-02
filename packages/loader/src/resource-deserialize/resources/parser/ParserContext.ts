import {
  AssetPromise,
  Component,
  Engine,
  EngineObject,
  Entity,
  Loader,
  ReferResource,
  ResourceManager,
  Scene
} from "@galacean/engine-core";
import type { RefItem } from "../../../schema/CommonSchema";
import type { ComponentSchema } from "../../../schema/HierarchySchema";

export enum ParserType {
  Prefab,
  Scene
}

/**
 * @internal
 */
export class ParserContext {
  /** Runtime Entity instances, indexed by the flat entities[] position. */
  entityInstances: Entity[] = [];
  /** Components waiting for props/calls application (Stage 4). */
  pendingComponents: Array<{ instance: Component; config: ComponentSchema }> = [];

  readonly resourceManager: ResourceManager;

  private _loaded: number = 0;
  private _total: number = 0;

  constructor(
    public readonly engine: Engine,
    public readonly type = ParserType.Scene,
    public readonly resource: ReferResource | Scene
  ) {
    this.resourceManager = engine.resourceManager;
  }

  /** @internal */
  getClass(name: string) {
    return Loader.getClass(name);
  }

  /** @internal */
  getResourceByRef<T extends EngineObject>(ref: RefItem): AssetPromise<T | null> {
    return this.resourceManager.getResourceByRef<T>(ref);
  }

  clear() {
    this.entityInstances.length = 0;
    this.pendingComponents.length = 0;
  }

  /** @internal A failed sibling can destroy the resource while other references are still resolving. */
  assertActive(): void {
    if (this.resource.destroyed || this.resource.pendingDestroy) {
      throw new Error("Cannot continue parsing a destroyed resource");
    }
  }

  /** @internal */
  _setTaskCompleteProgress: (loaded: number, total: number) => void;

  /** @internal */
  _addDependentAsset(promise: AssetPromise<any>): void {
    ++this._total;
    promise.finally(() => {
      ++this._loaded;
      this._setTaskCompleteProgress(this._loaded, this._total);
    });
  }
}
