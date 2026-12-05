import {
  BoundingBox,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Component,
  ContentRestorer,
  DependentMode,
  DisorderedArray,
  Entity,
  Matrix,
  Quaternion,
  StaticCollider,
  DynamicCollider,
  ColliderShape,
  MeshColliderShape,
  PhysicsMaterial,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Scene,
  SetDataOptions,
  SkinnedMeshRenderer,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import { ClothCollider, writePhysicsShape } from "./ClothCollider";
import { BatchKernel, ClothMemory, ClothRuntime, getBatchKernel } from "./ClothRuntime";
import { ClothWindZone } from "./ClothWindZone";
import { bindProxy, bakeTethers, bakeTopology, ClothTopology } from "./TopologyBaker";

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
type SceneCollider = ClothCollider | StaticCollider | DynamicCollider;
type Weights = Samples | "colorRed" | null;
type Prepared = {
  renderer: MeshRenderer;
  mesh: ModelMesh;
  topology: ClothTopology;
  render: ClothTopology;
  pins?: BoundPin[];
};
type BoundPin = { particle: number; weight: number; target: Entity; local: Vector3 };

/** Restores the exclusive stream directly from the current solver output, including during culling sleep. */
class Surface extends ContentRestorer<Buffer> {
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
  constructor(
    buffer: Buffer,
    readonly cloth: Cloth,
    readonly primitive: Primitive,
    readonly memory: ClothMemory,
    readonly renderer: MeshRenderer,
    readonly mesh: ModelMesh,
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
}

type ClothBatch = { kernel: BatchKernel; surfaces: Surface[]; handle: number; consumed: number };

const sceneCloths = new WeakMap<Scene, SceneCloths>();

/** Visits components in the manager's add/remove order and only combines consecutive independent surfaces. */
class SceneCloths {
  readonly members = new DisorderedArray<Cloth>();
  private readonly _pending = new Array<Surface>(4);
  private readonly _visit = (cloth: Cloth) => cloth._onPreRenderUpdate(this._dt);
  private _count = 0;
  private _colliders = 0;
  private _dt = 0;

  constructor(
    private readonly _scene: Scene,
    private readonly _finish: (surface: Surface, count: number, consumed: number) => void
  ) {}

  remove(cloth: Cloth): void {
    this.members.delete(cloth);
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
    this._scene._componentsManager._removePreRenderUpdate(this);
    sceneCloths.delete(this._scene);
  }

  before(binding: Prepared | null, renderer: MeshRenderer | null): void {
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

  submit(surface: Surface, colliders: number): void {
    const pending = this._pending;
    if (this._count) {
      const first = pending[0];
      if (
        surface.mesh !== first.mesh ||
        surface.cloth.proxyMesh !== first.cloth.proxyMesh ||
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
        for (let i = 0; i < n; i++)
          this._finish(surfaces[i], count, surfaces[i].memory.views.floats[group.consumed + i]);
      } else {
        for (let i = 0; i < n; i++) {
          const surface = surfaces[i];
          if (!group) surface.leaveBatch();
          const consumed = api.cloth_step(surface.memory.handle, this._dt, 0, count, surface.targets.length, 0);
          this._finish(surface, count, consumed);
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

/** World-space XPBD simulation for an uploaded ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  private static _point = new Vector3();
  private static _blend = new Matrix();
  private static _q0 = new Quaternion();
  private static _q1 = new Quaternion();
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
  private _binding: Prepared | Surface | null = null;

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
      binding instanceof Surface &&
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
      if (binding instanceof Surface) this._configureTargets(binding, this._constraints, resolved);
      binding.pins = resolved;
      if (binding instanceof Surface) {
        this._sampleTargets(binding, true);
        this._updateTethers(binding);
        this._samplePins(binding, true);
        binding.wakeRemaining = 1 / this.solverFrequency;
      }
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof Surface) || surface.mesh !== surface.renderer.mesh) return;
    this._resetRest(surface);
    this._updateTethers(surface);
    this._samplePins(surface, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
    this._publish(surface);
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof Surface)) return;
    surface.leaveBatch();
    ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
    surface.colliderOwners.length = 0;
    surface.reference = null;
    this._sampleReference(surface);
    this._sampleTargets(surface, true);
    this._samplePins(surface, true);
    surface.wakeRemaining = 1 / this.solverFrequency;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    const scene = this.scene!;
    let members = sceneCloths.get(scene);
    if (!members) {
      members = new SceneCloths(scene, (surface, count, consumed) =>
        surface.cloth._finishStep(surface, count, consumed, false)
      );
      sceneCloths.set(scene, members);
      scene._componentsManager._addPreRenderUpdate(members);
    }
    members.members.add(this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    sceneCloths.get(this.scene!)!.remove(this);
    this._release();
  }

  /**
   * @internal
   */
  _onPreRenderUpdate(deltaTime: number): void {
    const members = sceneCloths.get(this.scene!);
    const scene = members && members.members.length >= 4 && members.members.isLopping ? members : undefined;
    const renderer = this._resolveRenderer();
    scene?.before(this._binding, renderer);
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed || renderer.scene !== this.scene) {
      this._release();
      return;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const binding = this._prepare(renderer);
    const created = !(binding instanceof Surface);
    const surface = binding instanceof Surface ? binding : this._createSurface(binding);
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
    const pinsMoved = this._samplePins(surface, false);
    const targetsMoved = this._sampleTargets(surface, false);
    const referenceMoved = this._sampleReference(surface);
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved;
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        surface.leaveBatch();
        ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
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
    this._writeParams(surface);
    if (
      scene &&
      !created &&
      this._proxyMesh &&
      !surface.render.tangents &&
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
    scene?.flush();
    surface.leaveBatch();
    const consumed = ClothRuntime._api.cloth_step(
      surface.memory.handle,
      deltaTime,
      surface.pins.length,
      count,
      surface.targets.length,
      zones
    );
    this._finishStep(surface, count, consumed, created);
  }

  private _finishStep(surface: Surface, count: number, consumed: number, created: boolean): void {
    if (consumed > 0) {
      this._advanceHistory(surface, count, consumed);
      this._publish(surface);
    } else if (created) this._publish(surface);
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

  private _prepare(renderer: MeshRenderer): Prepared | Surface {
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

  private _createSurface(prepared: Prepared): Surface {
    const { renderer, mesh, topology, render } = prepared;
    const pins = prepared.pins ?? this._resolvePins(prepared, this._pins, this._weights);
    const api = ClothRuntime._api;
    const { localPositions, renderMap, stretch, bend } = topology;
    const { normalGroups, triangles, uv, tangents } = render;
    const stride = tangents ? 10 : 6;
    const handle = api.cloth_create_v2(
      localPositions.length / 3,
      mesh.vertexCount,
      topology.triangles.length / 3,
      triangles.length / 3,
      stretch.length / 2,
      bend.length / 2,
      (tangents ? 1 : 0) | (this._proxyMesh ? 2 : 0)
    );
    let primitive: Primitive | undefined;
    let buffer: Buffer | undefined;
    try {
      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      const { words, addresses, floats } = memory.views;
      if (this._proxyMesh) {
        const simTris = topology.triangles;
        const dst = addresses[15] >>> 2;
        for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = renderMap[simTris[i]];
      } else words.set(renderMap, addresses[1] >>> 2);
      words.set(normalGroups, addresses[2] >>> 2);
      words.set(triangles, addresses[3] >>> 2);
      words.set(stretch, addresses[4] >>> 2);
      words.set(bend, addresses[5] >>> 2);
      if (uv && tangents) floats.set(uv, addresses[6] >>> 2);
      buffer = new Buffer(this.engine, BufferBindFlag.VertexBuffer, mesh.vertexCount * stride * 4, BufferUsage.Dynamic);
      primitive = new Primitive(this.engine);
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
      if (tangents)
        primitive.addVertexElement(new VertexElement(VertexAttribute.Tangent, 24, VertexElementFormat.Vector4, stream));

      const surface = new Surface(buffer, this, primitive, memory, renderer, mesh, topology, render);
      surface.pins = pins;
      this._configureTargets(surface, this._constraints, pins);
      this._resetRest(surface);
      this._updateTethers(surface);
      this._samplePins(surface, true);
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
    if (!(surface instanceof Surface)) return;
    surface.leaveBatch();
    surface.renderer._setRenderOverride(null, null);
    this._addResourceReferCount(surface.primitive, -1);
    surface.primitive.destroy();
    surface.resource.destroy();
    ClothRuntime._api.cloth_destroy(surface.memory.handle);
  }

  private _resetRest(surface: Surface): void {
    surface.leaveBatch();
    const { memory, renderer } = surface;
    const { localPositions, renderMap, joints, weights } = surface.topology;
    const localTangents = surface.render.tangents;
    const { floats, addresses } = memory.views;
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    const point = Cloth._point;
    surface.winding = restWorld.determinant() < 0 ? -1 : 1;
    if (this._proxyMesh)
      bindProxy(
        surface.render,
        surface.topology,
        restWorld,
        surface.winding,
        memory.views.words,
        floats,
        addresses[1] >>> 2
      );
    const start = addresses[0] >>> 2;
    const count = localPositions.length / 3;
    if (skin && joints && weights) {
      const matrices = this._updateSkinMatrices(surface, skin);
      const first = new Int32Array(count).fill(-1);
      for (let v = 0, n = renderMap.length; v < n; v++) {
        const p = renderMap[v];
        if (first[p] === -1) first[p] = v;
      }
      for (let p = 0; p < count; p++) {
        point.copyFromArray(localPositions, p * 3);
        const v = first[p];
        const m = v !== -1 ? this._resolveSkinMatrix(matrices, joints, weights, v) : null;
        if (m) {
          Vector3.transformToVec3(point, m, point);
        } else {
          Vector3.transformCoordinate(point, restWorld, point);
        }
        point.copyToArray(floats, start + p * 3);
      }
    } else {
      for (let i = 0, n = localPositions.length; i < n; i += 3) {
        point.copyFromArray(localPositions, i);
        Vector3.transformCoordinate(point, restWorld, point);
        point.copyToArray(floats, start + i);
      }
    }
    if (localTangents) {
      const start = addresses[7] >>> 2;
      for (let i = 0, n = localTangents.length; i < n; i += 4) {
        point.copyFromArray(localTangents, i);
        Vector3.transformNormal(point, restWorld, point);
        point.normalize().copyToArray(floats, start + i);
        floats[start + i + 3] = localTangents[i + 3] * surface.winding;
      }
    }
    this._writeParams(surface);
    ClothRuntime._api.cloth_reset(memory.handle, surface.winding);
    surface.colliderOwners.length = 0;
    surface.reference = null;
    this._sampleReference(surface);
    this._sampleTargets(surface, true);
  }

  private _resolvePins(binding: Prepared | Surface, pins: ClothPin[], weights: Weights): BoundPin[] {
    const rest = binding.topology;
    const map = rest.renderMap;
    const count = map.length;
    const owner = binding.renderer.entity;
    const vertices = binding instanceof Surface && !this._proxyMesh ? binding.memory.views.vertices : null;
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
        else {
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

  private _updateTethers(surface: Surface): void {
    const { words, floats, addresses } = surface.memory.views;
    const count = surface.topology.localPositions.length / 3;
    const start = addresses[4] >>> 2;
    const edges = words.subarray(start, start + surface.topology.stretch.length);
    const sources: number[] = [];
    for (let i = 0, n = surface.pins.length; i < n; i++) {
      const pin = surface.pins[i];
      if (pin.weight === 1) sources.push(pin.particle);
    }
    for (let i = 0; i < surface.targets.length; i++) {
      const offset = (addresses[16] >>> 2) + 16 * i;
      if (floats[offset + 1] === 0) sources.push(words[offset]);
    }
    const rest = floats.subarray(addresses[0] >>> 2, (addresses[0] >>> 2) + count * 3);
    bakeTethers(
      rest,
      edges,
      sources,
      words.subarray(addresses[8] >>> 2, (addresses[8] >>> 2) + count),
      floats.subarray(addresses[9] >>> 2, (addresses[9] >>> 2) + count)
    );
  }

  private _samplePins(surface: Surface, snap: boolean): boolean {
    const { words, floats, addresses } = surface.memory.views;
    const point = Cloth._point;
    let moved = false;
    for (let i = 0, n = surface.pins.length, offset = addresses[10] >>> 2; i < n; i++, offset += 8) {
      const pin = surface.pins[i];
      if (snap) {
        words[offset] = pin.particle;
        floats[offset + 1] = pin.weight;
      }
      if (!pin.target.destroyed) {
        Vector3.transformCoordinate(pin.local, pin.target.transform.worldMatrix, point);
        point.copyToArray(floats, offset + 5);
      } else if (snap) {
        const rest = (addresses[0] >>> 2) + pin.particle * 3;
        floats.copyWithin(offset + 5, rest, rest + 3);
      }
      if (snap) floats.copyWithin(offset + 2, offset + 5, offset + 8);
      else if (
        floats[offset + 2] !== floats[offset + 5] ||
        floats[offset + 3] !== floats[offset + 6] ||
        floats[offset + 4] !== floats[offset + 7]
      )
        moved = true;
    }
    return moved;
  }

  private _configureTargets(surface: Surface, config: ClothSkinnedConstraints | null, pins: BoundPin[]): void {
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
    ClothRuntime._api.cloth_reserve(surface.memory.handle, 0, targets.length, 0);
    const { words, floats, addresses } = surface.memory.views;
    for (let i = 0, p = addresses[16] >>> 2; i < targets.length; i++, p += 16) {
      const v = targets[i];
      words[p] = renderMap[v];
      floats[p + 1] = config.maxDistances?.[v] ?? Infinity;
      floats[p + 2] = config.backstopDistances?.[v] ?? 0;
      floats[p + 3] = config.backstopRadii?.[v] ?? 0;
    }
  }

  private _updateSkinMatrices(surface: Surface, skin: NonNullable<SkinnedMeshRenderer["skin"]>): Matrix[] {
    const matrices = surface.skinMatrices;
    for (let j = 0, n = skin.bones.length; j < n; j++) {
      const bone = skin.bones[j],
        bind = skin.inverseBindMatrices[j],
        out = (matrices[j] ||= new Matrix());
      if (bone) Matrix.multiply(bone.transform.worldMatrix, bind, out);
      else out.copyFrom(bind);
    }
    return matrices;
  }

  private _resolveSkinMatrix(
    matrices: Matrix[],
    joints: Float32Array,
    weights: Float32Array,
    vertex: number
  ): Matrix | null {
    const base = 4 * vertex;
    const w0 = weights[base];
    const w1 = weights[base + 1];
    const w2 = weights[base + 2];
    const w3 = weights[base + 3];
    if (w0 === 1 && w1 === 0 && w2 === 0 && w3 === 0) {
      return matrices[joints[base]];
    }
    const elements = Cloth._blend.elements;
    elements.fill(0);
    let weighted = false;
    for (let k = base; k < base + 4; k++) {
      const weight = weights[k];
      if (!weight) continue;
      weighted = true;
      const m = matrices[joints[k]].elements;
      for (let j = 0; j < 16; j++) elements[j] += weight * m[j];
    }
    return weighted ? Cloth._blend : null;
  }

  private _sampleTargets(surface: Surface, snap: boolean): boolean {
    if (!surface.targets.length) return false;
    const skin = (surface.renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    const { joints, weights, normals, renderMap, localPositions } = surface.topology;
    const matrices = this._updateSkinMatrices(surface, skin);
    const { floats, addresses } = surface.memory.views;
    const blend = Cloth._blend;
    let moved = false;
    for (let i = 0, p = addresses[16] >>> 2; i < surface.targets.length; i++, p += 16) {
      const v = surface.targets[i];
      const me = (this._resolveSkinMatrix(matrices, joints!, weights!, v) ?? blend).elements;
      const e0 = me[0],
        e1 = me[1],
        e2 = me[2];
      const e4 = me[4],
        e5 = me[5],
        e6 = me[6];
      const e8 = me[8],
        e9 = me[9],
        e10 = me[10];
      const li = 3 * renderMap[v];
      const lx = localPositions[li],
        ly = localPositions[li + 1],
        lz = localPositions[li + 2];
      const px = lx * e0 + ly * e4 + lz * e8 + me[12];
      const py = lx * e1 + ly * e5 + lz * e9 + me[13];
      const pz = lx * e2 + ly * e6 + lz * e10 + me[14];
      floats[p + 7] = px;
      floats[p + 8] = py;
      floats[p + 9] = pz;
      const backstop = floats[p + 3] > 0;
      if (backstop) {
        const c00 = e5 * e10 - e6 * e9;
        const c10 = e6 * e8 - e4 * e10;
        const c20 = e4 * e9 - e5 * e8;
        const det3 = e0 * c00 + e1 * c10 + e2 * c20;
        const ni = 3 * v;
        const nx = normals![ni],
          ny = normals![ni + 1],
          nz = normals![ni + 2];
        let rx: number, ry: number, rz: number;
        if (det3 !== 0) {
          const c01 = e9 * e2 - e10 * e1;
          const c11 = e10 * e0 - e8 * e2;
          const c21 = e8 * e1 - e9 * e0;
          const c02 = e1 * e6 - e2 * e5;
          const c12 = e2 * e4 - e0 * e6;
          const c22 = e0 * e5 - e1 * e4;
          const sign = det3 < 0 ? -1 : 1;
          rx = (c00 * nx + c01 * ny + c02 * nz) * sign;
          ry = (c10 * nx + c11 * ny + c12 * nz) * sign;
          rz = (c20 * nx + c21 * ny + c22 * nz) * sign;
        } else {
          rx = nx * e0 + ny * e4 + nz * e8;
          ry = nx * e1 + ny * e5 + nz * e9;
          rz = nx * e2 + ny * e6 + nz * e10;
        }
        const len = Math.hypot(rx, ry, rz);
        if (len > 0) {
          const inv = 1 / len;
          floats[p + 13] = rx * inv;
          floats[p + 14] = ry * inv;
          floats[p + 15] = rz * inv;
        } else {
          floats[p + 13] = 0;
          floats[p + 14] = 0;
          floats[p + 15] = 0;
        }
      }
      if (snap) {
        floats[p + 4] = floats[p + 7];
        floats[p + 5] = floats[p + 8];
        floats[p + 6] = floats[p + 9];
        if (backstop) {
          floats[p + 10] = floats[p + 13];
          floats[p + 11] = floats[p + 14];
          floats[p + 12] = floats[p + 15];
        }
      } else if (
        floats[p + 4] !== floats[p + 7] ||
        floats[p + 5] !== floats[p + 8] ||
        floats[p + 6] !== floats[p + 9] ||
        (backstop &&
          (floats[p + 10] !== floats[p + 13] || floats[p + 11] !== floats[p + 14] || floats[p + 12] !== floats[p + 15]))
      ) {
        moved = true;
      }
    }
    return moved;
  }

  private _sampleReference(surface: Surface): boolean {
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
    const { floats, addresses } = surface.memory.views;
    const p = (addresses[12] >>> 2) + 17;
    ref.transform.worldPosition.copyToArray(floats, p + 7);
    ref.transform.worldRotationQuaternion.copyToArray(floats, p + 10);
    if (surface.reference !== ref) {
      floats.copyWithin(p, p + 7, p + 14);
      surface.reference = ref;
      return false;
    }
    for (let i = 0; i < 7; i++) if (floats[p + i] !== floats[p + 7 + i]) return true;
    return false;
  }

  private _advanceHistory(surface: Surface, count: number, t: number): void {
    const { floats, addresses } = surface.memory.views;
    if (t === 1) {
      if (surface.reference) {
        const p = (addresses[12] >>> 2) + 17;
        for (let j = 0; j < 7; j++) floats[p + j] = floats[p + 7 + j];
      }
      for (let i = 0, p = (addresses[10] >>> 2) + 2; i < surface.pins.length; i++, p += 8) {
        floats[p] = floats[p + 3];
        floats[p + 1] = floats[p + 4];
        floats[p + 2] = floats[p + 5];
      }
      for (let i = 0, p = (addresses[16] >>> 2) + 4; i < surface.targets.length; i++, p += 16) {
        floats[p] = floats[p + 3];
        floats[p + 1] = floats[p + 4];
        floats[p + 2] = floats[p + 5];
        floats[p + 6] = floats[p + 9];
        floats[p + 7] = floats[p + 10];
        floats[p + 8] = floats[p + 11];
      }
      for (let i = 0, p = (addresses[11] >>> 2) + 2; i < count; i++, p += 22) {
        for (let j = 0; j < 10; j++) floats[p + j] = floats[p + 10 + j];
      }
      return;
    }
    const q0 = Cloth._q0;
    const q1 = Cloth._q1;
    if (surface.reference) {
      const p = (addresses[12] >>> 2) + 17;
      for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 7 + j] - floats[p + j]) * t;
      q0.copyFromArray(floats, p + 3);
      q1.copyFromArray(floats, p + 10);
      Quaternion.slerp(q0, q1, t, q0);
      q0.copyToArray(floats, p + 3);
    }
    for (let i = 0, p = (addresses[10] >>> 2) + 2; i < surface.pins.length; i++, p += 8) {
      for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
    }
    for (let i = 0, p = (addresses[16] >>> 2) + 4; i < surface.targets.length; i++, p += 16) {
      for (let j = 0; j < 3; j++) {
        floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
        floats[p + 6 + j] += (floats[p + 9 + j] - floats[p + 6 + j]) * t;
      }
    }
    for (let i = 0, p = (addresses[11] >>> 2) + 2; i < count; i++, p += 22) {
      for (let j = 0; j < 3; j++) {
        floats[p + j] += (floats[p + 10 + j] - floats[p + j]) * t;
        floats[p + 7 + j] += (floats[p + 17 + j] - floats[p + 7 + j]) * t;
      }
      q0.copyFromArray(floats, p + 3);
      q1.copyFromArray(floats, p + 13);
      Quaternion.slerp(q0, q1, t, q0);
      q0.copyToArray(floats, p + 3);
    }
  }

  private _sampleColliders(surface: Surface): number {
    let cap = 0;
    const owners = this._colliders;
    for (let i = 0, n = owners.length; i < n; i++) {
      const owner = owners[i];
      cap += "shapes" in owner ? owner.shapes.length : 1;
    }
    const memory = surface.memory;
    if (cap > surface.colliderCapacity) {
      surface.leaveBatch();
      ClothRuntime._api.cloth_reserve(memory.handle, cap, 0, 0);
      surface.colliderCapacity = cap;
    }
    const { words, floats, addresses } = memory.views;
    let count = 0;
    for (let i = 0, n = owners.length; i < n; i++) {
      const owner = owners[i];
      if (!this._active(owner)) continue;
      const shapes = "shapes" in owner ? owner.shapes : null;
      for (let j = 0, m = shapes?.length ?? 1; j < m; j++) {
        const shape = shapes?.[j] ?? null;
        if (shape && (shape.isTrigger || shape instanceof MeshColliderShape)) continue;
        const p = (addresses[11] >>> 2) + count * 22;
        if (shape) {
          words[p] = writePhysicsShape(shape, floats, p + 12);
          floats[p + 1] = shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
        } else {
          const collider = owner as ClothCollider;
          words[p] = collider._kind;
          floats[p + 1] = collider.friction;
          collider._writePose(floats, p + 12);
        }
        if (surface.colliderOwners[count] !== owner || surface.colliderShapes[count] !== shape) {
          floats.copyWithin(p + 2, p + 12, p + 22);
          surface.colliderOwners[count] = owner;
          surface.colliderShapes[count] = shape;
        }
        count++;
      }
    }
    surface.colliderOwners.length = surface.colliderShapes.length = count;
    return count;
  }

  private _active(c: Component): boolean {
    return !c.destroyed && c.enabled && c.scene === this.scene && c.entity.isActiveInHierarchy;
  }

  private _sampleZones(surface: Surface): number {
    const windZones = this._windZones;
    if (!windZones.length) return 0;
    const memory = surface.memory;
    if (surface.zoneCapacity < windZones.length) {
      surface.leaveBatch();
      surface.zoneCapacity = windZones.length;
      ClothRuntime._api.cloth_reserve(memory.handle, 0, 0, surface.zoneCapacity);
    }
    const { addresses, floats, words } = memory.views;
    let count = 0;
    for (let i = 0, n = windZones.length; i < n; i++) {
      const zone = windZones[i];
      if (this._active(zone)) {
        const p = (addresses[17] >>> 2) + 17 * count++;
        words[p] = zone.mode;
        zone._write(floats, p);
      }
    }
    return count;
  }

  private _writeParams(surface: Surface): void {
    if (!(this.solverFrequency > 0 && Number.isFinite(this.solverFrequency)))
      throw new Error("Cloth solverFrequency must be finite and positive.");
    const { floats, addresses } = surface.memory.views;
    const base = addresses[12] >>> 2;
    this._gravity.copyToArray(floats, base);
    this._windVelocity.copyToArray(floats, base + 3);
    floats[base + 6] = this.turbulence;
    floats[base + 7] = this.drag;
    floats[base + 8] = this.lift;
    floats[base + 9] = this.damping;
    floats[base + 10] = this.surfaceDensity;
    floats[base + 11] = this.stretchCompliance;
    floats[base + 12] = this.bendCompliance;
    floats[base + 13] = this.tetherSlack;
    floats[base + 14] = this.collisionMargin;
    floats[base + 15] = this.solverFrequency;
    floats[base + 16] = surface.reference ? this.inertiaScale : 1;
  }

  private _publish(surface: Surface): void {
    surface.restoreContent();
    const bounds = surface.memory.views.bounds;
    surface.bounds.min.copyFromArray(bounds);
    surface.bounds.max.copyFromArray(bounds, 3);
    surface.renderer._setRenderOverride(surface.primitive, surface.bounds, surface.winding < 0);
    surface.renderer._markOverrideBoundsDirty();
  }
}
