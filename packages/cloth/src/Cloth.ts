import {
  Component,
  DependentMode,
  Entity,
  MeshRenderer,
  ModelMesh,
  SkinnedMeshRenderer,
  Vector3,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import type { ClothTargetSamples } from "./ClothAbi";
import type { SceneCollider } from "./ClothColliderSync";
import {
  ClothSamples,
  ClothWeights,
  PreparedSurface,
  computeActiveRestArea,
  packSelfCollisionMask,
  resolveClothPins
} from "./ClothFabric";
import { ClothSimulationSpace } from "./ClothFrame";
import type { ClothKernel } from "./ClothRuntime";
import { registerSceneCloth, submitSceneInterCollision, unregisterSceneCloth } from "./ClothScheduler";
import {
  ClothSession,
  type ClothSkinnedConstraints,
  createSession,
  publishSession,
  releaseSession,
  setSessionSelfMask,
  stepSession
} from "./ClothSession";
import {
  applySessionImpulse,
  clearSessionInertia,
  configureSessionTargets,
  isSessionSleeping,
  readSessionVertex,
  readSessionVertices,
  resetSession,
  setSessionShearSplit,
  setSessionVertex,
  teleportSession,
  updateSessionPins,
  wakeSession
} from "./ClothSessionOps";
import type { ClothWindZone } from "./ClothWindZone";
import { bakeTopology } from "./TopologyBaker";

export interface ClothPin {
  vertex: number;
  weight?: number;
  target?: Entity;
  localPosition?: Vector3;
}
export type Samples = ClothSamples;
export type { ClothSkinnedConstraints };

/** World-space XPBD simulation for an uploaded ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  sleepWhenCulled = true;
  turbulence = 0;
  drag = 0.05;
  lift = 0.02;
  surfaceDensity = 0.2;
  damping = 0.05;
  maxSpeed = Infinity;
  stretchCompliance = 0;
  compressionCompliance: number | null = null;
  bendCompliance = 0.002;
  tetherSlack = 0.05;
  tetherStiffness = 1;
  collisionMargin = 0.01;
  collisionMassScale = 0;
  virtualParticles = false;
  solverFrequency = 240;
  inertiaReference: Entity | null = null;
  inertiaScale = 1;
  angularInertia = 1;
  centrifugalInertia = 1;
  sleepThreshold = 0;
  selfCollisionDistance = 0;
  selfCollisionStiffness = 0.5;
  interCollisionDistance = 0;
  interCollisionStiffness = 0.5;
  interCollisionGroup = 0;
  interCollisionFilter: ((other: Cloth) => boolean) | null = null;
  continuousCollision = false;
  animDriveStiffness = 0;
  blendWeight = 1;
  maxUpwardSpeed = Infinity;
  selfCollisionFriction = 0;
  rigidBodyCoupling = 1;
  constraintIterations = 1;

  private _renderer: MeshRenderer | null = null;
  @ignoreClone
  private _proxyMesh: ModelMesh | null = null;
  private _constraints: ClothTargetSamples | null = null;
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

  get renderer(): MeshRenderer | null {
    if (this._renderer) return this._renderer;
    if (this._binding && !this._binding.renderer.destroyed) return this._binding.renderer;
    let found: MeshRenderer | null = null;
    for (let i = 0, c = this.entity._components, n = c.length; i < n; i++) {
      if (c[i] instanceof MeshRenderer) {
        if (found) return null;
        found = c[i] as MeshRenderer;
      }
    }
    return found;
  }

  set renderer(value: MeshRenderer | null) {
    if (this._renderer !== value) {
      this._release();
      this._renderer = value;
    }
  }

  get simulationSpace(): ClothSimulationSpace {
    return this._simulationSpace;
  }

  set simulationSpace(value: ClothSimulationSpace) {
    if (this._simulationSpace !== value) {
      this._release();
      this._simulationSpace = value;
    }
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
    if (this._proxyMesh && !this._proxyMesh.destroyed) this._addResourceReferCount(this._proxyMesh, -1);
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
      const count = binding.topology.renderMap.length,
        lists = [next?.maxDistances, next?.backstopDistances, next?.backstopRadii];
      for (let i = 0; i < 3; i++) {
        if (lists[i] && lists[i]!.length !== count)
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
      configureSessionTargets(binding, next);
    } else this._release();
    this._constraints = next;
  }

  get weldVertices(): boolean {
    return this._weldVertices;
  }

  set weldVertices(value: boolean) {
    if (this._weldVertices !== value) {
      this._release();
      this._weldVertices = value;
    }
  }

  get shearCompliance(): number {
    return this._shearCompliance;
  }

  set shearCompliance(value: number) {
    const prev = this._shearCompliance >= 0,
      next = value >= 0;
    this._shearCompliance = value;
    if (prev !== next && this._binding instanceof ClothSession && !setSessionShearSplit(this._binding, next))
      this._release();
  }

  get subMeshIndex(): number {
    return this._subMeshIndex;
  }

  set subMeshIndex(value: number) {
    if (this._subMeshIndex !== value) {
      this._release();
      this._subMeshIndex = value;
    }
  }

  get externalForce(): Vector3 {
    return this._externalForce;
  }

  get particleCount(): number {
    const b = this._activeOrPrepared();
    return b ? b.topology.localPositions.length / 3 : 0;
  }

  getConstraintEdges(): Uint32Array {
    const b = this._activeOrPrepared();
    if (!b) return new Uint32Array(0);
    const { stretch, bend } = b.topology,
      out = new Uint32Array(stretch.length + bend.length);
    out.set(stretch, 0);
    out.set(bend, stretch.length);
    return out;
  }

  addForce(force: Readonly<Vector3>): void {
    this._externalForce.add(force);
    if (force.x || force.y || force.z) this.wakeUp();
  }

  addImpulse(impulse: Readonly<Vector3>, position?: Readonly<Vector3>, radius = -1): void {
    const s = this._ensureSession();
    if (s) applySessionImpulse(s, impulse, position, radius);
  }

  setVertexPosition(index: number, position: Readonly<Vector3>, resetVelocity = true): boolean {
    const s = this._ensureSession();
    return s ? setSessionVertex(s, index, position, resetVelocity) : false;
  }

  setTotalMass(totalMass: number): void {
    if (!(totalMass > 0 && Number.isFinite(totalMass)))
      throw new RangeError("Cloth setTotalMass requires a finite positive mass.");
    const renderer = this._resolveRenderer(),
      binding = this._activeOrPrepared(renderer);
    if (!binding) return;
    const totalArea = computeActiveRestArea(binding.topology, renderer);
    if (binding instanceof ClothSession) binding.restArea = totalArea;
    this.surfaceDensity = totalMass / Math.max(totalArea, 1e-6);
  }

  setSelfCollisionMask(mask: Uint8Array | readonly boolean[] | Samples | null): void {
    if (mask === null) {
      this._selfMask = null;
      if (this._binding instanceof ClothSession) setSessionSelfMask(this._binding, null);
      return;
    }
    const binding = this._activeOrPrepared();
    if (!binding) return;
    const packed = packSelfCollisionMask(binding.topology, mask);
    this._selfMask = packed;
    if (binding instanceof ClothSession) setSessionSelfMask(binding, packed);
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

  get linearInertia(): Vector3 {
    return this._linearInertia;
  }
  set linearInertia(value: Vector3) {
    if (this._linearInertia !== value) this._linearInertia.copyFrom(value);
  }

  get isSleeping(): boolean {
    return this._binding instanceof ClothSession ? isSessionSleeping(this._binding) : false;
  }

  wakeUp(): void {
    if (this._binding instanceof ClothSession) wakeSession(this._binding);
  }

  setPins(pins: readonly ClothPin[], weights: ClothWeights = null): void {
    const owned: ClothPin[] = [];
    for (let i = 0; i < pins.length; i++) {
      const { vertex, weight, target, localPosition } = pins[i];
      owned.push({ vertex, weight, target, localPosition: localPosition && new Vector3().copyFrom(localPosition) });
    }
    const renderer = this.renderer,
      binding = !this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null;
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
    if (!binding) return;
    const resolved = resolveClothPins(binding, owned, weights, !!this._proxyMesh);
    if (binding instanceof ClothSession) {
      if (!updateSessionPins(binding, resolved, this._constraints)) this._recreate(renderer, resolved);
    } else binding.pins = resolved;
  }

  reset(): void {
    const s = this._binding;
    if (s instanceof ClothSession && s.mesh === s.renderer.mesh && !resetSession(s)) this._recreate(s.renderer);
  }

  clearInertia(): void {
    if (this._binding instanceof ClothSession) clearSessionInertia(this._binding);
  }

  teleport(): void {
    if (this._binding instanceof ClothSession) teleportSession(this._binding);
  }

  readVertex(index: number, outPosition: Vector3, outNormal?: Vector3): boolean {
    return this._binding instanceof ClothSession
      ? readSessionVertex(this._binding, index, outPosition, outNormal)
      : false;
  }

  readVertices(outPositions: Float32Array, outNormals?: Float32Array): number {
    return this._binding instanceof ClothSession ? readSessionVertices(this._binding, outPositions, outNormals) : 0;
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
  _invalidateSession(kernel?: ClothKernel | null): void {
    this._release(kernel);
  }

  /** @internal */
  _onClone(target: Cloth): void {
    target.proxyMesh = this._proxyMesh;
  }

  /** @internal */
  _onPreRenderUpdate(deltaTime: number): void {
    const renderer = this._resolveRenderer();
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed || renderer.scene !== this.scene) {
      this._release();
      return;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const binding = this._prepare(renderer),
      created = !(binding instanceof ClothSession),
      session = binding instanceof ClothSession ? binding : this._createSession(binding);
    if (stepSession(session, deltaTime, this._canRender(), created)) this._externalForce.set(0, 0, 0);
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
    this._binding = this._renderer = this._weights = this._constraints = this.inertiaReference = null;
    this._colliders.length = this._pins.length = this._windZones.length = 0;
  }

  private _recreate(renderer: MeshRenderer | null, resolvedPins?: PreparedSurface["pins"]): void {
    this._release();
    if (!renderer || !renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const prepared = this._prepare(renderer);
    if (resolvedPins) prepared.pins = resolvedPins;
    const next = this._createSession(prepared);
    next.wakeRemaining = 1 / this.solverFrequency;
    publishSession(next);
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
    const sim = this._proxyMesh ?? mesh,
      backstop = this._constraints?.backstopRadii?.some((r) => r > 0) ?? false;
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
    const s = createSession(this, prepared, pins, this._constraints, this._selfMask);
    this._addResourceReferCount(s.primitive, 1);
    return (this._binding = s);
  }

  private _release(kernel?: ClothKernel | null): void {
    const session = this._binding;
    this._binding = null;
    if (session instanceof ClothSession) {
      this._addResourceReferCount(session.primitive, -1);
      releaseSession(session, kernel);
    }
  }
}
