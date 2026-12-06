import {
  BoundingBox,
  Buffer,
  ColliderShape,
  ContentRestorer,
  DisorderedArray,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Scene,
  SetDataOptions
} from "@galacean/engine";
import { BoundPin, SceneCollider } from "./ClothAbi";
import { ClothGpuContext } from "./ClothGpuContext";
import { ClothGpuProxyBatcher, ClothGpuProxyHandle, getProxyBatcher } from "./ClothGpuProxyBaker";
import { ClothGpuAtlas, ClothGpuDirectHandle, DirectAtlasKey } from "./ClothGpuSolver";
import { BatchKernel, ClothMemory, ClothRuntime, getBatchKernel } from "./ClothRuntime";
import { ClothTopology } from "./TopologyBaker";

export interface ClothStepOwner {
  _onPreRenderUpdate(deltaTime: number): void;
  _finishStep(surface: ClothSurface, count: number, consumed: number, created: boolean): void;
  _matchesGpuDirectBatch(mesh: ModelMesh, weld: boolean, scaleKey: string): boolean;
}

export type PreparedSurface = {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothTopology;
  pins?: BoundPin[];
};

export type ClothBatch = { kernel: BatchKernel; surfaces: ClothSurface[]; handle: number; consumed: number };

/** Restores the exclusive stream directly from CPU memory, GPU proxy TF, or GPU direct atlas. */
export class ClothSurface extends ContentRestorer<Buffer> {
  bounds = new BoundingBox();
  pins: BoundPin[] = [];
  colliderCapacity = 0;
  zoneCapacity = 0;
  colliderOwners: SceneCollider[] = [];
  colliderShapes: (ColliderShape | null)[] = [];
  reference: Entity | null = null;
  targets: number[] = [];
  skinMatrices: Matrix[] = [];
  cullObservedFrame = -1;
  /** Remaining motion to simulate before culling can suspend the solver, or null while asleep. */
  wakeRemaining: number | null = 0;
  winding = 1;
  batch: ClothBatch | null = null;
  gpuCtx: ClothGpuContext | null = null;
  gpuProxy: ClothGpuProxyHandle | null = null;
  gpuDirect: ClothGpuDirectHandle | null = null;

  constructor(
    buffer: Buffer,
    readonly owner: ClothStepOwner,
    readonly primitive: Primitive,
    readonly memory: ClothMemory | null,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
    readonly proxyMesh: ModelMesh | null,
    readonly topology: ClothTopology,
    readonly render: ClothTopology
  ) {
    super(buffer);
  }

  get simVertices(): Float32Array {
    return this.memory!.views.vertices;
  }

  get proxy(): ClothGpuProxyHandle {
    return this.gpuProxy!;
  }

  leaveBatch(): void {
    const group = this.batch;
    if (!group) return;
    for (const surface of group.surfaces) surface.batch = null;
    if (group.handle) group.kernel.cloth_batch4_destroy(group.handle);
  }

  override restoreContent(): void {
    if (this.gpuDirect) {
      this.gpuDirect.atlas?.bakeSurfaces([this as ClothSurface & { gpuDirect: ClothGpuDirectHandle }], false);
      return;
    }
    if (this.gpuProxy && this.gpuCtx) {
      getProxyBatcher(this.gpuCtx).flush([this as ClothSurface & { gpuProxy: ClothGpuProxyHandle }]);
      return;
    }
    this.resource.setData(this.memory!.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }

  publish(scene?: SceneCloths): void {
    if (this.gpuDirect) {
      this.bounds.min.copyFrom(this.gpuDirect.bounds.min);
      this.bounds.max.copyFrom(this.gpuDirect.bounds.max);
      this.renderer._setRenderOverride(this.primitive, this.bounds, this.winding < 0);
      this.renderer._markOverrideBoundsDirty();
      return;
    }

    const memory = this.memory!;
    const bounds = memory.views.bounds;
    if (this.gpuProxy) {
      const pad = this.gpuProxy.padding;
      this.bounds.min.set(bounds[0] - pad, bounds[1] - pad, bounds[2] - pad);
      this.bounds.max.set(bounds[3] + pad, bounds[4] + pad, bounds[5] + pad);
      this.renderer._setRenderOverride(this.primitive, this.bounds, this.winding < 0);
      this.renderer._markOverrideBoundsDirty();
      if (scene) scene.queueProxyBake(this);
      else if (this.gpuCtx)
        getProxyBatcher(this.gpuCtx).flush([this as ClothSurface & { gpuProxy: ClothGpuProxyHandle }]);
      return;
    }

    this.restoreContent();
    this.bounds.min.copyFromArray(bounds);
    this.bounds.max.copyFromArray(bounds, 3);
    this.renderer._setRenderOverride(this.primitive, this.bounds, this.winding < 0);
    this.renderer._markOverrideBoundsDirty();
  }
}

const sceneCloths = new WeakMap<Scene, SceneCloths>();

/** Visits components in add/remove order and batches CPU quartets, GPU direct atlases, and GPU proxy TF bakes. */
export class SceneCloths {
  readonly members = new DisorderedArray<ClothStepOwner>();
  private readonly _pending = new Array<ClothSurface>(4);
  private readonly _pendingProxy: ClothSurface[] = [];
  private readonly _atlases = new Map<string, ClothGpuAtlas[]>();
  private readonly _pendingDirect = new Map<ClothGpuAtlas, { surfaces: ClothSurface[]; forceBake: boolean }>();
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

  countDirectCandidates(mesh: ModelMesh, weld: boolean, scaleKey: string): number {
    const elems = this.members._elements;
    let count = 0;
    for (let i = 0, n = this.members.length; i < n; i++) {
      const owner = elems[i];
      if (owner?._matchesGpuDirectBatch(mesh, weld, scaleKey)) count++;
    }
    return count;
  }

  attachGpuDirect(handle: ClothGpuDirectHandle, ctx: ClothGpuContext): ClothGpuAtlas {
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

  detachGpuDirect(handle: ClothGpuDirectHandle): void {
    const atlas = handle.atlas;
    if (!atlas) return;
    handle.atlas = null;
    atlas.removeHandle(handle);
    const pending = this._pendingDirect.get(atlas);
    if (pending) {
      const idx = pending.surfaces.findIndex((s) => s.gpuDirect === handle);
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

  queueProxyBake(surface: ClothSurface): void {
    this._pendingProxy.push(surface);
  }

  submitGpuDirect(surface: ClothSurface, forceBake: boolean): void {
    const atlas = surface.gpuDirect!.atlas!;
    let entry = this._pendingDirect.get(atlas);
    if (!entry) {
      entry = { surfaces: [], forceBake: false };
      this._pendingDirect.set(atlas, entry);
    }
    entry.surfaces.push(surface);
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
        this.flushCpuBatch();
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
        group.kernel.cloth_batch4_step(group.handle, this._dt, 0, count, surfaces[0].targets.length, 0);
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          surface.owner._finishStep(surface, count, surface.memory!.views.floats[group.consumed + i], false);
        }
      } else {
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          if (!group) surface.leaveBatch();
          const consumed = api.cloth_step(surface.memory!.handle, this._dt, 0, count, surface.targets.length, 0);
          surface.owner._finishStep(surface, count, consumed, false);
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
        atlas.stepAndBake(surfaces as (ClothSurface & { gpuDirect: ClothGpuDirectHandle })[], entry.forceBake);
        for (let i = 0; i < surfaces.length; i++) {
          const s = surfaces[i];
          if (s.gpuDirect!.consumed > 0 || entry.forceBake) s.publish();
        }
      }
      this._pendingDirect.clear();
    }

    if (this._pendingProxy.length) {
      const ctx = this._pendingProxy[0].gpuCtx;
      if (ctx) {
        (this._proxyBatcher ??= getProxyBatcher(ctx)).flush(
          this._pendingProxy as (ClothSurface & { gpuProxy: ClothGpuProxyHandle })[]
        );
      }
      this._pendingProxy.length = 0;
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
      a.memory!.handle,
      b.memory!.handle,
      c.memory!.handle,
      d.memory!.handle,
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

export function getActiveSceneScheduler(scene: Scene): SceneCloths | undefined {
  const members = sceneCloths.get(scene);
  return members && members.members.isLopping ? members : undefined;
}

export function getSceneCloths(scene: Scene | null): SceneCloths | undefined {
  return scene ? sceneCloths.get(scene) : undefined;
}
