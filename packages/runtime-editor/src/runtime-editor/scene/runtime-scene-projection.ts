import type { RuntimeSceneChangeSet } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { RuntimeProjectInputs } from "@galacean/engine-project/runtime-editor/project/runtime-project-inputs";
import { RuntimeSceneChanges, RuntimeSceneRecords } from "./runtime-scene-changes";
import { readSourcePrefab, RuntimeInstanceSource } from "./runtime-instance-source";
import { RuntimeInstanceIdentities } from "./runtime-instance-identities";
import { RuntimeAssetChanges } from "../../project/runtime-asset-changes.ts";
import {
  runtimeComponentIdentities,
  type RuntimeComponentIdentity,
  type RuntimeComponentSelector
} from "./runtime-component-identity";
import { UnavailableProjectScript } from "../scripts/runtime-unavailable-script";
import { applyRuntimeSceneSettings } from "./runtime-scene-settings";
import { validateComponentEdit } from "./runtime-scene-edit";
import {
  Component,
  Entity,
  type EngineObject,
  Layer,
  Loader,
  Shader,
  ParserContext,
  ParserType,
  ReflectionParser,
  SceneParser,
  type Scene,
  type SceneFile,
  type ComponentRef
} from "@galacean/engine";
import type {} from "../generated/editor-source-schema";
import {
  getBuiltinComponentRuntimeCapabilitySnapshot,
  runtimeSourceReferenceIds
} from "@galacean/engine-project/runtime-editor/generated/editor-source-compiler";
import {
  compileProjectResource,
  suppressUnavailableScriptPayloads
} from "@galacean/engine-project/runtime-editor/scene/runtime-project-compiler";
import {
  lookupRuntimeProjectTextAsset,
  type RuntimeProjectPackage
} from "@galacean/engine-project/runtime-editor/project/runtime-project";

const parsedMaterialShaders = new Map<string, { shader: unknown; hasShaderRef: boolean }>();

export function assertRegisteredMaterialShader(virtualPath: string, content: string): void {
  let info = parsedMaterialShaders.get(content);
  if (!info) {
    const material = JSON.parse(content);
    info = { shader: material.shader, hasShaderRef: Boolean(material.shaderRef) };
    if (parsedMaterialShaders.size > 2048) parsedMaterialShaders.clear();
    parsedMaterialShaders.set(content, info);
  }
  if (!Shader.find(info.shader as string) && !info.hasShaderRef) {
    throw new Error(`Material '${virtualPath}' references unregistered shader '${info.shader}' without a shaderRef`);
  }
}

type ComponentClass = new (entity: Entity) => Component;
const removedValue = (before: unknown, after: unknown): boolean => {
  if (!before || typeof before !== "object" || Array.isArray(before)) return false;
  if (!after || typeof after !== "object" || Array.isArray(after)) return true;
  return Object.entries(before).some(
    ([key, value]) => !(key in after) || removedValue(value, (after as Record<string, unknown>)[key])
  );
};
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Opaque transaction-owned plan. The projection verifies its baseline and inputs before use. */
export interface RuntimeScenePreparation {
  readonly changedAssets: readonly string[];
}
interface PreparedScene {
  baseline: RuntimeSceneRecords;
  records: RuntimeSceneRecords;
  changes: RuntimeSceneChanges;
  inputs: RuntimeProjectInputs;
  referenceIds: ReturnType<typeof runtimeSourceReferenceIds>;
  entityRecords: GalaceanSourceEntitySchema[];
  componentRecords: GalaceanSourceComponentSchema[];
}

/** Stable source identities map onto existing Engine objects; unrelated gameplay objects stay host-owned. */
export class RuntimeSceneProjection {
  private readonly entities = new Map<string, Entity>();
  private readonly components = new Map<string, Component>();
  private sourceIds = new WeakMap<EngineObject, string>();
  // A failed activation invalidates the diff baseline: live objects may be partially updated.
  private needsResync = false;
  // Retain mutation intent before invoking setters/constructors: failures may occur after a partial write.
  private readonly pendingEntities = new Set<string>();
  private readonly pendingActivity = new Map<string, boolean>();
  private readonly pendingComponents = new Set<string>();
  private readonly pendingSceneGroups = new Set<string>();
  private instances: RuntimeInstanceIdentities;
  private componentIdentities = new WeakMap<Component, RuntimeComponentIdentity>();
  private previous: GalaceanSourceSceneFile;
  private previousRuntime: SceneFile;
  private previousMembers: RuntimeInstanceSource;
  private readonly assetChanges: RuntimeAssetChanges;
  private appliedInputs: RuntimeProjectInputs;
  private records: RuntimeSceneRecords;
  private appliedSceneContent: string;
  private readonly preparations = new WeakMap<RuntimeScenePreparation, PreparedScene>();
  private readonly dirtyBindings = new Set<EngineObject>();
  private readonly onBindingChange = (object: EngineObject) => this.dirtyBindings.add(object);
  private readonly liveOrder = new WeakMap<EngineObject, number>();
  private nextLiveOrder = 0;
  private bindingClassRevision = -1;
  private hasSceneInstances: boolean;
  private disposed = false;
  private lastValidation?: {
    sceneText: string;
    compiledText: string;
    previous: GalaceanSourceSceneFile;
    previousRuntime: SceneFile;
    bindingRevision: number;
    scriptPaths: readonly string[];
    source: GalaceanSourceSceneFile;
    runtime: SceneFile;
  };
  private lastInstanceMembers?: {
    source: GalaceanSourceSceneFile;
    prefabTexts: ReadonlyMap<string, string | undefined>;
    members: RuntimeInstanceSource;
  };

  constructor(
    private readonly scene: Scene,
    private readonly path: string,
    pack: RuntimeProjectPackage
  ) {
    this.previous = this.source(pack);
    this.hasSceneInstances = this.previous.entities.some((record) => record.instance);
    this.appliedSceneContent = pack.contents[path] as string;
    this.previousMembers = new RuntimeInstanceSource(this.previous, pack);
    this.previousRuntime = JSON.parse(compileProjectResource(pack, path) as string);
    this.records = new RuntimeSceneRecords(this.previous, this.previousRuntime);
    this.assetChanges = new RuntimeAssetChanges(pack);
    this.appliedInputs = new RuntimeProjectInputs(pack, { rootTypes: ["Scene"] });
    const source = this.previous;
    const byId = new Map(source.entities.map((entity) => [entity.id, entity]));
    const components = new Map(source.components.map((component) => [component.id, component]));
    const bind = (id: string, entity: Entity | undefined) => {
      const record = byId.get(id);
      if (!record || !entity) throw new Error(`Cannot bind source entity '${id}' to the loaded Scene`);
      this.bind(this.entities, id, entity);
      if (record.instance) return;
      const all = entity.getComponents(Component, []);
      const claimed = new Set<Component>();
      for (const componentId of record.components ?? []) {
        const config = components.get(componentId)!;
        const type = this.componentClass(config, pack);
        const instance = all.find((component) => component.constructor === type && !claimed.has(component));
        if (!instance) throw new Error(`Cannot bind source component '${componentId}'`);
        claimed.add(instance);
        this.bind(this.components, componentId, instance);
      }
      (record.children ?? []).forEach((childId, index) => bind(childId, entity.children[index]));
    };
    try {
      source.scene.rootEntities.forEach((id, index) => bind(id, scene.rootEntities[index]));
      this.instances = new RuntimeInstanceIdentities(source, this.path, pack, (id) => this.entities.get(id));
      this.indexIdentities(source);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const entity of this.entities.values()) entity._removeBindingListener(this.onBindingChange);
    for (const component of this.components.values()) component._removeBindingListener(this.onBindingChange);
    this.dirtyBindings.clear();
  }

  private bind<T extends Entity | Component>(bindings: Map<string, T>, id: string, object: T): void {
    const previous = bindings.get(id);
    if (previous) this.unobserveBinding(previous);
    bindings.set(id, object);
    this.liveOrder.set(object, previous ? this.liveOrder.get(previous)! : this.nextLiveOrder++);
    if (!this.disposed) {
      object._addBindingListener(this.onBindingChange);
      this.dirtyBindings.add(object);
    }
  }

  private unobserveBinding(object: EngineObject): void {
    object._removeBindingListener(this.onBindingChange);
    this.dirtyBindings.delete(object);
  }

  private inLiveOrder(ids: Iterable<string>, bindings: ReadonlyMap<string, EngineObject>): string[] {
    return [...ids]
      .filter((id) => bindings.has(id))
      .sort((a, b) => this.liveOrder.get(bindings.get(a)!)! - this.liveOrder.get(bindings.get(b)!)!);
  }

  /** Reading an unchanged asset supplies its old value, not an authored change. */
  recordAssetRead(file: RuntimeProjectPackage["project"]["files"][number], content: string | Uint8Array): void {
    this.assetChanges.recordRead(file, content);
  }

  entity(id: string): Entity | undefined {
    return this.entities.get(id) ?? this.instances.entities.get(id);
  }
  component(id: string): Component | undefined {
    return this.components.get(id) ?? this.instances.components.get(id);
  }

  private indexIdentities(source: GalaceanSourceSceneFile): void {
    this.componentIdentities = new WeakMap();
    this.sourceIds = new WeakMap();
    for (const [id, entity] of [...this.entities, ...this.instances.entities]) this.sourceIds.set(entity, id);
    for (const [id, component] of [...this.components, ...this.instances.components]) this.sourceIds.set(component, id);
    for (const identity of [...runtimeComponentIdentities(source, this.path), ...this.instances.identities]) {
      const component = this.component(identity.id);
      if (component) this.componentIdentities.set(component, identity);
    }
  }

  /** Reverse lookup uses the same current mapping as component queries, including linked instances. */
  identityOf(component: Component): RuntimeComponentIdentity | undefined {
    if (this.needsResync) throw new Error("Scene projection requires recovery before component invocation");
    const identity = this.componentIdentities.get(component);
    return identity &&
      !component.destroyed &&
      component.entity.scene === this.scene &&
      this.component(identity.id) === component
      ? { ...identity }
      : undefined;
  }

  /** Relate a live object to its existing authored record; runtime-only descendants have no invented owner. */
  sourceIdentity(object: Entity | Component): { scene: string; entityId: string; componentId?: string } | undefined {
    if (this.needsResync || object.destroyed || object.pendingDestroy) return;
    const id = this.sourceIds.get(object);
    if (!id) return;
    if (object instanceof Entity) {
      if (this.entity(id) === object && object.scene === this.scene) return { scene: this.path, entityId: id };
    } else if (this.component(id) === object) {
      const owner = this.sourceIdentity(object.entity);
      return owner && { ...owner, componentId: id };
    }
  }

  /** Domain before-hooks must not query identities from a failed projection. */
  get requiresRecovery(): boolean {
    return this.needsResync;
  }

  /** Only a successfully activated Scene can provide callable component identities. */
  queryComponents(selector: RuntimeComponentSelector = {}): RuntimeComponentIdentity[] {
    if (this.needsResync) throw new Error("Scene projection requires recovery before component invocation");
    return [
      ...runtimeComponentIdentities(this.previous, this.path, selector),
      ...this.instances.identities.filter(
        (identity) =>
          (selector.id === undefined || selector.id === identity.id) &&
          (selector.entityId === undefined || selector.entityId === identity.entityId) &&
          (selector.type === undefined || selector.type === identity.type)
      )
    ].filter((identity) => {
      const component = this.component(identity.id);
      return (
        component &&
        !component.destroyed &&
        component.entity.scene === this.scene &&
        component.entity === this.entity(identity.entityId)
      );
    });
  }

  resolveComponent(identity: RuntimeComponentIdentity): Component {
    const current = this.queryComponents({ id: identity.id })[0];
    if (
      !current ||
      current.scene !== identity.scene ||
      current.entityId !== identity.entityId ||
      current.type !== identity.type
    )
      throw new Error(`Component identity is no longer available: ${identity.id}`);
    return this.component(identity.id)!;
  }

  /** Authored properties for the same successfully activated identity as resolveComponent. */
  readComponent(identity: RuntimeComponentIdentity): GalaceanSourceComponentSchema {
    this.resolveComponent(identity);
    return structuredClone(
      this.previous.components.find((component) => component.id === identity.id) ??
        this.instances.records.get(identity.id)!
    );
  }

  /** Authored Entity properties for the current activated object, including Prefab overrides. */
  readEntity(id: string): GalaceanSourceEntitySchema {
    const entity = this.entity(id);
    if (!entity || this.sourceIdentity(entity)?.entityId !== id)
      throw new Error(`Entity identity is no longer available: ${id}`);
    const local = this.previous.entities.find((value) => value.id === id);
    const member = this.previousMembers.entities.get(id)?.record;
    if (!local && !member) throw new Error(`Entity has no authored record: ${id}`);
    return structuredClone(
      member ? { ...member, ...local, children: member.children, components: member.components } : local!
    );
  }

  private resolveInstanceMembers(source: GalaceanSourceSceneFile, pack: RuntimeProjectPackage): RuntimeInstanceSource {
    const cached = this.lastInstanceMembers;
    if (cached && cached.source === source) {
      let valid = true;
      for (const [path, expectedText] of cached.prefabTexts) {
        if (lookupRuntimeProjectTextAsset(pack, path)?.text !== expectedText) {
          valid = false;
          break;
        }
      }
      if (valid) return cached.members;
    }
    const prefabTexts = new Map<string, string | undefined>();
    const members = new RuntimeInstanceSource(source, (path) => {
      const asset = lookupRuntimeProjectTextAsset(pack, path);
      prefabTexts.set(path, asset?.text);
      return asset;
    });
    this.lastInstanceMembers = { source, prefabTexts, members };
    return members;
  }

  /** Checks supported source changes without constructing or modifying Engine objects. */
  validate(pack: RuntimeProjectPackage): { source: GalaceanSourceSceneFile; runtime: SceneFile } {
    const sceneText = pack.contents[this.path];
    if (typeof sceneText !== "string") throw new Error(`Missing Scene source '${this.path}'`);
    for (const file of pack.project.files) {
      if (file.type !== "Material") continue;
      const content = pack.contents[file.virtualPath];
      if (typeof content !== "string") continue;
      assertRegisteredMaterialShader(file.virtualPath, content);
    }
    const cached = this.lastValidation;
    if (
      cached &&
      cached.sceneText === sceneText &&
      cached.previous === this.previous &&
      cached.previousRuntime === this.previousRuntime &&
      cached.bindingRevision === Loader._bindingRevision
    ) {
      const compiled = compileProjectResource(pack, this.path);
      if (
        compiled === cached.compiledText &&
        (cached.scriptPaths.length === 0 ||
          cached.scriptPaths.every((ref) => pack.project.files.some((file) => file.virtualPath === ref)))
      ) {
        return { source: cached.source, runtime: cached.runtime };
      }
    }
    const source = this.source(pack);
    const compiled = compileProjectResource(pack, this.path);
    if (typeof compiled !== "string") throw new Error("Scene compilation produced no runtime data");
    const runtime: SceneFile = JSON.parse(compiled);
    if (runtime.entities.length < source.entities.length || runtime.components.length < source.components.length) {
      throw new Error("Compiled hierarchy lost source topology");
    }
    const priorComponents = new Map(this.previous.components.map((component) => [component.id, component]));
    // Validate identities and registered classes before changing any live object.
    const oldRuntimeComponents = new Map(
      this.previous.components.map((component, index) => [component.id, this.previousRuntime.components[index]])
    );
    const scriptPaths = new Set<string>();
    for (const component of source.components) {
      // New Script classes are evaluated only after publication. Native classes are already registered.
      if (component.type !== "Script") this.componentClass(component, pack);
      else if (typeof component.script?.$ref === "string") scriptPaths.add(component.script.$ref);
      const prior = priorComponents.get(component.id);
      if (prior && (prior.type !== component.type || !same(prior.script, component.script)))
        throw new Error("Replace a component explicitly when changing its class");
    }
    for (let index = 0; index < source.components.length; index++) {
      const id = source.components[index].id;
      const old = oldRuntimeComponents.get(id);
      const calls = runtime.components[index].calls;
      const setters = Object.values(
        getBuiltinComponentRuntimeCapabilitySnapshot().capabilities[source.components[index].type]?.propertySetters ??
          {}
      );
      if (old && !same(old.calls, calls) && calls?.some((call) => !setters.includes(call.method))) {
        throw new Error("Replace the component explicitly when changing constructor-style calls");
      }
    }
    this.lastValidation = {
      sceneText,
      compiledText: compiled,
      previous: this.previous,
      previousRuntime: this.previousRuntime,
      bindingRevision: Loader._bindingRevision,
      scriptPaths: [...scriptPaths],
      source,
      runtime
    };
    return { source, runtime };
  }

  private hasExternalSceneAssetChange(pack: RuntimeProjectPackage, affected: ReadonlySet<string>): boolean {
    if (affected.size === 0 || (affected.size === 1 && affected.has(this.path))) return false;
    const filesByPath = new Map(pack.project.files.map((file) => [file.virtualPath, file]));
    for (const changedPath of affected) {
      if (changedPath === this.path) continue;
      if (filesByPath.get(changedPath)?.type.toLowerCase() === "script") return true;
    }
    const root = filesByPath.get(this.path);
    if (!root || root.dependencies === undefined) return true;
    const visited = new Set<string>();
    const queue = [...root.dependencies];
    for (let i = 0; i < queue.length; i++) {
      const dep = queue[i];
      if (visited.has(dep)) continue;
      visited.add(dep);
      if (affected.has(dep)) return true;
      const depFile = filesByPath.get(dep);
      if (!depFile || depFile.dependencies === undefined) return true;
      for (const next of depFile.dependencies) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    return false;
  }

  private instancesReferenceChanges(source: GalaceanSourceSceneFile, changes: RuntimeSceneChanges): boolean {
    if (!changes.entities.size && !changes.components.size) return false;
    const hasChangedRef = (value: unknown): boolean => {
      if (!value || typeof value !== "object") return false;
      if (Array.isArray(value)) return value.some(hasChangedRef);
      const record = value as Record<string, unknown>;
      const comp = record.$component;
      if (typeof comp === "string" && changes.components.has(comp)) return true;
      if (comp && typeof comp === "object") {
        const inst = (comp as { instance?: unknown }).instance;
        if (typeof inst === "string" && changes.entities.has(inst)) return true;
      }
      const ent = record.$entity;
      if (typeof ent === "string" && changes.entities.has(ent)) return true;
      if (ent && typeof ent === "object") {
        const inst = (ent as { instance?: unknown }).instance;
        if (typeof inst === "string" && changes.entities.has(inst)) return true;
      }
      return Object.values(record).some(hasChangedRef);
    };
    for (const entity of source.entities) {
      const overrides = entity.instance?.overrides;
      if (!overrides) continue;
      if (
        hasChangedRef(overrides.componentProps) ||
        hasChangedRef(overrides.addedComponents) ||
        hasChangedRef(overrides.addedEntities)
      ) {
        return true;
      }
    }
    return hasChangedRef(source.prefab);
  }

  /** Compute the net delta after every draft writer/preparation has finished, including undo.
   * Prefab topology and external asset changes keep the existing full projection path. */
  prepare(
    pack: RuntimeProjectPackage,
    changedAssets: readonly string[],
    journal?: RuntimeSceneChangeSet,
    validateSourceEdits = true
  ): RuntimeScenePreparation {
    const { source, runtime } = this.validate(pack);
    if (validateSourceEdits) {
      const sceneChanged = changedAssets.includes(this.path);
      if (sceneChanged && !journal) {
        const prior = new Map(this.previous.components.map((component) => [component.id, component]));
        for (const { id, type, props } of source.components)
          if (props) validateComponentEdit(type, props, prior.get(id)?.props, true);
      }
      // Raw Scene writes can edit overrides, and raw Prefab writes can change
      // inherited props. Validate the effective Source before runtime resolution.
      const prefabChanged = pack.project.files.some(
        ({ type, virtualPath }) => type === "Prefab" && changedAssets.includes(virtualPath)
      );
      if ((sceneChanged || prefabChanged) && source.entities.some((entity) => entity.instance)) {
        const members = this.resolveInstanceMembers(source, pack);
        for (const [
          id,
          {
            record: { type, props }
          }
        ] of members.components) {
          const previous = this.previousMembers.components.get(id)?.record;
          if (props) validateComponentEdit(type, props, previous?.type === type ? previous.props : undefined, true);
        }
      }
    }
    const preparation = Object.freeze({ changedAssets: Object.freeze([...changedAssets]) });
    const affectedAssets = this.assetChanges.affected(pack);
    if (
      journal &&
      journal.before === this.appliedSceneContent &&
      journal.after === pack.contents[this.path] &&
      !this.needsResync &&
      same(source.prefab, this.previous.prefab) &&
      !this.hasExternalSceneAssetChange(pack, affectedAssets)
    ) {
      const records = new RuntimeSceneRecords(source, runtime, this.records, journal);
      const touchesInstanceEntity = journal.entities.some((id) =>
        Boolean(this.records.entities.get(id)?.instance || records.entities.get(id)?.instance)
      );
      if (!touchesInstanceEntity) {
        const changes = new RuntimeSceneChanges(this.records, records, journal);
        if (!this.instancesReferenceChanges(source, changes)) {
          // The journal selects work. Source order still determines observable setter
          // and lifecycle order, including consumers brought in by the reference closure.
          const entityRecords = [...changes.entities]
            .filter((id) => records.entities.has(id))
            .sort((a, b) => records.entityOrder.get(a)! - records.entityOrder.get(b)!)
            .map((id) => records.entities.get(id)!);
          const componentRecords = [...changes.components]
            .filter((id) => records.components.has(id))
            .sort((a, b) => records.componentOrder.get(a)! - records.componentOrder.get(b)!)
            .map((id) => records.components.get(id)!);
          this.preparations.set(preparation, {
            baseline: this.records,
            records,
            changes,
            inputs: new RuntimeProjectInputs(pack, { rootTypes: ["Scene"] }),
            referenceIds: runtimeSourceReferenceIds(source, {
              resolveInstanceSourceFile: (path) => readSourcePrefab(pack, path),
              resolveInstanceAssetKind: (path) =>
                pack.project.files.find((file) => file.virtualPath === path)?.type === "glTF" ? "glTF" : "Prefab"
            }),
            entityRecords,
            componentRecords
          });
        }
      }
    }
    return preparation;
  }

  /** Activates already-committed authoring data. A failure must be reported in the execution receipt. */
  async apply(
    pack: RuntimeProjectPackage,
    signal?: AbortSignal,
    preparation?: RuntimeScenePreparation,
    publishedPrefabs?: ReadonlySet<string>
  ): Promise<void> {
    signal?.throwIfAborted();
    // Publications replace the accepted project/maps. Pin those inputs across awaits;
    // a later publication or cache fill must not become this apply's asset baseline.
    pack = { ...pack, contents: { ...pack.contents }, documents: pack.documents && { ...pack.documents } };
    // File equality cannot prove the live bindings are current. A recovered
    // script may have replaced a referenced template without editing the Scene.
    const rebind = publishedPrefabs?.size && this.hasExternalSceneAssetChange(pack, publishedPrefabs);
    const candidate = !rebind && preparation && this.preparations.get(preparation);
    const prepared =
      candidate &&
      !this.needsResync &&
      candidate.baseline === this.records &&
      candidate.inputs.matches(pack) &&
      this.bindingsUnchanged(pack)
        ? candidate
        : undefined;
    const { source, runtime } = prepared?.records ?? this.validate(pack);
    const changes = prepared?.changes;
    // Source equality alone is insufficient: scripts can change live parents or
    // registered classes, and a previous failed activation must be retried.
    if (!rebind && !prepared && !this.needsResync && this.appliedInputs.matches(pack) && this.bindingsUnchanged(pack)) {
      this.dirtyBindings.clear();
      this.bindingClassRevision = Loader._bindingRevision;
      this.assetChanges.accept(pack);
      return;
    }
    const inputSnapshot = prepared?.inputs ?? new RuntimeProjectInputs(pack, { rootTypes: ["Scene"] });
    const nextRecords = prepared?.records ?? new RuntimeSceneRecords(source, runtime);
    const entityRecords = prepared?.entityRecords ?? source.entities;
    const componentRecords = prepared?.componentRecords ?? source.components;
    const classRevision = Loader._bindingRevision;
    const referenceIds =
      prepared?.referenceIds ??
      runtimeSourceReferenceIds(source, {
        resolveInstanceSourceFile: (path) => readSourcePrefab(pack, path),
        resolveInstanceAssetKind: (path) =>
          pack.project.files.find((file) => file.virtualPath === path)?.type === "glTF" ? "glTF" : "Prefab"
      });
    const members = prepared ? this.previousMembers : this.resolveInstanceMembers(source, pack);
    const entityOwner = (id: string) => members.entities.get(id)?.root ?? id;
    const componentOwner = (id: string) => {
      const member = members.components.get(id);
      return member && entityOwner(member.entityId);
    };
    const recovering = this.needsResync;
    const recoveryEntities = new Set(this.pendingEntities);
    const recoveryComponents = new Set(this.pendingComponents);
    this.needsResync = true;
    const changedAssets = this.assetChanges.affected(pack, publishedPrefabs);
    const replacedComponents = new Set<string>();
    const replacedEntities = new Set<string>();
    // A script added by a Scene override is not a dependency of its Prefab.
    // A retry or undo can install a new constructor without changing either source.
    if (!prepared && this.bindingClassRevision !== classRevision) {
      for (const { id, entityId, record } of members.components.values()) {
        if (record.type !== "Script") continue;
        if (this.instances.components.get(id)?.constructor !== Loader.getClass(record.script!.$ref))
          replacedEntities.add(entityOwner(entityId));
      }
    }
    // Returning inline members to Scene ownership creates new live objects under the same Source IDs.
    for (const record of entityRecords) {
      const live = this.entities.get(record.id);
      if ((!live && this.instances.entities.has(record.id)) || live?.destroyed || live?.pendingDestroy)
        replacedEntities.add(record.id);
    }
    for (const record of componentRecords)
      if (!this.components.has(record.id) && this.instances.components.has(record.id))
        replacedComponents.add(record.id);
    // The compiler lowers stable component IDs to { entity: number[], type, index }.
    // Resolve through compiled topology, not through live objects that are being replaced.
    const sourceComponentId = (ref: ComponentRef): string | undefined => {
      let entity = runtime.entities[ref.entity[0]];
      for (const child of ref.entity.slice(1)) {
        const index = entity && "children" in entity ? entity.children?.[child] : undefined;
        if (index === undefined) return undefined;
        entity = runtime.entities[index];
      }
      const indices = entity && "components" in entity ? (entity.components ?? []) : [];
      const selector = Loader.getClass(ref.type);
      const index = indices.filter((index) => {
        const candidate = Loader.getClass(runtime.components[index].type);
        return candidate === selector || (candidate && selector && candidate.prototype instanceof selector);
      })[ref.index];
      return index === undefined ? undefined : referenceIds.components[index];
    };
    const referencesChanged = (value: unknown, runtimeReference = false): boolean => {
      if (!value || typeof value !== "object") return false;
      const ref = (value as { $ref?: string | number }).$ref;
      const path = runtimeReference && typeof ref === "number" ? runtime.refs[ref]?.url : ref;
      const componentRef = (value as { $component?: string | ComponentRef }).$component;
      const componentId =
        runtimeReference && componentRef && typeof componentRef === "object"
          ? sourceComponentId(componentRef)
          : componentRef;
      return (
        // A stable compiled index can point at a different asset after source edits.
        (runtimeReference && typeof ref === "number" && !same(runtime.refs[ref], this.previousRuntime.refs[ref])) ||
        (typeof path === "string" && changedAssets.has(path)) ||
        (typeof componentId === "string" &&
          (replacedComponents.has(componentId) || replacedEntities.has(componentOwner(componentId)!))) ||
        (runtimeReference &&
          componentRef &&
          typeof componentRef === "object" &&
          replacedEntities.has(entityOwner(referenceIds.entities[(componentRef as ComponentRef).entity[0]]))) ||
        (!runtimeReference &&
          componentRef &&
          typeof componentRef === "object" &&
          "instance" in componentRef &&
          typeof componentRef.instance === "string" &&
          replacedEntities.has(entityOwner(componentRef.instance))) ||
        (runtimeReference &&
          Array.isArray((value as any).$entity) &&
          replacedEntities.has(entityOwner(referenceIds.entities[(value as any).$entity[0]]))) ||
        (!runtimeReference &&
          typeof (value as any).$entity === "string" &&
          replacedEntities.has(entityOwner((value as any).$entity))) ||
        (!runtimeReference &&
          typeof (value as any).$entity?.instance === "string" &&
          replacedEntities.has(entityOwner((value as any).$entity.instance))) ||
        Object.values(value).some((child) => referencesChanged(child, runtimeReference))
      );
    };
    const nestedState = (value: GalaceanSourceSceneFile, members: RuntimeInstanceSource, id: string) =>
      (value.prefab?.nestedOverrides as Array<{ rootSceneEntityId: string }> | undefined)?.filter(
        (entry) => (members.entities.get(entry.rootSceneEntityId)?.root ?? entry.rootSceneEntityId) === id
      ) ?? [];
    const instanceStructure = (record: GalaceanSourceEntitySchema | undefined, members: RuntimeInstanceSource) => {
      const root = record && members.entities.get(record.id);
      if (!root || !record?.instance) return record?.instance;
      const instance = structuredClone(record.instance);
      if (instance.overrides) {
        instance.overrides.entityProps = instance.overrides.entityProps?.filter(
          (patch) => patch.target !== root.target
        );
        for (const key of Object.keys(instance.overrides) as Array<
          keyof NonNullable<GalaceanInstanceSchema["overrides"]>
        >)
          if (!instance.overrides[key]?.length) delete instance.overrides[key];
        if (!Object.keys(instance.overrides).length) delete instance.overrides;
      }
      return instance;
    };
    const instanceIndices: number[] = [];
    for (const [index, record] of (prepared ? [] : source.entities).entries()) {
      const prior = this.records.entities.get(record.id);
      if (
        record.instance &&
        (recoveryEntities.has(record.id) ||
          replacedEntities.has(record.id) ||
          !this.entities.has(record.id) ||
          !same(instanceStructure(record, members), instanceStructure(prior, this.previousMembers)) ||
          !same(nestedState(source, members, record.id), nestedState(this.previous, this.previousMembers, record.id)) ||
          (!members.entities.has(record.id) && removedValue(prior, record)) ||
          referencesChanged(record.instance))
      ) {
        instanceIndices.push(index);
        replacedEntities.add(record.id);
      } else if (!record.instance && prior?.instance) replacedEntities.add(record.id);
    }
    const priorEntity = (id: string) => (recoveryEntities.has(id) ? undefined : this.records.entities.get(id));
    const priorComponents = this.records.components;
    const oldRuntimeComponents = this.records.runtimeComponents;
    const classes = new Map(componentRecords.map((component) => [component.id, this.componentClass(component, pack)]));
    const owners = nextRecords.owners;
    for (const record of componentRecords) {
      const existing = this.components.get(record.id);
      const old = oldRuntimeComponents.get(record.id);
      const next = nextRecords.runtimeComponents.get(record.id)!;
      const removedProperties = removedValue(old?.props, next.props);
      const resetCalls =
        !same(priorComponents.get(record.id)?.calls, record.calls) ||
        (old?.calls ?? []).some((call) => !(next.calls ?? []).some((next) => next.method === call.method));
      if (
        existing &&
        (recoveryComponents.has(record.id) ||
          existing.destroyed ||
          existing.pendingDestroy ||
          replacedEntities.has(owners.get(record.id)!) ||
          existing.constructor !== classes.get(record.id) ||
          existing.entity !== this.entities.get(owners.get(record.id)!) ||
          removedProperties ||
          resetCalls)
      )
        replacedComponents.add(record.id);
    }
    // Instance overrides can reference replaced ordinary components or other instances.
    // Close over those references before constructing any candidate, independent of source order.
    let expanded: boolean;
    do {
      expanded = false;
      for (const [index, record] of (prepared ? [] : source.entities).entries()) {
        if (record.instance && !replacedEntities.has(record.id) && referencesChanged(record.instance)) {
          instanceIndices.push(index);
          replacedEntities.add(record.id);
          expanded = true;
        }
      }
    } while (expanded);
    const sceneGroups = new Set(
      ["background", "ambient", "shadow", "fog", "ambientOcclusion"].filter((key) => {
        const group = key as keyof GalaceanSourceSceneSchema;
        return (
          this.pendingSceneGroups.has(key) ||
          !same(source.scene[group], this.previous.scene[group]) ||
          referencesChanged(source.scene[group])
        );
      })
    );
    for (const group of sceneGroups) this.pendingSceneGroups.add(group);
    await applyRuntimeSceneSettings(this.scene, runtime, sceneGroups, signal);
    if (recovering || source.scene.name !== this.previous.scene.name) this.scene.name = source.scene.name ?? "";
    for (const record of entityRecords) {
      if (!this.entities.has(record.id)) {
        this.pendingEntities.add(record.id);
        const entity = new Entity(this.scene.engine, record.name);
        this.bind(this.entities, record.id, entity);
      }
    }
    const retiredRoots: Entity[] = [];
    for (const record of entityRecords)
      if (!record.instance && replacedEntities.has(record.id) && this.records.entities.has(record.id)) {
        this.pendingEntities.add(record.id);
        retiredRoots.push(this.entities.get(record.id)!);
        this.bind(this.entities, record.id, new Entity(this.scene.engine, record.name));
      }
    const resume = new Map<Entity, boolean>();
    let applyFailed = false;
    try {
      for (const record of entityRecords) {
        const entity = this.entities.get(record.id)!;
        const prior = replacedEntities.has(record.id) ? undefined : this.records.entities.get(record.id);
        if (
          !priorEntity(record.id) ||
          !prior ||
          record.isActive !== prior.isActive ||
          (record.components ?? []).some((id) => !this.components.has(id) || replacedComponents.has(id))
        ) {
          const previousActive = this.pendingActivity.get(record.id) ?? entity.isActive;
          this.pendingEntities.add(record.id);
          this.pendingActivity.set(record.id, previousActive);
          resume.set(entity, !prior || record.isActive !== prior.isActive ? (record.isActive ?? true) : previousActive);
          entity.isActive = false;
        }
      }
      const removals = changes
        ? this.inLiveOrder(new Set([...changes.removedComponents, ...replacedComponents]), this.components)
        : [...this.components.keys()].filter((id) => !nextRecords.components.has(id) || replacedComponents.has(id));
      for (const id of removals) {
        const component = this.components.get(id);
        if (component) {
          this.pendingComponents.add(id);
          this.sourceIds.delete(component);
          this.componentIdentities.delete(component);
          component.destroy();
          this.unobserveBinding(component);
          this.components.delete(id);
        }
      }
      const context = new ParserContext(this.scene.engine, ParserType.Scene, this.scene);
      context.entityInstances = prepared
        ? []
        : referenceIds.entities.map((id) => {
            const member = members.entities.get(id);
            if (!member) return this.entities.get(id)!;
            let entity = this.entities.get(member.root);
            for (const index of member.path) entity = entity?.children[index];
            return entity!;
          });
      // Allocate ordinary components before instance overrides can reference them.
      for (const record of entityRecords)
        if (!record.instance) {
          const entity = this.entities.get(record.id)!;
          for (const id of record.components ?? [])
            if (!this.components.has(id)) {
              this.pendingComponents.add(id);
              this.bind(this.components, id, entity.addComponent(classes.get(id)!));
            }
        }
      // Compiled selectors describe authored order. Replaced components are appended by
      // Entity, so translate ordinary component IDs to their current native selectors.
      // Keep the compiled baseline intact for the next source comparison.
      const rebindComponentReferences = (value: any): any => {
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(rebindComponentReferences);
        if (value.$component) {
          const id = sourceComponentId(value.$component);
          const component = id && this.components.get(id);
          if (component) {
            const type = Loader.getClass(value.$component.type);
            const index = component.entity.getComponents(type, []).indexOf(component);
            if (index < 0) throw new Error("Cannot resolve applied component identity");
            return { $component: { ...value.$component, index } };
          }
        }
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, rebindComponentReferences(child)]));
      };
      if (instanceIndices.length) {
        for (const index of instanceIndices) this.pendingEntities.add(source.entities[index].id);
        const instanceRuntime = suppressUnavailableScriptPayloads(
          runtime,
          (path) => Loader.getClass(path)?.prototype instanceof UnavailableProjectScript
        ) as SceneFile;
        // Instantiate reads the chosen entities and their entries in the shared component table.
        const selectedEntities = new Set<number>();
        const selectedComponents = new Set<number>();
        const collectSelected = (index: number) => {
          if (selectedEntities.has(index)) return;
          const record = instanceRuntime.entities[index];
          if (!record) return;
          selectedEntities.add(index);
          if ("instance" in record) {
            for (const { component } of record.instance.overrides?.addedComponents ?? [])
              selectedComponents.add(component);
            for (const { entity } of record.instance.overrides?.addedEntities ?? []) collectSelected(entity);
          } else {
            for (const component of record.components ?? []) selectedComponents.add(component);
            for (const child of record.children ?? []) collectSelected(child);
          }
        };
        for (const index of instanceIndices) collectSelected(index);
        const entities = instanceRuntime.entities.slice();
        const components = instanceRuntime.components.slice();
        for (const index of selectedEntities) entities[index] = rebindComponentReferences(entities[index]);
        for (const index of selectedComponents) components[index] = rebindComponentReferences(components[index]);
        await new SceneParser({ ...instanceRuntime, entities, components }, context, this.scene).instantiateInstances(
          instanceIndices
        );
        for (const index of instanceIndices) {
          const record = source.entities[index],
            previousEntity = this.entities.get(record.id)!;
          const entity = context.entityInstances[index];
          retiredRoots.push(previousEntity);
          resume.delete(previousEntity);
          this.bind(this.entities, record.id, entity);
          resume.set(entity, record.isActive ?? entity.isActive);
          entity.isActive = false;
        }
      }
      const parser = new ReflectionParser(context, runtime.refs);
      const runtimeComponents = nextRecords.runtimeComponents;
      for (const record of entityRecords) {
        const entity = this.entities.get(record.id)!;
        const priorRecord = replacedEntities.has(record.id) ? undefined : priorEntity(record.id);
        const current = { ...members.entities.get(record.id)?.record, ...record };
        const prior = priorRecord && { ...this.previousMembers.entities.get(record.id)?.record, ...priorRecord };
        // Native instance loading already applied template values and authored root overrides.
        if (record.instance && replacedEntities.has(record.id)) continue;
        if (!prior || !same(current, prior)) this.pendingEntities.add(record.id);
        for (const key of ["position", "rotation", "scale"] as const) {
          if (!same(current[key], prior?.[key])) {
            const value = current[key] ?? (key === "scale" ? [1, 1, 1] : [0, 0, 0]);
            entity.transform[key].set(value[0], value[1], value[2]);
          }
        }
        if (!prior || current.name !== prior.name) entity.name = current.name ?? "";
        if (!prior || current.layer !== prior.layer) entity.layer = current.layer ?? Layer.Layer0;
        if (!resume.has(entity) && (!prior || current.isActive !== prior.isActive))
          entity.isActive = current.isActive ?? true;
        for (const id of record.components ?? []) {
          if (!this.components.has(id)) {
            this.pendingComponents.add(id);
            const component = entity.addComponent(classes.get(id)!);
            this.bind(this.components, id, component);
          }
        }
      }
      const liveReferences = (value: any): any => {
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(liveReferences);
        const resolveLiveEntity = (id: string): Entity | undefined => {
          const direct = this.entities.get(id);
          if (direct) return direct;
          const member = members.entities.get(id);
          if (!member) return undefined;
          let current = this.entities.get(member.root);
          for (const index of member.path) current = current?.children[index];
          return current;
        };
        const entityPath = (path: number[]): Entity => {
          let entity = prepared ? resolveLiveEntity(referenceIds.entities[path[0]]) : context.entityInstances[path[0]];
          for (const index of path.slice(1)) entity = entity?.children[index];
          if (!entity) throw new Error("Cannot resolve applied entity reference");
          return entity;
        };
        const contextIndex = (entity: Entity) => {
          let index = context.entityInstances.indexOf(entity);
          if (index < 0) {
            index = context.entityInstances.length;
            context.entityInstances.push(entity);
          }
          return index;
        };
        if (value.$component) {
          const ref = rebindComponentReferences(value).$component;
          const entity = entityPath(ref.entity);
          const type = Loader.getClass(ref.type);
          const component = entity.getComponents(type, [])[ref.index];
          if (!component) throw new Error("Cannot resolve applied component reference");
          return { $component: { entity: [contextIndex(entity)], type: ref.type, index: ref.index } };
        }
        if (value.$entity) return { $entity: [contextIndex(entityPath(value.$entity))] };
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, liveReferences(child)]));
      };
      for (const record of componentRecords) {
        const id = record.id;
        signal?.throwIfAborted();
        const previous = replacedComponents.has(id) || recoveryComponents.has(id) ? undefined : priorComponents.get(id);
        if (previous && same(previous, record) && !referencesChanged(record)) continue;
        const component = this.components.get(id)!;
        const config = runtimeComponents.get(id)!;
        if (component instanceof UnavailableProjectScript) {
          component.enabled = false;
          continue;
        }
        for (const key of Object.keys(config.props ?? {})) {
          if (!(key in component)) throw new Error(`Unknown property '${record.type}.${key}'`);
        }
        const changedProps = Object.fromEntries(
          Object.entries(config.props ?? {}).filter(([key, value]) => {
            if (!previous) return true;
            if (referencesChanged(value, true) || referencesChanged(record.props?.[key])) return true;
            if (key in (record.props ?? {}) || key in (previous.props ?? {}))
              return !same(record.props?.[key], previous.props?.[key]);
            return !same(oldRuntimeComponents.get(id)?.props?.[key], value);
          })
        );
        if (Object.keys(changedProps).length) {
          this.pendingComponents.add(id);
          await parser.parseProps(component, liveReferences(changedProps));
        }
        const calls =
          !previous || !same(oldRuntimeComponents.get(id)?.calls, config.calls)
            ? config.calls
            : config.calls?.filter((call) => referencesChanged(call, true));
        if (calls?.length) {
          this.pendingComponents.add(id);
          await parser.parseCalls(component, liveReferences(calls));
        }
      }
      signal?.throwIfAborted();
      const parents = nextRecords.parents;
      // Detach changed edges first so valid parent/child reversals never create an intermediate cycle.
      for (const record of entityRecords) {
        const entity = this.entities.get(record.id)!;
        const parentId = parents.get(record.id);
        if (entity.parent && entity.parent !== (parentId ? this.entities.get(parentId) : null)) {
          this.pendingEntities.add(record.id);
          entity.parent.removeChild(entity);
        }
      }
      for (const record of entityRecords) {
        const entity = this.entities.get(record.id)!;
        const parentId = parents.get(record.id);
        const parent = parentId ? this.entities.get(parentId)! : null;
        if (parent && entity.parent !== parent) {
          this.pendingEntities.add(record.id);
          parent.addChild(entity);
        } else if (!parent && (entity.parent || entity.scene !== this.scene || !entity._isRoot)) {
          this.pendingEntities.add(record.id);
          this.scene.addRootEntity(entity);
        }
      }
      if (
        recovering ||
        (changes ? changes.rootsChanged : !same(source.scene.rootEntities, this.previous.scene.rootEntities)) ||
        (!prepared && source.scene.rootEntities.some((id) => replacedEntities.has(id)))
      ) {
        source.scene.rootEntities.forEach((id, index) => {
          this.entities.get(id)!.siblingIndex = index;
        });
      }
      for (const record of entityRecords) {
        if (
          !same(record.children, priorEntity(record.id)?.children) ||
          record.children?.some((id) => replacedEntities.has(id))
        ) {
          record.children?.forEach((id, index) => {
            this.entities.get(id)!.siblingIndex = index;
          });
        }
      }
      const removedEntities = changes
        ? this.inLiveOrder(changes.removedEntities, this.entities)
        : [...this.entities.keys()].filter((id) => !nextRecords.entities.has(id));
      for (const id of removedEntities) {
        const entity = this.entities.get(id);
        if (entity) {
          this.pendingEntities.add(id);
          this.sourceIds.delete(entity);
          entity.destroy();
          this.unobserveBinding(entity);
          this.entities.delete(id);
        }
      }
    } catch (error) {
      applyFailed = true;
      throw error;
    } finally {
      let cleanupFailure: { error: unknown } | undefined;
      for (const entity of retiredRoots) {
        try {
          if (!entity.destroyed) entity.destroy();
        } catch (error) {
          cleanupFailure ??= { error };
        }
      }
      for (const [entity, active] of resume) {
        try {
          if (!entity.destroyed) entity.isActive = active;
        } catch (error) {
          cleanupFailure ??= { error };
        }
      }
      if (!applyFailed && cleanupFailure) throw cleanupFailure.error;
    }
    if (changes) {
      for (const record of entityRecords) this.sourceIds.set(this.entities.get(record.id)!, record.id);
      for (const record of componentRecords) {
        const component = this.components.get(record.id)!;
        this.sourceIds.set(component, record.id);
        this.componentIdentities.set(component, {
          scene: this.path,
          entityId: owners.get(record.id)!,
          id: record.id,
          type: record.type
        });
      }
    } else {
      this.instances = new RuntimeInstanceIdentities(source, this.path, pack, (id) => this.entities.get(id));
      this.indexIdentities(source);
    }
    // Awaited setters and hooks can mutate an unrelated binding after the
    // plan guard. Only bindings observed changing need rechecking.
    const hasSceneInstances = prepared ? this.hasSceneInstances : source.entities.some((record) => record.instance);
    if (
      !hasSceneInstances &&
      !(classRevision === Loader._bindingRevision
        ? this.dirtyBindingsMatch(nextRecords, pack)
        : this.sceneBindingsMatch(nextRecords, pack))
    )
      throw new Error("Scene bindings changed during activation");
    this.records = nextRecords;
    this.previous = source;
    this.previousRuntime = runtime;
    this.previousMembers = members;
    this.assetChanges.accept(pack);
    this.appliedInputs = inputSnapshot;
    this.appliedSceneContent = pack.contents[this.path] as string;
    this.needsResync = false;
    this.pendingEntities.clear();
    this.pendingActivity.clear();
    this.pendingComponents.clear();
    this.pendingSceneGroups.clear();
    this.dirtyBindings.clear();
    this.bindingClassRevision = Loader._bindingRevision;
    this.hasSceneInstances = hasSceneInstances;
  }

  private bindingsUnchanged(pack: RuntimeProjectPackage): boolean {
    if (!this.hasSceneInstances && this.bindingClassRevision === Loader._bindingRevision)
      return this.dirtyBindingsMatch(this.records, pack);
    if (!this.sceneBindingsMatch(this.records, pack)) return false;
    if (!this.instances.entities.size && !this.instances.components.size) return true;
    // Preserve live Prefab identity refresh semantics if runtime code changes its tree.
    try {
      const instances = new RuntimeInstanceIdentities(this.previous, this.path, pack, (id) => this.entities.get(id));
      for (const [id, entity] of instances.entities) if (entity !== this.instances.entities.get(id)) return false;
      for (const [id, component] of instances.components)
        if (component !== this.instances.components.get(id)) return false;
      return true;
    } catch {
      // The normal activation path owns failure diagnostics and resynchronization.
      return false;
    }
  }

  private dirtyBindingsMatch(records: RuntimeSceneRecords, pack: RuntimeProjectPackage): boolean {
    for (const object of this.dirtyBindings) {
      const id = this.sourceIds.get(object);
      if (id === undefined) continue;
      if (object instanceof Entity) {
        if (this.entities.get(id) === object && !this.entityBindingMatches(id, object, records)) return false;
      } else if (
        this.components.get(id) === object &&
        !this.componentBindingMatches(id, object as Component, records, pack)
      )
        return false;
    }
    return true;
  }

  private sceneBindingsMatch(records: RuntimeSceneRecords, pack: RuntimeProjectPackage): boolean {
    for (const id of records.entities.keys()) {
      const entity = this.entities.get(id);
      if (!entity || !this.entityBindingMatches(id, entity, records)) return false;
    }
    for (const id of records.components.keys()) {
      const component = this.components.get(id);
      if (!component || !this.componentBindingMatches(id, component, records, pack)) return false;
    }
    return true;
  }

  private entityBindingMatches(id: string, entity: Entity, records: RuntimeSceneRecords): boolean {
    const parent = records.parents.get(id);
    return (
      !entity.destroyed &&
      !entity.pendingDestroy &&
      entity.scene === this.scene &&
      entity.parent === (parent === undefined ? null : this.entities.get(parent)) &&
      (parent !== undefined || entity._isRoot)
    );
  }

  private componentBindingMatches(
    id: string,
    component: Component,
    records: RuntimeSceneRecords,
    pack: RuntimeProjectPackage
  ): boolean {
    const source = records.components.get(id);
    const owner = records.owners.get(id);
    return (
      !!source &&
      owner !== undefined &&
      !component.destroyed &&
      !component.pendingDestroy &&
      component.entity === this.entities.get(owner) &&
      component.constructor === this.componentClass(source, pack)
    );
  }

  private source(pack: RuntimeProjectPackage): GalaceanSourceSceneFile {
    const content = pack.contents[this.path];
    if (typeof content !== "string") throw new Error(`Missing Scene source '${this.path}'`);
    const source = JSON.parse(content);
    if (!source.asset || !source.scene) throw new Error("Projection requires editable Scene source");
    return source;
  }
  private componentClass(component: GalaceanSourceComponentSchema, pack: RuntimeProjectPackage): ComponentClass {
    let name = component.type;
    if (name === "Script") {
      const ref = component.script?.$ref;
      const file = pack.project.files.find((file) => file.virtualPath === ref);
      if (!file) throw new Error(`Unregistered Script '${ref}'`);
      name = file.virtualPath;
    }
    const type = Loader.getClass(name);
    if (!type || !(type.prototype instanceof Component)) throw new Error(`Unregistered component class '${name}'`);
    return type as ComponentClass;
  }
}
