import {
  BoundingBox,
  Buffer,
  ColliderShape,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Scene,
  SetDataOptions,
  SkinnedMeshRenderer,
  Vector3
} from "@galacean/engine";
import {
  BoundPin,
  ClothParamsSource,
  ClothSlot,
  ClothStride,
  ClothTargetSamples,
  SceneCollider,
  advanceHistory,
  countColliderCapacity,
  resolveReferenceEntity,
  resolveSkinnedTargets,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeColliders,
  writeParams,
  writeRestPose,
  writeTargetConfigs,
  writeZones
} from "./ClothAbi";
import type { ClothGpuAtlas, GpuDirectTile } from "./ClothGpuAtlas";
import { ClothGpuContext } from "./ClothGpuContext";
import { ClothGpuProxyHandle, getProxyBatcher } from "./ClothGpuProxyBaker";
import type { DirectAtlasKey, SharedMeshTopology } from "./ClothGpuTopology";
import { BatchKernel, ClothMemory, ClothRuntime, getBatchKernel } from "./ClothRuntime";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bakeTethers } from "./TopologyBaker";

export type ClothBackendKind = "cpu-wasm" | "gpu-proxy" | "gpu-direct";

export interface ClothStepParams extends ClothParamsSource {
  readonly scene?: Scene | null;
  readonly colliders: readonly SceneCollider[];
  readonly windZones: readonly ClothWindZone[];
  readonly inertiaReference: Entity | null;
}

export interface ClothStepOwner {
  _onPreRenderUpdate(deltaTime: number): void;
  _matchesGpuDirectBatch(mesh: ModelMesh, weld: boolean, scaleKey: string): boolean;
  _promoteToGpuDirect(
    mesh: ModelMesh,
    weld: boolean,
    scaleKey: string,
    ctx: ClothGpuContext,
    shared: SharedMeshTopology,
    scene: ClothSceneQueue
  ): void;
}

export interface ClothStepSurface {
  readonly resource: Buffer;
  readonly owner: ClothStepOwner;
  readonly primitive: Primitive;
  readonly renderer: MeshRenderer;
  readonly mesh: ModelMesh;
  readonly proxyMesh: ModelMesh | null;
  readonly topology: ClothTopology;
  readonly render: ClothTopology;
  readonly pins: BoundPin[];
  readonly backend: ClothSolverBackend;
}

export interface ClothSceneQueue {
  readonly canBatch4: boolean;
  flushCpuBatch(): void;
  submitCpu(surface: ClothStepSurface, colliders: number): void;
  queueProxyBake(surface: ClothStepSurface): void;
  submitGpuDirect(surface: ClothStepSurface, forceBake: boolean): void;
  detachGpuDirect(handle: GpuDirectTile): void;
  attachGpuDirect(handle: GpuDirectTile, ctx: ClothGpuContext): ClothGpuAtlas;
  hasGpuDirectAtlas(key: DirectAtlasKey): boolean;
  getSharedTopology(key: DirectAtlasKey): SharedMeshTopology | undefined;
  countDirectCandidates(mesh: ModelMesh, weld: boolean, scaleKey: string): number;
  promoteEligibleCpuCloths(
    mesh: ModelMesh,
    weld: boolean,
    scaleKey: string,
    ctx: ClothGpuContext,
    shared: SharedMeshTopology
  ): void;
}

export type ClothBatch = {
  kernel: BatchKernel;
  surfaces: ClothStepSurface[];
  handle: number;
  consumed: number;
};

/** Unified internal simulation backend contract implemented by CPU/Proxy WASM and WebGL2 GPU solvers. */
export interface ClothSolverBackend {
  readonly kind: ClothBackendKind;
  readonly bounds: BoundingBox;
  targets: number[];
  winding: number;
  readLiveVertexPosition(vertexIndex: number, buffer: Buffer, render: ClothTopology, out: Vector3): boolean;
  configurePins(pins: BoundPin[]): void;
  configureSkinnedTargets(renderer: MeshRenderer, config: ClothTargetSamples | null, pins: readonly BoundPin[]): void;
  resetRest(renderer: MeshRenderer, params: ClothStepParams, pins: BoundPin[]): void;
  resetAndPublish(surface: ClothStepSurface, params: ClothStepParams): void;
  updateTethers(pins: readonly BoundPin[]): void;
  samplePins(snap: boolean, pins: BoundPin[]): boolean;
  sampleTargets(renderer: MeshRenderer, snap: boolean): boolean;
  sampleReference(params: ClothStepParams, renderer: MeshRenderer): boolean;
  clearInertia(params: ClothStepParams, renderer: MeshRenderer, pins: BoundPin[], snapAnchors: boolean): void;
  step(
    surface: ClothStepSurface,
    params: ClothStepParams,
    deltaTime: number,
    created: boolean,
    scene: ClothSceneQueue | undefined
  ): void;
  restoreContent(surface: ClothStepSurface): void;
  publish(surface: ClothStepSurface, scene?: ClothSceneQueue): void;
  destroy(scene?: ClothSceneQueue): void;
}

/** CPU WASM XPBD solver backend (optionally paired with a GPU Transform Feedback proxy surface baker). */
export class CpuClothBackend implements ClothSolverBackend {
  readonly kind: "cpu-wasm" | "gpu-proxy";
  readonly bounds = new BoundingBox();
  readonly colliderOwners: SceneCollider[] = [];
  readonly colliderShapes: (ColliderShape | null)[] = [];
  readonly skinMatrices: Matrix[] = [];
  targets: number[] = [];
  winding = 1;
  colliderCapacity = 0;
  zoneCapacity = 0;
  reference: Entity | null = null;
  batch: ClothBatch | null = null;

  constructor(
    readonly memory: ClothMemory,
    readonly topology: ClothTopology,
    readonly render: ClothTopology,
    readonly isProxy: boolean,
    readonly gpuCtx: ClothGpuContext | null,
    readonly gpuProxy: ClothGpuProxyHandle | null
  ) {
    this.kind = gpuProxy ? "gpu-proxy" : "cpu-wasm";
  }

  readLiveVertexPosition(vertexIndex: number, _buffer: Buffer, render: ClothTopology, out: Vector3): boolean {
    if (this.gpuProxy) return false;
    const stride = render.tangents ? 10 : 6;
    out.copyFromArray(this.memory.views.vertices, vertexIndex * stride);
    return true;
  }

  leaveBatch(): void {
    const group = this.batch;
    if (!group) return;
    for (let i = 0; i < group.surfaces.length; i++) {
      const b = group.surfaces[i].backend;
      if (b instanceof CpuClothBackend) b.batch = null;
    }
    if (group.handle) group.kernel.cloth_batch4_destroy(group.handle);
  }

  configurePins(): void {}

  configureSkinnedTargets(renderer: MeshRenderer, config: ClothTargetSamples | null, pins: readonly BoundPin[]): void {
    this.leaveBatch();
    const { targets } = resolveSkinnedTargets(renderer, this.topology, config, pins);
    this.targets = targets;
    if (!targets.length || !config) return;
    ClothRuntime._api.cloth_reserve(this.memory.handle, 0, targets.length, 0);
    writeTargetConfigs(this.memory.views, targets, this.topology.renderMap, config);
  }

  resetRest(renderer: MeshRenderer, params: ClothStepParams, pins: BoundPin[]): void {
    this.leaveBatch();
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    this.winding = restWorld.determinant() < 0 ? -1 : 1;
    this.gpuProxy?.rebuildRest(this.render, this.topology, restWorld, this.winding);
    writeRestPose(
      this.memory.views,
      this.topology,
      this.render,
      skin,
      this.skinMatrices,
      restWorld,
      this.winding,
      this.isProxy && !this.gpuProxy
    );
    writeParams(this.memory.views, params, !!this.reference);
    ClothRuntime._api.cloth_reset(this.memory.handle, this.winding);
    this.colliderOwners.length = this.colliderShapes.length = 0;
    this.reference = null;
    this.sampleReference(params, renderer);
    this.sampleTargets(renderer, true);
    this.updateTethers(pins);
    samplePins(this.memory.views, pins, true);
  }

  resetAndPublish(surface: ClothStepSurface, params: ClothStepParams): void {
    this.resetRest(surface.renderer, params, surface.pins);
    this.publish(surface);
  }

  updateTethers(pins: readonly BoundPin[]): void {
    const { words, floats, addresses } = this.memory.views;
    const count = this.topology.localPositions.length / 3;
    const start = addresses[ClothSlot.StretchEdges] >>> 2;
    const edges = words.subarray(start, start + this.topology.stretch.length);
    const sources: number[] = [];
    for (let i = 0, n = pins.length; i < n; i++) {
      if (pins[i].weight === 1) sources.push(pins[i].particle);
    }
    for (let i = 0; i < this.targets.length; i++) {
      const offset = (addresses[ClothSlot.Targets] >>> 2) + ClothStride.Target * i;
      if (floats[offset + 1] === 0) sources.push(words[offset]);
    }
    const restStart = addresses[ClothSlot.Rest] >>> 2;
    const rest = floats.subarray(restStart, restStart + count * 3);
    bakeTethers(
      rest,
      edges,
      sources,
      words.subarray(addresses[ClothSlot.Anchors] >>> 2, (addresses[ClothSlot.Anchors] >>> 2) + count),
      floats.subarray(addresses[ClothSlot.TetherLengths] >>> 2, (addresses[ClothSlot.TetherLengths] >>> 2) + count)
    );
  }

  samplePins(snap: boolean, pins: BoundPin[]): boolean {
    return samplePins(this.memory.views, pins, snap);
  }

  sampleTargets(renderer: MeshRenderer, snap: boolean): boolean {
    if (!this.targets.length) return false;
    const skin = (renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    return sampleTargets(this.memory.views, this.targets, this.topology, skin, this.skinMatrices, snap);
  }

  sampleReference(params: ClothStepParams, renderer: MeshRenderer): boolean {
    const ref = resolveReferenceEntity(params.inertiaScale, params.inertiaReference, renderer);
    if (!ref) {
      this.reference = null;
      return false;
    }
    const same = this.reference === ref;
    if (!same) this.reference = ref;
    return sampleReferencePose(this.memory.views, ref, same);
  }

  clearInertia(params: ClothStepParams, renderer: MeshRenderer, pins: BoundPin[], snapAnchors: boolean): void {
    this.leaveBatch();
    ClothRuntime._api.cloth_clear_inertia(this.memory.handle);
    this.colliderOwners.length = this.colliderShapes.length = 0;
    this.reference = null;
    if (snapAnchors) {
      this.sampleReference(params, renderer);
      this.sampleTargets(renderer, true);
      samplePins(this.memory.views, pins, true);
    }
  }

  step(
    surface: ClothStepSurface,
    params: ClothStepParams,
    deltaTime: number,
    created: boolean,
    scene: ClothSceneQueue | undefined
  ): void {
    const count = this._sampleColliders(params.colliders, params.scene!);
    const zones = this._sampleZones(params.windZones, params.scene!);
    writeParams(this.memory.views, params, !!this.reference);
    if (
      scene &&
      scene.canBatch4 &&
      !created &&
      this.isProxy &&
      (this.gpuProxy || !this.render.tangents) &&
      !surface.pins.length &&
      !zones &&
      !params.drag &&
      !params.lift &&
      !this.reference &&
      getBatchKernel(ClothRuntime._api)
    ) {
      scene.submitCpu(surface, count);
      return;
    }
    scene?.flushCpuBatch();
    this.leaveBatch();
    const consumed = ClothRuntime._api.cloth_step(
      this.memory.handle,
      deltaTime,
      surface.pins.length,
      count,
      this.targets.length,
      zones
    );
    this.finishStep(surface, count, consumed, created, scene);
  }

  finishStep(
    surface: ClothStepSurface,
    count: number,
    consumed: number,
    created: boolean,
    scene: ClothSceneQueue | undefined
  ): void {
    if (consumed > 0) {
      advanceHistory(this.memory.views, !!this.reference, surface.pins.length, this.targets.length, count, consumed);
      this.publish(surface, scene);
    } else if (created) {
      this.publish(surface, scene);
    }
  }

  restoreContent(surface: ClothStepSurface): void {
    if (this.gpuProxy && this.gpuCtx) {
      getProxyBatcher(this.gpuCtx).flush([
        {
          resource: surface.resource,
          winding: this.winding,
          simVertices: this.memory.views.vertices,
          proxy: this.gpuProxy
        }
      ]);
      return;
    }
    surface.resource.setData(this.memory.views.vertices, 0, 0, undefined, SetDataOptions.Discard);
  }

  publish(surface: ClothStepSurface, scene?: ClothSceneQueue): void {
    const bounds = this.memory.views.bounds;
    if (this.gpuProxy) {
      const pad = this.gpuProxy.padding;
      this.bounds.min.set(bounds[0] - pad, bounds[1] - pad, bounds[2] - pad);
      this.bounds.max.set(bounds[3] + pad, bounds[4] + pad, bounds[5] + pad);
      surface.renderer._setRenderOverride(surface.primitive, this.bounds, this.winding < 0);
      surface.renderer._markOverrideBoundsDirty();
      if (scene) scene.queueProxyBake(surface);
      else this.restoreContent(surface);
      return;
    }

    this.restoreContent(surface);
    this.bounds.min.copyFromArray(bounds);
    this.bounds.max.copyFromArray(bounds, 3);
    surface.renderer._setRenderOverride(surface.primitive, this.bounds, this.winding < 0);
    surface.renderer._markOverrideBoundsDirty();
  }

  /** Extract current world-space particle positions (XYZ) into `out` for CPU -> GPU-Direct promotion. */
  extractLiveParticlePositions(out: Float32Array): void {
    const vertices = this.memory.views.vertices;
    const renderMap = this.render.renderMap;
    const stride = this.render.tangents ? 10 : 6;
    for (let v = 0, n = renderMap.length; v < n; v++) {
      const p = renderMap[v] * 3;
      const src = v * stride;
      out[p] = vertices[src];
      out[p + 1] = vertices[src + 1];
      out[p + 2] = vertices[src + 2];
    }
  }

  destroy(): void {
    this.leaveBatch();
    this.gpuProxy?.destroy();
    ClothRuntime._api.cloth_destroy(this.memory.handle);
  }

  private _sampleColliders(owners: readonly SceneCollider[], scene: Scene): number {
    const cap = countColliderCapacity(owners);
    if (cap > this.colliderCapacity) {
      this.leaveBatch();
      ClothRuntime._api.cloth_reserve(this.memory.handle, cap, 0, 0);
      this.colliderCapacity = cap;
    }
    return writeColliders(this.memory.views, owners, scene, this.colliderOwners, this.colliderShapes);
  }

  private _sampleZones(windZones: readonly ClothWindZone[], scene: Scene): number {
    if (!windZones.length) return 0;
    if (this.zoneCapacity < windZones.length) {
      this.leaveBatch();
      this.zoneCapacity = windZones.length;
      ClothRuntime._api.cloth_reserve(this.memory.handle, 0, 0, this.zoneCapacity);
    }
    return writeZones(this.memory.views, windZones, scene);
  }
}
