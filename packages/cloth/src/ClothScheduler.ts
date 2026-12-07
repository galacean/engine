import {
  BoundingBox,
  Buffer,
  ColliderShape,
  ContentRestorer,
  DisorderedArray,
  DynamicCollider,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Scene,
  SetDataOptions
} from "@galacean/engine";
import type { Cloth } from "./Cloth";
import { BoundPin, SceneCollider } from "./ClothAbi";
import { ClothSimFrame } from "./ClothFrame";
import {
  BatchKernel,
  ClothMemory,
  ClothRuntime,
  FabricKernel,
  getBatchKernel,
  getExtendedKernel
} from "./ClothRuntime";
import { ClothTopology } from "./TopologyBaker";

export interface ClothStepOwner {
  readonly interCollisionFilter: ((other: Cloth) => boolean) | null;
  _onPreRenderUpdate(deltaTime: number): void;
  _finishStep(surface: ClothSurface, count: number, consumed: number, created: boolean, dt?: number): void;
}

export type PreparedSurface = {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothTopology;
  pins?: BoundPin[];
};

export type ClothBatch = { kernel: BatchKernel; surfaces: ClothSurface[]; handle: number; consumed: number };

export interface SharedFabricEntry {
  readonly kernel: FabricKernel;
  readonly key: string;
  readonly handle: number;
  readonly winding: number;
  readonly scaleKey: string;
  refCount: number;
}

const fabricCaches = new WeakMap<WebAssembly.Memory, Map<string, SharedFabricEntry>>();
const meshIds = new WeakMap<ModelMesh, number>();
let nextMeshId = 1;

/** Returns an identity-stable ID per ModelMesh for shared ClothFabric keying. */
export function getMeshId(mesh: ModelMesh): number {
  let id = meshIds.get(mesh);
  if (id === undefined) {
    id = nextMeshId++;
    meshIds.set(mesh, id);
  }
  return id;
}

/** Returns the per-WASM-memory shared ClothFabric map. */
export function getFabricCache(kernel: FabricKernel): Map<string, SharedFabricEntry> {
  let cache = fabricCaches.get(kernel.memory);
  if (!cache) {
    cache = new Map();
    fabricCaches.set(kernel.memory, cache);
  }
  return cache;
}

export function retainFabric(entry: SharedFabricEntry): SharedFabricEntry {
  entry.refCount++;
  return entry;
}

export function releaseFabric(entry: SharedFabricEntry): void {
  if (--entry.refCount > 0) return;
  const cache = fabricCaches.get(entry.kernel.memory);
  if (cache?.get(entry.key) === entry) cache.delete(entry.key);
  entry.kernel.cloth_fabric_destroy(entry.handle);
}

/** Restores the exclusive stream directly from the current solver output, including during culling sleep. */
export class ClothSurface extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderCapacity = 0;
  convexPlaneCapacity = 0;
  hasConvexColliders = false;
  heightfieldCapacity = 0;
  meshColliderCapacity = 0;
  couplingColliderCapacity = 0;
  couplingPinCapacity = 0;
  selfMaskCapacity = 0;
  hasSelfMask = false;
  hasPhase6Colliders = false;
  hasDynamicCoupling = false;
  colliderBodies: (DynamicCollider | null)[] = [];
  zoneCapacity = 0;
  pinCapacity = 0;
  sharedFabric: SharedFabricEntry | null = null;
  tetherKey = "";
  colliderOwners: SceneCollider[] = [];
  colliderSources: (ColliderShape | Entity | null)[] = [];
  reference: Entity | null = null;
  inertiaActive = false;
  targets: number[] = [];
  skinMatrices: Matrix[] = [];
  cullObservedFrame = -1;
  restArea = 0;
  /** Remaining motion to simulate before culling can suspend the solver, or null while asleep. */
  wakeRemaining: number | null = 0;
  stillAsleep = false;
  winding = 1;
  batch: ClothBatch | null = null;
  localSpace = false;
  simFrame: ClothSimFrame | null = null;
  prevSimFrame: ClothSimFrame | null = null;

  constructor(
    buffer: Buffer,
    readonly owner: ClothStepOwner,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    readonly proxyMesh: ModelMesh | null,
    readonly topology: ClothTopology,
    readonly render: ClothTopology
  ) {
    super(buffer);
  }

  leaveBatch(): void {
    const group = this.batch;
    if (!group) return;
    for (const surface of group.surfaces) surface.batch = null;
    if (group.handle) group.kernel.cloth_batch4_destroy(group.handle);
  }

  override restoreContent(): void {
    this.resource.setData(this.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }

  publish(): void {
    this.restoreContent();
    const bounds = this.memory.views.bounds;
    this.bounds.min.copyFromArray(bounds);
    this.bounds.max.copyFromArray(bounds, 3);
    this.renderer._setRenderOverride(this.primitive, this.bounds, this.winding < 0);
    this.renderer._markOverrideBoundsDirty();
  }
}

const sceneCloths = new WeakMap<Scene, SceneCloths>();

/** Visits components in the manager's add/remove order and only combines consecutive independent surfaces. */
export class SceneCloths {
  readonly members = new DisorderedArray<ClothStepOwner>();
  private readonly _pending = new Array<ClothSurface>(4);
  private readonly _interSurfaces: ClothSurface[] = [];
  private readonly _interDistances: number[] = [];
  private readonly _interStiffnesses: number[] = [];
  private readonly _interGroups: number[] = [];
  private readonly _interDirty: boolean[] = [];
  private readonly _visit = (owner: ClothStepOwner) => owner._onPreRenderUpdate(this._dt);
  private _count = 0;
  private _interCount = 0;
  private _colliders = 0;
  private _dt = 0;

  constructor(private readonly _scene: Scene) {}

  remove(owner: ClothStepOwner): void {
    this.members.delete(owner);
    if (!this.members.length) this._unregister();
  }

  _onPreRenderUpdate(dt: number): void {
    this._dt = dt;
    this._interCount = 0;
    try {
      this.members.forEach(this._visit);
    } finally {
      this.flush();
      this._solveInterCollision();
      if (!this.members.length) this._unregister();
    }
  }

  submitInterCollision(surface: ClothSurface, distance: number, stiffness: number, group: number): void {
    const idx = this._interCount++;
    this._interSurfaces[idx] = surface;
    this._interDistances[idx] = distance;
    this._interStiffnesses[idx] = stiffness;
    this._interGroups[idx] = group;
    this._interDirty[idx] = false;
  }

  private _solveInterCollision(): void {
    const n = this._interCount;
    this._interCount = 0;
    if (!n) return;
    const surfaces = this._interSurfaces;
    try {
      if (n < 2) return;
      const ext = getExtendedKernel(ClothRuntime._api);
      if (!ext) return;
      const distances = this._interDistances;
      const stiffnesses = this._interStiffnesses;
      const groups = this._interGroups;
      const dirty = this._interDirty;
      for (let i = 0; i < n - 1; i++) {
        const a = surfaces[i];
        const aMin = a.bounds.min;
        const aMax = a.bounds.max;
        const groupA = groups[i];
        const distA = distances[i];
        const stiffA = stiffnesses[i];
        for (let j = i + 1; j < n; j++) {
          if (groupA !== groups[j]) continue;
          const d = 0.5 * (distA + distances[j]);
          const s = Math.min(stiffA, stiffnesses[j]);
          if (!(d > 0) || !(s > 0)) continue;
          const b = surfaces[j];
          const fA = a.owner.interCollisionFilter;
          const fB = b.owner.interCollisionFilter;
          if ((fA && !fA(b.owner as Cloth)) || (fB && !fB(a.owner as Cloth))) continue;
          const bMin = b.bounds.min;
          const bMax = b.bounds.max;
          if (
            aMax.x + d < bMin.x ||
            bMax.x + d < aMin.x ||
            aMax.y + d < bMin.y ||
            bMax.y + d < aMin.y ||
            aMax.z + d < bMin.z ||
            bMax.z + d < aMin.z
          ) {
            continue;
          }
          if (ext.cloth_inter_collide(a.memory.handle, b.memory.handle, d, s) !== 0) {
            a.stillAsleep = false;
            b.stillAsleep = false;
            dirty[i] = true;
            dirty[j] = true;
          }
        }
      }
      for (let i = 0; i < n; i++) {
        if (dirty[i]) surfaces[i].publish();
      }
    } finally {
      for (let i = 0; i < n; i++) surfaces[i] = null!;
    }
  }

  private _unregister(): void {
    this._scene._componentsManager._removePreRenderUpdate(this);
    sceneCloths.delete(this._scene);
  }

  before(binding: PreparedSurface | null, renderer: MeshRenderer | null): void {
    // A new binding can release the old override. Another cloth on the same
    // renderer must see its predecessor's upload and bounds before it samples.
    for (let i = 0; i < this._count; i++) {
      const previous = this._pending[i].renderer;
      if (previous === renderer || previous === binding?.renderer) {
        this.flush();
        return;
      }
    }
  }

  submit(surface: ClothSurface, colliders: number): void {
    const pending = this._pending;
    if (this._count) {
      const first = pending[0];
      if (
        surface.mesh !== first.mesh ||
        surface.proxyMesh !== first.proxyMesh ||
        surface.targets.length !== first.targets.length ||
        colliders !== this._colliders
      )
        this.flush();
    }
    this._colliders = colliders;
    pending[this._count++] = surface;
    if (this._count === 4) this.flush();
  }

  flush(): void {
    const n = this._count;
    if (!n) return;
    this._count = 0;
    const surfaces = this._pending,
      api = ClothRuntime._api,
      count = this._colliders;
    try {
      const group = n === 4 ? this._getBatch(getBatchKernel(api)!) : null;
      if (group?.handle) {
        group.kernel.cloth_batch4_step(group.handle, this._dt, 0, count, surfaces[0].targets.length, 0);
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          surface.owner._finishStep(surface, count, surface.memory.views.floats[group.consumed + i], false, this._dt);
        }
      } else {
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          if (!group) surface.leaveBatch();
          const consumed = api.cloth_step(surface.memory.handle, this._dt, 0, count, surface.targets.length, 0);
          surface.owner._finishStep(surface, count, consumed, false, this._dt);
        }
      }
    } finally {
      for (let i = 0; i < n; i++) surfaces[i] = null!;
    }
  }

  private _getBatch(kernel: BatchKernel): ClothBatch {
    const [a, b, c, d] = this._pending;
    const current = a.batch;
    if (current) {
      const lanes = current.surfaces;
      if (lanes[0] === a && lanes[1] === b && lanes[2] === c && lanes[3] === d) return current;
    }
    for (const surface of this._pending) surface.leaveBatch();
    const handle = kernel.cloth_batch4_create(
      a.memory.handle,
      b.memory.handle,
      c.memory.handle,
      d.memory.handle,
      a.targets.length
    );
    // Remember rejected quartets until their membership or baked configuration changes.
    const group = {
      kernel,
      surfaces: [a, b, c, d],
      handle,
      consumed: handle ? kernel.cloth_batch4_consumed(handle) >>> 2 : 0
    };
    for (const surface of group.surfaces) surface.batch = group;
    return group;
  }
}

export function registerSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  let members = sceneCloths.get(scene);
  if (!members) {
    members = new SceneCloths(scene);
    sceneCloths.set(scene, members);
    scene._componentsManager._addPreRenderUpdate(members);
  }
  members.members.add(owner);
}

export function unregisterSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  sceneCloths.get(scene)!.remove(owner);
}

export function getActiveSceneBatcher(scene: Scene): SceneCloths | undefined {
  const members = sceneCloths.get(scene);
  return members && members.members.length >= 4 && members.members.isLopping ? members : undefined;
}

export function submitSceneInterCollision(
  scene: Scene,
  surface: ClothSurface,
  distance: number,
  stiffness: number,
  group: number
): void {
  const members = sceneCloths.get(scene);
  if (members?.members.isLopping) members.submitInterCollision(surface, distance, stiffness, group);
}
