import {
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Component,
  DependentMode,
  DynamicCollider,
  Entity,
  Matrix,
  MeshColliderShape,
  MeshRenderer,
  ModelMesh,
  Primitive,
  Quaternion,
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
  applyCouplingFeedback,
  samplePins,
  sampleReferencePose,
  sampleTargets,
  writeColliders,
  writeParams,
  writeRestPose,
  writeTargetConfigs,
  writeTopologyBuffers,
  writeZones
} from "./ClothAbi";
import { ClothMemory, ClothRuntime, getBatchKernel, getExtendedKernel, getFabricKernel } from "./ClothRuntime";
import {
  ClothSimFrame,
  ClothSimulationSpace,
  copySimFrame,
  createSimFrame,
  entityPointToOtherLocal64,
  lerpSimFrame,
  sampleSimFrame,
  simFramesEqual,
  worldDirToSim,
  worldMatrix64ToSimMatrix,
  worldPointToSim
} from "./ClothFrame";
import { ClothConvexCollider, ClothHeightfieldCollider, ClothMeshCollider } from "./ClothCollider";
import {
  ClothSurface,
  PreparedSurface,
  SharedFabricEntry,
  getActiveSceneBatcher,
  getFabricCache,
  getMeshId,
  registerSceneCloth,
  releaseFabric,
  retainFabric,
  submitSceneInterCollision,
  unregisterSceneCloth
} from "./ClothScheduler";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bakeTethers, bakeTopology, getModelMeshColliderBvh } from "./TopologyBaker";

function computeActiveRestArea(topology: ClothTopology, renderer: MeshRenderer | null): number {
  const { localPositions, triangles, renderMap, inactiveParticles } = topology;
  const inactive = inactiveParticles ? new Set(inactiveParticles) : null;
  const m = renderer ? renderer.entity.transform.worldMatrix.elements : null;
  const sx = m ? Math.hypot(m[0], m[1], m[2]) : 1;
  const sy = m ? Math.hypot(m[4], m[5], m[6]) : 1;
  const sz = m ? Math.hypot(m[8], m[9], m[10]) : 1;
  let totalArea = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = renderMap[triangles[i]];
    const b = renderMap[triangles[i + 1]];
    const c = renderMap[triangles[i + 2]];
    if (inactive && (inactive.has(a) || inactive.has(b) || inactive.has(c))) continue;
    const ax = localPositions[3 * a] * sx,
      ay = localPositions[3 * a + 1] * sy,
      az = localPositions[3 * a + 2] * sz;
    const abx = localPositions[3 * b] * sx - ax,
      aby = localPositions[3 * b + 1] * sy - ay,
      abz = localPositions[3 * b + 2] * sz - az;
    const acx = localPositions[3 * c] * sx - ax,
      acy = localPositions[3 * c + 1] * sy - ay,
      acz = localPositions[3 * c + 2] * sz - az;
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  return totalArea;
}

interface DecomposedRest {
  scaleMatrix: Matrix;
  winding: number;
  scaleKey: string;
  pos: Vector3;
  rot: Quaternion;
  isZeroPos: boolean;
  isIdentityRot: boolean;
}

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
const _scaleMatrix = new Matrix();
const _decompPos = new Vector3();
const _decompRot = new Quaternion();

function f32Bits(value: number): number {
  _f32[0] = value === 0 ? 0 : value;
  return _u32[0];
}

function sortedRigidPinIds(pins: readonly BoundPin[]): number[] {
  const sources: number[] = [];
  for (let i = 0, n = pins.length; i < n; i++) {
    if (pins[i].weight === 1) sources.push(pins[i].particle);
  }
  sources.sort((a, b) => a - b);
  return sources;
}

/**
 * Factors a shear-free non-skinned world matrix into `T * R * diag(sx, sy, sz)` with `det(R) = +1`.
 * Returns `null` when degenerate, sheared, or rotating a mesh that carries tangent streams.
 */
function decomposeRestTransform(world: Matrix, hasTangents: boolean): DecomposedRest | null {
  const e = world.elements;
  const lx = Math.hypot(e[0], e[1], e[2]);
  const ly = Math.hypot(e[4], e[5], e[6]);
  const lz = Math.hypot(e[8], e[9], e[10]);
  if (lx <= 1e-6 || ly <= 1e-6 || lz <= 1e-6) return null;

  const u0x = e[0] / lx,
    u0y = e[1] / lx,
    u0z = e[2] / lx;
  const u1x = e[4] / ly,
    u1y = e[5] / ly,
    u1z = e[6] / ly;
  const u2x = e[8] / lz,
    u2y = e[9] / lz,
    u2z = e[10] / lz;
  if (
    Math.abs(u0x * u1x + u0y * u1y + u0z * u1z) > 1e-4 ||
    Math.abs(u0x * u2x + u0y * u2y + u0z * u2z) > 1e-4 ||
    Math.abs(u1x * u2x + u1y * u2y + u1z * u2z) > 1e-4
  ) {
    return null;
  }

  const winding = world.determinant() < 0 ? -1 : 1;
  const sx = winding * lx;
  const m00 = winding * u0x,
    m10 = winding * u0y,
    m20 = winding * u0z;
  const m01 = u1x,
    m11 = u1y,
    m21 = u1z;
  const m02 = u2x,
    m12 = u2y,
    m22 = u2z;

  let qx: number, qy: number, qz: number, qw: number;
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen <= 0) return null;
  const sign = qw < 0 ? -1 / qLen : 1 / qLen;
  qx *= sign;
  qy *= sign;
  qz *= sign;
  qw *= sign;
  const nearlyIdentityRot = Math.abs(qx) < 1e-6 && Math.abs(qy) < 1e-6 && Math.abs(qz) < 1e-6;
  if (hasTangents && !nearlyIdentityRot) return null;

  _decompPos.set(e[12], e[13], e[14]);
  _decompRot.set(qx, qy, qz, qw);
  const se = _scaleMatrix.elements;
  se.fill(0);
  se[0] = sx;
  se[5] = ly;
  se[10] = lz;
  se[15] = 1;
  return {
    scaleMatrix: _scaleMatrix,
    winding,
    scaleKey: `${winding}:${f32Bits(sx)}:${f32Bits(ly)}:${f32Bits(lz)}`,
    pos: _decompPos,
    rot: _decompRot,
    isZeroPos: e[12] === 0 && e[13] === 0 && e[14] === 0,
    isIdentityRot: qx === 0 && qy === 0 && qz === 0
  };
}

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
  private _weights: Weights = null;
  private _selfMask: Uint8Array | null = null;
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
    surface.leaveBatch();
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
    surface.leaveBatch();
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
        binding.leaveBatch();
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
    const count = binding.topology.localPositions.length / 3;
    const renderMap = binding.topology.renderMap;
    const packed = new Uint8Array(count);
    if (mask.length === renderMap.length && renderMap.length !== count) {
      for (let i = 0; i < renderMap.length; i++) {
        if (mask[i]) packed[renderMap[i]] = 1;
      }
    } else {
      for (let i = 0, n = Math.min(count, mask.length); i < n; i++) {
        packed[i] = mask[i] ? 1 : 0;
      }
    }
    this._selfMask = packed;
    if (binding instanceof ClothSurface) {
      this._uploadSelfMask(binding, packed);
    }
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
      surface.leaveBatch();
      ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
      surface.stillAsleep = false;
    }
    surface.wakeRemaining = Math.max(surface.wakeRemaining ?? 0, 1 / this.solverFrequency);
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
      if (binding instanceof ClothSurface) this._configureTargets(binding, this._constraints, resolved);
      binding.pins = resolved;
      if (binding instanceof ClothSurface) {
        this._sampleTargets(binding, true);
        if (!binding.sharedFabric) this._updateTethers(binding);
        samplePins(binding.memory.views, binding.pins, true, this.rigidBodyCoupling);
        binding.wakeRemaining = 1 / this.solverFrequency;
      }
      return;
    }
    this._pins = owned;
    this._weights = typeof weights === "string" ? weights : (weights?.slice() ?? null);
  }

  private _ensureSurface(): ClothSurface | null {
    if (this._binding instanceof ClothSurface) return this._binding;
    const renderer = this._resolveRenderer();
    if (!renderer?.mesh || renderer.destroyed || renderer.mesh.destroyed) return null;
    const prepared = this._prepare(renderer);
    return prepared instanceof ClothSurface ? prepared : this._createSurface(prepared);
  }

  private _uploadSelfMask(surface: ClothSurface, mask: Uint8Array): void {
    const ext = getExtendedKernel(ClothRuntime._api);
    if (!ext?.cloth_reserve_self_mask) {
      throw new Error("Cloth setSelfCollisionMask requires a WASM binary with Phase 6 extensions.");
    }
    surface.leaveBatch();
    if (mask.length > surface.selfMaskCapacity) {
      ext.cloth_reserve_self_mask(surface.memory.handle, mask.length);
      surface.selfMaskCapacity = mask.length;
    }
    const { addresses, bytes } = surface.memory.views;
    bytes.set(mask, addresses[ClothSlot.SelfMask]);
    surface.hasSelfMask = true;
  }

  /** Return to the source mesh in its current world transform, recomputing rest lengths and mass. */
  reset(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      sampleSimFrame(this._resolveFrameEntityForRenderer(surface.renderer), surface.simFrame);
      copySimFrame(surface.prevSimFrame, surface.simFrame);
    }
    if (surface.sharedFabric) {
      const skin = surface.renderer instanceof SkinnedMeshRenderer ? surface.renderer.skin : null;
      const decomp = !skin ? this._decomposeRest(surface.renderer, surface.simFrame, !!surface.render.tangents) : null;
      if (!decomp || decomp.scaleKey !== surface.sharedFabric.scaleKey) {
        const renderer = surface.renderer;
        const wake = 1 / this.solverFrequency;
        this._release();
        const prepared = this._prepare(renderer);
        const next = this._createSurface(prepared);
        next.wakeRemaining = wake;
        next.publish();
        return;
      }
      surface.leaveBatch();
      if (surface.localSpace) this._pushSimulationFrame(surface, false);
      const api = ClothRuntime._api;
      api.cloth_reset(surface.memory.handle, surface.winding);
      if (!decomp.isZeroPos || !decomp.isIdentityRot) {
        api.cloth_transport(
          surface.memory.handle,
          0,
          0,
          0,
          decomp.pos.x,
          decomp.pos.y,
          decomp.pos.z,
          decomp.rot.x,
          decomp.rot.y,
          decomp.rot.z,
          decomp.rot.w
        );
      }
      this._finishReset(surface);
    } else {
      if (surface.localSpace) this._pushSimulationFrame(surface, false);
      this._resetRest(surface);
      this._updateTethers(surface);
    }
    samplePins(surface.memory.views, surface.pins, true, this.rigidBodyCoupling, surface.simFrame);
    surface.wakeRemaining = 1 / this.solverFrequency;
    surface.stillAsleep = false;
    surface.publish();
  }

  /** Keep the simulated pose and discard velocity, accumulated time and previous collider poses. */
  clearInertia(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface)) return;
    surface.leaveBatch();
    ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
    surface.stillAsleep = false;
    surface.reference = null;
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      sampleSimFrame(this._resolveFrameEntityForRenderer(surface.renderer), surface.simFrame);
      copySimFrame(surface.prevSimFrame, surface.simFrame);
      this._pushSimulationFrame(surface, false);
      surface.inertiaActive = this._hasCustomInertia();
    } else {
      this._sampleReference(surface);
    }
    this._snapMotionSamples(surface);
  }

  /** Carry the current cloth shape with its reference's motion and discard inertia. */
  teleport(): void {
    const surface = this._binding;
    if (!(surface instanceof ClothSurface) || surface.mesh !== surface.renderer.mesh) return;
    surface.leaveBatch();
    surface.stillAsleep = false;
    const api = ClothRuntime._api;
    const memory = surface.memory;
    if (surface.localSpace && surface.simFrame && surface.prevSimFrame) {
      sampleSimFrame(this._resolveFrameEntityForRenderer(surface.renderer), surface.simFrame);
      copySimFrame(surface.prevSimFrame, surface.simFrame);
      api.cloth_clear_inertia(memory.handle);
      this._pushSimulationFrame(surface, true);
      surface.inertiaActive = this._hasCustomInertia();
    } else {
      const ref = this._resolveReference(surface);
      if (ref && surface.reference === ref) {
        const views = memory.views;
        const { floats, addresses } = views;
        const p = (addresses[ClothSlot.Params] >>> 2) + ClothStride.ParamsRefOffset + 7;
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
        surface.inertiaActive = this._hasCustomInertia();
      } else {
        api.cloth_clear_inertia(memory.handle);
        surface.reference = null;
        this._sampleReference(surface);
      }
    }
    this._snapMotionSamples(surface);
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
    const scene = getActiveSceneBatcher(this.scene!);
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
    const simFrame = this._syncSimulationFrame(surface);
    const pinsMoved = samplePins(surface.memory.views, surface.pins, false, this.rigidBodyCoupling, simFrame);
    const targetsMoved = this._sampleTargets(surface, false);
    const referenceMoved = surface.localSpace
      ? !simFramesEqual(surface.prevSimFrame!, simFrame!)
      : this._sampleReference(surface);
    const hasExtForce = this._externalForce.x !== 0 || this._externalForce.y !== 0 || this._externalForce.z !== 0;
    const anchorsMoved = pinsMoved || targetsMoved || referenceMoved || hasExtForce;
    if (culled && !created && !anchorsMoved && !surface.wakeRemaining) {
      if (surface.wakeRemaining !== null) {
        surface.leaveBatch();
        ClothRuntime._api.cloth_clear_inertia(surface.memory.handle);
        surface.wakeRemaining = null;
        surface.colliderOwners.length = surface.colliderSources.length = surface.colliderBodies.length = 0;
      }
      return;
    }
    const count = this._sampleColliders(surface);
    const zones = this._sampleZones(surface);
    surface.wakeRemaining = Math.max(
      0,
      (anchorsMoved ? 1 / this.solverFrequency : (surface.wakeRemaining ?? 0)) - deltaTime
    );
    writeParams(surface.memory.views, this, surface.inertiaActive, simFrame);
    const customShear =
      this._shearCompliance >= 0 &&
      this._shearCompliance !== this.stretchCompliance &&
      surface.topology.shearStart < surface.topology.stretch.length / 2;
    if (
      scene &&
      !created &&
      !surface.localSpace &&
      this.constraintIterations <= 1 &&
      this._proxyMesh &&
      !surface.render.tangents &&
      !surface.pins.length &&
      !zones &&
      !this.drag &&
      !this.lift &&
      !surface.inertiaActive &&
      !(this.collisionMassScale > 0) &&
      (this.compressionCompliance === null || this.compressionCompliance === this.stretchCompliance) &&
      !customShear &&
      !(this.animDriveStiffness > 0) &&
      this.blendWeight === 1 &&
      !Number.isFinite(this.maxUpwardSpeed) &&
      !hasExtForce &&
      !(this.sleepThreshold > 0) &&
      !(this.selfCollisionDistance > 0) &&
      !(this.interCollisionDistance > 0) &&
      !this.continuousCollision &&
      !surface.hasConvexColliders &&
      !surface.hasPhase6Colliders &&
      !surface.hasSelfMask &&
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

  /**
   * @internal
   */
  _finishStep(surface: ClothSurface, count: number, consumed: number, created: boolean, dt = 0): void {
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
      if (consumed >= 1) {
        copySimFrame(surface.prevSimFrame, surface.simFrame);
      } else if (consumed > 0) {
        lerpSimFrame(surface.prevSimFrame, surface.simFrame, consumed, surface.prevSimFrame);
      } else if (created) {
        copySimFrame(surface.prevSimFrame, surface.simFrame);
      }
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

  private _decomposeRest(
    renderer: MeshRenderer,
    frame: ClothSimFrame | null,
    hasTangents: boolean
  ): DecomposedRest | null {
    if (frame) {
      worldMatrix64ToSimMatrix(renderer.entity, frame, Cloth._inverse);
      return decomposeRestTransform(Cloth._inverse, hasTangents);
    }
    return decomposeRestTransform(renderer.entity.transform.worldMatrix, hasTangents);
  }

  private _createSurface(prepared: PreparedSurface): ClothSurface {
    const { renderer, mesh, topology, render } = prepared;
    const pins = prepared.pins ?? this._resolvePins(prepared, this._pins, this._weights);
    const api = ClothRuntime._api;
    const fabricApi = getFabricKernel(api);
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const { localPositions, stretch, bend } = topology;
    const { triangles, tangents } = render;
    const stride = tangents ? 10 : 6;
    const flags = (tangents ? ClothFlags.Tangents : 0) | (this._proxyMesh ? ClothFlags.Proxy : 0);
    const localSpace = this._simulationSpace === ClothSimulationSpace.Local;
    let localFrame: ClothSimFrame | null = null;
    if (localSpace) {
      if (!getExtendedKernel(api)?.cloth_set_simulation_frame) {
        throw new Error("Cloth local simulation space requires a WASM binary with Phase 7 extensions.");
      }
      localFrame = createSimFrame();
      sampleSimFrame(this._resolveFrameEntityForRenderer(renderer), localFrame);
    }
    const decomp = fabricApi && !skin ? this._decomposeRest(renderer, localFrame, !!tangents) : null;

    const pinCapacity = pins.length > 0 ? localPositions.length / 3 : 0;
    const customShear = this._shearCompliance >= 0 && topology.shearStart < stretch.length / 2;

    let sharedFabric: SharedFabricEntry | null = null;
    let tetherKey = "";
    let handle = 0;
    let primitive: Primitive | undefined;
    let buffer: Buffer | undefined;
    try {
      if (fabricApi && decomp) {
        const sources = sortedRigidPinIds(pins);
        tetherKey = sources.join(",");
        const simMesh = this._proxyMesh ?? mesh;
        const key = `${getMeshId(simMesh)}:${getMeshId(mesh)}:${this._weldVertices ? 1 : 0}:${this._subMeshIndex}:${customShear ? topology.shearStart : -1}:${mesh.vertexCount}:${localPositions.length}:${triangles.length}:${flags}:${decomp.scaleKey}:${tetherKey}`;
        const cache = getFabricCache(fabricApi);
        const existing = cache.get(key);
        if (existing) {
          sharedFabric = retainFabric(existing);
        } else {
          const fabricHandle = fabricApi.cloth_fabric_create(
            localPositions.length / 3,
            mesh.vertexCount,
            topology.triangles.length / 3,
            triangles.length / 3,
            stretch.length / 2,
            bend.length / 2,
            flags
          );
          try {
            const fabricViews = new ClothMemory(fabricHandle, 0).views;
            writeTopologyBuffers(fabricViews, topology, render, !!this._proxyMesh);
            writeRestPose(
              fabricViews,
              topology,
              render,
              null,
              [],
              decomp.scaleMatrix,
              decomp.winding,
              !!this._proxyMesh
            );
            const { addresses, words, floats } = fabricViews;
            const count = localPositions.length / 3;
            const edgeStart = addresses[ClothSlot.StretchEdges] >>> 2;
            const restStart = addresses[ClothSlot.Rest] >>> 2;
            const anchorStart = addresses[ClothSlot.Anchors] >>> 2;
            const lenStart = addresses[ClothSlot.TetherLengths] >>> 2;
            bakeTethers(
              floats.subarray(restStart, restStart + count * 3),
              words.subarray(edgeStart, edgeStart + stretch.length),
              sources,
              words.subarray(anchorStart, anchorStart + count),
              floats.subarray(lenStart, lenStart + count)
            );
            if (customShear && fabricApi.cloth_fabric_set_shear_split) {
              fabricApi.cloth_fabric_set_shear_split(fabricHandle, topology.shearStart);
            }
            fabricApi.cloth_fabric_cook(fabricHandle, decomp.winding);
          } catch (error) {
            fabricApi.cloth_fabric_destroy(fabricHandle);
            throw error;
          }
          sharedFabric = {
            kernel: fabricApi,
            key,
            handle: fabricHandle,
            winding: decomp.winding,
            scaleKey: decomp.scaleKey,
            refCount: 1
          };
          cache.set(key, sharedFabric);
        }
        handle = fabricApi.cloth_create_from_fabric(sharedFabric.handle, pinCapacity);
        if (!handle) throw new Error("Failed to create cloth from cooked fabric.");
      } else {
        handle = api.cloth_create_v2(
          localPositions.length / 3,
          mesh.vertexCount,
          topology.triangles.length / 3,
          triangles.length / 3,
          stretch.length / 2,
          bend.length / 2,
          flags
        );
        if (customShear) {
          getExtendedKernel(api)?.cloth_set_shear_split?.(handle, topology.shearStart);
        }
      }
      const memory = new ClothMemory(handle, mesh.vertexCount * stride);
      if (!sharedFabric) writeTopologyBuffers(memory.views, topology, render, !!this._proxyMesh);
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
      surface.restArea = computeActiveRestArea(topology, renderer);
      surface.pins = pins;
      surface.localSpace = localFrame !== null;
      if (localFrame) {
        surface.simFrame = localFrame;
        surface.prevSimFrame = createSimFrame();
        copySimFrame(surface.prevSimFrame, localFrame);
        this._pushSimulationFrame(surface, Boolean(sharedFabric && decomp));
      }
      this._configureTargets(surface, this._constraints, pins);
      if (sharedFabric && decomp) {
        surface.sharedFabric = sharedFabric;
        surface.pinCapacity = pinCapacity;
        surface.tetherKey = tetherKey;
        surface.winding = decomp.winding;
        if (!decomp.isZeroPos || !decomp.isIdentityRot) {
          api.cloth_transport(
            handle,
            0,
            0,
            0,
            decomp.pos.x,
            decomp.pos.y,
            decomp.pos.z,
            decomp.rot.x,
            decomp.rot.y,
            decomp.rot.z,
            decomp.rot.w
          );
        }
        this._finishReset(surface);
      } else {
        this._resetRest(surface);
        this._updateTethers(surface);
      }
      samplePins(surface.memory.views, surface.pins, true, this.rigidBodyCoupling, surface.simFrame);
      if (this._selfMask && this._selfMask.length === localPositions.length / 3) {
        this._uploadSelfMask(surface, this._selfMask);
      }
      this.engine.resourceManager.addContentRestorer(surface);
      this._addResourceReferCount(primitive, 1);
      return (this._binding = surface);
    } catch (error) {
      primitive?.destroy();
      buffer?.destroy();
      if (handle) api.cloth_destroy(handle);
      if (sharedFabric) releaseFabric(sharedFabric);
      throw error;
    }
  }

  private _release(): void {
    const surface = this._binding;
    this._binding = null;
    if (!(surface instanceof ClothSurface)) return;
    surface.leaveBatch();
    surface.renderer._setRenderOverride(null, null);
    this._addResourceReferCount(surface.primitive, -1);
    surface.primitive.destroy();
    surface.resource.destroy();
    ClothRuntime._api.cloth_destroy(surface.memory.handle);
    if (surface.sharedFabric) {
      releaseFabric(surface.sharedFabric);
      surface.sharedFabric = null;
    }
  }

  private _finishReset(surface: ClothSurface): void {
    surface.reference = null;
    if (surface.localSpace) {
      surface.inertiaActive = this._hasCustomInertia();
    } else {
      this._sampleReference(surface);
    }
    writeParams(surface.memory.views, this, surface.inertiaActive, surface.simFrame);
    surface.colliderOwners.length = surface.colliderSources.length = 0;
    this._sampleTargets(surface, true);
  }

  private _resetRest(surface: ClothSurface): void {
    surface.leaveBatch();
    const { memory, renderer } = surface;
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restEntity = skin?.rootBone ?? renderer.entity;
    const restWorld = surface.simFrame
      ? (worldMatrix64ToSimMatrix(restEntity, surface.simFrame, Cloth._inverse), Cloth._inverse)
      : restEntity.transform.worldMatrix;
    surface.winding = restWorld.determinant() < 0 ? -1 : 1;
    surface.restArea = computeActiveRestArea(surface.topology, renderer);
    writeRestPose(
      memory.views,
      surface.topology,
      surface.render,
      skin,
      surface.skinMatrices,
      restWorld,
      surface.winding,
      !!this._proxyMesh,
      surface.simFrame
    );
    ClothRuntime._api.cloth_reset(memory.handle, surface.winding);
    this._finishReset(surface);
  }

  private _resolvePins(binding: PreparedSurface | ClothSurface, pins: ClothPin[], weights: Weights): BoundPin[] {
    const rest = binding.topology;
    const map = rest.renderMap;
    const count = map.length;
    const owner = binding.renderer.entity;
    const vertices = binding instanceof ClothSurface && !this._proxyMesh ? binding.memory.views.vertices : null;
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
        if (vertices) {
          local.copyFromArray(vertices, v * (vertices.length / count));
          Matrix.invert(target.transform.worldMatrix, Cloth._inverse);
          Vector3.transformCoordinate(local, Cloth._inverse, local);
        } else {
          local.copyFromArray(rest.localPositions, particle * 3);
          entityPointToOtherLocal64(owner, local, target, local);
        }
        pin.localPosition = local;
      } else local.copyFromArray(rest.localPositions, particle * 3);
      const existing = byParticle.get(particle);
      if (existing && (existing.target !== target || !Vector3.equals(existing.local, local)))
        throw new Error("Conflicting cloth pin targets on the same welded particle.");
      if (!(weight >= 0 && weight <= 1)) throw new Error("Cloth pin weights must be in [0, 1].");
      if (existing) existing.weight = Math.max(weight, existing.weight);
      else
        byParticle.set(particle, {
          particle,
          weight,
          target,
          local,
          dynamicBody: target.getComponent(DynamicCollider)
        });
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
            local: new Vector3().copyFromArray(rest.localPositions, 3 * particle),
            dynamicBody: owner.getComponent(DynamicCollider)
          });
      }
    }
    const isSkinned =
      binding.renderer instanceof SkinnedMeshRenderer && !!(binding.renderer as SkinnedMeshRenderer).skin;
    if (rest.inactiveParticles && !isSkinned) {
      const inactive = rest.inactiveParticles;
      for (let i = 0; i < inactive.length; i++) {
        const particle = inactive[i];
        if (!byParticle.has(particle)) {
          byParticle.set(particle, {
            particle,
            weight: 1,
            target: owner,
            local: new Vector3().copyFromArray(rest.localPositions, 3 * particle),
            dynamicBody: null
          });
        }
      }
    }
    const resolved: BoundPin[] = [];
    byParticle.forEach((pin) => {
      if (pin.weight > 0) resolved.push(pin);
    });
    return resolved;
  }

  private _updateTethers(surface: ClothSurface): void {
    const { words, floats, addresses } = surface.memory.views;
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
    surface.leaveBatch();
    const isSkinned =
      surface.renderer instanceof SkinnedMeshRenderer && !!(surface.renderer as SkinnedMeshRenderer).skin;
    const inactiveSet =
      isSkinned && surface.topology.inactiveParticles ? new Set(surface.topology.inactiveParticles) : null;
    if (!config && !inactiveSet) {
      surface.targets.length = 0;
      return;
    }
    const targets: number[] = [];
    const { renderMap, joints, weights, normals } = surface.topology;
    for (const values of [config?.maxDistances, config?.backstopDistances, config?.backstopRadii]) {
      if (values && values.length !== renderMap.length)
        throw new Error("Cloth skinned samples must match the simulation mesh vertex count.");
    }
    const first = new Int32Array(surface.topology.localPositions.length / 3).fill(-1);
    const pinned = new Set(pins.map((pin) => pin.particle));
    for (let i = 0; i < renderMap.length; i++) {
      const id = renderMap[i],
        previous = first[id];
      const isInactive = inactiveSet?.has(id) ?? false;
      const max = isInactive ? 0 : (config?.maxDistances?.[i] ?? Infinity),
        distance = isInactive ? 0 : (config?.backstopDistances?.[i] ?? 0),
        radius = isInactive ? 0 : (config?.backstopRadii?.[i] ?? 0);
      if (!(max >= 0) || !Number.isFinite(distance) || !Number.isFinite(radius))
        throw new Error(`Invalid cloth constraint at vertex ${i}.`);
      if (previous !== -1) {
        if (
          !isInactive &&
          ((config?.maxDistances?.[previous] ?? Infinity) !== max ||
            (config?.backstopDistances?.[previous] ?? 0) !== distance ||
            (config?.backstopRadii?.[previous] ?? 0) !== radius)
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
    if (config?.backstopRadii?.some((r) => r > 0) && !normals) throw new Error("Cloth backstops require NORMAL.");
    surface.targets = targets;
    ClothRuntime._api.cloth_reserve(surface.memory.handle, 0, targets.length, 0);
    writeTargetConfigs(surface.memory.views, targets, renderMap, config, inactiveSet);
  }

  private _sampleTargets(surface: ClothSurface, snap: boolean): boolean {
    if (!surface.targets.length) return false;
    const skin = (surface.renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    return sampleTargets(
      surface.memory.views,
      surface.targets,
      surface.topology,
      skin,
      surface.skinMatrices,
      snap,
      surface.simFrame
    );
  }

  private _resolveFrameEntityForRenderer(renderer: MeshRenderer): Entity {
    const ref =
      this.inertiaReference ??
      ((renderer instanceof SkinnedMeshRenderer && renderer.skin?.rootBone) || renderer.entity);
    return ref.destroyed ? renderer.entity : ref;
  }

  private _resolveReference(surface: ClothSurface): Entity | null {
    const r = surface.renderer;
    const ref = this.inertiaReference ?? ((r instanceof SkinnedMeshRenderer && r.skin?.rootBone) || r.entity);
    return ref.destroyed ? null : ref;
  }

  private _pushSimulationFrame(surface: ClothSurface, republish: boolean): void {
    const frame = surface.simFrame;
    const prev = surface.prevSimFrame;
    if (!frame || !prev) return;
    getExtendedKernel(ClothRuntime._api)?.cloth_set_simulation_frame?.(
      surface.memory.handle,
      1,
      frame.ox,
      frame.oy,
      frame.oz,
      frame.qx,
      frame.qy,
      frame.qz,
      frame.qw,
      prev.ox,
      prev.oy,
      prev.oz,
      prev.qx,
      prev.qy,
      prev.qz,
      prev.qw,
      republish ? 1 : 0
    );
  }

  private _syncSimulationFrame(surface: ClothSurface): ClothSimFrame | null {
    if (!surface.localSpace) return null;
    const frame = (surface.simFrame ||= createSimFrame());
    surface.prevSimFrame ||= createSimFrame();
    sampleSimFrame(this._resolveFrameEntityForRenderer(surface.renderer), frame);
    surface.inertiaActive = this._hasCustomInertia();
    this._pushSimulationFrame(surface, false);
    return frame;
  }

  private _hasCustomInertia(): boolean {
    const lin = this._linearInertia;
    return (
      this.inertiaScale < 1 ||
      lin.x !== 1 ||
      lin.y !== 1 ||
      lin.z !== 1 ||
      this.angularInertia !== 1 ||
      this.centrifugalInertia !== 1
    );
  }

  private _sampleReference(surface: ClothSurface): boolean {
    const ref = this._resolveReference(surface);
    if (!ref) {
      surface.reference = null;
      surface.inertiaActive = false;
      return false;
    }
    const active = this._hasCustomInertia();
    const continuous = surface.reference === ref && surface.inertiaActive && active;
    surface.reference = ref;
    surface.inertiaActive = active;
    return sampleReferencePose(surface.memory.views, ref, continuous);
  }

  private _snapMotionSamples(surface: ClothSurface): void {
    surface.colliderOwners.length = surface.colliderSources.length = surface.colliderBodies.length = 0;
    this._sampleTargets(surface, true);
    samplePins(surface.memory.views, surface.pins, true, this.rigidBodyCoupling, surface.simFrame);
    surface.wakeRemaining = 1 / this.solverFrequency;
  }

  private _sampleColliders(surface: ClothSurface): number {
    let cap = 0;
    let planeCap = 0;
    let hfCap = 0;
    let meshCap = 0;
    let hasDynCol = false;
    const owners = this._colliders;
    for (let i = 0, n = owners.length; i < n; i++) {
      const owner = owners[i];
      if (owner instanceof DynamicCollider && !owner.isKinematic) hasDynCol = true;
      if ("shapes" in owner) {
        const shapes = owner.shapes;
        cap += shapes.length;
        const s = owner.entity.transform.lossyWorldScale;
        for (let j = 0; j < shapes.length; j++) {
          const shape = shapes[j];
          if (shape instanceof MeshColliderShape && shape.mesh && !shape.isTrigger) {
            meshCap += getModelMeshColliderBvh(shape.mesh, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z)).data.length;
          }
        }
      } else {
        cap += 1;
        if (owner instanceof ClothConvexCollider) planeCap += owner.planes.length;
        else if (owner instanceof ClothHeightfieldCollider)
          hfCap += owner._getPackedData(owner.entity.transform).data.length;
        else if (owner instanceof ClothMeshCollider)
          meshCap += owner._getPackedBvh(owner.entity.transform)?.data.length ?? 0;
      }
    }
    const memory = surface.memory;
    if (cap > surface.colliderCapacity) {
      surface.leaveBatch();
      ClothRuntime._api.cloth_reserve(memory.handle, cap, 0, 0);
      surface.colliderCapacity = cap;
    }
    const ext = getExtendedKernel(ClothRuntime._api);
    if (planeCap > surface.convexPlaneCapacity) {
      if (!ext) throw new Error("ClothConvexCollider requires a cloth WASM binary with convex plane support.");
      surface.leaveBatch();
      ext.cloth_reserve_planes(memory.handle, planeCap);
      surface.convexPlaneCapacity = planeCap;
    }
    if (hfCap > surface.heightfieldCapacity) {
      if (!ext?.cloth_reserve_heightfields) throw new Error("ClothHeightfieldCollider requires Phase 6 WASM support.");
      surface.leaveBatch();
      ext.cloth_reserve_heightfields(memory.handle, hfCap);
      surface.heightfieldCapacity = hfCap;
    }
    if (meshCap > surface.meshColliderCapacity) {
      if (!ext?.cloth_reserve_mesh_colliders) throw new Error("ClothMeshCollider requires Phase 6 WASM support.");
      surface.leaveBatch();
      ext.cloth_reserve_mesh_colliders(memory.handle, meshCap);
      surface.meshColliderCapacity = meshCap;
    }
    let hasDynPin = false;
    for (let i = 0, n = surface.pins.length; i < n; i++) {
      const b = surface.pins[i].dynamicBody;
      if (b && !b.destroyed && !b.isKinematic) {
        hasDynPin = true;
        break;
      }
    }
    const dynActive = this.rigidBodyCoupling > 0 && (hasDynCol || hasDynPin);
    if (dynActive && (cap > surface.couplingColliderCapacity || surface.pins.length > surface.couplingPinCapacity)) {
      if (!ext?.cloth_reserve_coupling) throw new Error("Dynamic rigid-body coupling requires Phase 6 WASM support.");
      surface.leaveBatch();
      const nextCol = Math.max(cap, surface.couplingColliderCapacity);
      const nextPin = Math.max(surface.pins.length, surface.couplingPinCapacity);
      ext.cloth_reserve_coupling(memory.handle, nextCol, nextPin);
      surface.couplingColliderCapacity = nextCol;
      surface.couplingPinCapacity = nextPin;
    }
    surface.hasConvexColliders = planeCap > 0;
    surface.hasDynamicCoupling = dynActive;
    surface.hasPhase6Colliders = hfCap > 0 || meshCap > 0 || dynActive;
    return writeColliders(
      memory.views,
      owners,
      this.scene!,
      surface.colliderOwners,
      surface.colliderSources,
      surface.colliderBodies,
      this.rigidBodyCoupling,
      surface.simFrame
    );
  }

  private _sampleZones(surface: ClothSurface): number {
    const windZones = this._windZones;
    if (!windZones.length) return 0;
    const memory = surface.memory;
    if (surface.zoneCapacity < windZones.length) {
      surface.leaveBatch();
      surface.zoneCapacity = windZones.length;
      ClothRuntime._api.cloth_reserve(memory.handle, 0, 0, surface.zoneCapacity);
    }
    return writeZones(memory.views, windZones, this.scene!, surface.simFrame);
  }
}
