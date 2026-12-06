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
  Skin,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { BoundPin, ClothFlags, SceneCollider, writeSimIdentityProxyBuffers, writeTopologyBuffers } from "./ClothAbi";
import { ClothSceneQueue, CpuClothBackend } from "./ClothBackend";
import { ClothGpuAtlas } from "./ClothGpuAtlas";
import { ClothGpuContext } from "./ClothGpuContext";
import {
  ClothGpuDirectBackend,
  GPU_DIRECT_MIN_BATCH_PARTICLES,
  GPU_DIRECT_MIN_PARTICLES,
  computeRestScaleKey
} from "./ClothGpuDirectBackend";
import { ClothGpuProxyHandle, GPU_PROXY_MIN_VERTICES } from "./ClothGpuProxyBaker";
import { DirectAtlasKey, SharedMeshTopology } from "./ClothGpuTopology";
import { ClothMemory, ClothRuntime } from "./ClothRuntime";
import {
  ClothSurface,
  PreparedSurface,
  getActiveSceneScheduler,
  getSceneCloths,
  registerSceneCloth,
  unregisterSceneCloth
} from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { bakeTopology } from "./TopologyBaker";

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
      const backend = binding.backend;
      backend.configureSkinnedTargets(binding.renderer, next, binding.pins);
      backend.updateTethers(binding.pins);
      backend.sampleTargets(binding.renderer, true);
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
      if (binding instanceof ClothSurface) {
        const backend = binding.backend;
        backend.configureSkinnedTargets(binding.renderer, this._constraints, resolved);
        binding.pins = resolved;
        backend.configurePins(resolved);
        backend.sampleTargets(binding.renderer, true);
        backend.updateTethers(resolved);
        backend.samplePins(true, resolved);
        binding.wakeRemaining = 1 / this.solverFrequency;
      } else {
        binding.pins = resolved;
      }
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    surface.backend.resetAndPublish(surface, this);
    surface.wakeRemaining = 1 / this.solverFrequency;
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return;
    surface.backend.clearInertia(this, surface.renderer, surface.pins, true);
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
    return this._resolveMatchingDirectState(this.renderer, mesh, scaleKey) !== null;
  }

  /**
   * @internal
   */
  _promoteToGpuDirect(
    mesh: ModelMesh,
    weld: boolean,
    scaleKey: string,
    ctx: ClothGpuContext,
    shared: SharedMeshTopology,
    scene: ClothSceneQueue
  ): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.backend.kind !== "cpu-wasm") return;
    if (this._proxyMesh || this._weldVertices !== weld) return;
    const match = this._resolveMatchingDirectState(surface.renderer, mesh, scaleKey);
    if (!match) return;

    const oldBackend = surface.backend as CpuClothBackend;
    const particleCount = surface.topology.localPositions.length / 3;
    const livePos = new Float32Array(particleCount * 3);
    oldBackend.extractLiveParticlePositions(livePos);

    const atlasKey: DirectAtlasKey = {
      meshId: mesh.instanceId,
      weld,
      hasTangents: !!surface.render.tangents,
      scaleKey
    };
    const winding = match.restWorld.determinant() < 0 ? -1 : 1;
    const newBackend = new ClothGpuDirectBackend(
      ctx,
      atlasKey,
      surface.topology,
      surface.render,
      match.restWorld,
      winding,
      match.skin,
      shared
    );
    try {
      const attachedAtlas = scene.attachGpuDirect(newBackend, ctx);
      newBackend.configureSkinnedTargets(surface.renderer, this._constraints, surface.pins);
      newBackend.resetRest(surface.renderer, this, surface.pins);
      attachedAtlas.uploadTileLivePositions(newBackend, livePos);
      newBackend.steps = 0;
      newBackend.hasInertia = false;
      newBackend.bounds.min.copyFrom(oldBackend.bounds.min);
      newBackend.bounds.max.copyFrom(oldBackend.bounds.max);
    } catch (error) {
      newBackend.destroy(scene);
      throw error;
    }
    surface.replaceBackend(newBackend);
    oldBackend.destroy();
    newBackend.publish(surface);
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

    const backend = surface.backend;
    const pinsMoved = backend.samplePins(false, surface.pins);
    const targetsMoved = backend.sampleTargets(surface.renderer, false);
    const referenceMoved = backend.sampleReference(this, surface.renderer);
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved;
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        backend.clearInertia(this, surface.renderer, surface.pins, false);
        surface.wakeRemaining = null;
      }
      return;
    }
    surface.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
    );
    backend.step(surface, this, deltaTime, created, scene);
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

  private _resolveMatchingDirectState(
    renderer: MeshRenderer | null,
    mesh: ModelMesh,
    scaleKey: string
  ): { skin: Skin | null; restWorld: Matrix } | null {
    if (
      !renderer ||
      renderer.destroyed ||
      renderer.mesh !== mesh ||
      !renderer.enabled ||
      !renderer.entity.isActiveInHierarchy ||
      renderer.scene !== this.scene
    ) {
      return null;
    }
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    if (computeRestScaleKey(restWorld) !== scaleKey) return null;
    return { skin, restWorld };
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
      gpuCtx &&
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
        let backend: CpuClothBackend | undefined;
        try {
          ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));
          gpuProxy = new ClothGpuProxyHandle(gpuCtx, render, topology, restWorld, winding);
          backend = new CpuClothBackend(memory, topology, render, true, gpuCtx, gpuProxy);
          const surface = new ClothSurface(
            buffer,
            this,
            primitive,
            renderer,
            mesh,
            this._proxyMesh,
            topology,
            render,
            backend
          );
          surface.pins = pins;
          backend.configureSkinnedTargets(renderer, this._constraints, pins);
          backend.resetRest(renderer, this, pins);
          this.engine.resourceManager.addContentRestorer(surface);
          this._addResourceReferCount(primitive, 1);
          return (this._binding = surface);
        } catch (error) {
          backend?.destroy();
          if (!backend) {
            gpuProxy?.destroy();
            api.cloth_destroy(handle);
          }
          primitive?.destroy();
          buffer?.destroy();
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
      const existingAtlas = scheduler?.hasGpuDirectAtlas(atlasKey) ?? false;
      const useGpuDirect =
        particleCount >= GPU_DIRECT_MIN_BATCH_PARTICLES ||
        (scheduler !== undefined &&
          (existingAtlas ||
            scheduler.countDirectCandidates(mesh, this._weldVertices, scaleKey) * particleCount >=
              GPU_DIRECT_MIN_BATCH_PARTICLES));
      if (useGpuDirect) {
        let primitive: Primitive | undefined;
        let buffer: Buffer | undefined;
        let backend: ClothGpuDirectBackend | undefined;
        try {
          ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));
          const shared = scheduler?.getSharedTopology(atlasKey);
          backend = new ClothGpuDirectBackend(gpuCtx, atlasKey, topology, render, restWorld, winding, skin, shared);
          if (scheduler) {
            scheduler.attachGpuDirect(backend, gpuCtx);
          } else {
            const standalone = new ClothGpuAtlas(gpuCtx, backend.key, backend.shared);
            standalone.addHandle(backend);
          }
          const surface = new ClothSurface(buffer, this, primitive, renderer, mesh, null, topology, render, backend);
          surface.pins = pins;
          backend.configureSkinnedTargets(renderer, this._constraints, pins);
          backend.resetRest(renderer, this, pins);
          this.engine.resourceManager.addContentRestorer(surface);
          this._addResourceReferCount(primitive, 1);
          this._binding = surface;
          if (!existingAtlas && scheduler) {
            scheduler.promoteEligibleCpuCloths(mesh, this._weldVertices, scaleKey, gpuCtx, backend.shared);
          }
          return surface;
        } catch (error) {
          backend?.destroy(scheduler);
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
    let backend: CpuClothBackend | undefined;
    try {
      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      writeTopologyBuffers(memory.views, topology, render, !!this._proxyMesh);
      ({ buffer, primitive } = this._buildRenderPrimitive(mesh, !!tangents));
      backend = new CpuClothBackend(memory, topology, render, !!this._proxyMesh, null, null);
      const surface = new ClothSurface(
        buffer,
        this,
        primitive,
        renderer,
        mesh,
        this._proxyMesh,
        topology,
        render,
        backend
      );
      surface.pins = pins;
      backend.configureSkinnedTargets(renderer, this._constraints, pins);
      backend.resetRest(renderer, this, pins);
      this.engine.resourceManager.addContentRestorer(surface);
      this._addResourceReferCount(primitive, 1);
      return (this._binding = surface);
    } catch (error) {
      backend?.destroy();
      if (!backend) api.cloth_destroy(handle);
      primitive?.destroy();
      buffer?.destroy();
      throw error;
    }
  }

  private _release(): void {
    const surface = this._binding;
    this._binding = null;
    if (!(surface instanceof ClothSurface)) return;
    surface.backend.destroy(getSceneCloths(this.scene ?? null));
    surface.renderer._setRenderOverride(null, null);
    this._addResourceReferCount(surface.primitive, -1);
    surface.primitive.destroy();
    surface.resource.destroy();
  }

  private _resolvePins(binding: PreparedSurface | ClothSurface, pins: ClothPin[], weights: Weights): BoundPin[] {
    const rest = binding.topology;
    const map = rest.renderMap;
    const count = map.length;
    const owner = binding.renderer.entity;
    const liveSurface = binding instanceof ClothSurface && !this._proxyMesh ? binding : null;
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
        if (!liveSurface?.backend.readLiveVertexPosition(v, liveSurface.resource, liveSurface.render, local)) {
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
}
