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

  /** @internal */
  _setTaskCompleteProgress: (loaded: number, total: number) => void;

  /** @internal */
  _isUncachedRef(ref: { url: string }): boolean {
    if (!ref.url) return false;
    const mapped = this.resourceManager._virtualPathResourceMap[ref.url];
    const type = mapped?.type ?? ResourceManager._getTypeByUrl(mapped?.path ?? ref.url);
    return ResourceManager._loaders[type]?.useCache === false;
  }

  /** @internal */
  _addDependentAsset(promise: AssetPromise<any>): void {
    ++this._total;
    const onDone = () => {
      ++this._loaded;
      this._setTaskCompleteProgress?.(this._loaded, this._total);
    };
    promise.then(onDone, onDone);
  }
}
