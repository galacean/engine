import {
  Collider,
  ColliderShape,
  Component,
  CustomDataModule,
  DataObject,
  EmissionModule,
  Entity,
  Loader,
  PhysicsMaterial,
  PostProcess,
  PostProcessEffect,
  Renderer,
  ResourceManager,
  Script,
  Signal,
  SubEmittersModule
} from "@galacean/engine-core";
import { Color, Matrix, Matrix3x3, Quaternion, Rect, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { PrefabResource } from "../../../prefab/PrefabResource";
import { resolveRefItem } from "../../../schema/refs";
import type { CallSpec, MutationBlock, RefItem, SignalListener } from "../../../schema/CommonSchema";
import { ParserContext } from "./ParserContext";

export class ReflectionParser {
  constructor(
    private readonly _context: ParserContext,
    private readonly _refs: RefItem[]
  ) {}

  /**
   * Apply props before executing calls from the same mutation block.
   */
  async parseMutationBlock<T = unknown>(target: T, block?: MutationBlock): Promise<T> {
    if (!block) return target;
    await this.parseProps(target, block.props);
    return this.parseCalls(target, block.calls);
  }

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
        ResourceManager._isProtectedTarget(original)
      ) {
        throw new Error("Protected serialized property: " + key);
      }
      return original;
    });
    await Promise.all(
      keys.map((key, i) =>
        this._resolveValue(props[key], originals[i]).then((value) => {
          this._context._assertActive();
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
      if (call.result) {
        assertNestedTarget(result);
        await this.parseMutationBlock(result, call.result);
      }
    }
    return instance;
  }

  private async _invokeCall(instance: Record<string, unknown>, call: CallSpec): Promise<unknown> {
    const { method: name, target: path } = call;
    if (typeof name !== "string" || !name) throw new Error("Serialized method must be a non-empty string");

    let target = instance;
    if (path !== undefined) {
      if (!Array.isArray(path) || path.some((key) => typeof key !== "string" || !key)) {
        throw new Error(`Call "${name}" target must be an array of non-empty strings`);
      }
      for (let i = 0, n = path.length; i < n; i++) {
        const key = path[i];
        // Call paths must also exclude inherited Object members.
        if (RESERVED_KEYS.has(key) || hasOwn.call(Object.prototype, key)) {
          throw new Error("Reserved serialized property: " + key);
        }
        const next = target[key];
        assertSafeTarget(next, "Serialized call target is not a safe object instance");
        assertNestedTarget(next);
        target = next;
      }
    }
    if (!isInitializationCall(target, name)) throw new Error("Disallowed serialized method: " + name);
    const method = target[name];
    if (typeof method !== "function") throw new Error("Missing initialization method: " + name);
    const args = await this._resolveValues(call.args ?? []);
    this._context._assertActive();
    if (name === "addEffect") requireSubclass(args[0], PostProcessEffect, "addEffect argument");
    return Reflect.apply(method, target, args);
  }

  private _resolveValues(values: unknown[]): Promise<unknown[]> {
    return Promise.all(values.map((value) => this._resolveValue(value)));
  }

  private _resolveValue(value: unknown, originValue?: unknown): Promise<unknown> {
    return isRecord(value) ? this._resolveObject(value, originValue) : Promise.resolve(value);
  }

  private async _resolveObject(value: Record<string, unknown>, originValue?: unknown): Promise<unknown> {
    if (Array.isArray(value)) return this._resolveValues(value);
    if (hasOwn.call(value, "$args") && !hasOwn.call(value, "$type")) {
      throw new Error("$args requires $type");
    }

    if (hasOwn.call(value, "$ref")) {
      const index = typeof value.$ref === "number" ? value.$ref : NaN;
      const refItem = resolveRefItem(this._refs, index, "ReflectionParser", "$ref");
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
      const args = await this._resolveValues($args);
      this._context._assertActive();
      const instance = new Class(...args);
      if (instance instanceof ColliderShape) (this._context._createdShapes ??= []).push(instance);
      return Object.keys(rest).length ? this.parseProps(instance, rest) : instance;
    }
    if (hasOwn.call(value, "$class")) return getValueClass(value.$class, "$class");
    if (hasOwn.call(value, "$entity")) return this._resolveEntityRef(value.$entity);
    if (hasOwn.call(value, "$component")) return this._resolveComponent(value.$component);
    if (hasOwn.call(value, "$signal")) return this._resolveSignal(originValue, value.$signal);
    assertNestedTarget(originValue);
    return this.parseProps(isRecord(originValue) && !Array.isArray(originValue) ? originValue : {}, value);
  }

  private async _resolveSignal(signal: unknown, listeners: unknown): Promise<Signal> {
    if (!(signal instanceof Signal)) {
      throw new Error("$signal requires a pre-initialized Signal instance on the target property");
    }
    if (!Array.isArray(listeners)) {
      throw new Error("$signal listeners must be an array");
    }
    // Resolve arguments concurrently, then register listeners in declaration order.
    const bindings = await Promise.all(
      listeners.map(async (listener: SignalListener) => {
        const name = listener?.methodName;
        if (typeof name !== "string" || !name || name.startsWith("_") || name in Script.prototype) {
          throw new Error("Invalid serialized signal handler: " + name);
        }
        const target = this._resolveComponent(listener.target?.$component);
        if (!target) return;
        const args = await this._resolveValues(listener.args ?? []);
        return { target, name, args };
      })
    );
    this._context._assertActive();
    for (let i = 0, n = bindings.length; i < n; i++) {
      const binding = bindings[i];
      if (binding) signal.on(binding.target, binding.name, ...binding.args);
    }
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

function assertIndex(index: unknown): asserts index is number {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    throw new Error("Serialized index must be a non-negative integer");
  }
}

function assertSafeTarget(value: unknown, message: string): asserts value is Record<string, unknown> {
  if (!isRecord(value) || value instanceof Entity || ResourceManager._isProtectedTarget(value)) {
    throw new Error(message);
  }
}

// Component references can be assigned and passed as arguments, never implicitly reconfigured.
function assertNestedTarget(value: unknown): void {
  if (value instanceof Component) throw new Error("A component must be configured through its own mutation block");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

// Only initialization operations are part of the file format. A name alone does not identify a method.
function isInitializationCall(target: object, name: string): boolean {
  switch (name) {
    case "setMaterial":
    case "setMaterials":
      return target instanceof Renderer;
    case "addShape":
      return target instanceof Collider;
    case "addEffect":
      return target instanceof PostProcess;
    case "clearBurst":
    case "addBurst":
      return target instanceof EmissionModule;
    case "clear":
    case "addSubEmitter":
      return target instanceof SubEmittersModule;
    case "addCurve":
    case "addGradient":
      return target instanceof CustomDataModule;
    case "addTransition": {
      const Button = Loader.getClass("Button");
      return !!Button && target instanceof Button;
    }
    default:
      return false;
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
  if (!isAllowedValueClass(Class, field)) {
    throw new Error(`Serialized class is not allowed for ${field}: "${name}"`);
  }
  return Class;
}

// A cloned Prefab may already hold a constructor assigned by an earlier $class value.
function isClassField(target: object, key: string, value: object): boolean {
  const name = Loader.getClassName(value);
  return (
    !!name &&
    Loader.getClass(name) === value &&
    Object.getOwnPropertyDescriptor(target, key)?.value === value &&
    isAllowedValueClass(value, "$class")
  );
}

function isAllowedValueClass(ctor: unknown, field: "$type" | "$class"): boolean {
  // Class references may name components, but only the hierarchy can create them.
  return (
    valueClasses.has(ctor) ||
    isAssignableClass(ctor, DataObject) ||
    (field === "$class" && isAssignableClass(ctor, Component))
  );
}

function isAssignableClass(ctor: unknown, base: ClassProto): boolean {
  return (
    typeof ctor === "function" &&
    (ctor === base || (ctor.prototype != null && Object.prototype.isPrototypeOf.call(base.prototype, ctor.prototype)))
  );
}

type ClassProto = { readonly prototype: object };

const hasOwn = Object.prototype.hasOwnProperty;
const componentBuffer: Component[] = [];
const RESERVED_KEYS = new Set(["constructor", "prototype", "__proto__"]);
const valueClasses = new Set<unknown>([
  PhysicsMaterial,
  Color,
  Matrix,
  Matrix3x3,
  Quaternion,
  Rect,
  Vector2,
  Vector3,
  Vector4
]);
