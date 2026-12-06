import { Buffer, ContentRestorer, DisorderedArray, MeshRenderer, ModelMesh, Primitive, Scene } from "@galacean/engine";
import { BoundPin } from "./ClothAbi";
import {
  ClothBatch,
  ClothSceneQueue,
  ClothSolverBackend,
  ClothStepOwner,
  ClothStepSurface,
  CpuClothBackend
} from "./ClothBackend";
import { ClothGpuAtlas, GpuDirectTile } from "./ClothGpuAtlas";
import { ClothGpuContext } from "./ClothGpuContext";
import { ClothGpuDirectBackend } from "./ClothGpuDirectBackend";
import { ClothGpuProxyBatcher, GpuProxyBakeTarget, getProxyBatcher } from "./ClothGpuProxyBaker";
import { DirectAtlasKey, SharedMeshTopology } from "./ClothGpuTopology";
import { BatchKernel, ClothRuntime, getBatchKernel } from "./ClothRuntime";
import { ClothTopology } from "./TopologyBaker";

export type PreparedSurface = {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothTopology;
  pins?: BoundPin[];
};

/** Restores the exclusive stream and publishes render overrides through the active backend. */
export class ClothSurface extends ContentRestorer<Buffer> implements ClothStepSurface {
  pins: BoundPin[] = [];
  cullObservedFrame = -1;
  /** Remaining motion to simulate before culling can suspend the solver, or null while asleep. */
  wakeRemaining: number | null = 0;

  private _backend: ClothSolverBackend;

  constructor(
    buffer: Buffer,
    readonly owner: ClothStepOwner,
    readonly primitive: Primitive,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    readonly proxyMesh: ModelMesh | null,
    readonly topology: ClothTopology,
    readonly render: ClothTopology,
    backend: ClothSolverBackend
  ) {
    super(buffer);
    this._backend = backend;
  }

  get backend(): ClothSolverBackend {
    return this._backend;
  }

  replaceBackend(next: ClothSolverBackend): void {
    this._backend = next;
  }

  override restoreContent(): void {
    this._backend.restoreContent(this);
  }

  publish(scene?: SceneCloths): void {
    this._backend.publish(this, scene);
  }
}

const sceneCloths = new WeakMap<Scene, SceneCloths>();

/** Visits components in add/remove order and batches CPU quartets, GPU direct atlases, and GPU proxy TF bakes. */
export class SceneCloths implements ClothSceneQueue {
  readonly members = new DisorderedArray<ClothStepOwner>();
  private readonly _pending = new Array<ClothStepSurface>(4);
  private readonly _pendingProxy: ClothStepSurface[] = [];
  private readonly _proxyTargetScratch: GpuProxyBakeTarget[] = [];
  private readonly _atlases = new Map<string, ClothGpuAtlas[]>();
  private readonly _pendingDirect = new Map<
    ClothGpuAtlas,
    { surfaces: (ClothStepSurface & { backend: ClothGpuDirectBackend })[]; forceBake: boolean }
  >();
  private _proxyBatcher: ClothGpuProxyBatcher | null = null;
  private readonly _visit = (owner: ClothStepOwner) => owner._onPreRenderUpdate(this._dt);
  private _count = 0;
  private _colliders = 0;
  private _dt = 0;

  constructor(private readonly _scene: Scene) {}

  get canBatch4(): boolean {
    return this.members.length >= 4;
  }

  remove(owner: ClothStepOwner): void {
    this.members.delete(owner);
    if (!this.members.length) this._unregister();
  }

  _onPreRenderUpdate(dt: number): void {
    this._dt = dt;
    try {
      this.members.forEach(this._visit);
    } finally {
      this.flush();
      if (!this.members.length) this._unregister();
    }
  }

  private _unregister(): void {
    this._pendingProxy.length = 0;
    this._pendingDirect.clear();
    this._atlases.forEach((list) => {
      for (let i = 0; i < list.length; i++) list[i].destroy();
    });
    this._atlases.clear();
    this._proxyBatcher = null;
    this._scene._componentsManager._removePreRenderUpdate(this);
    sceneCloths.delete(this._scene);
  }

  private _atlasKey(key: DirectAtlasKey): string {
    return `${key.meshId}:${key.weld ? 1 : 0}:${key.hasTangents ? 1 : 0}:${key.scaleKey}`;
  }

  hasGpuDirectAtlas(key: DirectAtlasKey): boolean {
    const list = this._atlases.get(this._atlasKey(key));
    return !!list && list.length > 0;
  }

  getSharedTopology(key: DirectAtlasKey): SharedMeshTopology | undefined {
    return this._atlases.get(this._atlasKey(key))?.[0]?.shared;
  }

  countDirectCandidates(mesh: ModelMesh, weld: boolean, scaleKey: string): number {
    const elems = this.members._elements;
    let count = 0;
    for (let i = 0, n = this.members.length; i < n; i++) {
      const owner = elems[i];
      if (owner?._matchesGpuDirectBatch(mesh, weld, scaleKey)) count++;
    }
    return count;
  }

  promoteEligibleCpuCloths(
    mesh: ModelMesh,
    weld: boolean,
    scaleKey: string,
    ctx: ClothGpuContext,
    shared: SharedMeshTopology
  ): void {
    // Drain any queued CPU quartets first so promotion captures their latest deformed positions.
    this.flushCpuBatch();
    const elems = this.members._elements;
    for (let i = 0, n = this.members.length; i < n; i++) {
      elems[i]?._promoteToGpuDirect(mesh, weld, scaleKey, ctx, shared, this);
    }
  }

  attachGpuDirect(handle: GpuDirectTile, ctx: ClothGpuContext): ClothGpuAtlas {
    const keyStr = this._atlasKey(handle.key);
    let list = this._atlases.get(keyStr);
    if (!list) {
      list = [];
      this._atlases.set(keyStr, list);
    }
    let atlas: ClothGpuAtlas | undefined;
    for (let i = 0; i < list.length; i++) {
      if (list[i].hasCapacity()) {
        atlas = list[i];
        break;
      }
    }
    if (!atlas) {
      atlas = new ClothGpuAtlas(ctx, handle.key, handle.shared);
      list.push(atlas);
    }
    atlas.addHandle(handle);
    return atlas;
  }

  detachGpuDirect(handle: GpuDirectTile): void {
    const atlas = handle.atlas;
    if (!atlas) return;
    handle.atlas = null;
    atlas.removeHandle(handle);
    const pending = this._pendingDirect.get(atlas);
    if (pending) {
      const idx = pending.surfaces.findIndex((s) => s.backend === handle);
      if (idx !== -1) pending.surfaces.splice(idx, 1);
      if (!pending.surfaces.length) this._pendingDirect.delete(atlas);
    }
    if (atlas.activeCount === 0) {
      const keyStr = this._atlasKey(atlas.key);
      const list = this._atlases.get(keyStr);
      if (list) {
        const idx = list.indexOf(atlas);
        if (idx !== -1) list.splice(idx, 1);
        if (!list.length) this._atlases.delete(keyStr);
      }
      atlas.destroy();
    }
  }

  queueProxyBake(surface: ClothStepSurface): void {
    this._pendingProxy.push(surface);
  }

  submitGpuDirect(surface: ClothStepSurface, forceBake: boolean): void {
    const backend = surface.backend;
    if (!(backend instanceof ClothGpuDirectBackend) || !backend.atlas) return;
    const atlas = backend.atlas;
    let entry = this._pendingDirect.get(atlas);
    if (!entry) {
      entry = { surfaces: [], forceBake: false };
      this._pendingDirect.set(atlas, entry);
    }
    entry.surfaces.push(surface as ClothStepSurface & { backend: ClothGpuDirectBackend });
    if (forceBake) entry.forceBake = true;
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
    for (let i = 0; i < this._pendingProxy.length; i++) {
      const previous = this._pendingProxy[i].renderer;
      if (previous === renderer || previous === binding?.renderer) {
        this.flush();
        return;
      }
    }
    if (this._pendingDirect.size) {
      for (const entry of this._pendingDirect.values()) {
        for (let i = 0; i < entry.surfaces.length; i++) {
          const previous = entry.surfaces[i].renderer;
          if (previous === renderer || previous === binding?.renderer) {
            this.flush();
            return;
          }
        }
      }
    }
  }

  submitCpu(surface: ClothStepSurface, colliders: number): void {
    const pending = this._pending;
    if (this._count) {
      const first = pending[0];
      if (
        surface.mesh !== first.mesh ||
        surface.proxyMesh !== first.proxyMesh ||
        surface.backend.targets.length !== first.backend.targets.length ||
        colliders !== this._colliders
      ) {
        this.flushCpuBatch();
      }
    }
    this._colliders = colliders;
    pending[this._count++] = surface;
    if (this._count === 4) this.flushCpuBatch();
  }

  flushCpuBatch(): void {
    const n = this._count;
    if (!n) return;
    this._count = 0;
    const surfaces = this._pending,
      api = ClothRuntime._api,
      count = this._colliders;
    try {
      const group = n === 4 ? this._getBatch(getBatchKernel(api)!) : null;
      if (group?.handle) {
        group.kernel.cloth_batch4_step(group.handle, this._dt, 0, count, surfaces[0].backend.targets.length, 0);
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          const cpu = surface.backend as CpuClothBackend;
          cpu.finishStep(surface, count, cpu.memory.views.floats[group.consumed + i], false, this);
        }
      } else {
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          const cpu = surface.backend as CpuClothBackend;
          if (!group) cpu.leaveBatch();
          const consumed = api.cloth_step(cpu.memory.handle, this._dt, 0, count, cpu.targets.length, 0);
          cpu.finishStep(surface, count, consumed, false, this);
        }
      }
    } finally {
      for (let i = 0; i < n; i++) surfaces[i] = null!;
    }
  }

  flush(): void {
    this.flushCpuBatch();

    if (this._pendingDirect.size) {
      for (const [atlas, entry] of this._pendingDirect) {
        const surfaces = entry.surfaces;
        if (!surfaces.length) continue;
        atlas.stepAndBake(surfaces, entry.forceBake);
        for (let i = 0; i < surfaces.length; i++) {
          const s = surfaces[i];
          if (s.backend.consumed > 0 || entry.forceBake) s.backend.publish(s);
        }
      }
      this._pendingDirect.clear();
    }

    if (this._pendingProxy.length) {
      const ctx = (this._pendingProxy[0].backend as CpuClothBackend).gpuCtx;
      if (ctx) {
        const targets = this._proxyTargetScratch;
        targets.length = 0;
        for (let i = 0, n = this._pendingProxy.length; i < n; i++) {
          const s = this._pendingProxy[i];
          const cpu = s.backend as CpuClothBackend;
          if (cpu.gpuProxy) {
            targets.push({
              resource: s.resource,
              winding: cpu.winding,
              simVertices: cpu.memory.views.vertices,
              proxy: cpu.gpuProxy
            });
          }
        }
        if (targets.length) {
          (this._proxyBatcher ??= getProxyBatcher(ctx)).flush(targets);
        }
        targets.length = 0;
      }
      this._pendingProxy.length = 0;
    }
  }

  private _getBatch(kernel: BatchKernel): ClothBatch {
    const [a, b, c, d] = this._pending;
    const cpuA = a.backend as CpuClothBackend;
    const current = cpuA.batch;
    if (current) {
      const lanes = current.surfaces;
      if (lanes[0] === a && lanes[1] === b && lanes[2] === c && lanes[3] === d) return current;
    }
    for (let i = 0; i < 4; i++) {
      const backend = this._pending[i].backend;
      if (backend instanceof CpuClothBackend) backend.leaveBatch();
    }
    const cpuB = b.backend as CpuClothBackend;
    const cpuC = c.backend as CpuClothBackend;
    const cpuD = d.backend as CpuClothBackend;
    const handle = kernel.cloth_batch4_create(
      cpuA.memory.handle,
      cpuB.memory.handle,
      cpuC.memory.handle,
      cpuD.memory.handle,
      cpuA.targets.length
    );
    // Remember rejected quartets until their membership or baked configuration changes.
    const group: ClothBatch = {
      kernel,
      surfaces: [a, b, c, d],
      handle,
      consumed: handle ? kernel.cloth_batch4_consumed(handle) >>> 2 : 0
    };
    cpuA.batch = cpuB.batch = cpuC.batch = cpuD.batch = group;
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

export function getActiveSceneScheduler(scene: Scene): SceneCloths | undefined {
  const members = sceneCloths.get(scene);
  return members && members.members.isLopping ? members : undefined;
}

export function getSceneCloths(scene: Scene | null): SceneCloths | undefined {
  return scene ? sceneCloths.get(scene) : undefined;
}
