import {
  AssetPromise,
  assignmentClone,
  Canvas,
  Component,
  ContentRestorer,
  deepClone,
  dependentComponents,
  Engine,
  Entity,
  ignoreClone,
  Loader,
  registerPointerEventEmitter,
  request,
  resourceLoader,
  ResourceManager,
  Scene,
  SceneManager
} from "@galacean/engine-core";
import { resolveRefItem } from "../../../schema/refs";
import type { CallSpec, ComponentRef, MutationBlock, RefItem, SignalListener } from "../../../schema/CommonSchema";
import type { ComponentSelector } from "../../../schema/HierarchySchema";
import { ParserContext, ParserType } from "./ParserContext";

const hasOwn = Object.prototype.hasOwnProperty;
const componentBuffer: Component[] = [];

function assertIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error("Serialized index must be a non-negative integer");
  }
}

function getRegisteredClass(name: unknown, field: string): ReturnType<typeof Loader.getClass> {
  if (typeof name !== "string" || !name) throw new Error(`${field} must be a non-empty registered class name string`);
  const Class = Loader.getClass(name);
  if (typeof Class !== "function") throw new Error(`Loader.getClass: class "${name}" is not registered`);
  return Class;
}

function requireSubclass(Class: ReturnType<typeof Loader.getClass>, baseClass: Function, name: string) {
  if (typeof Class !== "function" || (Class !== baseClass && !(Class.prototype instanceof baseClass))) {
    throw new Error(`Serialized class "${name}" is not assignable to ${baseClass.name}`);
  }
  return Class;
}

export class ReflectionParser {
  private static readonly _disallowedBaseClasses: ReadonlyArray<Function> = [
    Engine,
    Scene,
    Entity,
    ResourceManager,
    SceneManager,
    Canvas,
    Loader,
    AssetPromise,
    ContentRestorer
  ];

  private static readonly _disallowedClasses = new Set<Function>([
    Function,
    registerPointerEventEmitter,
    request,
    resourceLoader,
    dependentComponents,
    ignoreClone,
    assignmentClone,
    deepClone
  ]);

  private static _isReservedKey(key: string): boolean {
    return key === "constructor" || key === "prototype" || key === "__proto__";
  }

  private static _isProtectedRuntimeObject(value: unknown): boolean {
    return (
      value === Object.prototype ||
      value === globalThis ||
      value instanceof Engine ||
      value instanceof Scene ||
      value instanceof ResourceManager ||
      value instanceof SceneManager ||
      value instanceof Canvas ||
      (typeof EventTarget !== "undefined" && value instanceof EventTarget) ||
      (typeof Location !== "undefined" && value instanceof Location) ||
      (typeof Storage !== "undefined" && value instanceof Storage) ||
      (typeof WebGLRenderingContext !== "undefined" && value instanceof WebGLRenderingContext) ||
      (typeof WebGL2RenderingContext !== "undefined" && value instanceof WebGL2RenderingContext)
    );
  }

  /** @internal */
  static _resolveClass(className: string, baseClass: Function): ReturnType<typeof Loader.getClass> {
    return requireSubclass(getRegisteredClass(className, "Serialized class name"), baseClass, className);
  }

  /** @internal */
  static _findComponent(entity: Entity | null, selector: ComponentSelector): Component | null {
    const { type, index } = selector;
    assertIndex(index);
    if (typeof type !== "string" || !type) throw new Error("Serialized component type must be a non-empty string");
    const Class = Loader.getClass(type);
    if (!entity || !Class) return null;

    entity.getComponents(requireSubclass(Class, Component, type), componentBuffer);
    const component = index < componentBuffer.length ? componentBuffer[index] : null;
    componentBuffer.length = 0;
    return component;
  }

  /** @internal */
  static _getEntityAt(entities: readonly Entity[], index: number): Entity | null {
    assertIndex(index);
    return index < entities.length ? entities[index] : null;
  }

  private static _getValueClass(name: unknown, field: "$type" | "$class"): ReturnType<typeof Loader.getClass> {
    const Class = getRegisteredClass(name, field);
    if (
      !Class.prototype ||
      ReflectionParser._disallowedClasses.has(Class) ||
      ReflectionParser._disallowedBaseClasses.some((base) => Class === base || Class.prototype instanceof base)
    ) {
      throw new Error(`Serialized class is not allowed: "${name}"`);
    }
    return Class;
  }

  private static _isSafeTarget(value: unknown): boolean {
    return (
      value !== null &&
      typeof value === "object" &&
      !(value instanceof Entity) &&
      !ReflectionParser._isProtectedRuntimeObject(value)
    );
  }

  constructor(
    private readonly _context: ParserContext,
    private readonly _refs: RefItem[]
  ) {}

  /**
   * Apply v2 props to a component/object instance.
   * Each prop value is resolved recursively (handling $ref, $number, $type, $class, $entity, $component, $signal).
   */
  async parseProps(instance: any, props?: Record<string, unknown>): Promise<any> {
    if (!ReflectionParser._isSafeTarget(instance))
      throw new Error("Cannot apply serialized properties to an unsafe value");
    if (!props) return instance;

    const keys = Object.keys(props);
    // Validate every destination before starting asynchronous assignments.
    const originals = keys.map((key) => {
      if (ReflectionParser._isReservedKey(key)) throw new Error("Reserved serialized property: " + key);
      const original = instance[key];
      if (
        (instance instanceof Component && key === "_entity") ||
        typeof original === "function" ||
        ReflectionParser._isProtectedRuntimeObject(original)
      ) {
        throw new Error("Protected serialized property: " + key);
      }
      return original;
    });
    await Promise.all(
      keys.map(async (key, i) => {
        instance[key] = await this._resolveValue(props[key], originals[i]);
      })
    );
    return instance;
  }

  /**
   * Execute calls sequentially on a target instance.
   * Call args are resolved with the same v2 value rules as props.
   */
  parseCalls(instance: any, calls?: CallSpec[]): Promise<any> {
    if (!calls?.length) return Promise.resolve(instance);
    if (!ReflectionParser._isSafeTarget(instance)) {
      return Promise.reject(new Error("Serialized calls require a safe object instance"));
    }

    let chain = Promise.resolve();
    for (const call of calls) {
      chain = chain.then(async () => {
        const result = await this._invokeCall(instance, call);
        if (call.result) await this.parseMutationBlock(result, call.result);
      });
    }
    return chain.then(() => instance);
  }

  /**
   * Apply props before executing calls from the same mutation block.
   */
  parseMutationBlock(target: any, block?: MutationBlock): Promise<any> {
    if (!block) return Promise.resolve(target);
    return this.parseProps(target, block.props).then(() => this.parseCalls(target, block.calls));
  }

  private async _invokeCall(instance: any, call: CallSpec): Promise<unknown> {
    const { method: name, target: path } = call;
    if (typeof name !== "string" || !name) throw new Error("Serialized method must be a non-empty string");
    if (ReflectionParser._isReservedKey(name) || hasOwn.call(Object.prototype, name)) {
      throw new Error("Reserved serialized method: " + name);
    }

    let target = instance;
    if (path !== undefined) {
      if (!Array.isArray(path) || path.some((key) => typeof key !== "string" || !key)) {
        throw new Error(`Call "${name}" target must be an array of non-empty strings`);
      }
      // Editor overrides use this read-only lookup to configure a sibling component.
      if (name === "getComponent" && path.length === 1 && path[0] === "entity" && instance instanceof Component) {
        if (!Array.isArray(call.args) || call.args.length !== 1)
          throw new Error("Serialized getComponent requires one Component class");
        const Class = requireSubclass(await this._resolveValue(call.args[0]), Component, "getComponent argument");
        return Entity.prototype.getComponent.call(instance.entity, Class);
      }
      for (const key of path) {
        if (ReflectionParser._isReservedKey(key) || hasOwn.call(Object.prototype, key)) {
          throw new Error("Reserved serialized property: " + key);
        }
        target = target[key];
        if (!ReflectionParser._isSafeTarget(target))
          throw new Error("Serialized call target is not a safe object instance");
      }
    }
    const method = target[name];
    if (typeof method !== "function") {
      const prefix = path?.length ? `${path.join(".")}.` : "";
      throw new Error(`Call target does not have method "${prefix}${name}"`);
    }
    if (method === Function || method === globalThis.eval) throw new Error("Disallowed serialized method: " + name);
    const args = await Promise.all((call.args ?? []).map((arg) => this._resolveValue(arg)));
    return Reflect.apply(method, target, args);
  }

  /**
   * Resolve a v2 value with $ prefix detection.
   *
   * Priority:
   * 1. null/undefined/primitive → passthrough
   * 2. Array → recurse each element
   * 3. { $ref }       → asset reference
   * 4. { $number }    → JSON-safe special number
   * 5. { $type, $args? } → polymorphic type construct
   * 6. { $class }     → registered class constructor
   * 7. { $entity }    → entity reference by path (flat index + optional children descent)
   * 8. { $component } → component reference
   * 9. { $signal }    → signal binding
   * 10. plain object  → recurse values (modify originValue in place if exists)
   */
  private async _resolveValue(value: unknown, originValue?: any): Promise<any> {
    if (value == null || typeof value !== "object") return value;
    if (Array.isArray(value)) return Promise.all(value.map((v) => this._resolveValue(v)));

    const obj = value as Record<string, unknown>;

    if (hasOwn.call(obj, "$args") && !hasOwn.call(obj, "$type")) {
      throw new Error("$args requires $type");
    }

    // $ref — asset reference (index into refs array)
    if (hasOwn.call(obj, "$ref")) {
      const { _context: context } = this;
      const refItem = resolveRefItem(this._refs, obj.$ref as number, "ReflectionParser", "$ref");
      const resource = await context.resourceManager.getResourceByRef(refItem);
      if (resource && context.type === ParserType.Prefab) {
        // @ts-ignore
        context.resource._addDependenceAsset(resource);
      }
      return resource;
    }

    if (hasOwn.call(obj, "$number")) {
      if (Object.keys(obj).length !== 1 || obj.$number !== "Infinity") {
        throw new Error('$number must be exactly "Infinity"');
      }
      return Infinity;
    }

    // $type — polymorphic type: resolve constructor args, construct instance, then apply remaining props
    if (hasOwn.call(obj, "$type")) {
      const { $type, $args = [], ...rest } = obj;
      if (!Array.isArray($args)) throw new Error("$args must be an array when used with $type");
      const Class = ReflectionParser._getValueClass($type, "$type");
      const args = await Promise.all($args.map((arg) => this._resolveValue(arg)));
      const instance = new Class(...args);
      return Object.keys(rest).length ? this.parseProps(instance, rest) : instance;
    }

    if (hasOwn.call(obj, "$class")) return ReflectionParser._getValueClass(obj.$class, "$class");
    if (hasOwn.call(obj, "$entity")) return this._resolveEntityRef(obj.$entity as number[]);
    if (hasOwn.call(obj, "$component")) return this._resolveComponent(obj.$component as ComponentRef);

    // $signal — signal binding: register listeners on the existing Signal instance
    if (hasOwn.call(obj, "$signal")) {
      return this._resolveSignal(originValue, obj.$signal as SignalListener[]);
    }

    // Plain object — recurse each value, modifying originValue in place or building a new object
    const target =
      originValue && typeof originValue === "object" && !Array.isArray(originValue)
        ? originValue
        : ({} as Record<string, unknown>);
    return this.parseProps(target, obj);
  }

  private async _resolveSignal(signal: any, listeners: SignalListener[]): Promise<any> {
    if (!signal || typeof signal.on !== "function") {
      throw new Error("$signal requires a pre-initialized Signal instance on the target property");
    }
    await Promise.all(
      listeners.map(async (listener) => {
        const target = this._resolveComponent(listener?.target?.$component);
        if (target) {
          const args = await Promise.all((listener.args ?? []).map((arg) => this._resolveValue(arg)));
          signal.on(target, listener.methodName, ...args);
        }
      })
    );
    return signal;
  }

  private _resolveComponent(comp: ComponentRef): Component | null {
    if (!comp || typeof comp !== "object") throw new Error("Serialized $component reference must be an object");
    return ReflectionParser._findComponent(this._resolveEntityRef(comp.entity), comp);
  }

  private _resolveEntityRef(path: number[]): Entity | null {
    if (path == null) return null;
    if (!Array.isArray(path)) throw new Error("Serialized $entity path must be an array");
    let entities: readonly Entity[] = this._context.entityInstances;
    let entity: Entity | null = null;
    for (const index of path) {
      entity = ReflectionParser._getEntityAt(entities, index);
      if (!entity) break;
      entities = entity.children;
    }
    return entity;
  }
}
