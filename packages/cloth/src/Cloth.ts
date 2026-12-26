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
  checkTargetLengths,
  computeActiveRestArea,
  resolveClothPins
} from "./ClothFabric";
import { ClothSimulationSpace } from "./ClothFrame";
import {
  ClothSession,
  ClothSkinnedConstraints,
  createSession,
  isSessionSleeping,
  publishSession,
  releaseSession,
  setSessionShearSplit,
  stepSession,
  wakeSession
} from "./ClothSession";
import {
  applySessionImpulse,
  clearSessionInertia,
  configureSessionTargets,
  readSessionVertex,
  readSessionVertices,
  resetSession,
  setSessionVertex,
  teleportSession,
  updateSessionPins
} from "./ClothSessionOps";
import { bakeSurface, bakeTopology } from "./TopologyBaker";

export interface ClothPin {
  vertex: number;
  weight?: number;
  target?: Entity;
  localPosition?: Vector3;
}
export type Samples = ClothSamples;
export type { ClothSkinnedConstraints };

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
  private _constraints: ClothTargetSamples | null = null;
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
    this._shearCompliance = value;
    if (prev === next) return;
    const session = this._session;
    if (session && !setSessionShearSplit(session, next)) this._invalidateSession();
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
    if (renderer.mesh !== mesh || mesh.destroyed || mesh.vertexCount !== render.renderMap.length) return null;
    const proxy = this._proxyMesh;
    if (proxy && (proxy.destroyed || proxy.vertexCount !== topology.renderMap.length)) return null;
    return binding;
  }
  private get _session(): ClothSession | null {
    const binding = this._currentBinding;
    return binding instanceof ClothSession ? binding : null;
  }

  setSkinnedConstraints(value: ClothSkinnedConstraints | null): void {
    const next = value && {
      maxDistances: value.maxDistances?.slice(),
      backstopDistances: value.backstopDistances?.slice(),
      backstopRadii: value.backstopRadii?.slice()
    };
    const binding = this._currentBinding;
    if (binding) checkTargetLengths(next, binding.topology.renderMap.length);
    const needsNormals = next?.backstopRadii?.some((r) => r > 0) ?? false;
    if (binding instanceof ClothSession && !binding.sharedFabric && needsNormals === !!binding.topology.normals)
      configureSessionTargets(binding, next);
    else this._invalidateSession();
    this._constraints = next;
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
    const binding = this._activeOrPrepared(this.renderer);
    if (binding) {
      const resolved = resolveClothPins(binding, owned, weights, !!this._proxyMesh);
      if (binding instanceof ClothSession) {
        if (!updateSessionPins(binding, resolved)) this._recreate(binding.renderer, owned, weights);
      } else binding.pins = resolved;
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }
  reset(): void {
    const s = this._session;
    if (s && !resetSession(s)) this._recreate(s.renderer);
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
  _invalidateSession(): void {
    const session = this._binding;
    this._binding = null;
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
    const previous = this._binding;
    const session = this._ensureSession();
    if (session && stepSession(session, deltaTime, this._canRender(), session !== previous))
      this._externalForce.set(0, 0, 0);
  }
  protected override _onDestroy(): void {
    this._invalidateSession();
    this.proxyMesh = null;
    super._onDestroy();
    this._renderer = this._weights = this._constraints = this.inertiaReference = null;
    this._colliders.length = this._pins.length = 0;
  }
  private _recreate(renderer: MeshRenderer, pins = this._pins, weights = this._weights): void {
    this._invalidateSession();
    if (!renderer.enabled || !renderer.entity.isActiveInHierarchy) return;
    const prepared = this._prepare(renderer);
    prepared.pins = resolveClothPins(prepared, pins, weights, !!this._proxyMesh);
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
    if (
      this.entity._templateOwner ||
      !(renderer?.mesh instanceof ModelMesh) ||
      renderer.mesh.destroyed ||
      this._proxyMesh?.destroyed
    )
      return null;
    return this._prepare(renderer);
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
      this._invalidateSession();
      throw new Error("Cloth does not support ModelMesh with BlendShapes.");
    }
    const binding = this._currentBinding;
    if (binding?.renderer === renderer) return binding;
    this._invalidateSession();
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
    const render = sim === mesh ? topology : bakeSurface(mesh, this._weldVertices);
    return (this._binding = { renderer, mesh, topology, render });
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
    const binding = this._prepare(renderer);
    return binding instanceof ClothSession ? binding : this._createSession(binding);
  }
  private _createSession(prepared: PreparedSurface): ClothSession {
    const pins = prepared.pins ?? resolveClothPins(prepared, this._pins, this._weights, !!this._proxyMesh);
    const s = createSession(this, prepared, pins, this._constraints);
    this._addResourceReferCount(s.primitive, 1);
    return (this._binding = s);
  }
}
