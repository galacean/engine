import { Component, Entity, Loader } from "@galacean/engine-core";
import type { PrefabResource } from "../../../prefab/PrefabResource";
import { resolveRefItem } from "../../../schema/refs";
import type { CallSpec, ComponentRef, MutationBlock, RefItem, SignalListener } from "../../../schema/CommonSchema";
import { type ParserContext, ParserType } from "./ParserContext";

export class ReflectionParser {
  /** @internal shared with HierarchyParser; each use must length=0 -> getComponents -> read -> length=0 synchronously. */
  static _componentBuffer: Component[] = [];

  constructor(
    private readonly _context: ParserContext,
    private readonly _refs: RefItem[]
  ) {}

  /** Apply properties in declaration order. */
  parseProps(instance: any, props?: Record<string, unknown>): Promise<any> {
    let previous = Promise.resolve(instance);
    for (const key in props) {
      const value = this._resolveInput(props[key], previous, instance, key);
      previous = Promise.all([previous, value]).then(([, resolved]) => {
        instance[key] = resolved;
        return instance;
      });
    }
    return previous;
  }

  /** Execute calls sequentially on a target instance. */
  parseCalls(instance: any, calls?: CallSpec[]): Promise<any> {
    return this.parseMutationBlock(instance, { calls });
  }

  /** Apply properties before calls, including mutations on each call's result. */
  parseMutationBlock(instance: any, block?: MutationBlock): Promise<any> {
    let previous: Promise<unknown> = this.parseProps(instance, block?.props);
    const calls = block?.calls;
    if (!calls?.length) return previous;
    for (let i = 0, n = calls.length; i < n; i++) {
      const call = calls[i];
      const receiver = previous.then(() => {
        let target = instance;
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
      const args = Promise.all((call.args ?? []).map((arg) => this._resolveInput(arg, receiver)));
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
    return previous.then(() => instance);
  }

  /** Fetch direct resource references immediately. Resolve values that read or mutate the target in order. */
  private _resolveInput(value: unknown, previous: Promise<unknown>, owner?: object, key?: string): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((item) => this._resolveInput(item, previous)));
    if (value === null || typeof value !== "object" || "$ref" in value) return this._resolveValue(value);
    return previous.then(() => this._resolveValue(value, owner, key));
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
  private async _resolveValue(value: unknown, owner?: any, key?: string): Promise<unknown> {
    if (value == null || typeof value !== "object") return value;
    if (Array.isArray(value)) return Promise.all(value.map((v) => this._resolveValue(v)));

    const obj = value as Record<string, unknown>;

    if ("$args" in obj && !("$type" in obj)) {
      throw new Error("$args requires $type");
    }

    // $ref — asset reference (index into refs array)
    if ("$ref" in obj) {
      const { _context: context } = this;
      const refItem = resolveRefItem(this._refs, obj.$ref as number, "ReflectionParser", "$ref");
      const resource = await context.resourceManager.getResourceByRef(refItem);
      if (resource && context.type === ParserType.Prefab) {
        (context.resource as PrefabResource)._addDependenceAsset(resource);
      }
      return resource;
    }

    if ("$number" in obj) {
      if (Object.keys(obj).length !== 1 || obj.$number !== "Infinity") {
        throw new Error('$number must be exactly "Infinity"');
      }
      return Infinity;
    }

    // $type — polymorphic type: resolve constructor args, construct instance, then apply remaining props
    if ("$type" in obj) {
      const { $type, $args = [], ...rest } = obj;
      if (!Array.isArray($args)) {
        throw new Error("$args must be an array when used with $type");
      }
      const Class = this._getRegisteredClass($type, "$type");
      const args = await Promise.all($args.map((arg) => this._resolveValue(arg)));
      return this.parseProps(new Class(...args), rest);
    }

    // $class — registered class constructor for factory-style methods.
    if ("$class" in obj) {
      return this._getRegisteredClass(obj.$class, "$class");
    }

    // $entity — entity reference by path (first element = flat index, subsequent = children indices)
    if ("$entity" in obj) {
      return this._resolveEntityRef(obj.$entity as number[]);
    }

    // $component — component reference: { entity, type, index }
    if ("$component" in obj) {
      return this._resolveComponent(obj.$component as ComponentRef);
    }

    // $signal — signal binding: register listeners on the existing Signal instance
    if ("$signal" in obj) {
      return this._resolveSignal(key === undefined ? undefined : owner[key], obj.$signal as SignalListener[]);
    }

    const current = key === undefined ? undefined : owner[key];
    if (current?._onValueChanged && typeof current.clone === "function" && typeof current.copyFrom === "function") {
      // Merge into the latest value and notify once after all supplied components resolve.
      const patch = await this.parseProps({}, obj);
      const target = owner[key!];
      target.copyFrom(Object.assign(target.clone(), patch));
      return target;
    }
    return this.parseProps(current && typeof current === "object" && !Array.isArray(current) ? current : {}, obj);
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
