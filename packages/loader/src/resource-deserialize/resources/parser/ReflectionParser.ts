import { Component, Entity, Loader } from "@galacean/engine-core";
import { resolveRefItem } from "../../../schema/refs";
import type { CallSpec, ComponentRef, MutationBlock, RefItem, SignalListener } from "../../../schema/CommonSchema";
import { type ParserContext, ParserType } from "./ParserContext";

interface PropertyTarget {
  instance: any;
  copyNested?: boolean;
}

export class ReflectionParser {
  /** @internal shared with HierarchyParser; each use must length=0 -> getComponents -> read -> length=0 synchronously. */
  static _componentBuffer: Component[] = [];

  constructor(
    private readonly _context: ParserContext,
    private readonly _refs: RefItem[]
  ) {}

  /**
   * Apply v2 props to a component/object instance.
   * Each prop value is resolved recursively (handling $ref, $number, $type, $class, $entity, $component, $signal).
   */
  parseProps(instance: any, props?: Record<string, unknown>): Promise<any> {
    if (!props) return Promise.resolve(instance);
    return this._parseProps(
      Promise.resolve(instance).then((instance) => ({ instance })),
      props
    );
  }

  /**
   * Execute calls sequentially on a target instance.
   * Call args are resolved with the same v2 value rules as props.
   */
  parseCalls(instance: any, calls?: CallSpec[]): Promise<any> {
    if (!calls?.length) return Promise.resolve(instance);

    const owner = Promise.resolve(instance);
    let previous: Promise<unknown> = owner;
    for (let i = 0, n = calls.length; i < n; i++) {
      const call = calls[i];
      const receiver = previous
        .then(() => owner)
        .then((target) => {
          if (call.target !== undefined) {
            if (!Array.isArray(call.target) || call.target.some((key) => typeof key !== "string" || key.length === 0)) {
              throw new Error(`Call "${call.method}" target must be an array of non-empty strings`);
            }
            for (let j = 0; j < call.target.length; j++) target = target?.[call.target[j]];
          }
          const method = target?.[call.method];
          if (typeof method !== "function") {
            const path = call.target?.length ? `${call.target.join(".")}.` : "";
            throw new Error(`Call target does not have method "${path}${call.method}"`);
          }
          return { instance: target, method };
        });
      const args = Promise.all((call.args ?? []).map((arg) => this._resolveValue(arg, receiver)));
      previous = Promise.all([receiver, args])
        .then(([{ instance, method }, values]) => method.apply(instance, values))
        .then((result) => {
          if (!call.result) return result;
          if (result == null || (typeof result !== "object" && typeof result !== "function")) {
            throw new Error(`Call "${call.method}" returned ${result} and cannot be mutated by result`);
          }
          return this.parseMutationBlock(result, call.result);
        });
    }
    return previous.then(() => owner);
  }

  /**
   * Apply props before executing calls from the same mutation block.
   */
  parseMutationBlock(target: any, block?: MutationBlock): Promise<any> {
    if (!block) return Promise.resolve(target);
    return this.parseCalls(this.parseProps(target, block.props), block.calls);
  }

  private async _parseProps(target: Promise<PropertyTarget>, props: Record<string, unknown>): Promise<any> {
    const writes: Promise<void>[] = [];
    for (const key in props) {
      const resolved = this._resolveValue(props[key], target, key);
      writes.push(
        Promise.all([target, resolved]).then(([{ instance }, value]) => {
          instance[key] = value;
        })
      );
    }
    await Promise.all(writes);
    return (await target).instance;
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
   * 10. plain object  → apply a partial update to the current value
   */
  private _resolveValue(value: unknown, parent?: Promise<PropertyTarget>, key?: string): Promise<any> {
    if (value == null || typeof value !== "object") return Promise.resolve(value);
    if (Array.isArray(value)) return Promise.all(value.map((v) => this._resolveValue(v, parent)));

    const obj = value as Record<string, unknown>;

    if ("$args" in obj && !("$type" in obj)) {
      return Promise.reject(new Error("$args requires $type"));
    }

    // $ref — asset reference (index into refs array)
    if ("$ref" in obj) {
      const { _context: context } = this;
      let refItem: RefItem;
      try {
        refItem = resolveRefItem(this._refs, obj.$ref as number, "ReflectionParser", "$ref");
      } catch (error) {
        return Promise.reject(error);
      }
      return context.resourceManager.getResourceByRef(refItem).then((resource) => {
        if (resource && context.type === ParserType.Prefab) {
          // @ts-ignore
          context.resource._addDependenceAsset(resource);
        }
        return resource;
      });
    }

    if ("$number" in obj) {
      if (Object.keys(obj).length !== 1 || obj.$number !== "Infinity") {
        return Promise.reject(new Error('$number must be exactly "Infinity"'));
      }
      return Promise.resolve(Infinity);
    }

    // $type — polymorphic type: resolve constructor args, construct instance, then apply remaining props
    if ("$type" in obj) {
      const { $type, $args, ...rest } = obj;
      if ($args !== undefined && !Array.isArray($args)) {
        return Promise.reject(new Error("$args must be an array when used with $type"));
      }
      const constructorArgs = Array.isArray($args) ? $args : [];
      const type = Promise.resolve(parent).then(() => this._getRegisteredClass($type, "$type"));
      const args = Promise.all(constructorArgs.map((arg) => this._resolveValue(arg, parent)));
      const instance = Promise.all([type, args]).then(([Class, args]) => new Class(...args));
      return Object.keys(rest).length ? this.parseProps(instance, rest) : instance;
    }

    // $class — registered class constructor for factory-style methods.
    if ("$class" in obj) {
      return Promise.resolve(parent).then(() => this._getRegisteredClass(obj.$class, "$class"));
    }

    // $entity — entity reference by path (first element = flat index, subsequent = children indices)
    if ("$entity" in obj) {
      return Promise.resolve(parent).then(() => this._resolveEntityRef(obj.$entity as number[]));
    }

    // $component — component reference: { entity, type, index }
    if ("$component" in obj) {
      return Promise.resolve(parent).then(() => this._resolveComponent(obj.$component as ComponentRef));
    }

    // $signal — signal binding: register listeners on the existing Signal instance
    if ("$signal" in obj) {
      return Promise.resolve(parent).then((target) =>
        this._resolveSignal(key === undefined ? undefined : target!.instance[key], obj.$signal as SignalListener[])
      );
    }

    let observedOwner: any;
    const target = Promise.resolve(parent).then((owner): PropertyTarget => {
      const current = key === undefined ? undefined : owner!.instance[key];
      if (!current || typeof current !== "object" || Array.isArray(current)) return { instance: {} };

      if (owner!.copyNested || Object.isFrozen(current)) {
        if (typeof current.clone === "function") return { instance: current.clone() };
        const prototype = Object.getPrototypeOf(current);
        if (
          owner!.copyNested ||
          prototype === Object.prototype ||
          prototype === null ||
          Object.keys(obj).some((key) => Object.getOwnPropertyDescriptor(current, key)?.writable === false)
        ) {
          // Shared defaults are copied only along the paths the override writes.
          return { instance: Object.assign(Object.create(prototype), current), copyNested: true };
        }
        // A frozen class accessor may still write private fields on its original receiver.
      } else if (
        current._onValueChanged &&
        typeof current.clone === "function" &&
        typeof current.copyFrom === "function"
      ) {
        // Stage sparse edits to observed vectors until they can be published as a single change.
        observedOwner = owner!.instance;
        return { instance: {} };
      }
      return { instance: current };
    });
    return this._parseProps(target, obj).then((value) => {
      if (observedOwner) {
        const current = observedOwner[key!];
        current.copyFrom(Object.assign(current.clone(), value));
        return current;
      }
      return value;
    });
  }

  private _getRegisteredClass(value: unknown, sentinel: "$type" | "$class"): any {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`${sentinel} must be a non-empty registered class name string`);
    }

    const Class = Loader.getClass(value);
    if (!Class) throw new Error(`Loader.getClass: class "${value}" is not registered`);
    return Class;
  }

  private _resolveSignal(signal: any, listeners: SignalListener[]): Promise<any> {
    if (!signal || typeof signal.on !== "function") {
      return Promise.reject(new Error("$signal requires a pre-initialized Signal instance on the target property"));
    }
    const promises = listeners.map((listener) => {
      const targetComponent = this._resolveComponent(listener.target.$component);
      if (!targetComponent) return Promise.resolve();

      return Promise.all((listener.args ?? []).map((a) => this._resolveValue(a))).then((resolvedArgs) => {
        signal.on(targetComponent, listener.methodName, ...resolvedArgs);
      });
    });
    return Promise.all(promises).then(() => signal);
  }

  private _resolveComponent(comp: ComponentRef): Component | null {
    const entity = this._resolveEntityRef(comp.entity);
    if (!entity) return null;
    const type = Loader.getClass(comp.type);
    if (!type) return null;
    const buffer = ReflectionParser._componentBuffer;
    buffer.length = 0;
    entity.getComponents(type, buffer);
    const result = buffer[comp.index] ?? null;
    buffer.length = 0;
    return result;
  }

  private _resolveEntityRef(path: number[]): Entity | null {
    if (!path || path.length === 0) return null;
    let entity = this._context.entityInstances[path[0]] ?? null;
    for (let i = 1, n = path.length; entity && i < n; i++) {
      entity = entity.children[path[i]] ?? null;
    }
    return entity;
  }
}
