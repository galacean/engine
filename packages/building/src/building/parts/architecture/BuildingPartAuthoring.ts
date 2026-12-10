import type { BuildingGroupDef, BuildingPartDef } from "../../core";

const sharedRoofGenerators = new Set(["houseRoofSlope", "houseRoofCone", "houseRoofDeck"]);
const buildingGroupComponentPropKeys = new Set(["frame", "assetLibrary"]);
const buildingPartComponentPropKeys = new Set(["frame", "connections"]);

/**
 * Reject Galacean source reference wrappers (`{$entity}`, and optionally `{$ref}`)
 * and non-JSON runtime instances (such as live `Entity` or `EngineObject`) inside
 * building author data (`definition` / `connections`).
 * Otherwise deserialization resolves them into live engine objects that throw
 * `DataCloneError` in `structuredClone` and poison scene projection resync.
 */
export function validateBuildingAuthorJson(
  value: unknown,
  label: string,
  options?: {
    disallowedTopLevelKeys?: ReadonlySet<string>;
    rejectRefKey?: boolean;
  }
): void {
  if (value === null || value === undefined) return;
  const disallowedTopLevelKeys = options?.disallowedTopLevelKeys;
  const rejectRefKey = options?.rejectRefKey ?? false;
  const visited = new WeakSet<object>();
  const walk = (node: unknown, path: string, isRoot: boolean): void => {
    if (node === null || typeof node === "string" || typeof node === "boolean") return;
    if (typeof node === "number") {
      if (!Number.isFinite(node)) throw Error(`${label} contains a non-finite number at ${path}`);
      return;
    }
    if (typeof node !== "object") {
      throw Error(`${label} must be plain JSON data; unsupported ${typeof node} at ${path}`);
    }
    if (visited.has(node)) {
      throw Error(`${label} contains a circular reference at ${path}`);
    }
    const proto = Object.getPrototypeOf(node);
    if (!Array.isArray(node) && proto !== Object.prototype && proto !== null) {
      const typeName = proto?.constructor?.name || "object";
      throw Error(`${label} must be plain JSON data without runtime ${typeName} instances at ${path}`);
    }
    visited.add(node);
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], `${path}[${i}]`, false);
        return;
      }
      const record = node as Record<string, unknown>;
      const keys = Object.keys(record);
      if (isRoot && disallowedTopLevelKeys) {
        for (const key of keys) {
          if (disallowedTopLevelKeys.has(key)) {
            throw Error(
              `${label} cannot contain component property "${key}"; set "${key}" as a top-level component prop alongside "definition" instead`
            );
          }
        }
      }
      for (const key of keys) {
        if (key === "$entity" || (rejectRefKey && key === "$ref")) {
          throw Error(
            `${label} cannot contain source reference "${key}" at ${path}.${key}; building definitions must be plain JSON data`
          );
        }
        const child = record[key];
        if (child !== undefined) walk(child, `${path}.${key}`, false);
      }
    } finally {
      visited.delete(node);
    }
  };
  walk(value, label, true);
}

/** Reject malformed or ref-bearing group definitions before committing Source or cloning at runtime. */
export function validateBuildingGroupEdit(group: BuildingGroupDef | null): void {
  if (group === null || group === undefined) return;
  if (typeof group !== "object" || Array.isArray(group)) {
    throw Error("BuildingGroupComponent.definition must be a plain JSON object or null");
  }
  validateBuildingAuthorJson(group, "BuildingGroupComponent.definition", {
    disallowedTopLevelKeys: buildingGroupComponentPropKeys,
    rejectRefKey: true
  });
}

/** Reject malformed or entity-ref-bearing part Source props before committing Source. */
export function validateBuildingPartSourceProps(
  props: Readonly<Record<string, unknown>>,
  previous?: Readonly<Record<string, unknown>>
): void {
  if (Object.hasOwn(props, "definition")) {
    const part = props.definition as BuildingPartDef | null;
    if (part !== null && part !== undefined) {
      if (typeof part !== "object" || Array.isArray(part)) {
        throw Error("BuildingPartComponent.definition must be a plain JSON object or null");
      }
      validateBuildingAuthorJson(part, "BuildingPartComponent.definition", {
        disallowedTopLevelKeys: buildingPartComponentPropKeys
      });
    }
    validateBuildingPartEdit(part, previous?.definition as BuildingPartDef | null);
  }
  if (Object.hasOwn(props, "connections")) {
    validateBuildingAuthorJson(props.connections, "BuildingPartComponent.connections", { rejectRefKey: true });
  }
}

/** Reject edits to ignored per-part fields while allowing existing Source to load and be edited. */
export function validateBuildingPartEdit(part: BuildingPartDef | null, previous?: BuildingPartDef | null): void {
  const geometry = part?.geometry;
  const params = geometry?.params;
  if (!geometry || !sharedRoofGenerators.has(geometry.generator) || !params || !Object.hasOwn(params, "@shared"))
    return;
  const old = previous?.geometry;
  const oldParams = old?.generator === geometry.generator ? old.params : undefined;
  for (const field of ["height", "roofHeight"]) {
    if (!Object.hasOwn(params, field)) continue;
    if (
      oldParams &&
      oldParams["@shared"] === params["@shared"] &&
      Object.hasOwn(oldParams, field) &&
      Object.is(oldParams[field], params[field])
    )
      continue;
    throw Error(
      `Roof part "${part.id}" cannot override roof height via geometry.params.${field}; update the group's shared.house.roof.height (0..1) on BuildingGroupComponent instead`
    );
  }
}
