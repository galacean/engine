import { Component } from "./Component";
import { AbstractComponentConstructor, ComponentConstructor, Entity } from "./Entity";

/**
 * @internal
 * Used for component dependency registration.
 */
export class ComponentsDependencies {
  private static _invDependenciesMap = new Map<AbstractComponentConstructor, AbstractComponentConstructor[]>();

  static _dependenciesMap = new Map<AbstractComponentConstructor, DependentInfo>();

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
              // Only concrete dependencies can be declared with AutoAdd.
              entity.addComponent(dependentComponent as ComponentConstructor);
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
  static _removeCheck(entity: Entity, type: ComponentConstructor, replace?: ComponentConstructor): void {
    const components = entity._components;
    const n = components.length;
    while (type !== Component) {
      // The replacement still satisfies this type and all of its base types
      if (replace && (replace === type || replace.prototype instanceof type)) {
        return;
      }
      let count = 0;
      for (let i = 0; i < n; i++) {
        if (components[i] instanceof type && ++count > 1) return;
      }
      const invDependencies = ComponentsDependencies._invDependenciesMap.get(type);
      if (invDependencies) {
        for (let i = 0, len = invDependencies.length; i < len; i++) {
          if (entity.getComponent(invDependencies[i])) {
            throw `Should remove ${invDependencies[i].name} before remove ${type.name}`;
          }
        }
      }
      type = Object.getPrototypeOf(type);
    }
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
  static _addInvDependency(
    currentComponent: AbstractComponentConstructor,
    dependentComponent: AbstractComponentConstructor
  ): void {
    const map = this._invDependenciesMap;
    const components = map.get(currentComponent);
    if (!components) {
      map.set(currentComponent, [dependentComponent]);
    } else {
      components.includes(dependentComponent) || components.push(dependentComponent);
    }
  }

  private constructor() {}
}

/** Check for an existing component, including instances of an abstract base class. */
export function dependentComponents(
  componentOrComponents: AbstractComponentConstructor | AbstractComponentConstructor[],
  dependentMode?: DependentMode.CheckOnly
): (target: AbstractComponentConstructor) => void;
/** Automatically adding missing dependencies requires concrete component types. */
export function dependentComponents(
  componentOrComponents: ComponentConstructor | ComponentConstructor[],
  dependentMode?: DependentMode
): (target: AbstractComponentConstructor) => void;
export function dependentComponents(
  componentOrComponents: AbstractComponentConstructor | AbstractComponentConstructor[],
  dependentMode: DependentMode = DependentMode.CheckOnly
) {
  const components = Array.isArray(componentOrComponents) ? componentOrComponents : [componentOrComponents];

  return function (target: AbstractComponentConstructor): void {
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
  components: AbstractComponentConstructor[];
}
