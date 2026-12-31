import type { RuntimeProjectPackage } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import {
  peekRuntimeProjectRawContents,
  type RuntimeProjectEdit,
  type RuntimeSceneChangeSet
} from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { sameRuntimeProjectContent } from "@galacean/engine-project/runtime-editor/project/runtime-project-content";
import type {} from "./generated/editor-source-schema";

type AssetFile = RuntimeProjectPackage["project"]["files"][number];

export type PreparationReadonly<T> = T extends readonly (infer E)[]
  ? readonly PreparationReadonly<E>[]
  : T extends object
    ? { readonly [K in keyof T]: PreparationReadonly<T[K]> }
    : T;

function freeze<T>(value: T): PreparationReadonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as PreparationReadonly<T>;
}

/** Freeze top-level hierarchy tables and entity/component shells without recursing through
 * multi-thousand-vertex terrain strokes, shorelines, or building definitions inside props. */
function freezeSceneShallow(source: GalaceanSourceSceneFile): PreparationReadonly<GalaceanSourceSceneFile> {
  Object.freeze(source.asset);
  if (source.scene.rootEntities) Object.freeze(source.scene.rootEntities);
  if (source.scene.background && typeof source.scene.background === "object") {
    Object.freeze(source.scene.background);
  }
  Object.freeze(source.scene);
  for (const entity of source.entities) {
    if (entity.components) Object.freeze(entity.components);
    if (entity.children) Object.freeze(entity.children);
    if (entity.position) Object.freeze(entity.position);
    if (entity.rotation) Object.freeze(entity.rotation);
    if (entity.scale) Object.freeze(entity.scale);
    if (entity.instance) Object.freeze(entity.instance);
    Object.freeze(entity);
  }
  Object.freeze(source.entities);
  for (const component of source.components) {
    if (component.props) Object.freeze(component.props);
    if (component.calls) Object.freeze(component.calls);
    if (component.script) Object.freeze(component.script);
    Object.freeze(component);
  }
  Object.freeze(source.components);
  if (source.prefab) Object.freeze(source.prefab);
  return Object.freeze(source) as PreparationReadonly<GalaceanSourceSceneFile>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function sameFileSignature(left: AssetFile | undefined, right: AssetFile | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.virtualPath !== right.virtualPath || left.path !== right.path || left.type !== right.type) return false;
  return left.params === right.params || same(left.params, right.params);
}

interface ParsedPrefabSummary {
  readonly components: readonly GalaceanInlineComponentSchema[];
  readonly childPrefabPaths: readonly string[];
  readonly overridePayloads: readonly unknown[];
}

interface NestedAddedComponentRecord {
  readonly componentId?: string;
  readonly ownerSourceEntityId?: string;
  readonly type?: string;
  readonly refId?: string;
  readonly scriptKey?: string;
  readonly script?: { readonly $ref: string; readonly key?: string };
  readonly props?: GalaceanSourceValueRecord;
  readonly calls?: readonly unknown[];
}

interface NestedOverrideEntry {
  readonly assetId?: string;
  readonly rootSceneEntityId?: string;
  readonly sourceEntityPath?: readonly string[];
  readonly addedEntities?: readonly GalaceanAddedEntityOverride[];
  readonly overrides?: {
    readonly entityProps?: Record<string, unknown>;
    readonly componentProps?: Record<string, Record<string, unknown>>;
    readonly removedEntities?: Record<string, unknown>;
    readonly removedComponents?: Record<string, unknown>;
    readonly addedEntities?: Record<string, unknown>;
    readonly addedComponents?: Record<string, Record<string, NestedAddedComponentRecord>>;
  };
}

function nestedOverrides(source: PreparationReadonly<GalaceanSourceSceneFile>): readonly NestedOverrideEntry[] {
  return (source.prefab?.nestedOverrides as readonly NestedOverrideEntry[] | undefined) ?? [];
}

function visitInlineEntitySummary(
  inline: GalaceanInlineEntitySchema | undefined,
  outComponents: GalaceanInlineComponentSchema[],
  outPrefabPaths: Set<string>,
  outOverridePayloads: unknown[]
): void {
  if (!inline) return;
  if (inline.instance) {
    collectInstanceSummary(inline.instance, outComponents, outPrefabPaths, outOverridePayloads);
  }
  for (const comp of inline.components ?? []) {
    if (comp) outComponents.push(comp);
  }
  for (const child of inline.children ?? []) {
    visitInlineEntitySummary(child, outComponents, outPrefabPaths, outOverridePayloads);
  }
}

function collectOverridesSummary(
  overrides: GalaceanInstanceOverrides | undefined,
  outComponents: GalaceanInlineComponentSchema[],
  outPrefabPaths: Set<string>,
  outOverridePayloads: unknown[]
): void {
  if (!overrides) return;
  if (overrides.componentProps?.length) outOverridePayloads.push(overrides.componentProps);
  for (const added of overrides.addedComponents ?? []) {
    if (added?.component) outComponents.push(added.component);
  }
  for (const added of overrides.addedEntities ?? []) {
    visitInlineEntitySummary(added?.entity, outComponents, outPrefabPaths, outOverridePayloads);
  }
}

function collectNestedOverrideEntrySummary(
  entry: NestedOverrideEntry | undefined,
  outComponents: GalaceanInlineComponentSchema[],
  outPrefabPaths: Set<string>,
  outOverridePayloads: unknown[]
): void {
  if (!entry) return;
  if (typeof entry.assetId === "string") {
    outPrefabPaths.add(entry.assetId);
  }
  const addedComponents = entry.overrides?.addedComponents;
  if (addedComponents && typeof addedComponents === "object") {
    for (const bucket of Object.values(addedComponents)) {
      if (!bucket || typeof bucket !== "object") continue;
      for (const comp of Object.values(bucket)) {
        if (!comp || typeof comp.type !== "string") continue;
        if (comp.type === "Script" && typeof comp.refId === "string" && !comp.script) {
          outComponents.push({
            ...(comp as unknown as GalaceanInlineComponentSchema),
            script: {
              $ref: comp.refId,
              ...(typeof comp.scriptKey === "string" ? { key: comp.scriptKey } : {})
            }
          });
        } else {
          outComponents.push(comp as unknown as GalaceanInlineComponentSchema);
        }
      }
    }
  }
  const componentProps = entry.overrides?.componentProps;
  if (componentProps && typeof componentProps === "object" && Object.keys(componentProps).length > 0) {
    outOverridePayloads.push(componentProps);
  }
  if (Array.isArray(entry.addedEntities)) {
    for (const added of entry.addedEntities) {
      visitInlineEntitySummary(added?.entity, outComponents, outPrefabPaths, outOverridePayloads);
    }
  }
}

function collectInstanceSummary(
  instance: GalaceanInstanceSchema,
  outComponents: GalaceanInlineComponentSchema[],
  outPrefabPaths: Set<string>,
  outOverridePayloads: unknown[]
): void {
  if (typeof instance.asset?.$ref === "string") {
    outPrefabPaths.add(instance.asset.$ref);
  }
  collectOverridesSummary(instance.overrides, outComponents, outPrefabPaths, outOverridePayloads);
}

function parsePrefabSummary(text: string): ParsedPrefabSummary | null {
  try {
    const source = JSON.parse(text) as GalaceanSourcePrefabFile;
    if (
      source?.asset?.version !== "2.0" ||
      typeof source.root !== "string" ||
      !Array.isArray(source.entities) ||
      !Array.isArray(source.components)
    ) {
      return null;
    }
    const components: GalaceanInlineComponentSchema[] = [...source.components];
    const prefabPaths = new Set<string>();
    const overridePayloads: unknown[] = [];
    for (const entity of source.entities) {
      if (entity.instance) {
        collectInstanceSummary(entity.instance, components, prefabPaths, overridePayloads);
      }
    }
    return {
      components,
      childPrefabPaths: [...prefabPaths],
      overridePayloads
    };
  } catch {
    return null;
  }
}

/** Immutable parsed hierarchy, shared by readers of the same transaction/source version. */
export class RuntimePreparationScene {
  readonly source: PreparationReadonly<GalaceanSourceSceneFile>;
  readonly hasInstances: boolean;
  readonly #entities = new Map<string, PreparationReadonly<GalaceanSourceEntitySchema>>();
  readonly #components = new Map<string, PreparationReadonly<GalaceanSourceComponentSchema>>();
  readonly #owners = new Map<string, string>();
  readonly #parents = new Map<string, string>();
  readonly #types = new Map<string, readonly PreparationReadonly<GalaceanSourceComponentSchema>[]>();
  #nestedByRoot?: ReadonlyMap<string, readonly NestedOverrideEntry[]>;
  constructor(readonly text: string) {
    const source = JSON.parse(text) as GalaceanSourceSceneFile;
    if (
      source.asset?.version !== "2.0" ||
      !source.scene ||
      !Array.isArray(source.entities) ||
      !Array.isArray(source.components)
    )
      throw Error("Preparation requires editable Scene source");
    this.source = freezeSceneShallow(source);
    this.hasInstances = source.entities.some((entity) => !!entity.instance) || !!source.prefab;
    for (const entity of this.source.entities) {
      this.#entities.set(entity.id, entity);
      for (const id of entity.components ?? []) this.#owners.set(id, entity.id);
      for (const id of entity.children ?? []) this.#parents.set(id, entity.id);
    }
    const types = new Map<string, PreparationReadonly<GalaceanSourceComponentSchema>[]>();
    for (const component of this.source.components) {
      this.#components.set(component.id, component);
      const entries = types.get(component.type) ?? [];
      entries.push(component);
      types.set(component.type, entries);
    }
    for (const [type, entries] of types) this.#types.set(type, Object.freeze(entries));
    Object.freeze(this);
  }
  // The Scene owns the overrides. Reuse their source order for every instance and subscriber
  // looking at this version, even when the templates on the two sides of an edit differ.
  get #nestedOverrides() {
    if (!this.#nestedByRoot) {
      const index = new Map<string, NestedOverrideEntry[]>();
      const overrides = nestedOverrides(this.source);
      for (const entry of overrides) {
        Object.freeze(entry);
        const root = entry?.rootSceneEntityId;
        if (typeof root !== "string") continue;
        const entries = index.get(root);
        if (entries) entries.push(entry);
        else index.set(root, [entry]);
      }
      Object.freeze(overrides);
      for (const entries of index.values()) Object.freeze(entries);
      this.#nestedByRoot = index;
    }
    return this.#nestedByRoot;
  }
  nestedOverrideRoots() {
    return this.#nestedOverrides.keys();
  }
  nestedOverridesFor(id: string): readonly NestedOverrideEntry[] {
    return this.#nestedOverrides.get(id) ?? [];
  }
  entity(id: string) {
    return this.#entities.get(id);
  }
  component(id: string) {
    return this.#components.get(id);
  }
  owner(id: string) {
    return this.#owners.get(id);
  }
  parent(id: string) {
    return this.#parents.get(id);
  }
  components(types: readonly string[], prefixes: readonly string[] = []) {
    return Object.freeze(
      [...this.#types].flatMap(([type, entries]) =>
        types.includes(type) || prefixes.some((prefix) => type.startsWith(prefix)) ? entries : []
      )
    );
  }
  /** A cycle is not a reason to skip a validator. */
  ancestors(id: string): readonly string[] {
    const result: string[] = [],
      visited = new Set<string>();
    for (let current: string | undefined = id; current; current = this.#parents.get(current)) {
      if (visited.has(current)) throw Error("Cyclic Scene hierarchy in preparation inputs");
      visited.add(current);
      result.push(current);
    }
    return Object.freeze(result);
  }
}

/** Detached read surface. Binary reads return copies; no mutable project/maps escape. */
export class RuntimePreparationView {
  readonly project: PreparationReadonly<RuntimeProjectPackage["project"]>;
  readonly documents: Readonly<Record<string, string>>;
  readonly version: number;
  readonly #contents: Readonly<RuntimeProjectPackage["contents"]>;
  readonly #scenes: Map<string, RuntimePreparationScene>;
  readonly #prefabs: Map<string, ParsedPrefabSummary | null>;
  readonly #filesByPath: ReadonlyMap<string, PreparationReadonly<AssetFile>>;
  constructor(
    pack: Readonly<RuntimeProjectPackage>,
    scenes = new Map<string, RuntimePreparationScene>(),
    frozenFiles = new WeakMap<object, PreparationReadonly<AssetFile>>(),
    prefabs = new Map<string, ParsedPrefabSummary | null>()
  ) {
    const freezeFile = (file: AssetFile): PreparationReadonly<AssetFile> => {
      const cached = frozenFiles.get(file);
      if (cached) return cached;
      const copy: AssetFile = {
        ...file,
        ...(file.dependencies !== undefined
          ? { dependencies: Object.freeze(file.dependencies.slice()) as unknown as string[] }
          : {}),
        ...(file.params !== undefined
          ? { params: freeze(structuredClone(file.params)) as Record<string, unknown> }
          : {})
      };
      const frozen = Object.freeze(copy) as PreparationReadonly<AssetFile>;
      frozenFiles.set(file, frozen);
      return frozen;
    };
    const files = Object.freeze(pack.project.files.map(freezeFile));
    const filesByPath = new Map<string, PreparationReadonly<AssetFile>>();
    for (const file of files) filesByPath.set(file.virtualPath, file);
    this.#filesByPath = filesByPath;
    const projectCopy: Record<string, unknown> = {
      ...pack.project,
      files,
      ...(pack.project.scenes !== undefined ? { scenes: Object.freeze(pack.project.scenes.slice()) } : {}),
      ...(pack.project.directories !== undefined
        ? { directories: Object.freeze(pack.project.directories.slice()) }
        : {})
    };
    for (const key of Object.keys(projectCopy)) {
      if (key !== "files" && key !== "scenes" && key !== "directories") {
        const val = projectCopy[key];
        if (val && typeof val === "object") projectCopy[key] = freeze(structuredClone(val));
      }
    }
    this.project = Object.freeze(projectCopy) as PreparationReadonly<RuntimeProjectPackage["project"]>;
    this.documents = Object.freeze({ ...pack.documents });
    this.version = pack.version;
    this.#contents = { ...peekRuntimeProjectRawContents(pack) };
    this.#scenes = scenes;
    this.#prefabs = prefabs;
    Object.freeze(this);
  }
  /** Internal indexed manifest lookup without allocating another Map per check. */
  fileMap(): ReadonlyMap<string, PreparationReadonly<AssetFile>> {
    return this.#filesByPath;
  }
  content(path: string): string | Uint8Array | undefined {
    const content = this.#contents[path];
    return content instanceof Uint8Array ? new Uint8Array(content) : content;
  }
  sameContent(other: RuntimePreparationView, path: string): boolean {
    return sameRuntimeProjectContent(this.#contents[path], other.#contents[path]);
  }
  scene(path = this.project.scene): RuntimePreparationScene {
    const content = this.#contents[path];
    if (typeof content !== "string") throw Error(`Scene '${path}' is not loaded`);
    let scene = this.#scenes.get(content);
    if (!scene) this.#scenes.set(content, (scene = new RuntimePreparationScene(content)));
    return scene;
  }
  /** Inspect a Prefab asset (and its nested Prefabs) for selected component types.
   * Returns "unknown" if any referenced Prefab is missing, unloaded, cyclic, or malformed. */
  inspectPrefabAsset(
    prefabPath: string,
    selected: (type: string) => boolean,
    onMatchedValue?: (value: unknown) => void,
    activeStack = new Set<string>(),
    memo = new Map<string, "matched" | "unmatched" | "unknown">()
  ): "matched" | "unmatched" | "unknown" {
    if (activeStack.has(prefabPath)) return "unknown";
    const memoized = memo.get(prefabPath);
    if (memoized !== undefined) return memoized;
    const file = this.#filesByPath.get(prefabPath);
    if (!file) return "unknown";
    if (file.type === "glTF") {
      memo.set(prefabPath, "unmatched");
      return "unmatched";
    }
    if (file.type.toLowerCase() !== "prefab") return "unknown";
    const text = this.#contents[prefabPath];
    if (typeof text !== "string") return "unknown";
    let summary = this.#prefabs.get(text);
    if (summary === undefined) {
      summary = parsePrefabSummary(text);
      this.#prefabs.set(text, summary);
    }
    if (!summary) return "unknown";
    activeStack.add(prefabPath);
    try {
      let matched = false;
      for (const comp of summary.components) {
        if (selected(comp.type)) {
          matched = true;
          onMatchedValue?.(comp);
        }
      }
      for (const childPath of summary.childPrefabPaths) {
        const childResult = this.inspectPrefabAsset(childPath, selected, onMatchedValue, activeStack, memo);
        if (childResult === "unknown") {
          memo.set(prefabPath, "unknown");
          return "unknown";
        }
        if (childResult === "matched") matched = true;
      }
      if (matched && onMatchedValue) {
        for (const payload of summary.overridePayloads) onMatchedValue(payload);
      }
      const outcome = matched ? "matched" : "unmatched";
      memo.set(prefabPath, outcome);
      return outcome;
    } finally {
      activeStack.delete(prefabPath);
    }
  }
  /** Collect all Prefab virtualPaths transitively instantiated by `sceneSource`.
   * Returns null if any referenced Prefab is missing, unloaded, or malformed. */
  instantiatedPrefabPaths(sceneSource: PreparationReadonly<GalaceanSourceSceneFile>): Set<string> | null {
    const inlineComponents: GalaceanInlineComponentSchema[] = [];
    const directPrefabs = new Set<string>();
    const payloads: unknown[] = [];
    for (const entity of sceneSource.entities) {
      if (entity.instance) {
        collectInstanceSummary(
          entity.instance as unknown as GalaceanInstanceSchema,
          inlineComponents,
          directPrefabs,
          payloads
        );
      }
    }
    for (const entry of nestedOverrides(sceneSource)) {
      collectNestedOverrideEntrySummary(entry, inlineComponents, directPrefabs, payloads);
    }
    const allPrefabs = new Set<string>();
    const queue = [...directPrefabs];
    while (queue.length > 0) {
      const currentPath = queue.pop()!;
      if (allPrefabs.has(currentPath)) continue;
      const file = this.#filesByPath.get(currentPath);
      if (!file) return null;
      if (file.type === "glTF") continue;
      if (file.type.toLowerCase() !== "prefab") return null;
      const text = this.#contents[currentPath];
      if (typeof text !== "string") return null;
      let summary = this.#prefabs.get(text);
      if (summary === undefined) {
        summary = parsePrefabSummary(text);
        this.#prefabs.set(text, summary);
      }
      if (!summary) return null;
      allPrefabs.add(currentPath);
      for (const child of summary.childPrefabPaths) {
        if (!allPrefabs.has(child)) queue.push(child);
      }
    }
    return allPrefabs;
  }
  /** Collect selected component values across an instance and its overrides. When checking
   * asset changes, only report a match for instances that use a changed template. */
  inspectSceneInstance(
    scene: RuntimePreparationScene | PreparationReadonly<GalaceanSourceSceneFile>,
    entity: PreparationReadonly<GalaceanSourceEntitySchema>,
    selected: (type: string) => boolean,
    onMatchedValue?: (value: unknown) => void,
    changedAssets?: ReadonlySet<string>
  ): "matched" | "unmatched" | "unknown" {
    if (!entity.instance) return "unmatched";
    const inlineComponents: GalaceanInlineComponentSchema[] = [];
    const prefabPaths = new Set<string>();
    const overridePayloads: unknown[] = [];
    collectInstanceSummary(
      entity.instance as unknown as GalaceanInstanceSchema,
      inlineComponents,
      prefabPaths,
      overridePayloads
    );
    const nested =
      scene instanceof RuntimePreparationScene
        ? scene.nestedOverridesFor(entity.id)
        : nestedOverrides(scene).filter((entry) => entry?.rootSceneEntityId === entity.id);
    for (const entry of nested) {
      collectNestedOverrideEntrySummary(entry, inlineComponents, prefabPaths, overridePayloads);
    }
    let matched = false;
    for (const comp of inlineComponents) {
      if (selected(comp.type)) {
        matched = true;
        onMatchedValue?.(comp);
      }
    }
    const memo = new Map<string, "matched" | "unmatched" | "unknown">();
    for (const prefabPath of prefabPaths) {
      const res = this.inspectPrefabAsset(prefabPath, selected, onMatchedValue, new Set(), memo);
      if (res === "unknown") return "unknown";
      if (res === "matched") matched = true;
    }
    if (matched && onMatchedValue) {
      for (const payload of overridePayloads) onMatchedValue(payload);
    }
    // The traversal memo contains the full asset closure of this instance. A component
    // added by a Scene override also inherits changes to its template's hierarchy.
    if (matched && changedAssets) {
      for (const path of memo.keys()) if (changedAssets.has(path)) return "matched";
      return "unmatched";
    }
    return matched ? "matched" : "unmatched";
  }
}

/** Declarative source dependencies. Omitted categories are asserted irrelevant by the extension.
 * Registration requires initialized host authoring, just like legacy scoped preparation.
 * Untracked Scene writes and Prefab topology always fall back to executing the extension. */
export interface RuntimePreparationDependencies {
  scene: {
    componentTypes: readonly string[];
    componentTypePrefixes?: readonly string[];
    hierarchy?: boolean;
    settings?: boolean;
  };
  assets?: "all" | "referenced";
  /** Namespace changes include addition/removal/type/URL/params, not derived dependency edges. */
  namespace?: boolean;
  documents?: "all" | readonly string[];
  /** Only use when asset descriptions cannot affect this extension. */
  ignoreAssetDescriptions?: boolean;
}
export interface RuntimePreparationOptions {
  name: string;
  dependencies: RuntimePreparationDependencies;
}

export class RuntimePreparationContext {
  readonly changes: Readonly<{
    assets: readonly string[];
    documents: readonly string[];
    scenes: PreparationReadonly<Record<string, RuntimeSceneChangeSet>>;
    namespace: boolean;
  }>;
  constructor(
    readonly before: RuntimePreparationView,
    readonly after: RuntimePreparationView,
    journals: Record<string, RuntimeSceneChangeSet>
  ) {
    const a = before.fileMap();
    const b = after.fileMap();
    const paths: string[] = [];
    for (const key of a.keys()) paths.push(key);
    for (const key of b.keys()) if (!a.has(key)) paths.push(key);
    let fileIdentityChanged = a.size !== b.size;
    const changedAssets: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const sameSig = sameFileSignature(a.get(path) as AssetFile | undefined, b.get(path) as AssetFile | undefined);
      if (!sameSig) fileIdentityChanged = true;
      if (!sameSig || !before.sameContent(after, path)) {
        changedAssets.push(path);
      }
    }
    const namespace =
      before.version !== after.version ||
      fileIdentityChanged ||
      before.project.scene !== after.project.scene ||
      before.project.engineVersion !== after.project.engineVersion ||
      !same({ ...before.project, files: undefined }, { ...after.project, files: undefined });
    this.changes = freeze({
      assets: changedAssets,
      documents: [...new Set([...Object.keys(before.documents), ...Object.keys(after.documents)])].filter(
        (path) => before.documents[path] !== after.documents[path]
      ),
      scenes: journals,
      namespace
    });
    Object.freeze(this);
  }

  affected(dependencies: RuntimePreparationDependencies): boolean {
    const { before, after, changes } = this;
    if (before.project.scene !== after.project.scene || before.version !== after.version) return true;
    if (dependencies.namespace && changes.namespace) return true;
    const documents = dependencies.documents;
    if (
      changes.documents.some(
        (path) =>
          (!dependencies.ignoreAssetDescriptions || !path.endsWith(".meta")) &&
          (documents === "all" || documents?.includes(path))
      )
    )
      return true;
    const path = after.project.scene;
    const previous = before.scene(path),
      current = after.scene(path);
    const types = new Set(dependencies.scene.componentTypes);
    const selected = (type: string) =>
      types.has(type) || Boolean(dependencies.scene.componentTypePrefixes?.some((prefix) => type.startsWith(prefix)));

    const collectWatchedAncestors = (): Set<string> | "unknown" => {
      const ancestors = new Set<string>();
      for (const [view, parsedScene] of [
        [before, previous],
        [after, current]
      ] as const) {
        for (const component of parsedScene.components(
          dependencies.scene.componentTypes,
          dependencies.scene.componentTypePrefixes
        )) {
          const owner = parsedScene.owner(component.id);
          if (owner) for (const id of parsedScene.ancestors(owner)) ancestors.add(id);
        }
        if (parsedScene.hasInstances) {
          for (const entity of parsedScene.source.entities) {
            if (!entity.instance) continue;
            const res = view.inspectSceneInstance(parsedScene, entity, selected);
            if (res === "unknown") return "unknown";
            if (res === "matched") {
              for (const id of parsedScene.ancestors(entity.id)) ancestors.add(id);
            }
          }
        }
      }
      return ancestors;
    };

    const watchedRootOrderChanged = (ancestors: ReadonlySet<string>): boolean => {
      if (!ancestors.size) return false;
      const prevRoots = previous.source.scene.rootEntities;
      const currRoots = current.source.scene.rootEntities;
      const prevIndex = new Map<string, number>();
      for (let i = 0; i < prevRoots.length; i++) prevIndex.set(prevRoots[i], i);
      const currIndex = new Map<string, number>();
      for (let i = 0; i < currRoots.length; i++) currIndex.set(currRoots[i], i);
      for (const id of ancestors) {
        const p = prevIndex.get(id);
        const c = currIndex.get(id);
        if (p !== c) return true;
      }
      return false;
    };

    const entityFacts = (entity: ReturnType<RuntimePreparationScene["entity"]>) => {
      if (!entity) return undefined;
      const { components: _, children, ...facts } = entity;
      return children && children.length > 0 ? { ...facts, children } : facts;
    };

    const normalizeComponent = (comp: PreparationReadonly<GalaceanSourceComponentSchema>) => {
      const { props, calls, ...rest } = comp;
      return {
        ...rest,
        ...(props && Object.keys(props).length > 0 ? { props } : {}),
        ...(calls && calls.length > 0 ? { calls } : {})
      };
    };

    const normalizeOrdinaryEntityRest = (entity: PreparationReadonly<GalaceanSourceEntitySchema>) => {
      const { children: _c, components, ...rest } = entity;
      return components && components.length > 0 ? { ...rest, components } : rest;
    };

    if (previous.text !== current.text) {
      const journal = changes.scenes[path];
      if (journal && journal.before === previous.text && journal.after === current.text) {
        if (dependencies.scene.settings) {
          const { rootEntities: _pr, ...prevSceneSettings } = previous.source.scene;
          const { rootEntities: _cr, ...currSceneSettings } = current.source.scene;
          if (!same(prevSceneSettings, currSceneSettings)) return true;
        }
        for (const id of journal.components) {
          const old = previous.component(id),
            next = current.component(id);
          if ((old && selected(old.type)) || (next && selected(next.type)))
            if (!same(old, next) || previous.owner(id) !== current.owner(id)) return true;
        }
        for (const id of journal.entities) {
          const oldEntity = previous.entity(id),
            nextEntity = current.entity(id);
          if ((oldEntity?.instance || nextEntity?.instance) && !same(oldEntity, nextEntity)) {
            if (oldEntity?.instance) {
              if (before.inspectSceneInstance(previous, oldEntity, selected) !== "unmatched") return true;
            }
            if (nextEntity?.instance) {
              if (after.inspectSceneInstance(current, nextEntity, selected) !== "unmatched") return true;
            }
          }
        }
        if (dependencies.scene.hierarchy) {
          const ancestors = collectWatchedAncestors();
          if (ancestors === "unknown") return true;
          if (journal.roots && watchedRootOrderChanged(ancestors)) return true;
          for (const id of journal.entities) {
            if (!ancestors.has(id)) continue;
            if (!same(entityFacts(previous.entity(id)), entityFacts(current.entity(id)))) return true;
          }
        }
      } else {
        // Without a structured journal, raw non-instance writes always fall back to running the extension.
        // RuntimeSceneEdit instance operations omit a journal, so inspect instance diffs when all non-instance
        // records remain unchanged.
        if (!previous.hasInstances && !current.hasInstances) return true;
        const { rootEntities: _pr, ...prevSceneSettings } = previous.source.scene;
        const { rootEntities: _cr, ...currSceneSettings } = current.source.scene;
        if (!same(prevSceneSettings, currSceneSettings)) return true;

        // Check ordinary top-level components: an existing component modified without a journal is a raw write.
        // Added/removed top-level components (e.g. subtree transfer into/out of an instance) trigger if selected.
        const prevCompIds = new Set<string>();
        for (const comp of previous.source.components) {
          prevCompIds.add(comp.id);
          const nextComp = current.component(comp.id);
          if (!nextComp) {
            if (selected(comp.type)) return true;
          } else if (!same(normalizeComponent(comp), normalizeComponent(nextComp))) {
            return true;
          }
        }
        for (const comp of current.source.components) {
          if (!prevCompIds.has(comp.id) && selected(comp.type)) return true;
        }

        const allEntityIds = new Set<string>();
        for (const e of previous.source.entities) allEntityIds.add(e.id);
        for (const e of current.source.entities) allEntityIds.add(e.id);

        const changedOrTransferredIds = new Set<string>();
        const prefabChanged = !same(previous.source.prefab, current.source.prefab);
        let anyInstanceDiff = prefabChanged;
        for (const id of allEntityIds) {
          const oldE = previous.entity(id);
          const newE = current.entity(id);
          if (oldE?.instance || newE?.instance) {
            if (!same(oldE, newE)) {
              anyInstanceDiff = true;
              changedOrTransferredIds.add(id);
              if (oldE?.instance && before.inspectSceneInstance(previous, oldE, selected) !== "unmatched") {
                return true;
              }
              if (newE?.instance && after.inspectSceneInstance(current, newE, selected) !== "unmatched") {
                return true;
              }
            }
          } else if (!oldE || !newE) {
            changedOrTransferredIds.add(id);
          }
        }

        if (!anyInstanceDiff) return true;

        // Verify that any existing ordinary entitypresent in both versions was not raw-edited
        // (only its children list may attach/detach a changed instance or transferred entity).
        for (const id of allEntityIds) {
          const oldE = previous.entity(id);
          const newE = current.entity(id);
          if (!oldE || !newE || oldE.instance || newE.instance) continue;
          if (!same(normalizeOrdinaryEntityRest(oldE), normalizeOrdinaryEntityRest(newE))) return true;
          const oldChildren = oldE.children ?? [];
          const newChildren = newE.children ?? [];
          if (!same(oldChildren, newChildren)) {
            const oldFiltered = oldChildren.filter((c) => !changedOrTransferredIds.has(c));
            const newFiltered = newChildren.filter((c) => !changedOrTransferredIds.has(c));
            if (!same(oldFiltered, newFiltered)) return true;
          }
        }

        if (prefabChanged) {
          const touchedRoots = new Set([...previous.nestedOverrideRoots(), ...current.nestedOverrideRoots()]);
          for (const rootId of touchedRoots) {
            if (!same(previous.nestedOverridesFor(rootId), current.nestedOverridesFor(rootId))) {
              const oldRoot = previous.entity(rootId);
              const newRoot = current.entity(rootId);
              if (!oldRoot?.instance && !newRoot?.instance) return true;
              if (oldRoot?.instance && before.inspectSceneInstance(previous, oldRoot, selected) !== "unmatched")
                return true;
              if (newRoot?.instance && after.inspectSceneInstance(current, newRoot, selected) !== "unmatched")
                return true;
            }
          }
        }

        if (dependencies.scene.hierarchy) {
          const ancestors = collectWatchedAncestors();
          if (ancestors === "unknown") return true;
          if (watchedRootOrderChanged(ancestors)) return true;
          for (const id of ancestors) {
            if (!same(entityFacts(previous.entity(id)), entityFacts(current.entity(id)))) return true;
          }
        }
      }
    }

    const assets = changes.assets.filter((asset) => asset !== path);
    if (!assets.length) return false;

    if (dependencies.assets === "all") return true;
    const changedAssetSet = new Set(assets);
    for (const [view, parsedScene] of [
      [before, previous],
      [after, current]
    ] as const) {
      const files = view.fileMap();
      if (!dependencies.assets) {
        if (!parsedScene.hasInstances) continue;
        const templateChanged = assets.some((asset) => {
          const type = files.get(asset)?.type;
          return type === "glTF" || type?.toLowerCase() === "prefab";
        });
        if (!templateChanged) continue;
      }
      const inputs = new Set<string>();
      const collect = (value: unknown) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
          if (key === "$ref" && typeof child === "string") inputs.add(child);
          else collect(child);
        }
      };
      if (parsedScene.hasInstances) {
        for (const entity of parsedScene.source.entities) {
          if (!entity.instance) continue;
          const result = view.inspectSceneInstance(
            parsedScene,
            entity,
            selected,
            dependencies.assets ? collect : undefined,
            changedAssetSet
          );
          if (result !== "unmatched") return true;
        }
      }
      if (!dependencies.assets) continue;
      for (const component of parsedScene.components(
        dependencies.scene.componentTypes,
        dependencies.scene.componentTypePrefixes
      ))
        collect(component);
      const pending = [...inputs];
      for (let i = 0; i < pending.length; i++) {
        if (changedAssetSet.has(pending[i])) return true;
        const file = files.get(pending[i]);
        if (!file || file.dependencies === undefined) return true;
        for (const dependency of file.dependencies)
          if (!inputs.has(dependency)) {
            inputs.add(dependency);
            pending.push(dependency);
          }
      }
    }
    return false;
  }
}

/** Transaction lifetime only. A new draft revision creates a new snapshot; unchanged Scene text shares parsing. */
export class RuntimePreparationViews {
  readonly before: RuntimePreparationView;
  readonly #scenes = new Map<string, RuntimePreparationScene>();
  readonly #frozenFiles = new WeakMap<object, PreparationReadonly<AssetFile>>();
  readonly #prefabs = new Map<string, ParsedPrefabSummary | null>();
  #revision = -1;
  #context?: RuntimePreparationContext;
  constructor(pack: RuntimeProjectPackage) {
    this.before = new RuntimePreparationView(pack, this.#scenes, this.#frozenFiles, this.#prefabs);
  }
  current(draft: RuntimeProjectEdit): RuntimePreparationContext {
    if (this.#revision !== draft.revision) {
      this.#context = new RuntimePreparationContext(
        this.before,
        new RuntimePreparationView(draft.peek(), this.#scenes, this.#frozenFiles, this.#prefabs),
        draft.sceneChangeSets()
      );
      this.#revision = draft.revision;
    }
    return this.#context!;
  }
}
