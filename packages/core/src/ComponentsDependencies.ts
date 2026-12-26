import { Component } from "./Component";
import { ComponentConstructor, Entity } from "./Entity";

/**
 * @internal
 */
export class ComponentsDependencies {
  private static _invDependenciesMap = new Map<ComponentConstructor, ComponentConstructor[]>();

  static _dependenciesMap = new Map<ComponentConstructor, DependentInfo>();

  /**
   * @internal
   */
  static _addCheck(entity: Entity, type: ComponentConstructor): void {
    while (type !== Component) {
      const dependentInfo = ComponentsDependencies._dependenciesMap.get(type);
      if (dependentInfo) {
        const { components, mode } = dependentInfo;
        for (let i = 0, n = components.length; i < n; i++) {
          const dependentComponent = components[i];
          if (!entity.getComponent(dependentComponent)) {
            if (mode === DependentMode.AutoAdd) {
              entity.addComponent(dependentComponent);
            } else {
              throw `Should add ${dependentComponent.name} before adding ${type.name}`;
            }
          }
        }
      }
      type = Object.getPrototypeOf(type);
    }
  }

  /**
   * @internal
   */
  static _hasDependencies(type: ComponentConstructor): boolean {
    while (type !== Component) {
      if (ComponentsDependencies._dependenciesMap.has(type)) {
        return true;
      }
      type = Object.getPrototypeOf(type);
    }
    return false;
  }

  /**
   * @internal
   */
  static _getRemovalError(component: Component, replacement?: ComponentConstructor): string | undefined {
    const entity = component.entity;
    let type = component.constructor as ComponentConstructor;
    while (type !== Component) {
      if (replacement && (replacement === type || replacement.prototype instanceof type)) return;

      const dependents = this._invDependenciesMap.get(type);
      if (dependents) {
        for (let i = 0; i < dependents.length; i++) {
          const dependent = dependents[i];
          if (!entity.getComponent(dependent)) continue;

          // A replaced Transform has already left its slot when its destroy request runs.
          const components = entity._components;
          const index = components.indexOf(component);
          if (index < 0) return;

          const remaining = components.slice();
          remaining.splice(index, 1);
          if (!this._hasProvider(remaining, type, remaining.length)) {
            return `Should remove ${dependent.name} before remove ${type.name}`;
          }

          // A remaining provider can itself depend on the consumer, leaving a cycle.
          const order = this._tryGetBuildOrder(remaining);
          return typeof order === "string" ? order : undefined;
        }
      }
      type = Object.getPrototypeOf(type);
    }
  }

  /**
   * @internal
   */
  static _getBuildOrder(components: Component[]): Component[] {
    const order = this._tryGetBuildOrder(components);
    if (typeof order === "string") throw order;
    return order;
  }

  /**
   * @internal
   */
  static _addDependency(
    targetInfo: DependentInfo,
    dependentComponent: ComponentConstructor,
    map: Map<DependentInfo, ComponentConstructor[]>
  ): void {
    const components = map.get(targetInfo);
    if (!components) {
      map.set(targetInfo, [dependentComponent]);
    } else {
      components.includes(dependentComponent) || components.push(dependentComponent);
    }
  }

  /**
   * @internal
   */
  static _addInvDependency(currentComponent: ComponentConstructor, dependentComponent: ComponentConstructor): void {
    const map = this._invDependenciesMap;
    const components = map.get(currentComponent);
    if (!components) {
      map.set(currentComponent, [dependentComponent]);
    } else {
      components.includes(dependentComponent) || components.push(dependentComponent);
    }
  }

  private static _tryGetBuildOrder(components: Component[]): Component[] | string {
    let order = components;
    // Transform always occupies slot zero and cannot declare dependencies.
    for (let i = 1, n = order.length; i < n; i++) {
      let next = i;
      while (next < n && !this._canBuild(order[next], order, i)) next++;
      if (next === i) continue;
      if (next === n) {
        return `Cannot resolve component dependency cycle on entity "${order[i].entity.name}".`;
      }

      if (order === components) order = components.slice();
      const ready = order[next];
      for (let j = next; j > i; j--) order[j] = order[j - 1];
      order[i] = ready;
    }
    return order;
  }

  private static _canBuild(component: Component, order: Component[], count: number): boolean {
    let type = component.constructor as ComponentConstructor;
    while (type !== Component) {
      const required = this._dependenciesMap.get(type)?.components;
      if (required) {
        for (let i = 0; i < required.length; i++) {
          if (!this._hasProvider(order, required[i], count)) return false;
        }
      }
      type = Object.getPrototypeOf(type);
    }
    return true;
  }

  private static _hasProvider(components: Component[], type: ComponentConstructor, end: number): boolean {
    for (let i = 0; i < end; i++) {
      if (components[i] instanceof type) return true;
    }
    return false;
  }

  private constructor() {}
}

/**
 * Declare dependent component.
 * @param component - Dependent component
 * @param dependentMode - Dependent mode
 */
export function dependentComponents(component: ComponentConstructor, dependentMode?: DependentMode);

/**
 * Declare dependent components.
 * @param components - Dependent components
 * @param dependentMode - Dependent mode
 */
export function dependentComponents(components: ComponentConstructor[], dependentMode?: DependentMode);

export function dependentComponents(
  componentOrComponents: ComponentConstructor | ComponentConstructor[],
  dependentMode: DependentMode = DependentMode.CheckOnly
) {
  const components = Array.isArray(componentOrComponents) ? componentOrComponents : [componentOrComponents];

  return function <T extends ComponentConstructor>(target: T): void {
    ComponentsDependencies._dependenciesMap.set(target, { mode: dependentMode, components });
    components.forEach((component) => ComponentsDependencies._addInvDependency(component, target));
  };
}

/**
 * Dependent mode.
 */
export enum DependentMode {
  /** Check only, throw error if dependent components do not exist. */
  CheckOnly,
  /** Auto add if dependent components do not exist. */
  AutoAdd
}

/**
 * @internal
 */
interface DependentInfo {
  mode: DependentMode;
  components: ComponentConstructor[];
}
