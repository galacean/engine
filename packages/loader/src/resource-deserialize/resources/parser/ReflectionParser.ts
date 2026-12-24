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
import { PrefabResource } from "../../../prefab/PrefabResource";
import { resolveRefItem } from "../../../schema/refs";
import type { CallSpec, MutationBlock, RefItem, SignalListener } from "../../../schema/CommonSchema";
import { ParserContext } from "./ParserContext";

type ClassProto = { readonly prototype: object };
type SignalLike = { on(target: Component, methodName: string, ...args: unknown[]): void };

const hasOwn = Object.prototype.hasOwnProperty;
const componentBuffer: Component[] = [];
const RESERVED_KEYS = new Set(["constructor", "prototype", "__proto__"]);

const protectedCoreClasses: ReadonlyArray<ClassProto> = [Engine, Scene, ResourceManager, SceneManager, Canvas];
const hostGlobal: Record<string, unknown> | undefined =
  typeof globalThis !== "undefined"
    ? (globalThis as Record<string, unknown>)
    : typeof window !== "undefined"
      ? (window as unknown as Record<string, unknown>)
      : typeof self !== "undefined"
        ? (self as unknown as Record<string, unknown>)
        : undefined;
const protectedPrototypes: ReadonlyArray<object> = [
  ...protectedCoreClasses,
  ...(hostGlobal
    ? ["EventTarget", "Location", "Storage", "WebGLRenderingContext", "WebGL2RenderingContext"].map(
        (name) => hostGlobal[name]
      )
    : [])
]
  .filter((ctor): ctor is ClassProto => typeof ctor === "function" && ctor.prototype != null)
  .map((ctor) => ctor.prototype);

const disallowedBaseClasses: ReadonlyArray<ClassProto> = [
  ...protectedCoreClasses,
  Entity,
  Loader,
  AssetPromise,
  ContentRestorer
];

const disallowedClasses = new Set<unknown>([
  Function,
  registerPointerEventEmitter,
  request,
  resourceLoader,
  dependentComponents,
  ignoreClone,
  assignmentClone,
  deepClone
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isSignalLike(value: unknown): value is SignalLike {
  return isRecord(value) && typeof value.on === "function";
}

function isReservedMember(key: string): boolean {
  return RESERVED_KEYS.has(key) || hasOwn.call(Object.prototype, key);
}

function isAssignableClass(ctor: unknown, base: ClassProto): boolean {
  return (
    typeof ctor === "function" &&
    (ctor === base || (ctor.prototype != null && Object.prototype.isPrototypeOf.call(base.prototype, ctor.prototype)))
  );
}

function isProtectedRuntimeObject(value: unknown): boolean {
  return (
    value === Object.prototype ||
    (hostGlobal !== undefined && value === hostGlobal) ||
    (isRecord(value) && protectedPrototypes.some((proto) => Object.prototype.isPrototypeOf.call(proto, value)))
  );
}

function assertIndex(index: unknown): asserts index is number {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    throw new Error("Serialized index must be a non-negative integer");
  }
}

function assertSafeTarget(value: unknown, message: string): asserts value is Record<string, unknown> {
  if (!isRecord(value) || value instanceof Entity || isProtectedRuntimeObject(value)) {
    throw new Error(message);
  }
}

function getRegisteredClass(name: unknown, field: string): new (...args: unknown[]) => unknown {
  if (typeof name !== "string" || !name) throw new Error(`${field} must be a non-empty registered class name string`);
  const Class = Loader.getClass(name);
  if (typeof Class !== "function") throw new Error(`Loader.getClass: class "${name}" is not registered`);
  return Class;
}

function requireSubclass<T extends new (...args: never[]) => unknown>(value: unknown, baseClass: T, name: string): T {
  if (!isAssignableClass(value, baseClass)) {
    throw new Error(`Serialized class "${name}" is not assignable to ${baseClass.name}`);
  }
  return value as T;
}

function getValueClass(name: unknown, field: "$type" | "$class"): new (...args: unknown[]) => unknown {
  const Class = getRegisteredClass(name, field);
  if (
    !Class.prototype ||
    disallowedClasses.has(Class) ||
    disallowedBaseClasses.some((base) => isAssignableClass(Class, base))
  ) {
    throw new Error(`Serialized class is not allowed: "${name}"`);
  }
  return Class;
}

// A cloned Prefab may already hold a constructor assigned by an earlier $class value.
function isClassField(target: object, key: string, value: object): boolean {
  const name = Loader.getClassName(value);
  return (
    !!name && Object.getOwnPropertyDescriptor(target, key)?.value === value && getValueClass(name, "$class") === value
  );
}

export function resolveClass<T extends new (...args: never[]) => unknown>(className: string, baseClass: T): T {
  return requireSubclass(getRegisteredClass(className, "Serialized class name"), baseClass, className);
}

export function findComponent(entity: Entity | null, selector: { type?: unknown; index?: unknown }): Component | null {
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

export function getEntityAt(entities: readonly Entity[], index: unknown): Entity | null {
  assertIndex(index);
  return index < entities.length ? entities[index] : null;
}

export class ReflectionParser {
  constructor(
    private readonly _context: ParserContext,
    private readonly _refs: RefItem[]
  ) {}

  /**
   * Apply v2 props to a component/object instance.
   * Each prop value is resolved recursively (handling $ref, $number, $type, $class, $entity, $component, $signal).
   */
  async parseProps<T = unknown>(instance: T, props?: Record<string, unknown>): Promise<T> {
    assertSafeTarget(instance, "Cannot apply serialized properties to an unsafe value");
    if (!props) return instance;

    const target: Record<string, unknown> = instance;
    const keys = Object.keys(props);
    // Validate every destination before starting asynchronous assignments.
    const originals = keys.map((key) => {
      if (RESERVED_KEYS.has(key)) throw new Error("Reserved serialized property: " + key);
      const original = target[key];
      if (
        (instance instanceof Component && key === "_entity") ||
        (typeof original === "function" && !isClassField(target, key, original)) ||
        isProtectedRuntimeObject(original)
      ) {
        throw new Error("Protected serialized property: " + key);
      }
      return original;
    });
    await Promise.all(
      keys.map((key, i) =>
        this._resolveValue(props[key], originals[i]).then((value) => {
          this._assertOwnerAlive();
          target[key] = value;
        })
      )
    );
    return instance;
  }

  /**
   * Execute calls sequentially on a target instance.
   * Call args are resolved with the same v2 value rules as props.
   */
  async parseCalls<T = unknown>(instance: T, calls?: CallSpec[]): Promise<T> {
    if (!calls?.length) return instance;
    assertSafeTarget(instance, "Serialized calls require a safe object instance");

    for (let i = 0, n = calls.length; i < n; i++) {
      const call = calls[i];
      const result = await this._invokeCall(instance, call);
      if (call.result) await this.parseMutationBlock(result, call.result);
    }
    return instance;
  }

  /**
   * Apply props before executing calls from the same mutation block.
   */
  async parseMutationBlock<T = unknown>(target: T, block?: MutationBlock): Promise<T> {
    if (!block) return target;
    await this.parseProps(target, block.props);
    return this.parseCalls(target, block.calls);
  }

  private async _invokeCall(instance: Record<string, unknown>, call: CallSpec): Promise<unknown> {
    const { method: name, target: path } = call;
    if (typeof name !== "string" || !name) throw new Error("Serialized method must be a non-empty string");
    if (isReservedMember(name)) throw new Error("Reserved serialized method: " + name);

    let target = instance;
    if (path !== undefined) {
      if (!Array.isArray(path) || path.some((key) => typeof key !== "string" || !key)) {
        throw new Error(`Call "${name}" target must be an array of non-empty strings`);
      }
      // Editor overrides use this read-only lookup to configure a sibling component.
      if (name === "getComponent" && path.length === 1 && path[0] === "entity" && instance instanceof Component) {
        if (!Array.isArray(call.args) || call.args.length !== 1) {
          throw new Error("Serialized getComponent requires one Component class");
        }
        const Class = requireSubclass(await this._resolveValue(call.args[0]), Component, "getComponent argument");
        return Entity.prototype.getComponent.call(instance.entity, Class);
      }
      for (let i = 0, n = path.length; i < n; i++) {
        const key = path[i];
        if (isReservedMember(key)) throw new Error("Reserved serialized property: " + key);
        const next = target[key];
        assertSafeTarget(next, "Serialized call target is not a safe object instance");
        target = next;
      }
    }
    const method = target[name];
    if (typeof method !== "function") {
      const prefix = path?.length ? `${path.join(".")}.` : "";
      throw new Error(`Call target does not have method "${prefix}${name}"`);
    }
    if (method === Function || (hostGlobal !== undefined && method === hostGlobal.eval)) {
      throw new Error("Disallowed serialized method: " + name);
    }
    const args = await Promise.all((call.args ?? []).map((arg) => this._resolveValue(arg)));
    this._assertOwnerAlive();
    return Reflect.apply(method, target, args);
  }

  // Even cached references can outlive the hierarchy while nested arguments are resolving.
  private _assertOwnerAlive(): void {
    if (this._context.resource?.destroyed) throw new Error("Cannot apply mutations after the hierarchy was destroyed");
  }

  private _resolveValue(value: unknown, originValue?: unknown): Promise<unknown> {
    return isRecord(value) ? this._resolveObject(value, originValue) : Promise.resolve(value);
  }

  private async _resolveObject(value: Record<string, unknown>, originValue?: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((v) => this._resolveValue(v)));
    if (hasOwn.call(value, "$args") && !hasOwn.call(value, "$type")) {
      throw new Error("$args requires $type");
    }

    if (hasOwn.call(value, "$ref")) {
      const refItem = resolveRefItem(
        this._refs,
        typeof value.$ref === "number" ? value.$ref : NaN,
        "ReflectionParser",
        "$ref"
      );
      const { resourceManager, resource: owner } = this._context;
      const resource = await resourceManager.getResourceByRef(refItem);
      if (resource && owner instanceof PrefabResource) owner._addDependenceAsset(resource);
      return resource;
    }
    if (hasOwn.call(value, "$number")) {
      if (Object.keys(value).length !== 1 || value.$number !== "Infinity") {
        throw new Error('$number must be exactly "Infinity"');
      }
      return Infinity;
    }
    if (hasOwn.call(value, "$type")) {
      const { $type, $args = [], ...rest } = value;
      if (!Array.isArray($args)) throw new Error("$args must be an array when used with $type");
      const Class = getValueClass($type, "$type");
      const args = await Promise.all($args.map((arg) => this._resolveValue(arg)));
      this._assertOwnerAlive();
      const instance = new Class(...args);
      return Object.keys(rest).length ? this.parseProps(instance, rest) : instance;
    }
    if (hasOwn.call(value, "$class")) return getValueClass(value.$class, "$class");
    if (hasOwn.call(value, "$entity")) return this._resolveEntityRef(value.$entity);
    if (hasOwn.call(value, "$component")) return this._resolveComponent(value.$component);
    if (hasOwn.call(value, "$signal")) return this._resolveSignal(originValue, value.$signal);
    return this.parseProps(isRecord(originValue) && !Array.isArray(originValue) ? originValue : {}, value);
  }

  private async _resolveSignal(signal: unknown, listeners: unknown): Promise<SignalLike> {
    if (!isSignalLike(signal)) {
      throw new Error("$signal requires a pre-initialized Signal instance on the target property");
    }
    if (!Array.isArray(listeners)) {
      throw new Error("$signal listeners must be an array");
    }
    await Promise.all(
      listeners.map(async (listener: SignalListener) => {
        const target = this._resolveComponent(listener?.target?.$component);
        if (target) {
          const args = await Promise.all((listener.args ?? []).map((arg) => this._resolveValue(arg)));
          this._assertOwnerAlive();
          signal.on(target, listener.methodName, ...args);
        }
      })
    );
    return signal;
  }

  private _resolveComponent(comp: unknown): Component | null {
    if (!isRecord(comp)) throw new Error("Serialized $component reference must be an object");
    return findComponent(this._resolveEntityRef(comp.entity), comp);
  }

  private _resolveEntityRef(path: unknown): Entity | null {
    if (path == null) return null;
    if (!Array.isArray(path)) throw new Error("Serialized $entity path must be an array");
    let entities: readonly Entity[] = this._context.entityInstances;
    let entity: Entity | null = null;
    for (let i = 0, n = path.length; i < n; i++) {
      entity = getEntityAt(entities, path[i]);
      if (!entity) break;
      entities = entity.children;
    }
    return entity;
  }
}
