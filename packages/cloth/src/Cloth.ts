import {
  Buffer,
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
import type { SceneCollider } from "./ClothColliderSync";
import {
  type PreparedSurface,
  acquireSurface,
  bindInactivePins,
  checkTargetLengths,
  computeActiveRestArea,
  needsBackstop,
  resolveClothPins
} from "./ClothFabric";
import { ClothSimulationSpace } from "./ClothFrame";
import { ClothRuntime, liveSessions } from "./ClothRuntime";
import {
  ClothSession,
  createSession,
  isSessionSleeping,
  publishSession,
  releaseSession,
  stepSession,
  updateSessionFabric,
  wakeSession
} from "./ClothSession";
import {
  applySessionImpulse,
  clearSessionInertia,
  configureSessionTargets,
  readSessionVertex,
  readSessionVertices,
  resetSession,
  setSessionConstraints,
  setSessionVertex,
  teleportSession
} from "./ClothSessionOps";
import { releaseMeshBake, surfaceMatches } from "./TopologyBaker";

/** One value per simulation mesh vertex, before welding. */
export type Samples = readonly number[] | Float32Array;
export type ClothWeights = Samples | "colorRed" | null;

/** Attaches a simulation mesh vertex to a point in the target entity's local space. */
export interface ClothPin {
  vertex: number;
  weight?: number;
  target?: Entity;
  /** Required when an explicit target has a non-invertible transform at bind time, such as a zero scale. */
  localPosition?: Vector3;
}

/** Limits on motion relative to the skinned pose. */
export interface ClothSkinnedConstraints {
  maxDistances?: Samples;
  backstopDistances?: Samples;
  backstopRadii?: Samples;
}

/** Substep XPBD cloth simulation for an uploaded ModelMesh. */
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
  solverFrequency = 240;
  inertiaReference: Entity | null = null;
  inertiaScale = 1;
  angularInertia = 1;
  centrifugalInertia = 1;
  sleepThreshold = 0;
  selfCollisionDistance = 0;
  selfCollisionStiffness = 0.5;
  continuousCollision = false;
  blendWeight = 1;
  constraintIterations = 1;

  private _renderer: MeshRenderer | null = null;
  @ignoreClone
  private _proxyMesh: ModelMesh | null = null;
  private _constraints: ClothSkinnedConstraints | null = null;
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
  @ignoreClone
  private _binding: PreparedSurface | ClothSession | null = null;

  /** Only one active Cloth can drive a given renderer, including when subMeshIndex is set. */
  get renderer(): MeshRenderer | null {
    if (this._renderer) return this._renderer;
    if (this._binding && !this._binding.renderer.destroyed) return this._binding.renderer;
    let found: MeshRenderer | null = null;
    const components = this.entity._components;
    for (let i = 0, n = components.length; i < n; i++) {
      const c = components[i];
      if (c instanceof MeshRenderer) {
        if (found) return null;
        found = c;
      }
    }
    return found;
  }
  set renderer(value: MeshRenderer | null) {
    if (this._renderer !== value) {
      this._invalidateSession();
      this._renderer = value;
    }
  }
  get simulationSpace(): ClothSimulationSpace {
    return this._simulationSpace;
  }
  set simulationSpace(value: ClothSimulationSpace) {
    if (this._simulationSpace !== value) {
      this._invalidateSession();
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
    this._invalidateSession();
    if (this._proxyMesh && !this._proxyMesh.destroyed) this._addResourceReferCount(this._proxyMesh, -1);
    this._proxyMesh = value;
    if (value) this._addResourceReferCount(value, 1);
  }
  get weldVertices(): boolean {
    return this._weldVertices;
  }
  set weldVertices(value: boolean) {
    if (this._weldVertices !== value) {
      this._invalidateSession();
      this._weldVertices = value;
    }
  }
  get shearCompliance(): number {
    return this._shearCompliance;
  }
  set shearCompliance(value: number) {
    const prev = this._shearCompliance >= 0;
    const next = value >= 0;
    if (prev !== next) {
      const session = this._session;
      if (session) updateSessionFabric(session, session.pins, next);
    }
    this._shearCompliance = value;
  }
  get subMeshIndex(): number {
    return this._subMeshIndex;
  }
  set subMeshIndex(value: number) {
    if (this._subMeshIndex !== value) {
      this._invalidateSession();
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
    const session = this._session;
    return session ? isSessionSleeping(session) : false;
  }

  private get _currentBinding(): PreparedSurface | ClothSession | null {
    const binding = this._binding;
    if (!binding) return null;
    const { renderer, mesh, render, topology } = binding;
    if (renderer.mesh !== mesh || !surfaceMatches(mesh, render)) return null;
    const proxy = this._proxyMesh;
    return proxy && !surfaceMatches(proxy, topology) ? null : binding;
  }
  private get _session(): ClothSession | null {
    const binding = this._currentBinding;
    return binding instanceof ClothSession ? binding : null;
  }

  setSkinnedConstraints(value: ClothSkinnedConstraints | null): void {
    if (!value && !this._constraints) return;
    const next = value && {
      maxDistances: value.maxDistances?.slice(),
      backstopDistances: value.backstopDistances?.slice(),
      backstopRadii: value.backstopRadii?.slice()
    };
    const binding = this._currentBinding;
    if (binding instanceof ClothSession && !binding.sharedFabric) {
      const replacement = setSessionConstraints(binding, next, this._pins, this._weights);
      this._constraints = next;
      if (replacement) {
        this._pins = replacement.pins;
        this._invalidateSession(replacement.prepared);
      }
      return;
    }
    if (binding) checkTargetLengths(next, binding.topology.renderMap.length);
    this._constraints = next;
    // Keep the bake, but invalidate any in-flight creation using the old configuration.
    if (binding && !(binding instanceof ClothSession) && binding.topology.backstop === needsBackstop(next))
      this._binding = { ...binding };
    else this._invalidateSession();
  }
  getConstraintEdges(): Uint32Array {
    const b = this._activeOrPrepared();
    if (!b) return new Uint32Array(0);
    const { stretch, bend } = b.topology;
    const out = new Uint32Array(stretch.length + bend.length);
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
    const binding = this._activeOrPrepared();
    if (!binding) return;
    const totalArea = computeActiveRestArea(this, binding);
    this.surfaceDensity = totalMass / Math.max(totalArea, 1e-6);
  }
  wakeUp(): void {
    const session = this._session;
    if (session) wakeSession(session);
  }
  setPins(pins: readonly ClothPin[], weights: ClothWeights = null): void {
    const owned = pins.map(({ vertex, weight, target, localPosition }) => ({
      vertex,
      weight,
      target,
      localPosition: localPosition && new Vector3().copyFrom(localPosition)
    }));
    // An interleaved buffer needs just one read when this call also bakes the topology.
    const cache = weights === "colorRed" ? new Map<Buffer, Uint8Array>() : undefined;
    const binding = this._activeOrPrepared(this.renderer, cache);
    let prepared: PreparedSurface | undefined;
    if (binding) {
      const resolved = resolveClothPins(binding, owned, weights, this._proxyMesh, cache);
      if (binding instanceof ClothSession)
        configureSessionTargets(binding, binding.targetConfig, bindInactivePins(binding, resolved));
      else prepared = { ...binding, pins: resolved };
    }
    const { _pins: previousPins, _weights: previousWeights } = this;
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
    if (prepared) this._binding = prepared;
    if (prepared?.replacesSession) {
      try {
        this._publishInitialPose();
      } catch (error) {
        // A backend callback may already have replaced this binding.
        if (this._binding === prepared) {
          this._binding = binding;
          this._pins = previousPins;
          this._weights = previousWeights;
        }
        throw error;
      }
    }
  }
  reset(): void {
    if (this._binding instanceof ClothSession) {
      const session = this._session;
      if (session && resetSession(session)) return;
      this._invalidateSession();
    } else if (!this._binding?.replacesSession) return;
    this._publishInitialPose();
  }
  clearInertia(): void {
    const session = this._session;
    if (session) clearSessionInertia(session);
  }
  teleport(): void {
    const session = this._session;
    if (session) teleportSession(session);
  }
  readVertex(index: number, outPosition: Vector3, outNormal?: Vector3): boolean {
    const session = this._session;
    return session ? readSessionVertex(session, index, outPosition, outNormal) : false;
  }
  readVertices(outPositions: Float32Array, outNormals?: Float32Array): number {
    const session = this._session;
    return session ? readSessionVertices(session, outPositions, outNormals) : 0;
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    this.scene!._componentsManager._addPreRenderUpdate(this);
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    this.scene!._componentsManager._removePreRenderUpdate(this);
    this._invalidateSession();
  }

  /**
   * @internal
   */
  _invalidateSession(replacement: PreparedSurface | null = null): void {
    const session = this._binding;
    // Publish the new binding before the backend can reenter during destroy().
    this._binding = replacement;
    if (session) releaseMeshBake(session.mesh, session.topology);
    if (session instanceof ClothSession) {
      this._addResourceReferCount(session.primitive, -1);
      releaseSession(session);
    }
  }

  /**
   * @internal
   */
  _onClone(target: Cloth): void {
    target.proxyMesh = this._proxyMesh;
  }

  /**
   * @internal
   */
  _onPreRenderUpdate(deltaTime: number): void {
    const session = this._ensureSession();
    if (session && stepSession(session, deltaTime, this._canRender())) this._externalForce.set(0, 0, 0);
  }
  protected override _onDestroy(): void {
    this._invalidateSession();
    this.proxyMesh = null;
    super._onDestroy();
    this._renderer = this._weights = this._constraints = this.inertiaReference = null;
    this._colliders.length = this._pins.length = 0;
  }
  private _publishInitialPose(): void {
    if (!ClothRuntime.backend) return;
    const session = this._ensureSession();
    if (session) {
      session.wakeRemaining = 1 / this.solverFrequency;
      publishSession(session);
    }
  }
  private _resolveRenderer(): MeshRenderer | null {
    const renderer = this.renderer;
    if (!renderer && this.entity.getComponent(MeshRenderer))
      throw new Error("Multiple MeshRenderers on this entity. Set Cloth.renderer explicitly.");
    return renderer;
  }
  private _activeOrPrepared(
    renderer = this._resolveRenderer(),
    cache?: Map<Buffer, Uint8Array>
  ): PreparedSurface | ClothSession | null {
    if (
      this.entity._templateOwner ||
      !(renderer?.mesh instanceof ModelMesh) ||
      renderer.mesh.destroyed ||
      this._proxyMesh?.destroyed
    )
      return null;
    return this._bindingFor(renderer) ?? this._prepare(renderer, cache);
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
  private _bindingFor(renderer: MeshRenderer): PreparedSurface | ClothSession | null {
    const mesh = renderer.mesh;
    if (mesh instanceof ModelMesh && (mesh.blendShapeCount || this._proxyMesh?.blendShapeCount)) {
      this._invalidateSession();
      throw new Error("Cloth does not support ModelMesh with BlendShapes.");
    }
    const binding = this._currentBinding;
    return binding?.renderer === renderer ? binding : null;
  }
  private _prepare(renderer: MeshRenderer, cache?: Map<Buffer, Uint8Array>): PreparedSurface {
    const mesh = renderer.mesh;
    // A topology query can prepare a replacement before reset() or setPins() publishes it.
    const replacesSession = this._binding instanceof ClothSession || this._binding?.replacesSession;
    this._invalidateSession();
    if (!(mesh instanceof ModelMesh)) throw new Error("Cloth requires an uploaded ModelMesh.");
    const prepared = acquireSurface(this, renderer, mesh, needsBackstop(this._constraints), cache);
    prepared.replacesSession = replacesSession;
    return (this._binding = prepared);
  }
  private _ensureSession(): ClothSession | null {
    if (!this._phasedActiveInScene) return null;
    const renderer = this._resolveRenderer();
    if (
      !renderer?.mesh ||
      renderer.destroyed ||
      renderer.mesh.destroyed ||
      this._proxyMesh?.destroyed ||
      renderer.scene !== this.scene
    ) {
      this._invalidateSession();
      return null;
    }
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return null;
    const binding = this._bindingFor(renderer);
    if (binding instanceof ClothSession) {
      const active = binding.topology.activeMask;
      if (active && renderer instanceof SkinnedMeshRenderer && renderer.skin) {
        // A late skin replaces only the inactive pins appended by bindInactivePins.
        const { pins } = binding;
        let end = pins.length;
        while (end && !active[pins[end - 1].particle]) end--;
        if (end !== pins.length) configureSessionTargets(binding, binding.targetConfig, pins.slice(0, end));
      }
      return binding;
    }
    const cache = binding ? undefined : new Map<Buffer, Uint8Array>();
    const prepared = binding ?? this._prepare(renderer, cache);
    const pins = prepared.pins ?? resolveClothPins(prepared, this._pins, this._weights, this._proxyMesh, cache);
    const s = createSession(this, prepared, bindInactivePins(prepared, pins), this._constraints);
    // Backend callbacks can disable or rebind the owner during creation.
    if (this._binding !== prepared) {
      releaseSession(s);
      return null;
    }
    liveSessions.set(renderer, s);
    this._addResourceReferCount(s.primitive, 1);
    return (this._binding = s);
  }
}
