import { AssetPromise, Component, Engine, Entity, ReferResource, ResourceManager, Scene } from "@galacean/engine-core";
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

  /** @internal */
  _setTaskCompleteProgress: (loaded: number, total: number) => void;

  private _aborted = false;
  private _loaded: number = 0;
  private _total: number = 0;

  constructor(
    public readonly engine: Engine,
    public readonly type = ParserType.Scene,
    public readonly resource: ReferResource | Scene
  ) {
    this.resourceManager = engine.resourceManager;
  }

  clear() {
    this.entityInstances.length = 0;
    this.pendingComponents.length = 0;
  }

  /**
   * @internal
   */
  _assertActive(): void {
    if (this._aborted || this.resource.destroyed) throw new Error("Hierarchy parsing was aborted");
  }

  /**
   * @internal
   */
  _abort(): void {
    if (this._aborted) return;
    this._aborted = true;
    this.resource.destroy();
    // The root does not own detached instances or pending additions yet.
    const entities = this.entityInstances;
    for (let i = 0, n = entities.length; i < n; i++) {
      const entity = entities[i];
      if (entity && !entity.destroyed && !entity.parent) entity.destroy();
    }
    this.clear();
  }

  /**
   * @internal
   */
  _addDependentAsset(promise: AssetPromise<any>): void {
    ++this._total;
    const onSettled = () => {
      ++this._loaded;
      this._setTaskCompleteProgress?.(this._loaded, this._total);
    };
    promise.then(onSettled, onSettled);
  }
}
