import { Engine, EngineConfiguration } from "../Engine";
import { AssetPromise } from "./AssetPromise";
import { LoadItem } from "./LoadItem";
import { ResourceManager } from "./ResourceManager";
/**
 * Loader abstract class.
 */
export abstract class Loader<T> {
  /**
   * Register a class with a string name for serialization and deserialization.
   * @param key - class name
   * @param obj - class object
   */
  public static registerClass(className: string, classDefine: { new (...args: any): any }) {
    if (Loader._engineObjects[className] !== classDefine) {
      if (Object.isFrozen(Loader._engineObjects)) Loader._engineObjects = { ...Loader._engineObjects };
      Loader._classRegistryRevision++;
      Loader._engineObjects[className] = classDefine;
    }
    // The umbrella entry also registers primitive exports. Only objects have
    // constructor identity, and retired classes need not stay alive for reverse lookup.
    if (typeof classDefine === "function" || (typeof classDefine === "object" && classDefine !== null))
      Loader._classNameMap.set(classDefine, className);
  }

  /**
   * Get the class object by class name.
   * @param key - class name
   * @returns class object
   */
  public static getClass(className: string): { new (...args: any): any } {
    return this._engineObjects[className];
  }

  /**
   * Get the class name by class object.
   * @param obj - class object
   * @returns class name
   */
  public static getClassName(obj: object): string | undefined {
    return this._classNameMap.get(obj);
  }

  private static _engineObjects: { [key: string]: any } = {};
  private static _classNameMap = new WeakMap<object, string>();
  private static _classRegistryRevision = 0;

  /** @internal A load can span registrations. Share the table until its next write. */
  static _captureClassBindings(): Readonly<Record<string, ReturnType<typeof Loader.getClass>>> {
    return Object.freeze(Loader._engineObjects);
  }

  /** @internal */
  static get _bindingRevision(): number {
    return this._classRegistryRevision;
  }

  constructor(public readonly useCache: boolean) {}
  initialize?(engine: Engine, configuration: EngineConfiguration): Promise<void> | void;
  abstract load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<T>;
}
