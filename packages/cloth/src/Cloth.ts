import {
  Component,
  DependentMode,
  Entity,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Quaternion,
  SkinnedMeshRenderer,
  Vector3,
  dependentComponents,
  ignoreClone
} from "@galacean/engine";
import {
  ClothParamsOffset,
  ClothSlot,
  SceneCollider,
  advanceHistory,
  applyCouplingFeedback,
  samplePins,
  sampleReferencePose,
  writeParams
} from "./ClothAbi";
import {
  ClothPinInput,
  ClothSamples,
  ClothSkinnedConstraints,
  ClothWeights,
  computeActiveRestArea,
  configureSurfaceTargets,
  createClothSurface,
  hasCustomInertia,
  packSelfCollisionMask,
  pushSimulationFrame,
  releaseClothSurface,
  resetClothSurface,
  resolveClothPins,
  resolveFrameEntity,
  resolveSurfaceReference,
  sampleClothColliders,
  sampleClothZones,
  sampleSurfaceReference,
  sampleSurfaceTargets,
  snapSurfaceMotionSamples,
  sortedRigidPinIds,
  syncSurfaceSimulationFrame,
  updateSurfaceTethers,
  uploadSelfCollisionMask
} from "./ClothBinding";
import { ClothRuntime, getExtendedKernel } from "./ClothRuntime";
import {
  ClothSimulationSpace,
  copySimFrame,
  lerpSimFrame,
  sampleSimFrame,
  simFramesEqual,
  worldDirToSim,
  worldPointToSim
} from "./ClothFrame";
import {
  ClothSurface,
  PreparedSurface,
  registerSceneCloth,
  submitSceneInterCollision,
  unregisterSceneCloth
} from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { bakeTopology } from "./TopologyBaker";

export type ClothPin = ClothPinInput;
export type Samples = ClothSamples;
export type { ClothSkinnedConstraints };

/** World-space XPBD simulation for an uploaded ModelMesh. */
@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
export class Cloth extends Component {
  private static _teleportPosition = new Vector3();
  private static _teleportRotation = new Quaternion();
  private static _teleportDelta = new Quaternion();
  private static _cmdVec = new Vector3();
  private static _cmdDir = new Float32Array(3);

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
  private _binding: PreparedSurface | ClothSurface | null = null;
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
      for (const samples of [next?.maxDistances, next?.backstopDistances, next?.backstopRadii])
        if (samples && samples.length !== count)
          throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
    }
    const needsNormals = next?.backstopRadii?.some((r) => r > 0) ?? false;
    if (
      binding instanceof ClothSurface &&
      !binding.sharedFabric &&
      binding.mesh === binding.renderer.mesh &&
      needsNormals === !!binding.topology.normals
    ) {
      configureSurfaceTargets(binding, next, binding.pins);
      updateSurfaceTethers(binding);
      sampleSurfaceTargets(binding, true);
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

  /** Independent compliance for quad diagonals (`< 0` follows `stretchCompliance`). */
  get shearCompliance(): number {
    return this._shearCompliance;
  }

  set shearCompliance(value: number) {
    const prevCustom = this._shearCompliance >= 0;
    this._shearCompliance = value;
    const nextCustom = value >= 0;
    if (prevCustom === nextCustom) return;
    const binding = this._binding;
    if (!(binding instanceof ClothSurface)) return;
    if (binding.sharedFabric) {
      this._release();
      return;
    }
    const ext = getExtendedKernel(ClothRuntime._api);
    ext?.cloth_set_shear_split?.(
      binding.memory.handle,
      nextCustom ? binding.topology.shearStart : binding.topology.stretch.length / 2
    );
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
    const renderer = this._resolveRenderer();
    const binding =
      this._binding ??
      (!this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null);
    return binding ? binding.topology.localPositions.length / 3 : 0;
  }

  /** Copy active structural, shear and bend constraint edge vertex pairs `[a0, b0, ...]` for wireframe inspection. */
  getConstraintEdges(): Uint32Array {
    const renderer = this._resolveRenderer();
    const binding =
      this._binding ??
      (!this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null);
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
    const surface = this._ensureSurface();
    if (!surface) return;
    const ext = getExtendedKernel(ClothRuntime._api);
    if (!ext?.cloth_apply_impulse) {
      throw new Error("Cloth impulse requires a WASM binary with Phase 6 extensions.");
    }
    let ix = impulse.x,
      iy = impulse.y,
      iz = impulse.z;
    let px = position?.x ?? 0,
      py = position?.y ?? 0,
      pz = position?.z ?? 0;
    if (surface.localSpace) {
      const frame = surface.prevSimFrame ?? surface.simFrame;
      if (frame) {
        worldDirToSim(ix, iy, iz, frame, Cloth._cmdDir, 0);
        ix = Cloth._cmdDir[0];
        iy = Cloth._cmdDir[1];
        iz = Cloth._cmdDir[2];
        if (position !== undefined && radius >= 0) {
          worldPointToSim(px, py, pz, frame, Cloth._cmdVec);
          px = Cloth._cmdVec.x;
          py = Cloth._cmdVec.y;
          pz = Cloth._cmdVec.z;
        }
      }
    }
    ext.cloth_apply_impulse(surface.memory.handle, ix, iy, iz, px, py, pz, radius);
    this.wakeUp();
  }

  /** Set the world-space position of a vertex (e.g. for mouse dragging or pinned handle manipulation). */
  setVertexPosition(index: number, position: Readonly<Vector3>, resetVelocity = true): boolean {
    const surface = this._ensureSurface();
    if (!surface) return false;
    const renderMap = surface.topology.renderMap;
    if (!Number.isInteger(index) || index < 0 || index >= renderMap.length) return false;
    const ext = getExtendedKernel(ClothRuntime._api);
    if (!ext?.cloth_set_particle) {
      throw new Error("Cloth setVertexPosition requires a WASM binary with Phase 6 extensions.");
    }
    let px = position.x,
      py = position.y,
      pz = position.z;
    if (surface.localSpace) {
      const frame = surface.prevSimFrame ?? surface.simFrame;
      if (frame) {
        worldPointToSim(px, py, pz, frame, Cloth._cmdVec);
        px = Cloth._cmdVec.x;
        py = Cloth._cmdVec.y;
        pz = Cloth._cmdVec.z;
      }
    }
    const ok = ext.cloth_set_particle(surface.memory.handle, renderMap[index], px, py, pz, resetVelocity ? 1 : 0);
    if (ok) {
      this.wakeUp();
      return true;
    }
    return false;
  }

  /** Set `surfaceDensity` so that the total cloth rest mass equals `totalMass` (kg). */
  setTotalMass(totalMass: number): void {
    if (!(totalMass > 0 && Number.isFinite(totalMass))) {
      throw new RangeError("Cloth setTotalMass requires a finite positive mass.");
    }
    const renderer = this._resolveRenderer();
    const binding =
      this._binding ??
      (!this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null);
    if (!binding) return;
    const totalArea = computeActiveRestArea(binding.topology, renderer);
    if (binding instanceof ClothSurface) binding.restArea = totalArea;
    this.surfaceDensity = totalMass / Math.max(totalArea, 1e-6);
  }

  /** Restrict self-collision to a subset of particles (`0` skips, `1` participates, `null` enables all). */
  setSelfCollisionMask(mask: Uint8Array | readonly boolean[] | Samples | null): void {
    if (mask === null) {
      this._selfMask = null;
      const binding = this._binding;
      if (binding instanceof ClothSurface && binding.hasSelfMask) {
        const { addresses, bytes } = binding.memory.views;
        const addr = addresses[ClothSlot.SelfMask];
        const count = binding.topology.localPositions.length / 3;
        if (addr) bytes.fill(1, addr, addr + count);
        binding.hasSelfMask = false;
      }
      return;
    }
    const renderer = this._resolveRenderer();
    const binding =
      this._binding ??
      (!this.entity._templateOwner && renderer?.mesh instanceof ModelMesh ? this._prepare(renderer) : null);
    if (!binding) return;
    const packed = packSelfCollisionMask(binding.topology, mask);
    this._selfMask = packed;
    if (binding instanceof ClothSurface) uploadSelfCollisionMask(binding, packed);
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
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return false;
    return surface.wakeRemaining === null || surface.stillAsleep;
  }

  /** Resume a sleeping cloth solver immediately. */
  wakeUp(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return;
    if (surface.stillAsleep) {
      ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
      surface.stillAsleep = false;
    }
    surface.wakeRemaining = Math.max(surface.wakeRemaining ?? 0, 1 / this.solverFrequency);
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
    if (binding) {
      const resolved = resolveClothPins(binding, owned, weights, !!this._proxyMesh);
      this._pins = owned;
      this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
      if (binding instanceof ClothSurface && binding.sharedFabric) {
        const nextTetherKey = sortedRigidPinIds(resolved).join(",");
        if (resolved.length > binding.pinCapacity || nextTetherKey !== binding.tetherKey) {
          this._release();
          if (renderer && renderer.enabled && renderer.entity.isActiveInHierarchy) {
            const prepared = this._prepare(renderer);
            prepared.pins = resolved;
            const recreated = this._createSurface(prepared);
            recreated.wakeRemaining = 1 / this.solverFrequency;
            recreated.publish();
          }
          return;
        }
      }
      if (binding instanceof ClothSurface) configureSurfaceTargets(binding, this._constraints, resolved);
      binding.pins = resolved;
      if (binding instanceof ClothSurface) {
        sampleSurfaceTargets(binding, true);
        if (!binding.sharedFabric) updateSurfaceTethers(binding);
        samplePins(binding.memory.views, binding.pins, true, this.rigidBodyCoupling);
        binding.wakeRemaining = 1 / this.solverFrequency;
      }
      return;
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    if (!resetClothSurface(surface, this, this.inertiaReference, !!this._proxyMesh)) {
      const renderer = surface.renderer;
      const wake = 1 / this.solverFrequency;
      this._release();
      const prepared = this._prepare(renderer);
      const next = this._createSurface(prepared);
      next.wakeRemaining = wake;
      next.publish();
    }
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return;
    ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
    surface.stillAsleep = false;
    surface.reference = null;
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      sampleSimFrame(resolveFrameEntity(surface.renderer, this.inertiaReference), surface.simFrame);
      copySimFrame(surface.prevSimFrame, surface.simFrame);
      pushSimulationFrame(surface, false);
      surface.inertiaActive = hasCustomInertia(this);
    } else {
      sampleSurfaceReference(surface, this, this.inertiaReference);
    }
    snapSurfaceMotionSamples(surface, this.rigidBodyCoupling, this.solverFrequency);
  }

  /** Carry the current cloth shape with its reference's motion and discard inertia. */
  teleport(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    surface.stillAsleep = false;
    const api = ClothRuntime._api;
    const memory = surface.memory;
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      sampleSimFrame(resolveFrameEntity(surface.renderer, this.inertiaReference), surface.simFrame);
      copySimFrame(surface.prevSimFrame, surface.simFrame);
      api.cloth_clear_inertia(memory.handle);
      pushSimulationFrame(surface, true);
      surface.inertiaActive = hasCustomInertia(this);
    } else {
      const ref = resolveSurfaceReference(surface, this.inertiaReference);
      if (ref && surface.reference === ref) {
        const views = memory.views;
        const { floats, addresses } = views;
        const p = (addresses[ClothSlot.Params] >>> 2) + ClothParamsOffset.CurrentPivot;
        const x = floats[p],
          y = floats[p + 1],
          z = floats[p + 2];
        const dq = Cloth._teleportDelta.copyFromArray(floats, p + 3).conjugate();
        // Sample at the same precision as the previous pose so an unchanged pose yields identity.
        sampleReferencePose(views, ref, false);
        const position = Cloth._teleportPosition.copyFromArray(floats, p);
        const rotation = Cloth._teleportRotation.copyFromArray(floats, p + 3);
        Quaternion.multiply(rotation, dq, dq);
        if (dq.w < 0) Quaternion.scale(dq, -1, dq);
        dq.normalize();
        api.cloth_transport(
          memory.handle,
          x,
          y,
          z,
          position.x - x,
          position.y - y,
          position.z - z,
          dq.x,
          dq.y,
          dq.z,
          dq.w
        );
        surface.inertiaActive = hasCustomInertia(this);
      } else {
        api.cloth_clear_inertia(memory.handle);
        surface.reference = null;
        sampleSurfaceReference(surface, this, this.inertiaReference);
      }
    }
    snapSurfaceMotionSamples(surface, this.rigidBodyCoupling, this.solverFrequency);
    surface.publish();
  }

  /** Read the latest published world-space position and optional normal of a render mesh vertex. */
  readVertex(index: number, outPosition: Vector3, outNormal?: Vector3): boolean {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return false;
    if (!Number.isInteger(index) || index < 0 || index >= surface.mesh.vertexCount) return false;
    const vertices = surface.memory.views.vertices;
    const offset = index * (surface.render.tangents ? 10 : 6);
    outPosition.copyFromArray(vertices, offset);
    outNormal?.copyFromArray(vertices, offset + 3);
    return true;
  }

  /**
   * Copy the latest published world-space render vertex positions and optional normals into tightly packed buffers.
   * @returns The number of render vertices written.
   */
  readVertices(outPositions: Float32Array, outNormals?: Float32Array): number {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return 0;
    const count = surface.mesh.vertexCount;
    const needed = count * 3;
    if (outPositions.length < needed || (outNormals !== undefined && outNormals.length < needed)) {
      throw new RangeError("Cloth vertex readback requires three floats per render vertex.");
    }
    const vertices = surface.memory.views.vertices;
    const stride = surface.render.tangents ? 10 : 6;
    if (outNormals) {
      for (let i = 0, src = 0, dst = 0; i < count; i++, src += stride, dst += 3) {
        outPositions[dst] = vertices[src];
        outPositions[dst + 1] = vertices[src + 1];
        outPositions[dst + 2] = vertices[src + 2];
        outNormals[dst] = vertices[src + 3];
        outNormals[dst + 1] = vertices[src + 4];
        outNormals[dst + 2] = vertices[src + 5];
      }
    } else {
      for (let i = 0, src = 0, dst = 0; i < count; i++, src += stride, dst += 3) {
        outPositions[dst] = vertices[src];
        outPositions[dst + 1] = vertices[src + 1];
        outPositions[dst + 2] = vertices[src + 2];
      }
    }
    return count;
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
    unregisterSceneCloth(this.scene!, this);
    this._release();
  }

  /**
   * @internal
   */
  _onPreRenderUpdate(deltaTime: number): void {
    const renderer = this._resolveRenderer();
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
    const simFrame = syncSurfaceSimulationFrame(surface, this, this.inertiaReference);
    const pinsMoved = samplePins(surface.memory.views, surface.pins, false, this.rigidBodyCoupling, simFrame);
    const targetsMoved = sampleSurfaceTargets(surface, false);
    const referenceMoved = surface.localSpace
      ? !simFramesEqual(surface.prevSimFrame!, simFrame!)
      : sampleSurfaceReference(surface, this, this.inertiaReference);
    const hasExtForce = this._externalForce.x !== 0 || this._externalForce.y !== 0 || this._externalForce.z !== 0;
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved || hasExtForce;
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
        surface.wakeRemaining = null;
        surface.colliderOwners.length = surface.colliderSources.length = surface.colliderBodies.length = 0;
      }
      return;
    }
    const count = sampleClothColliders(surface, this._colliders, this.scene!, this.rigidBodyCoupling);
    const zones = sampleClothZones(surface, this._windZones, this.scene!);
    surface.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
    );
    writeParams(surface.memory.views, this, surface.inertiaActive, simFrame);
    const consumed = ClothRuntime._api.cloth_step(
      surface.memory.handle,
      deltaTime,
      surface.pins.length,
      count,
      surface.targets.length,
      zones
    );
    this._externalForce.set(0, 0, 0);
    this._finishStep(surface, count, consumed, created, deltaTime);
    if (this.interCollisionDistance > 0 && this.interCollisionStiffness > 0) {
      submitSceneInterCollision(
        this.scene!,
        surface,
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

  private _finishStep(surface: ClothSurface, count: number, consumed: number, created: boolean, dt: number): void {
    const ext = this.sleepThreshold > 0 ? getExtendedKernel(ClothRuntime._api) : undefined;
    surface.stillAsleep = ext ? ext.cloth_is_sleeping(surface.memory.handle) !== 0 : false;
    if (consumed > 0) {
      if (surface.hasDynamicCoupling) {
        applyCouplingFeedback(
          surface.memory.views,
          dt,
          count,
          surface.colliderBodies,
          surface.pins,
          surface.restArea * this.surfaceDensity,
          surface.simFrame
        );
      }
      advanceHistory(
        surface.memory.views,
        surface.inertiaActive,
        surface.pins.length,
        surface.targets.length,
        count,
        consumed
      );
      surface.publish();
    } else if (created) {
      surface.publish();
    }
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      if (consumed >= 1 || created) {
        copySimFrame(surface.prevSimFrame, surface.simFrame);
      } else if (consumed > 0) {
        lerpSimFrame(surface.prevSimFrame, surface.simFrame, consumed, surface.prevSimFrame);
      }
    }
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

  private _ensureSurface(): ClothSurface | null {
    if (this._binding instanceof ClothSurface) return this._binding;
    const renderer = this._resolveRenderer();
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed) return null;
    const prepared = this._prepare(renderer);
    return prepared instanceof ClothSurface ? prepared : this._createSurface(prepared);
  }

  private _createSurface(prepared: PreparedSurface): ClothSurface {
    const pins = prepared.pins ?? resolveClothPins(prepared, this._pins, this._weights, !!this._proxyMesh);
    return (this._binding = createClothSurface({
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
    const surface = this._binding;
    this._binding = null;
    if (surface instanceof ClothSurface) releaseClothSurface(surface, this._addPrimitiveRef);
  }
}
