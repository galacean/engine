import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Component,
  DependentMode,
  Entity,
  Matrix,
  MeshRenderer,
  ModelMesh,
  Primitive,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import {
  BoundPin,
  ClothFlags,
  ClothSlot,
  ClothStride,
  SceneCollider,
  advanceHistory,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeColliders,
  writeParams,
  writeRestPose,
  writeSimIdentityProxyBuffers,
  writeTargetConfigs,
  writeTopologyBuffers,
  writeZones
} from "./ClothAbi";
import { ClothGpuContext } from "./ClothGpuContext";
import { ClothGpuProxyHandle, GPU_PROXY_MIN_VERTICES } from "./ClothGpuProxyBaker";
import {
  ClothGpuAtlas,
  ClothGpuDirectHandle,
  DirectAtlasKey,
  GPU_DIRECT_MIN_BATCH_PARTICLES,
  GPU_DIRECT_MIN_PARTICLES,
  computeRestScaleKey
} from "./ClothGpuSolver";
import { ClothMemory, ClothRuntime, getBatchKernel } from "./ClothRuntime";
import {
  ClothSurface,
  PreparedSurface,
  SceneCloths,
  getActiveSceneScheduler,
  getSceneCloths,
  registerSceneCloth,
  unregisterSceneCloth
} from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { bakeTethers, bakeTopology } from "./TopologyBaker";

const _pinReadScratch = new Float32Array(3);

export interface ClothPin {
  /** Simulation mesh vertex index, before welding. */
  vertex: number;
  /** Influence in [0, 1]. A weight of one fixes the particle to the target. */
  weight?: number;
  /** Anchor entity. Defaults to the renderer entity. */
  target?: Entity;
  /** Anchor-local point. Defaults to the current direct vertex or the proxy vertex at rest. */
  localPosition?: Readonly<Vector3>;
}

export type Samples = readonly number[] | Float32Array;
export interface ClothSkinnedConstraints {
  maxDistances?: Samples;
  backstopDistances?: Samples;
  backstopRadii?: Samples;
}
type Weights = Samples | "colorRed" | null;

/** World-space XPBD simulation for an uploaded ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  private static _inverse = new Matrix();

  sleepWhenCulled = true;
  turbulence = 0;
  drag = 0.05;
  lift = 0.02;
  /** Mass per unit rest surface area. */
  surfaceDensity = 0.2;
  damping = 0.05;
  stretchCompliance = 0;
  bendCompliance = 0.002;
  tetherSlack = 0.05;
  collisionMargin = 0.01;
  /** Fixed steps per second. At most 16 steps are taken per rendered frame. */
  solverFrequency = 240;
  inertiaReference: Entity | null = null;
  inertiaScale = 1;

  private _renderer: MeshRenderer | null = null;
  private _proxyMesh: ModelMesh | null = null;
  private _constraints: ClothSkinnedConstraints | null = null;
  private _windZones: ClothWindZone[] = [];
  private _colliders: SceneCollider[] = [];
  private _weldVertices = true;
  private _gravity = new Vector3(0, -9.81, 0);
  private _windVelocity = new Vector3();
  private _pins: ClothPin[] = [];
  private _weights: Weights = null;
  @ignoreClone
  private _binding: PreparedSurface | ClothSurface | null = null;

  /** The explicitly selected renderer, or the sole mesh renderer on this entity. */
  get renderer(): MeshRenderer | null {
    if (this._renderer) return this._renderer;
    if (this._binding && !this._binding.renderer.destroyed) return this._binding.renderer;
    let renderer: MeshRenderer | null = null;
    const components = this.entity._components;
    for (let i = 0, n = components.length; i < n; i++) {
      const component = components[i];
      if (component instanceof MeshRenderer) {
        if (renderer) return null;
        renderer = component;
      }
    }
    return renderer;
  }

  set renderer(value: MeshRenderer | null) {
    if (this._renderer === value) return;
    this._release();
    this._renderer = value;
  }

  get colliders(): readonly SceneCollider[] {
    return this._colliders;
  }

  set colliders(value: readonly SceneCollider[]) {
    this._colliders = value.slice();
  }

  get proxyMesh(): ModelMesh | null {
    return this._proxyMesh;
  }

  set proxyMesh(value: ModelMesh | null) {
    if (value === this._proxyMesh) return;
    this._release();
    if (this._proxyMesh) this._addResourceReferCount(this._proxyMesh, -1);
    this._proxyMesh = value;
    if (value) this._addResourceReferCount(value, 1);
  }

  get windZones(): readonly ClothWindZone[] {
    return this._windZones;
  }

  set windZones(value: readonly ClothWindZone[]) {
    this._windZones = value.slice();
  }

  setSkinnedConstraints(value: ClothSkinnedConstraints | null): void {
    const next = value && {
      maxDistances: value.maxDistances?.slice(),
      backstopDistances: value.backstopDistances?.slice(),
      backstopRadii: value.backstopRadii?.slice()
    };
    const binding = this._binding;
    if (binding && binding.renderer.mesh === binding.mesh) {
      const count = binding.topology.renderMap.length;
      for (const samples of [next?.maxDistances, next?.backstopDistances, next?.backstopRadii])
        if (samples && samples.length !== count)
          throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
    }
    const needsNormals = next?.backstopRadii?.some((r) => r > 0) ?? false;
    if (
      binding instanceof ClothSurface &&
      binding.mesh === binding.renderer.mesh &&
      needsNormals === !!binding.topology.normals
    ) {
      this._configureTargets(binding, next, binding.pins);
      this._updateTethers(binding);
      this._sampleTargets(binding, true);
      binding.wakeRemaining = 1 / this.solverFrequency;
    } else this._release();
    this._constraints = next;
  }

  get weldVertices(): boolean {
    return this._weldVertices;
  }

  set weldVertices(value: boolean) {
    if (this._weldVertices === value) return;
    this._release();
    this._weldVertices = value;
  }

  get gravity(): Vector3 {
    return this._gravity;
  }

  set gravity(value: Vector3) {
    if (this._gravity !== value) this._gravity.copyFrom(value);
  }

  get windVelocity(): Vector3 {
    return this._windVelocity;
  }

  set windVelocity(value: Vector3) {
    if (this._windVelocity !== value) this._windVelocity.copyFrom(value);
  }

  /** Replace anchors. Per-vertex weights also pin vertices without explicit entries to the renderer entity. */
  setPins(pins: readonly ClothPin[], weights: Weights = null): void {
    const owned: ClothPin[] = [];
    for (let i = 0, n = pins.length; i < n; i++) {
      const { vertex, weight, target, localPosition } = pins[i];
      owned.push({ vertex, weight, target, localPosition: localPosition && new Vector3().copyFrom(localPosition) });
    }
    const renderer = this.renderer;
    const binding = !this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null;
    if (binding) {
      const resolved = this._resolvePins(binding, owned, weights);
      if (binding instanceof ClothSurface) this._configureTargets(binding, this._constraints, resolved);
      binding.pins = resolved;
      if (binding instanceof ClothSurface) {
        if (binding.gpuDirect) {
          binding.gpuDirect.configurePins(resolved);
          binding.gpuDirect.samplePins(true);
        }
        this._sampleTargets(binding, true);
        this._updateTethers(binding);
        if (!binding.gpuDirect && binding.memory) samplePins(binding.memory.views, binding.pins, true);
        binding.wakeRemaining = 1 / this.solverFrequency;
      }
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    if (surface.gpuDirect) {
      this._resetRest(surface);
      surface.wakeRemaining = 1 / this.solverFrequency;
      surface.gpuDirect.atlas?.bakeSurfaces([surface as ClothSurface & { gpuDirect: ClothGpuDirectHandle }], false);
      surface.publish();
      return;
    }
    this._resetRest(surface);
    this._updateTethers(surface);
    samplePins(surface.memory!.views, surface.pins, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
    surface.publish();
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return;
    if (surface.gpuDirect) {
      surface.gpuDirect.clearInertia();
      surface.gpuDirect.samplePins(true);
      surface.gpuDirect.sampleSkinnedBones(surface.renderer, true);
      this._sampleReference(surface);
      surface.wakeRemaining = 1 / this.solverFrequency;
      return;
    }
    surface.leaveBatch();
    ClothRuntime._api.cloth_clear_inertia(surface.memory!.handle);
    surface.colliderOwners.length = 0;
    surface.reference = null;
    this._sampleReference(surface);
    this._sampleTargets(surface, true);
    samplePins(surface.memory!.views, surface.pins, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    registerSceneCloth(this.scene!, this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this._release();
    unregisterSceneCloth(this.scene!, this);
  }

  /**
   * @internal
   */
  _matchesGpuDirectBatch(mesh: ModelMesh, weld: boolean, scaleKey: string): boolean {
    if (this._proxyMesh || this._weldVertices !== weld) return false;
    if (this._binding instanceof ClothSurface) {
      const g = this._binding.gpuDirect;
      return !!g && g.key.meshId === mesh.instanceId && g.key.scaleKey === scaleKey;
    }
    const renderer = this.renderer;
    if (
      !renderer ||
      renderer.destroyed ||
      renderer.mesh !== mesh ||
      !renderer.enabled ||
      !renderer.entity.isActiveInHierarchy ||
      renderer.scene !== this.scene
    ) {
      return false;
    }
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    return computeRestScaleKey(restWorld) === scaleKey;
  }

  /**
   * @internal
   */
  _onPreRenderUpdate(deltaTime: number): void {
    const scene = getActiveSceneScheduler(this.scene!);
    const renderer = this._resolveRenderer();
    scene?.before(this._binding, renderer);
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed || renderer.scene !== this.scene) {
      this._release();
      return;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const binding = this._prepare(renderer);
    const created = !(binding instanceof ClothSurface);
    const surface = binding instanceof ClothSurface ? binding : this._createSurface(binding);
    const canRender = this._canRender();
    const frame = this.engine.time.frameCount;
    if (!canRender) surface.cullObservedFrame = -1;
    const neverRenderedCulled =
      renderer._renderFrameCount === undefined &&
      canRender &&
      surface.cullObservedFrame !== -1 &&
      surface.cullObservedFrame < frame;
    const culled = this.sleepWhenCulled && (renderer.isCulled || neverRenderedCulled);
    if (canRender && surface.cullObservedFrame === -1) surface.cullObservedFrame = frame;

    const gpuDirect = surface.gpuDirect;
    if (gpuDirect) {
      const pinsMoved = gpuDirect.samplePins(false);
      const targetsMoved = gpuDirect.sampleSkinnedBones(surface.renderer, false);
      const referenceMoved = this._sampleReference(surface);
      const anchorsMoved = pinsMoved || targetsMoved || referenceMoved;
      if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
        if (surface.wakeRemaining !== null) {
          gpuDirect.clearInertia();
          surface.wakeRemaining = null;
        }
        return;
      }
      gpuDirect.sampleColliders(this._colliders, this.scene!);
      gpuDirect.sampleZones(this._windZones, this.scene!);
      surface.wakeRemaining = Math.max(
        0,
        (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
      );
      gpuDirect.prepareFrame(deltaTime, this);
      if (scene) {
        scene.submitGpuDirect(surface, created);
        return;
      }
      gpuDirect.atlas!.stepAndBake([surface as ClothSurface & { gpuDirect: ClothGpuDirectHandle }], created);
      if (gpuDirect.consumed > 0 || created) surface.publish();
      return;
    }

    const memory = surface.memory!;
    const pinsMoved = samplePins(memory.views, surface.pins, false);
    const targetsMoved = this._sampleTargets(surface, false);
    const referenceMoved = this._sampleReference(surface);
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved;
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        surface.leaveBatch();
        ClothRuntime._api.cloth_clear_inertia(memory.handle);
        surface.wakeRemaining = null;
        surface.colliderOwners.length = 0;
      }
      return;
    }
    const count = this._sampleColliders(surface);
    const zones = this._sampleZones(surface);
    surface.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
    );
    writeParams(memory.views, this, !!surface.reference);
    if (
      scene &&
      scene.canBatch4 &&
      !created &&
      this._proxyMesh &&
      (surface.gpuProxy || !surface.render.tangents) &&
      !surface.pins.length &&
      !zones &&
      !this.drag &&
      !this.lift &&
      !surface.reference &&
      getBatchKernel(ClothRuntime._api)
    ) {
      scene.submit(surface, count);
      return;
    }
    scene?.flushCpuBatch();
    surface.leaveBatch();
    const consumed = ClothRuntime._api.cloth_step(
      memory.handle,
      deltaTime,
      surface.pins.length,
      count,
      surface.targets.length,
      zones
    );
    this._finishStep(surface, count, consumed, created);
  }

  /**
   * @internal
   */
  _finishStep(surface: ClothSurface, count: number, consumed: number, created: boolean): void {
    const scene = this.scene ? getActiveSceneScheduler(this.scene) : undefined;
    if (consumed > 0) {
      advanceHistory(
        surface.memory!.views,
        !!surface.reference,
        surface.pins.length,
        surface.targets.length,
        count,
        consumed
      );
      surface.publish(scene);
    } else if (created) {
      surface.publish(scene);
    }
  }

  protected override _onDestroy(): void {
    this._release();
    this.proxyMesh = null;
    super._onDestroy();
    this._binding = null;
    this._renderer = null;
    this._weights = null;
    this._colliders.length = 0;
    this._pins.length = 0;
    this._windZones.length = 0;
    this._constraints = null;
    this.inertiaReference = null;
  }

  private _resolveRenderer(): MeshRenderer | null {
    const renderer = this.renderer;
    if (!renderer && this.entity.getComponent(MeshRenderer))
      throw new Error("Multiple MeshRenderers on this entity. Set Cloth.renderer explicitly.");
    return renderer;
  }

  private _canRender(): boolean {
    if (!this.engine._hardwareRenderer.supportsRendering) return false;
    const cameras = this.scene!._componentsManager._activeCameras;
    for (let i = 0, n = cameras.length; i < n; i++) {
      const { width, height } = cameras.get(i).pixelViewport;
      if (width !== 0 && height !== 0) return true;
    }
    return false;
  }

  private _prepare(renderer: MeshRenderer): PreparedSurface | ClothSurface {
    const mesh = renderer.mesh;
    if (mesh instanceof ModelMesh && (mesh.blendShapeCount || this._proxyMesh?.blendShapeCount)) {
      this._release();
      throw new Error("Cloth does not support ModelMesh with BlendShapes.");
    }
    if (this._binding?.mesh === mesh && this._binding.renderer === renderer) return this._binding;
    this._release();
    if (!(mesh instanceof ModelMesh)) throw new Error("Cloth requires an uploaded ModelMesh.");
    const sim = this._proxyMesh ?? mesh;
    const backstop = this._constraints?.backstopRadii?.some((r) => r > 0) ?? false;
    const topology = bakeTopology(sim, this._weldVertices, renderer instanceof SkinnedMeshRenderer, backstop);
    const render = sim === mesh ? topology : bakeTopology(mesh, this._weldVertices);
    return (this._binding = { renderer, mesh, topology, render });
  }

  private _buildRenderPrimitive(mesh: ModelMesh, hasTangents: boolean): { buffer: Buffer; primitive: Primitive } {
    const stride = hasTangents ? 10 : 6;
    const buffer = new Buffer(
      this.engine,
      BufferBindFlag.VertexBuffer,
      mesh.vertexCount * stride * 4,
      BufferUsage.Dynamic
    );
    const primitive = new Primitive(this.engine);
    primitive.setVertexBufferBindings(mesh._primitive.vertexBufferBindings);
    primitive.setIndexBufferBinding(mesh._primitive.indexBufferBinding);
    const stream = primitive.vertexBufferBindings.length;
    primitive.setVertexBufferBinding(stream, new VertexBufferBinding(buffer, stride * 4));
    const elements = mesh.vertexElements;
    for (let i = 0, n = elements.length; i < n; i++) {
      const element = elements[i];
      if (
        element.attribute !== VertexAttribute.Position &&
        element.attribute !== VertexAttribute.Normal &&
        element.attribute !== VertexAttribute.Tangent
      )
        primitive.addVertexElement(element);
    }
    primitive.addVertexElement(new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, stream));
    primitive.addVertexElement(new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, stream));
    if (hasTangents)
      primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));
    return { buffer, primitive };
  }

  private _createSurface(prepared: PreparedSurface): ClothSurface {
    const { renderer, mesh, topology, render } = prepared;
    const pins = prepared.pins ?? this._resolvePins(prepared, this._pins, this._weights);
    const { localPositions, stretch, bend } = topology;
    const { triangles, tangents } = render;
    const particleCount = localPositions.length / 3;
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    const winding = restWorld.determinant() < 0 ? -1 : 1;
    const gpuCtx = ClothGpuContext.get(this.engine);

    // Path A: GPU Transform Feedback proxy skinning (keeps WASM solving only coarse proxy particles).
    if (
      this._proxyMesh &&
      gpuCtx?.canTransformFeedback &&
      mesh.vertexCount >= GPU_PROXY_MIN_VERTICES &&
      particleCount <= gpuCtx.maxTextureSize
    ) {
      const api = ClothRuntime._api;
      const simTriCount = topology.triangles.length / 3;
      const handle = api.cloth_create_v2(
        particleCount,
        particleCount,
        simTriCount,
        simTriCount,
        stretch.length / 2,
        bend.length / 2,
        ClothFlags.Proxy
      );
      const memory = new ClothMemory(handle, particleCount * 6);
      if (writeSimIdentityProxyBuffers(memory.views, topology)) {
        let primitive: Primitive | undefined;
        let buffer: Buffer | undefined;
        let gpuProxy: ClothGpuProxyHandle | undefined;
        try {
          ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));
          gpuProxy = new ClothGpuProxyHandle(gpuCtx, render, topology, restWorld, winding);
          const surface = new ClothSurface(
            buffer,
            this,
            primitive,
            memory,
            renderer,
            mesh,
            this._proxyMesh,
            topology,
            render
          );
          surface.gpuCtx = gpuCtx;
          surface.gpuProxy = gpuProxy;
          surface.pins = pins;
          this._configureTargets(surface, this._constraints, pins);
          this._resetRest(surface);
          this._updateTethers(surface);
          samplePins(memory.views, surface.pins, true);
          this.engine.resourceManager.addContentRestorer(surface);
          this._addResourceReferCount(primitive, 1);
          return (this._binding = surface);
        } catch (error) {
          gpuProxy?.destroy();
          primitive?.destroy();
          buffer?.destroy();
          api.cloth_destroy(handle);
          throw error;
        }
      }
      api.cloth_destroy(handle);
    }

    // Path B: GPU Block-Jacobi VBD solver + Transform Feedback bake (zero WASM allocation).
    if (
      !this._proxyMesh &&
      gpuCtx?.canFloatFbo &&
      particleCount >= GPU_DIRECT_MIN_PARTICLES &&
      Math.ceil(Math.sqrt(particleCount)) <= gpuCtx.maxTextureSize
    ) {
      const scaleKey = computeRestScaleKey(restWorld);
      const atlasKey: DirectAtlasKey = {
        meshId: mesh.instanceId,
        weld: this._weldVertices,
        hasTangents: !!tangents,
        scaleKey
      };
      const scheduler = getSceneCloths(this.scene ?? null);
      const useGpuDirect =
        particleCount >= GPU_DIRECT_MIN_BATCH_PARTICLES ||
        (scheduler !== undefined &&
          (scheduler.hasGpuDirectAtlas(atlasKey) ||
            scheduler.countDirectCandidates(mesh, this._weldVertices, scaleKey) * particleCount >=
              GPU_DIRECT_MIN_BATCH_PARTICLES));
      if (useGpuDirect) {
        let primitive: Primitive | undefined;
        let buffer: Buffer | undefined;
        let gpuDirect: ClothGpuDirectHandle | undefined;
        try {
          ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));
          gpuDirect = new ClothGpuDirectHandle(gpuCtx, atlasKey, topology, render, restWorld, winding, skin);
          if (scheduler) {
            scheduler.attachGpuDirect(gpuDirect, gpuCtx);
          } else {
            const standalone = new ClothGpuAtlas(gpuCtx, gpuDirect.key, gpuDirect.shared);
            standalone.addHandle(gpuDirect);
          }
          const surface = new ClothSurface(buffer, this, primitive, null, renderer, mesh, null, topology, render);
          surface.gpuCtx = gpuCtx;
          surface.gpuDirect = gpuDirect;
          surface.pins = pins;
          surface.winding = winding;
          this._configureTargets(surface, this._constraints, pins);
          gpuDirect.resetRest(skin, restWorld, winding, this, pins);
          gpuDirect.sampleSkinnedBones(renderer, true);
          gpuDirect.sampleReference(this, renderer);
          this.engine.resourceManager.addContentRestorer(surface);
          this._addResourceReferCount(primitive, 1);
          return (this._binding = surface);
        } catch (error) {
          if (gpuDirect) {
            this._detachGpuDirect(gpuDirect, scheduler);
          }
          primitive?.destroy();
          buffer?.destroy();
          throw error;
        }
      }
    }

    // Path C: CPU WASM solver (small meshes, tiny proxies, or environments without float FBO / WebGL2).
    const api = ClothRuntime._api;
    const stride = tangents ? 10 : 6;
    const handle = api.cloth_create_v2(
      particleCount,
      mesh.vertexCount,
      topology.triangles.length / 3,
      triangles.length / 3,
      stretch.length / 2,
      bend.length / 2,
      (tangents ? ClothFlags.Tangents : 0) | (this._proxyMesh ? ClothFlags.Proxy : 0)
    );
    let primitive: Primitive | undefined;
    let buffer: Buffer | undefined;
    try {
      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      writeTopologyBuffers(memory.views, topology, render, !!this._proxyMesh);
      ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));

      const surface = new ClothSurface(
        buffer,
        this,
        primitive,
        memory,
        renderer,
        mesh,
        this._proxyMesh,
        topology,
        render
      );
      surface.pins = pins;
      this._configureTargets(surface, this._constraints, pins);
      this._resetRest(surface);
      this._updateTethers(surface);
      samplePins(surface.memory!.views, surface.pins, true);
      this.engine.resourceManager.addContentRestorer(surface);
      this._addResourceReferCount(primitive, 1);
      return (this._binding = surface);
    } catch (error) {
      primitive?.destroy();
      buffer?.destroy();
      api.cloth_destroy(handle);
      throw error;
    }
  }

  private _release(): void {
    const surface = this._binding;
    this._binding = null;
    if (!(surface instanceof ClothSurface)) return;
    surface.leaveBatch();
    if (surface.gpuDirect) {
      this._detachGpuDirect(surface.gpuDirect, getSceneCloths(this.scene ?? null));
    }
    surface.gpuProxy?.destroy();
    surface.renderer._setRenderOverride(null, null);
    this._addResourceReferCount(surface.primitive, -1);
    surface.primitive.destroy();
    surface.resource.destroy();
    if (surface.memory) ClothRuntime._api.cloth_destroy(surface.memory.handle);
  }

  private _detachGpuDirect(handle: ClothGpuDirectHandle, scheduler: SceneCloths | undefined): void {
    const atlas = handle.atlas;
    if (scheduler) {
      scheduler.detachGpuDirect(handle);
    } else if (atlas) {
      handle.atlas = null;
      atlas.removeHandle(handle);
      if (atlas.activeCount === 0) atlas.destroy();
    }
    handle.destroy();
  }

  private _resetRest(surface: ClothSurface): void {
    surface.leaveBatch();
    const { memory, renderer } = surface;
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    surface.winding = restWorld.determinant() < 0 ? -1 : 1;
    if (surface.gpuDirect) {
      surface.gpuDirect.resetRest(skin, restWorld, surface.winding, this, surface.pins);
      surface.reference = null;
      this._sampleReference(surface);
      this._sampleTargets(surface, true);
      return;
    }
    surface.gpuProxy?.rebuildRest(surface.render, surface.topology, restWorld, surface.winding);
    writeRestPose(
      memory!.views,
      surface.topology,
      surface.render,
      skin,
      surface.skinMatrices,
      restWorld,
      surface.winding,
      !!this._proxyMesh && !surface.gpuProxy
    );
    writeParams(memory!.views, this, !!surface.reference);
    ClothRuntime._api.cloth_reset(memory!.handle, surface.winding);
    surface.colliderOwners.length = 0;
    surface.reference = null;
    this._sampleReference(surface);
    this._sampleTargets(surface, true);
  }

  private _resolvePins(binding: PreparedSurface | ClothSurface, pins: ClothPin[], weights: Weights): BoundPin[] {
    const rest = binding.topology;
    const map = rest.renderMap;
    const count = map.length;
    const owner = binding.renderer.entity;
    const liveSurface = binding instanceof ClothSurface && !this._proxyMesh ? binding : null;
    const vertices = liveSurface?.memory ? liveSurface.memory.views.vertices : null;
    const painted = weights === "colorRed" ? rest.red : weights;
    if (weights === "colorRed" && !painted) throw new Error("Cloth colorRed weights require COLOR_0.");
    if (painted && painted.length !== count)
      throw new Error("Cloth weights must match the simulation mesh vertex count.");
    const byParticle = new Map<number, BoundPin>();
    for (let i = 0, n = pins.length; i < n; i++) {
      const pin = pins[i];
      const v = pin.vertex;
      if (!Number.isInteger(v) || v < 0 || v >= count) throw new Error("Cloth pin vertex is outside the mesh.");
      const particle = map[v];
      const weight = pin.weight ?? painted?.[v] ?? 1;
      const target = pin.target ?? owner;
      const local = new Vector3();
      if (pin.localPosition) local.copyFrom(pin.localPosition);
      else if (pin.target) {
        if (vertices) local.copyFromArray(vertices, v * (vertices.length / count));
        else if (liveSurface?.gpuDirect) {
          const strideBytes = (liveSurface.render.tangents ? 10 : 6) * 4;
          liveSurface.resource.getData(_pinReadScratch, v * strideBytes, 0, 3);
          local.copyFromArray(_pinReadScratch, 0);
        } else {
          local.copyFromArray(rest.localPositions, particle * 3);
          Vector3.transformCoordinate(local, owner.transform.worldMatrix, local);
        }
        Matrix.invert(target.transform.worldMatrix, Cloth._inverse);
        Vector3.transformCoordinate(local, Cloth._inverse, local);
        pin.localPosition = local;
      } else local.copyFromArray(rest.localPositions, particle * 3);
      const existing = byParticle.get(particle);
      if (existing && (existing.target !== target || !Vector3.equals(existing.local, local)))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
      if (existing) existing.weight = Math.max(weight, existing.weight);
      else byParticle.set(particle, { particle, weight, target, local });
    }

    if (painted) {
      const explicit = new Set(byParticle.keys());
      for (let i = 0; i < count; i++) {
        const weight = painted[i];
        if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
        const particle = map[i];
        if (!weight || explicit.has(particle)) continue;
        const existing = byParticle.get(particle);
        if (existing) existing.weight = Math.max(weight, existing.weight);
        else
          byParticle.set(particle, {
            particle,
            weight,
            target: owner,
            local: new Vector3().copyFromArray(rest.localPositions, 3 * particle)
          });
      }
    }
    const resolved: BoundPin[] = [];
    byParticle.forEach((pin) => {
      if (pin.weight > 0) resolved.push(pin);
    });
    return resolved;
  }

  private _updateTethers(surface: ClothSurface): void {
    if (surface.gpuDirect) {
      surface.gpuDirect.updateTethers(surface.pins);
      return;
    }
    const { words, floats, addresses } = surface.memory!.views;
    const count = surface.topology.localPositions.length / 3;
    const start = addresses[ClothSlot.StretchEdges] >>> 2;
    const edges = words.subarray(start, start + surface.topology.stretch.length);
    const sources: number[] = [];
    for (let i = 0, n = surface.pins.length; i < n; i++) {
      const pin = surface.pins[i];
      if (pin.weight === 1) sources.push(pin.particle);
    }
    for (let i = 0; i < surface.targets.length; i++) {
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

  private _configureTargets(surface: ClothSurface, config: ClothSkinnedConstraints | null, pins: BoundPin[]): void {
    if (surface.gpuDirect) {
      surface.targets = surface.gpuDirect.configureSkinnedTargets(surface.renderer, config, pins);
      return;
    }
    surface.leaveBatch();
    if (!config) {
      surface.targets.length = 0;
      return;
    }
    const targets: number[] = [];
    const { renderMap, joints, weights, normals } = surface.topology;
    for (const values of [config.maxDistances, config.backstopDistances, config.backstopRadii]) {
      if (values && values.length !== renderMap.length)
        throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
    }
    const first = new Int32Array(surface.topology.localPositions.length / 3).fill(-1);
    const pinned = new Set(pins.map((pin) => pin.particle));
    for (let i = 0; i < renderMap.length; i++) {
      const id = renderMap[i],
        previous = first[id];
      const max = config.maxDistances?.[i] ?? Infinity,
        distance = config.backstopDistances?.[i] ?? 0,
        radius = config.backstopRadii?.[i] ?? 0;
      if (!(max >= 0) || !Number.isFinite(distance) || !Number.isFinite(radius))
        throw new Error(`Invalid cloth constraint at vertex ${i}.`);
      if (previous !== -1) {
        if (
          (config.maxDistances?.[previous] ?? Infinity) !== max ||
          (config.backstopDistances?.[previous] ?? 0) !== distance ||
          (config.backstopRadii?.[previous] ?? 0) !== radius
        )
          throw new Error(`Conflicting cloth constraints on welded vertices ${previous} and ${i}.`);
      } else {
        first[id] = i;
        if (!pinned.has(id) && (max !== Infinity || radius > 0)) targets.push(i);
      }
    }
    if (!targets.length) {
      surface.targets.length = 0;
      return;
    }
    if (!(surface.renderer instanceof SkinnedMeshRenderer) || !surface.renderer.skin || !weights || !joints)
      throw new Error("Cloth skinned constraints require a skin, JOINTS_0 and WEIGHTS_0.");
    if (config.backstopRadii?.some((r) => r > 0) && !normals) throw new Error("Cloth backstops require NORMAL.");
    surface.targets = targets;
    ClothRuntime._api.cloth_reserve(surface.memory!.handle, 0, targets.length, 0);
    writeTargetConfigs(surface.memory!.views, targets, renderMap, config);
  }

  private _sampleTargets(surface: ClothSurface, snap: boolean): boolean {
    if (surface.gpuDirect) return surface.gpuDirect.sampleSkinnedBones(surface.renderer, snap);
    if (!surface.targets.length) return false;
    const skin = (surface.renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    return sampleTargets(surface.memory!.views, surface.targets, surface.topology, skin, surface.skinMatrices, snap);
  }

  private _sampleReference(surface: ClothSurface): boolean {
    if (surface.gpuDirect) return surface.gpuDirect.sampleReference(this, surface.renderer);
    if (!(this.inertiaScale < 1)) {
      surface.reference = null;
      return false;
    }
    const r = surface.renderer;
    const ref = this.inertiaReference ?? ((r instanceof SkinnedMeshRenderer && r.skin?.rootBone) || r.entity);
    if (ref.destroyed) {
      surface.reference = null;
      return false;
    }
    const same = surface.reference === ref;
    if (!same) surface.reference = ref;
    return sampleReferencePose(surface.memory!.views, ref, same);
  }

  private _sampleColliders(surface: ClothSurface): number {
    let cap = 0;
    const owners = this._colliders;
    for (let i = 0, n = owners.length; i < n; i++) {
      const owner = owners[i];
      cap += "shapes" in owner ? owner.shapes.length : 1;
    }
    const memory = surface.memory!;
    if (cap > surface.colliderCapacity) {
      surface.leaveBatch();
      ClothRuntime._api.cloth_reserve(memory.handle, cap, 0, 0);
      surface.colliderCapacity = cap;
    }
    return writeColliders(memory.views, owners, this.scene!, surface.colliderOwners, surface.colliderShapes);
  }

  private _sampleZones(surface: ClothSurface): number {
    const windZones = this._windZones;
    if (!windZones.length) return 0;
    const memory = surface.memory!;
    if (surface.zoneCapacity < windZones.length) {
      surface.leaveBatch();
      surface.zoneCapacity = windZones.length;
      ClothRuntime._api.cloth_reserve(memory.handle, 0, 0, surface.zoneCapacity);
    }
    return writeZones(memory.views, windZones, this.scene!);
  }
}
