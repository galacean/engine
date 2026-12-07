import {
  Component,
  DependentMode,
  Entity,
  MeshRenderer,
  ModelMesh,
  Primitive,
  SkinnedMeshRenderer,
  Vector3,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { SceneCollider } from "./ClothAbi";
import { ClothSimulationSpace } from "./ClothFrame";
import { registerSceneCloth, submitSceneInterCollision, unregisterSceneCloth } from "./ClothScheduler";
import {
  ClothPinInput,
  ClothSamples,
  ClothSession,
  ClothSkinnedConstraints,
  ClothWeights,
  PreparedSurface,
  computeActiveRestArea,
  packSelfCollisionMask,
  resolveClothPins
} from "./ClothSession";
import type { ClothWindZone } from "./ClothWindZone";
import { bakeTopology } from "./TopologyBaker";

export type ClothPin = ClothPinInput;
export type Samples = ClothSamples;
export type { ClothSkinnedConstraints };

/** World-space XPBD simulation for an uploaded ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  sleepWhenCulled = true;
  turbulence = 0;
  drag = 0.05;
  lift = 0.02;
  /** Mass per unit rest surface area. */
  surfaceDensity = 0.2;
  damping = 0.05;
  /** Maximum free prediction speed in world units per second. Infinity leaves prediction uncapped. */
  maxSpeed = Infinity;
  stretchCompliance = 0;
  /** Separate compliance when edges are shorter than rest length, or null to match `stretchCompliance`. */
  compressionCompliance: number | null = null;
  bendCompliance = 0.002;
  tetherSlack = 0.05;
  /** Projection stiffness in `[0, 1]` applied when particles exceed tether limits. */
  tetherStiffness = 1;
  collisionMargin = 0.01;
  /** Increases effective mass of vertices in collider contact (`w_eff = w / (1 + scale * w * density * depth²)`). */
  collisionMassScale = 0;
  /** Generates virtual collision particles at stretch edge midpoints and triangle centroids. */
  virtualParticles = false;
  /** Fixed steps per second. At most 16 steps are taken per rendered frame. */
  solverFrequency = 240;
  inertiaReference: Entity | null = null;
  inertiaScale = 1;
  /** Multiplier in `[0, 1]` on frame angular inertia around the reference rotation axis. */
  angularInertia = 1;
  /** Multiplier on outward centrifugal flare under frame rotation relative to angular transport. */
  centrifugalInertia = 1;
  /** Free-particle speed threshold (world units/s) below which the cloth auto-sleeps after 0.4 s of stillness. 0 disables. */
  sleepThreshold = 0;
  /** Minimum separation distance between non-adjacent particles for self-collision. 0 disables. */
  selfCollisionDistance = 0;
  /** Self-collision projection stiffness in `[0, 1]`. */
  selfCollisionStiffness = 0.5;
  /** Minimum separation distance for collision against other Cloth components in the same group. 0 disables. */
  interCollisionDistance = 0;
  /** Inter-cloth collision projection stiffness in `[0, 1]`. */
  interCollisionStiffness = 0.5;
  /** Group identifier restricting inter-cloth collisions to matching groups. */
  interCollisionGroup = 0;
  /** Optional symmetric filter callback controlling whether two cloths collide. */
  interCollisionFilter: ((other: Cloth) => boolean) | null = null;
  /** Swept TOI continuous collision detection for fast spheres, capsules, boxes and convex hulls. */
  continuousCollision = false;
  /** Animation follow spring stiffness (`0` disables). */
  animDriveStiffness = 0;
  /** Render blend weight in `[0, 1]` between target animation pose (`0`) and simulated cloth (`1`). */
  blendWeight = 1;
  /** Optional upward `+Y` speed clamp in world units/s (`Infinity` disables). */
  maxUpwardSpeed = Infinity;
  /** Coulomb tangential friction coefficient for cloth self-collision (`>= 0`). */
  selfCollisionFriction = 0;
  /** Scale multiplier (`>= 0`, `0` disables) for two-way impulse feedback onto dynamic rigid bodies. */
  rigidBodyCoupling = 1;
  /** Position constraint solver iterations per substep (`1..8`). Higher values tighten stretch at extra CPU cost. */
  constraintIterations = 1;

  private _renderer: MeshRenderer | null = null;
  private _proxyMesh: ModelMesh | null = null;
  private _constraints: ClothSkinnedConstraints | null = null;
  private _windZones: ClothWindZone[] = [];
  private _colliders: SceneCollider[] = [];
  private _weldVertices = true;
  private _shearCompliance = -1;
  private _subMeshIndex = -1;
  private _simulationSpace = ClothSimulationSpace.World;
  private _gravity = new Vector3(0, -9.81, 0);
  private _windVelocity = new Vector3();
  private _linearInertia = new Vector3(1, 1, 1);
  private _externalForce = new Vector3();
  private _pins: ClothPin[] = [];
  private _weights: ClothWeights = null;
  private _selfMask: Uint8Array | null = null;
  @ignoreClone
  private _binding: PreparedSurface | ClothSession | null = null;
  private readonly _addPrimitiveRef = (primitive: Primitive, delta: number) =>
    this._addResourceReferCount(primitive, delta);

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

  /** Simulation coordinate space (`World` default, or floating-origin `Local` for large-world stability). */
  get simulationSpace(): ClothSimulationSpace {
    return this._simulationSpace;
  }

  set simulationSpace(value: ClothSimulationSpace) {
    if (this._simulationSpace === value) return;
    this._release();
    this._simulationSpace = value;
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
      for (const samples of [next?.maxDistances, next?.backstopDistances, next?.backstopRadii]) {
        if (samples && samples.length !== count)
          throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
      }
    }
    const needsNormals = next?.backstopRadii?.some((r) => r > 0) ?? false;
    if (
      binding instanceof ClothSession &&
      binding.mesh === binding.renderer.mesh &&
      !binding.sharedFabric &&
      needsNormals === !!binding.topology.normals
    ) {
      binding.configureSkinnedTargets(next, this.rigidBodyCoupling, this.solverFrequency);
    } else {
      this._release();
    }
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

  /** Independent compliance for quad diagonals (`< 0` follows `stretchCompliance`). */
  get shearCompliance(): number {
    return this._shearCompliance;
  }

  set shearCompliance(value: number) {
    const prevCustom = this._shearCompliance >= 0;
    this._shearCompliance = value;
    const nextCustom = value >= 0;
    if (prevCustom === nextCustom) return;
    if (this._binding instanceof ClothSession && !this._binding.setShearSplit(nextCustom)) {
      this._release();
    }
  }

  /** Restrict simulation edges & collision to a single subMesh (`-1` simulates all subMeshes). */
  get subMeshIndex(): number {
    return this._subMeshIndex;
  }

  set subMeshIndex(value: number) {
    if (this._subMeshIndex === value) return;
    this._release();
    this._subMeshIndex = value;
  }

  /** External world-space force accumulator applied for the next step (read-only view). */
  get externalForce(): Vector3 {
    return this._externalForce;
  }

  /** Number of simulated particles (after vertex welding). */
  get particleCount(): number {
    const binding = this._activeOrPrepared();
    return binding ? binding.topology.localPositions.length / 3 : 0;
  }

  /** Copy active structural, shear and bend constraint edge vertex pairs `[a0, b0, ...]` for wireframe inspection. */
  getConstraintEdges(): Uint32Array {
    const binding = this._activeOrPrepared();
    if (!binding) return new Uint32Array(0);
    const { stretch, bend } = binding.topology;
    const out = new Uint32Array(stretch.length + bend.length);
    out.set(stretch, 0);
    out.set(bend, stretch.length);
    return out;
  }

  /** Accumulate a continuous external force (Newtons) distributed over the cloth for the next simulation step. */
  addForce(force: Readonly<Vector3>): void {
    this._externalForce.add(force);
    if (force.x !== 0 || force.y !== 0 || force.z !== 0) this.wakeUp();
  }

  /** Apply an instantaneous world-space momentum impulse (`N*s`), optionally localized around `position` within `radius`. */
  addImpulse(impulse: Readonly<Vector3>, position?: Readonly<Vector3>, radius = -1): void {
    this._ensureSession()?.applyImpulse(impulse, position, radius, this.solverFrequency);
  }

  /** Set the world-space position of a vertex (e.g. for mouse dragging or pinned handle manipulation). */
  setVertexPosition(index: number, position: Readonly<Vector3>, resetVelocity = true): boolean {
    return this._ensureSession()?.setVertexPosition(index, position, resetVelocity, this.solverFrequency) ?? false;
  }

  /** Set `surfaceDensity` so that the total cloth rest mass equals `totalMass` (kg). */
  setTotalMass(totalMass: number): void {
    if (!(totalMass > 0 && Number.isFinite(totalMass))) {
      throw new RangeError("Cloth setTotalMass requires a finite positive mass.");
    }
    const renderer = this._resolveRenderer();
    const binding = this._activeOrPrepared(renderer);
    if (!binding) return;
    const totalArea = computeActiveRestArea(binding.topology, renderer);
    if (binding instanceof ClothSession) binding.restArea = totalArea;
    this.surfaceDensity = totalMass / Math.max(totalArea, 1e-6);
  }

  /** Restrict self-collision to a subset of particles (`0` skips, `1` participates, `null` enables all). */
  setSelfCollisionMask(mask: Uint8Array | readonly boolean[] | Samples | null): void {
    if (mask === null) {
      this._selfMask = null;
      if (this._binding instanceof ClothSession) this._binding.setSelfCollisionMask(null);
      return;
    }
    const binding = this._activeOrPrepared();
    if (!binding) return;
    const packed = packSelfCollisionMask(binding.topology, mask);
    this._selfMask = packed;
    if (binding instanceof ClothSession) binding.setSelfCollisionMask(packed);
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

  /** Local-space linear inertia per reference axis (`0` follows rigidly, `1` keeps full world inertia). */
  get linearInertia(): Vector3 {
    return this._linearInertia;
  }

  set linearInertia(value: Vector3) {
    if (this._linearInertia !== value) this._linearInertia.copyFrom(value);
  }

  /** Whether the solver is currently suspended due to frustum culling or stillness auto-sleep. */
  get isSleeping(): boolean {
    return this._binding instanceof ClothSession ? this._binding.isSleeping() : false;
  }

  /** Resume a sleeping cloth solver immediately. */
  wakeUp(): void {
    if (this._binding instanceof ClothSession) this._binding.wakeUp(this.solverFrequency);
  }

  /** Replace anchors. Per-vertex weights also pin vertices without explicit entries to the renderer entity. */
  setPins(pins: readonly ClothPin[], weights: ClothWeights = null): void {
    const owned: ClothPin[] = [];
    for (let i = 0, n = pins.length; i < n; i++) {
      const { vertex, weight, target, localPosition } = pins[i];
      owned.push({ vertex, weight, target, localPosition: localPosition && new Vector3().copyFrom(localPosition) });
    }
    const renderer = this.renderer;
    const binding = !this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null;
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
    if (!binding) return;
    const resolved = resolveClothPins(binding, owned, weights, !!this._proxyMesh);
    if (binding instanceof ClothSession) {
      if (!binding.updatePins(resolved, this._constraints, this.rigidBodyCoupling, this.solverFrequency)) {
        this._release();
        if (renderer && renderer.enabled && renderer.entity.isActiveInHierarchy) {
          const prepared = this._prepare(renderer);
          prepared.pins = resolved;
          const recreated = this._createSession(prepared);
          recreated.wakeRemaining = 1 / this.solverFrequency;
          recreated.publish();
        }
      }
    } else {
      binding.pins = resolved;
    }
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const session = this._binding;
    if (!(session instanceof ClothSession) || session.mesh !== session.renderer.mesh) return;
    if (!session.reset(this, this.inertiaReference, !!this._proxyMesh)) {
      const renderer = session.renderer;
      const wake = 1 / this.solverFrequency;
      this._release();
      const next = this._createSession(this._prepare(renderer));
      next.wakeRemaining = wake;
      next.publish();
    }
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    if (this._binding instanceof ClothSession) this._binding.clearInertia(this, this.inertiaReference);
  }

  /** Carry the current cloth shape with its reference's motion and discard inertia. */
  teleport(): void {
    if (this._binding instanceof ClothSession) this._binding.teleport(this, this.inertiaReference);
  }

  /** Read the latest published world-space position and optional normal of a render mesh vertex. */
  readVertex(index: number, outPosition: Vector3, outNormal?: Vector3): boolean {
    return this._binding instanceof ClothSession ? this._binding.readVertex(index, outPosition, outNormal) : false;
  }

  /** Copy the latest published world-space render vertex positions and optional normals into packed buffers. */
  readVertices(outPositions: Float32Array, outNormals?: Float32Array): number {
    return this._binding instanceof ClothSession ? this._binding.readVertices(outPositions, outNormals) : 0;
  }

  /** @internal */
  override _onEnableInScene(): void {
    registerSceneCloth(this.scene!, this);
  }

  /** @internal */
  override _onDisableInScene(): void {
    unregisterSceneCloth(this.scene!, this);
    this._release();
  }

  /** @internal */
  _onPreRenderUpdate(deltaTime: number): void {
    const renderer = this._resolveRenderer();
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed || renderer.scene !== this.scene) {
      this._release();
      return;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const binding = this._prepare(renderer);
    const created = !(binding instanceof ClothSession);
    const session = binding instanceof ClothSession ? binding : this._createSession(binding);
    session.step(
      this,
      this._colliders,
      this._windZones,
      this.scene!,
      this.engine.time.frameCount,
      deltaTime,
      this._canRender(),
      this.sleepWhenCulled,
      created,
      this.inertiaReference
    );
    this._externalForce.set(0, 0, 0);
    if (this.interCollisionDistance > 0 && this.interCollisionStiffness > 0) {
      submitSceneInterCollision(
        this.scene!,
        session,
        this.interCollisionDistance,
        this.interCollisionStiffness,
        this.interCollisionGroup
      );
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

  private _activeOrPrepared(renderer = this._resolveRenderer()): PreparedSurface | ClothSession | null {
    return (
      this._binding ??
      (!this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null)
    );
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

  private _prepare(renderer: MeshRenderer): PreparedSurface | ClothSession {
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
    const topology = bakeTopology(
      sim,
      this._weldVertices,
      renderer instanceof SkinnedMeshRenderer,
      backstop,
      this._subMeshIndex
    );
    const render = sim === mesh ? topology : bakeTopology(mesh, this._weldVertices);
    return (this._binding = { renderer, mesh, topology, render });
  }

  private _ensureSession(): ClothSession | null {
    if (this._binding instanceof ClothSession) return this._binding;
    const renderer = this._resolveRenderer();
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed) return null;
    const prepared = this._prepare(renderer);
    return prepared instanceof ClothSession ? prepared : this._createSession(prepared);
  }

  private _createSession(prepared: PreparedSurface): ClothSession {
    const pins = prepared.pins ?? resolveClothPins(prepared, this._pins, this._weights, !!this._proxyMesh);
    return (this._binding = ClothSession.create({
      owner: this,
      engine: this.engine,
      prepared,
      pins,
      constraints: this._constraints,
      params: this,
      proxyMesh: this._proxyMesh,
      inertiaReference: this.inertiaReference,
      simulationSpace: this._simulationSpace,
      weldVertices: this._weldVertices,
      subMeshIndex: this._subMeshIndex,
      selfMask: this._selfMask,
      addResourceRef: this._addPrimitiveRef
    }));
  }

  private _release(): void {
    const session = this._binding;
    this._binding = null;
    if (session instanceof ClothSession) session.release(this._addPrimitiveRef);
  }
}
