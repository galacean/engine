import {
  BoundingBox,
  Buffer,
  ColliderShape,
  Entity,
  Matrix,
  MeshRenderer,
  PhysicsMaterial,
  Quaternion,
  Scene,
  SkinnedMeshRenderer,
  Vector3
} from "@galacean/engine";
import {
  BoundPin,
  ClothParamsSource,
  ClothTargetSamples,
  SceneCollider,
  collectActiveColliders,
  collectActiveZones,
  computeRestWorldPositions,
  countColliderCapacity,
  resolveReferenceEntity,
  resolveSkinnedTargets,
  updateSkinMatrices
} from "./ClothAbi";
import type { ClothSceneQueue, ClothSolverBackend, ClothStepParams, ClothStepSurface } from "./ClothBackend";
import { ClothCollider, writePhysicsShape } from "./ClothCollider";
import { ClothGpuAtlas, DYN_TEX_WIDTH, GpuDirectTile } from "./ClothGpuAtlas";
import { ClothGpuContext } from "./ClothGpuContext";
import { DirectAtlasKey, SharedMeshTopology, buildSharedTopology } from "./ClothGpuTopology";
import { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bakeTethers } from "./TopologyBaker";

export const GPU_DIRECT_MIN_PARTICLES = 2000;
export const GPU_DIRECT_MIN_BATCH_PARTICLES = 10000;

const DFLT_KS = 150000;
const _vec = new Vector3();
const _mat = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _pinReadScratch = new Float32Array(3);
const _zoneScratch = new Float32Array(17);

export function computeRestScaleKey(restWorld: Matrix): string {
  const e = restWorld.elements;
  const sx = Math.round(Math.hypot(e[0], e[1], e[2]) * 10000);
  const sy = Math.round(Math.hypot(e[4], e[5], e[6]) * 10000);
  const sz = Math.round(Math.hypot(e[8], e[9], e[10]) * 10000);
  return `${sx}:${sy}:${sz}`;
}

function writeMat3x4(out: Float32Array, outOffset: number, matrix: Matrix): void {
  const e = matrix.elements;
  out[outOffset] = e[0];
  out[outOffset + 1] = e[4];
  out[outOffset + 2] = e[8];
  out[outOffset + 3] = e[12];
  out[outOffset + 4] = e[1];
  out[outOffset + 5] = e[5];
  out[outOffset + 6] = e[9];
  out[outOffset + 7] = e[13];
  out[outOffset + 8] = e[2];
  out[outOffset + 9] = e[6];
  out[outOffset + 10] = e[10];
  out[outOffset + 11] = e[14];
}

/** WebGL2 RGBA32F Block-Jacobi VBD solver backend packed into a shared `ClothGpuAtlas`. */
export class ClothGpuDirectBackend implements ClothSolverBackend, GpuDirectTile {
  readonly kind = "gpu-direct" as const;
  readonly key: DirectAtlasKey;
  readonly shared: SharedMeshTopology;
  readonly topology: ClothTopology;
  readonly render: ClothTopology;
  readonly particleCount: number;
  readonly renderCount: number;

  atlas: ClothGpuAtlas | null = null;
  tileId = -1;
  winding = 1;
  targets: number[] = [];
  hasInertia = false;
  remainder = 0;
  time = 0;

  readonly initPos: Float32Array;
  readonly restAreas: Float32Array;
  readonly meanArea: number;
  readonly tetherAnchors: Uint32Array;
  readonly tetherLengths: Float32Array;
  maxTetherLength = 0;
  hasFullTethers = false;

  readonly pinLocalData: Float32Array;
  readonly pinMetaData: Float32Array;
  readonly pinTargets: Entity[] = [];
  private _pinTargetIndex = new Map<Entity, number>();
  private _pinLocalBounds = new Float32Array(0);
  private _prevPinMats = new Float32Array(0);
  private _currPinMats = new Float32Array(0);

  readonly skinMatrices: Matrix[] = [];
  skinBoneCount = 0;
  skinData: Float32Array | null = null;
  hasBackstop = false;
  hasSkinnedTargets = false;
  private _skinTargetParticles: number[] = [];
  private _skinTargetMaxDists: Float32Array | null = null;
  private _prevBoneMats = new Float32Array(0);
  private _currBoneMats = new Float32Array(0);

  colliderOwners: SceneCollider[] = [];
  colliderShapes: (ColliderShape | null)[] = [];
  colliderCount = 0;
  private _prevColliders = new Float32Array(0);
  private _currColliders = new Float32Array(0);
  private _colliderKinds: number[] = [];
  private _colliderFrictions: number[] = [];

  zoneCount = 0;
  zoneData = new Float32Array(0);

  reference: Entity | null = null;
  readonly prevPivot = new Vector3();
  readonly currPivot = new Vector3();
  readonly prevRot = new Quaternion();
  readonly currRot = new Quaternion();
  followActive = false;
  followFactor = 0;

  // Per-frame cached solver params
  steps = 0;
  h = 1 / 240;
  accum = 0;
  consumed = 0;
  gravityH2 = [0, 0, 0];
  retention = 1;
  wind = [0, 0, 0];
  turbulence = 0;
  drag = 0;
  lift = 0;
  density = 0.2;
  tetherSlack = 0.05;
  ks = DFLT_KS;
  kb = 500;
  kSkip = 50000;
  margin = 0.01;
  aeroActive = false;

  // Conservative CPU bounds tracking
  readonly bounds = new BoundingBox();
  private readonly _restMin = new Vector3();
  private readonly _restMax = new Vector3();
  private readonly _comPos = new Vector3();
  private readonly _comVel = new Vector3();
  private _restRadius = 0;
  private _pinnedParticles: boolean[] = [];

  // Per-handle static TF VBO attributes (used when hasTangents)
  readonly restTanData: Float32Array | null;
  private _restTanVbo: WebGLBuffer | null = null;
  private _metaVbo: WebGLBuffer | null = null;
  private _vao: WebGLVertexArrayObject | null = null;
  private _vaoGen = -1;
  private _restTanDirty = true;

  private readonly _ctx: ClothGpuContext;

  private readonly _writeColliderSlot = (
    index: number,
    kind: number,
    friction: number,
    snapped: boolean,
    shape: ColliderShape | null,
    collider: ClothCollider | null
  ): void => {
    const base = index * 10;
    if (shape) {
      this._colliderKinds[index] = writePhysicsShape(shape, this._currColliders, base);
      this._colliderFrictions[index] =
        shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
    } else {
      this._colliderKinds[index] = kind;
      this._colliderFrictions[index] = friction;
      collider!._writePose(this._currColliders, base);
    }
    if (snapped) {
      for (let k = 0; k < 10; k++) this._prevColliders[base + k] = this._currColliders[base + k];
    }
  };

  private readonly _writeZoneSlot = (index: number, zone: ClothWindZone): void => {
    const tmp = _zoneScratch;
    tmp[0] = zone.mode;
    zone._write(tmp, 0);
    const o = index * 20;
    // row col 0: center.xyz, mode
    this.zoneData[o] = tmp[1];
    this.zoneData[o + 1] = tmp[2];
    this.zoneData[o + 2] = tmp[3];
    this.zoneData[o + 3] = tmp[0];
    // row col 1: inverse quaternion (negate xyz for unit quat)
    this.zoneData[o + 4] = -tmp[4];
    this.zoneData[o + 5] = -tmp[5];
    this.zoneData[o + 6] = -tmp[6];
    this.zoneData[o + 7] = tmp[7];
    // row col 2: dims.xyz, strength
    this.zoneData[o + 8] = tmp[8];
    this.zoneData[o + 9] = tmp[9];
    this.zoneData[o + 10] = tmp[10];
    this.zoneData[o + 11] = tmp[14];
    // row col 3: forward.xyz, turbulence
    this.zoneData[o + 12] = tmp[11];
    this.zoneData[o + 13] = tmp[12];
    this.zoneData[o + 14] = tmp[13];
    this.zoneData[o + 15] = tmp[15];
    // row col 4: falloff
    this.zoneData[o + 16] = tmp[16];
  };

  constructor(
    ctx: ClothGpuContext,
    key: DirectAtlasKey,
    topology: ClothTopology,
    render: ClothTopology,
    restWorld: Matrix,
    winding: number,
    skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
    shared?: SharedMeshTopology
  ) {
    this._ctx = ctx;
    this.key = key;
    this.topology = topology;
    this.render = render;
    this.winding = winding;
    this.particleCount = topology.localPositions.length / 3;
    this.renderCount = render.renderMap.length;

    const restPos = new Float32Array(this.particleCount * 3);
    computeRestWorldPositions(topology, skin, this.skinMatrices, restWorld, restPos, 0);
    this.shared = shared ?? buildSharedTopology(topology, render, restPos);

    const { tileW, tileH } = this.shared;
    const tileTexels = tileW * tileH;
    this.initPos = new Float32Array(tileTexels * 4);
    this.restAreas = new Float32Array(this.particleCount);
    this.tetherAnchors = new Uint32Array(this.particleCount).fill(0xffffffff);
    this.tetherLengths = new Float32Array(this.particleCount);
    this.pinLocalData = new Float32Array(tileTexels * 4);
    this.pinMetaData = new Float32Array(tileTexels * 4);
    this.pinMetaData.fill(-1);
    for (let i = 0; i < tileTexels; i++) this.pinMetaData[i * 4 + 1] = 0;

    this.restTanData = render.tangents ? new Float32Array(this.renderCount * 4) : null;
    this.meanArea = this._computeAreasAndRest(restPos, restWorld);
  }

  readLiveVertexPosition(vertexIndex: number, buffer: Buffer, render: ClothTopology, out: Vector3): boolean {
    const strideBytes = (render.tangents ? 10 : 6) * 4;
    buffer.getData(_pinReadScratch, vertexIndex * strideBytes, 0, 3);
    out.copyFromArray(_pinReadScratch, 0);
    return true;
  }

  resetRest(renderer: MeshRenderer, params: ClothStepParams, pins: BoundPin[]): void {
    const skin = renderer instanceof SkinnedMeshRenderer ? renderer.skin : null;
    const restWorld = (skin?.rootBone ?? renderer.entity).transform.worldMatrix;
    this.winding = restWorld.determinant() < 0 ? -1 : 1;
    this.remainder = 0;
    this.time = 0;
    this.steps = 0;
    this.hasInertia = false;
    this.colliderOwners.length = 0;
    this.colliderShapes.length = 0;
    this.colliderCount = 0;
    this.reference = null;

    const restPos = new Float32Array(this.particleCount * 3);
    computeRestWorldPositions(this.topology, skin, this.skinMatrices, restWorld, restPos, 0);
    this._computeAreasAndRest(restPos, restWorld);
    this.configurePins(pins);
    this.updateTethers(pins, restPos);
    this.bounds.min.copyFrom(this._restMin);
    this.bounds.max.copyFrom(this._restMax);
    Vector3.add(this._restMin, this._restMax, this._comPos);
    this._comPos.scale(0.5);
    this._comVel.set(0, 0, 0);
    this._prepareParams(params);
    this.atlas?.uploadTileReset(this);
    this.sampleReference(params, renderer);
    this.sampleTargets(renderer, true);
  }

  resetAndPublish(surface: ClothStepSurface, params: ClothStepParams): void {
    this.resetRest(surface.renderer, params, surface.pins);
    this.restoreContent(surface);
    this.publish(surface);
  }

  configurePins(pins: BoundPin[]): void {
    const { tileW, tileH } = this.shared;
    const count = tileW * tileH;
    this.pinTargets.length = 0;
    this._pinTargetIndex.clear();
    this._pinnedParticles.length = this.particleCount;
    this._pinnedParticles.fill(false);

    for (let i = 0; i < count; i++) {
      const o = i * 4;
      this.pinLocalData[o] = 0;
      this.pinLocalData[o + 1] = 0;
      this.pinLocalData[o + 2] = 0;
      this.pinLocalData[o + 3] = i < this.particleCount ? this.restAreas[i] : 0;
      this.pinMetaData[o] = -1;
      this.pinMetaData[o + 1] = 0;
    }

    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      const p = pin.particle;
      if (pin.weight > 0) this._pinnedParticles[p] = true;
      let targetIdx = this._pinTargetIndex.get(pin.target);
      if (targetIdx === undefined) {
        targetIdx = this.pinTargets.length;
        this._pinTargetIndex.set(pin.target, targetIdx);
        this.pinTargets.push(pin.target);
        if ((targetIdx + 1) * 6 > this._pinLocalBounds.length) {
          const next = new Float32Array((targetIdx + 4) * 6);
          next.set(this._pinLocalBounds);
          this._pinLocalBounds = next;
        }
        const b = targetIdx * 6;
        this._pinLocalBounds[b] = this._pinLocalBounds[b + 1] = this._pinLocalBounds[b + 2] = Infinity;
        this._pinLocalBounds[b + 3] = this._pinLocalBounds[b + 4] = this._pinLocalBounds[b + 5] = -Infinity;
      }
      const b = targetIdx * 6;
      const lx = pin.local.x;
      const ly = pin.local.y;
      const lz = pin.local.z;
      if (lx < this._pinLocalBounds[b]) this._pinLocalBounds[b] = lx;
      if (ly < this._pinLocalBounds[b + 1]) this._pinLocalBounds[b + 1] = ly;
      if (lz < this._pinLocalBounds[b + 2]) this._pinLocalBounds[b + 2] = lz;
      if (lx > this._pinLocalBounds[b + 3]) this._pinLocalBounds[b + 3] = lx;
      if (ly > this._pinLocalBounds[b + 4]) this._pinLocalBounds[b + 4] = ly;
      if (lz > this._pinLocalBounds[b + 5]) this._pinLocalBounds[b + 5] = lz;

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      this.pinLocalData[o] = lx;
      this.pinLocalData[o + 1] = ly;
      this.pinLocalData[o + 2] = lz;
      this.pinMetaData[o] = targetIdx;
      this.pinMetaData[o + 1] = pin.weight;
    }

    const needed = this.pinTargets.length * 12;
    if (this._prevPinMats.length < needed) {
      this._prevPinMats = new Float32Array(needed);
      this._currPinMats = new Float32Array(needed);
    }
    this.samplePins(true);
    this.atlas?.markTileStaticDirty(this);
  }

  configureSkinnedTargets(renderer: MeshRenderer, config: ClothTargetSamples | null, pins: readonly BoundPin[]): void {
    const { targets, hasBackstop } = resolveSkinnedTargets(renderer, this.topology, config, pins);
    this.targets = targets;
    if (!targets.length || !config) {
      this.hasSkinnedTargets = false;
      this.hasBackstop = false;
      this.skinBoneCount = 0;
      this._skinTargetParticles.length = 0;
      this.atlas?.markTileSkinDirty(this);
      return;
    }

    const { renderMap, joints, weights, normals, localPositions } = this.topology;
    const skin = (renderer as SkinnedMeshRenderer).skin!;
    this.hasSkinnedTargets = true;
    this.hasBackstop = hasBackstop;
    this.skinBoneCount = skin.bones.length;
    const { tileW, tileH } = this.shared;
    const rowStride = tileW * 5 * 4;
    if (!this.skinData || this.skinData.length !== rowStride * tileH) {
      this.skinData = new Float32Array(rowStride * tileH);
    }
    const sd = this.skinData;
    sd.fill(0);
    for (let p = 0; p < tileW * tileH; p++) {
      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      sd[vy * rowStride + vx * 20 + 16] = 1e20; // default unbounded maxDistance
    }

    this._skinTargetParticles = [];
    this._skinTargetMaxDists = new Float32Array(targets.length);
    for (let i = 0; i < targets.length; i++) {
      const v = targets[i];
      const p = renderMap[v];
      this._skinTargetParticles.push(p);
      const maxDist = config.maxDistances?.[v] ?? Infinity;
      this._skinTargetMaxDists[i] = maxDist;
      const bsDist = config.backstopDistances?.[v] ?? 0;
      const bsRad = config.backstopRadii?.[v] ?? 0;

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = vy * rowStride + vx * 20;
      const jb = v * 4;
      sd[o] = joints![jb];
      sd[o + 1] = joints![jb + 1];
      sd[o + 2] = joints![jb + 2];
      sd[o + 3] = joints![jb + 3];
      sd[o + 4] = weights![jb];
      sd[o + 5] = weights![jb + 1];
      sd[o + 6] = weights![jb + 2];
      sd[o + 7] = weights![jb + 3];
      const li = p * 3;
      sd[o + 8] = localPositions[li];
      sd[o + 9] = localPositions[li + 1];
      sd[o + 10] = localPositions[li + 2];
      if (normals) {
        const ni = v * 3;
        sd[o + 12] = normals[ni];
        sd[o + 13] = normals[ni + 1];
        sd[o + 14] = normals[ni + 2];
      }
      sd[o + 16] = Number.isFinite(maxDist) ? maxDist : 1e20;
      sd[o + 17] = bsDist;
      sd[o + 18] = bsRad;
    }

    const neededBones = this.skinBoneCount * 12;
    if (this._prevBoneMats.length < neededBones) {
      this._prevBoneMats = new Float32Array(neededBones);
      this._currBoneMats = new Float32Array(neededBones);
    }
    this.sampleTargets(renderer, true);
    this.atlas?.markTileSkinDirty(this);
  }

  updateTethers(pins: readonly BoundPin[], restWorld?: Float32Array): void {
    const rest = restWorld ?? this._extractRestWorld();
    const sources: number[] = [];
    for (let i = 0; i < pins.length; i++) {
      if (pins[i].weight === 1) sources.push(pins[i].particle);
    }
    if (this._skinTargetMaxDists) {
      for (let i = 0; i < this._skinTargetParticles.length; i++) {
        if (this._skinTargetMaxDists[i] === 0 && !this._pinnedParticles[this._skinTargetParticles[i]]) {
          sources.push(this._skinTargetParticles[i]);
        }
      }
    }
    const edges = new Uint32Array(this.topology.stretch);
    bakeTethers(rest, edges, sources, this.tetherAnchors, this.tetherLengths);

    let maxLen = 0;
    let allAnchored = sources.length > 0;
    for (let p = 0; p < this.particleCount; p++) {
      if (this._pinnedParticles[p]) continue;
      if (this.tetherAnchors[p] === 0xffffffff) {
        allAnchored = false;
      } else if (this.tetherLengths[p] > maxLen) {
        maxLen = this.tetherLengths[p];
      }
    }
    this.maxTetherLength = maxLen;
    this.hasFullTethers = allAnchored;
    this.atlas?.markTileStaticDirty(this);
  }

  samplePins(snap: boolean): boolean {
    const n = this.pinTargets.length;
    if (!n) return false;
    let moved = false;
    for (let i = 0; i < n; i++) {
      const entity = this.pinTargets[i];
      const o = i * 12;
      if (!entity.destroyed) {
        writeMat3x4(this._currPinMats, o, entity.transform.worldMatrix);
      } else if (snap) {
        _mat.identity();
        writeMat3x4(this._currPinMats, o, _mat);
      }
      if (snap) {
        for (let k = 0; k < 12; k++) this._prevPinMats[o + k] = this._currPinMats[o + k];
      } else if (!moved) {
        for (let k = 0; k < 12; k++) {
          if (this._prevPinMats[o + k] !== this._currPinMats[o + k]) {
            moved = true;
            break;
          }
        }
      }
    }
    return moved;
  }

  sampleTargets(renderer: MeshRenderer, snap: boolean): boolean {
    if (!this.hasSkinnedTargets || !this.skinBoneCount) return false;
    const skin = (renderer as SkinnedMeshRenderer).skin;
    if (!skin) throw new Error("Cloth skinned targets require a skin.");
    const matrices = updateSkinMatrices(this.skinMatrices, skin);
    let moved = false;
    for (let i = 0, n = this.skinBoneCount; i < n; i++) {
      const o = i * 12;
      writeMat3x4(this._currBoneMats, o, matrices[i]);
      if (snap) {
        for (let k = 0; k < 12; k++) this._prevBoneMats[o + k] = this._currBoneMats[o + k];
      } else if (!moved) {
        for (let k = 0; k < 12; k++) {
          if (this._prevBoneMats[o + k] !== this._currBoneMats[o + k]) {
            moved = true;
            break;
          }
        }
      }
    }
    return moved;
  }

  sampleReference(params: ClothStepParams, renderer: MeshRenderer): boolean {
    const ref = resolveReferenceEntity(params.inertiaScale, params.inertiaReference, renderer);
    if (!ref) {
      this.reference = null;
      this.followActive = false;
      this.followFactor = 0;
      return false;
    }
    this.followActive = true;
    this.followFactor = 1 - Math.max(0, Math.min(1, params.inertiaScale));
    const same = this.reference === ref;
    this.reference = ref;
    this.currPivot.copyFrom(ref.transform.worldPosition);
    this.currRot.copyFrom(ref.transform.worldRotationQuaternion);
    if (!same) {
      this.prevPivot.copyFrom(this.currPivot);
      this.prevRot.copyFrom(this.currRot);
      return false;
    }
    return !Vector3.equals(this.prevPivot, this.currPivot) || !Quaternion.equals(this.prevRot, this.currRot);
  }

  sampleColliders(owners: readonly SceneCollider[], scene: Scene): number {
    const cap = countColliderCapacity(owners);
    if (cap * 10 > this._currColliders.length) {
      const nextCurr = new Float32Array(cap * 10);
      const nextPrev = new Float32Array(cap * 10);
      nextCurr.set(this._currColliders);
      nextPrev.set(this._prevColliders);
      this._currColliders = nextCurr;
      this._prevColliders = nextPrev;
    }
    return (this.colliderCount = collectActiveColliders(
      owners,
      scene,
      this.colliderOwners,
      this.colliderShapes,
      this._writeColliderSlot
    ));
  }

  sampleZones(zones: readonly ClothWindZone[], scene: Scene): number {
    if (!zones.length) {
      this.zoneCount = 0;
      return 0;
    }
    if (zones.length * 20 > this.zoneData.length) {
      this.zoneData = new Float32Array(zones.length * 20);
    }
    return (this.zoneCount = collectActiveZones(zones, scene, this._writeZoneSlot));
  }

  prepareFrame(deltaTime: number, params: ClothParamsSource): number {
    this._prepareParams(params);
    if (!(deltaTime > 0) || !Number.isFinite(deltaTime)) {
      this.steps = 0;
      this.consumed = 0;
      return 0;
    }
    const h = 1 / params.solverFrequency;
    const duration = Math.min(deltaTime, 16 * h);
    const accum = this.remainder + duration;
    const steps = Math.min(16, Math.floor(accum / h));
    this.h = h;
    this.accum = accum;
    this.steps = steps;
    if (steps === 0) {
      this.remainder = accum;
      this.consumed = 0;
      return 0;
    }
    const damp = Math.max(0, params.damping);
    const h2 = h * h;
    this.retention = Math.exp(-damp * h);
    this.gravityH2[0] = params.gravity.x * h2;
    this.gravityH2[1] = params.gravity.y * h2;
    this.gravityH2[2] = params.gravity.z * h2;
    this.remainder = Math.max(0, accum - steps * h);
    this.consumed = Math.min(1, (steps * h) / accum);
    this.hasInertia = true;
    return this.consumed;
  }

  advanceHistories(t: number, renderer: MeshRenderer): void {
    const t0 = t;
    if (t === 1) {
      for (let i = 0, n = this.pinTargets.length * 12; i < n; i++) this._prevPinMats[i] = this._currPinMats[i];
      for (let i = 0, n = this.skinBoneCount * 12; i < n; i++) this._prevBoneMats[i] = this._currBoneMats[i];
      for (let i = 0, n = this.colliderCount * 10; i < n; i++) this._prevColliders[i] = this._currColliders[i];
      if (this.followActive) {
        this.prevPivot.copyFrom(this.currPivot);
        this.prevRot.copyFrom(this.currRot);
      }
    } else {
      for (let i = 0, n = this.pinTargets.length * 12; i < n; i++) {
        this._prevPinMats[i] += (this._currPinMats[i] - this._prevPinMats[i]) * t0;
      }
      for (let i = 0, n = this.skinBoneCount * 12; i < n; i++) {
        this._prevBoneMats[i] += (this._currBoneMats[i] - this._prevBoneMats[i]) * t0;
      }
      for (let c = 0; c < this.colliderCount; c++) {
        const b = c * 10;
        for (let j = 0; j < 3; j++) {
          this._prevColliders[b + j] += (this._currColliders[b + j] - this._prevColliders[b + j]) * t0;
          this._prevColliders[b + 7 + j] += (this._currColliders[b + 7 + j] - this._prevColliders[b + 7 + j]) * t0;
        }
        _q0.copyFromArray(this._prevColliders, b + 3);
        _q1.copyFromArray(this._currColliders, b + 3);
        Quaternion.slerp(_q0, _q1, t0, _q0);
        _q0.copyToArray(this._prevColliders, b + 3);
      }
      if (this.followActive) {
        Vector3.lerp(this.prevPivot, this.currPivot, t0, this.prevPivot);
        Quaternion.slerp(this.prevRot, this.currRot, t0, this.prevRot);
      }
    }
    this.time += this.steps * this.h;
    this._updateConservativeBounds(renderer);
  }

  clearInertia(params: ClothStepParams, renderer: MeshRenderer, pins: BoundPin[], snapAnchors: boolean): void {
    this.remainder = 0;
    this.steps = 0;
    this.hasInertia = false;
    this.colliderOwners.length = 0;
    this.colliderShapes.length = 0;
    this.colliderCount = 0;
    this.reference = null;
    this.atlas?.copyTileCurToPrev(this);
    if (snapAnchors) {
      this.samplePins(true);
      this.sampleTargets(renderer, true);
      this.sampleReference(params, renderer);
    }
  }

  step(
    surface: ClothStepSurface,
    params: ClothStepParams,
    deltaTime: number,
    created: boolean,
    scene: ClothSceneQueue | undefined
  ): void {
    this.sampleColliders(params.colliders, params.scene!);
    this.sampleZones(params.windZones, params.scene!);
    this.prepareFrame(deltaTime, params);
    if (scene) {
      scene.submitGpuDirect(surface, created);
      return;
    }
    this.atlas!.stepAndBake([{ resource: surface.resource, renderer: surface.renderer, backend: this }], created);
    if (this.consumed > 0 || created) this.publish(surface);
  }

  restoreContent(surface: ClothStepSurface): void {
    this.atlas?.bakeSurfaces([{ resource: surface.resource, renderer: surface.renderer, backend: this }], false);
  }

  publish(surface: ClothStepSurface): void {
    surface.renderer._setRenderOverride(surface.primitive, this.bounds, this.winding < 0);
    surface.renderer._markOverrideBoundsDirty();
  }

  writeDynTileData(
    dyn: Float32Array,
    tileRowBase: number,
    colliderStart: number,
    pinBaseRow: number,
    zoneStart: number,
    boneBaseRow: number
  ): void {
    const f = tileRowBase * DYN_TEX_WIDTH * 4;
    dyn[f + 0] = this.gravityH2[0];
    dyn[f + 1] = this.gravityH2[1];
    dyn[f + 2] = this.gravityH2[2];
    dyn[f + 3] = this.retention;
    dyn[f + 4] = this.wind[0];
    dyn[f + 5] = this.wind[1];
    dyn[f + 6] = this.wind[2];
    dyn[f + 7] = this.turbulence;
    dyn[f + 8] = this.drag;
    dyn[f + 9] = this.lift;
    dyn[f + 10] = this.density;
    dyn[f + 11] = this.tetherSlack;
    dyn[f + 12] = this.ks;
    dyn[f + 13] = this.kb;
    dyn[f + 14] = this.kSkip;
    dyn[f + 15] = this.margin;
    dyn[f + 16] = this.h;
    dyn[f + 17] = 1 / (this.h * this.h);
    dyn[f + 18] = this.time;
    dyn[f + 19] = this.accum;
    dyn[f + 20] = this.steps;
    dyn[f + 21] = this.aeroActive ? 1 : 0;
    dyn[f + 22] = this.followActive ? 1 : 0;
    dyn[f + 23] = this.followFactor;
    dyn[f + 24] = colliderStart;
    dyn[f + 25] = this.colliderCount;
    dyn[f + 26] = pinBaseRow;
    dyn[f + 27] = zoneStart;
    dyn[f + 28] = this.zoneCount;
    dyn[f + 29] = boneBaseRow;
    dyn[f + 30] = this.hasSkinnedTargets ? 1 : 0;
    dyn[f + 31] = 0;

    const r1 = f + DYN_TEX_WIDTH * 4;
    dyn[r1 + 0] = this.prevPivot.x;
    dyn[r1 + 1] = this.prevPivot.y;
    dyn[r1 + 2] = this.prevPivot.z;
    dyn[r1 + 4] = this.prevRot.x;
    dyn[r1 + 5] = this.prevRot.y;
    dyn[r1 + 6] = this.prevRot.z;
    dyn[r1 + 7] = this.prevRot.w;
    dyn[r1 + 8] = this.currPivot.x;
    dyn[r1 + 9] = this.currPivot.y;
    dyn[r1 + 10] = this.currPivot.z;
    dyn[r1 + 12] = this.currRot.x;
    dyn[r1 + 13] = this.currRot.y;
    dyn[r1 + 14] = this.currRot.z;
    dyn[r1 + 15] = this.currRot.w;

    for (let i = 0; i < this.colliderCount; i++) {
      const dst = (colliderStart + i) * DYN_TEX_WIDTH * 4;
      const src = i * 10;
      dyn[dst + 0] = this._prevColliders[src + 0];
      dyn[dst + 1] = this._prevColliders[src + 1];
      dyn[dst + 2] = this._prevColliders[src + 2];
      dyn[dst + 3] = this._prevColliders[src + 7];
      dyn[dst + 4] = this._prevColliders[src + 3];
      dyn[dst + 5] = this._prevColliders[src + 4];
      dyn[dst + 6] = this._prevColliders[src + 5];
      dyn[dst + 7] = this._prevColliders[src + 6];
      dyn[dst + 8] = this._prevColliders[src + 8];
      dyn[dst + 9] = this._prevColliders[src + 9];
      dyn[dst + 10] = this._colliderKinds[i];
      dyn[dst + 11] = this._colliderFrictions[i];
      dyn[dst + 12] = this._currColliders[src + 0];
      dyn[dst + 13] = this._currColliders[src + 1];
      dyn[dst + 14] = this._currColliders[src + 2];
      dyn[dst + 15] = this._currColliders[src + 7];
      dyn[dst + 16] = this._currColliders[src + 3];
      dyn[dst + 17] = this._currColliders[src + 4];
      dyn[dst + 18] = this._currColliders[src + 5];
      dyn[dst + 19] = this._currColliders[src + 6];
      dyn[dst + 20] = this._currColliders[src + 8];
      dyn[dst + 21] = this._currColliders[src + 9];
    }

    for (let i = 0; i < this.pinTargets.length; i++) {
      const dst = (pinBaseRow + i) * DYN_TEX_WIDTH * 4;
      const src = i * 12;
      for (let k = 0; k < 12; k++) {
        dyn[dst + k] = this._prevPinMats[src + k];
        dyn[dst + 12 + k] = this._currPinMats[src + k];
      }
    }

    for (let i = 0; i < this.zoneCount; i++) {
      const dst = (zoneStart + i) * DYN_TEX_WIDTH * 4;
      const src = i * 20;
      for (let k = 0; k < 20; k++) dyn[dst + k] = this.zoneData[src + k];
    }

    for (let i = 0; i < this.skinBoneCount; i++) {
      const dst = (boneBaseRow + i) * DYN_TEX_WIDTH * 4;
      const src = i * 12;
      for (let k = 0; k < 12; k++) {
        dyn[dst + k] = this._prevBoneMats[src + k];
        dyn[dst + 12 + k] = this._currBoneMats[src + k];
      }
    }
  }

  /** @internal */
  _bindBakeVao(ctx: ClothGpuContext): WebGLVertexArrayObject | null {
    const grid = this.shared.grid;
    const hasTangents = this.shared.hasTangents;
    if (grid && !hasTangents) return null;

    const gl = ctx.gl;
    if (this._vaoGen !== ctx.generation || !this._vao) {
      if (grid) {
        this._vao = gl.createVertexArray();
        if (!this._vao) throw new Error("Failed to create grid TF bake VAO.");
        gl.bindVertexArray(this._vao);
        if (this.restTanData) {
          this._restTanVbo = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
          gl.bufferData(gl.ARRAY_BUFFER, this.restTanData, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
        }
      } else {
        this._vao = gl.createVertexArray();
        this._metaVbo = gl.createBuffer();
        if (!this._vao || !this._metaVbo) throw new Error("Failed to create mesh TF bake VAO.");
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._metaVbo);
        gl.bufferData(gl.ARRAY_BUFFER, this.shared.meshMetaData!, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, 16, 0);
        if (this.restTanData) {
          this._restTanVbo = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
          gl.bufferData(gl.ARRAY_BUFFER, this.restTanData, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(1);
          gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
        }
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._vaoGen = ctx.generation;
      this._restTanDirty = false;
    } else if (this._restTanDirty && this._restTanVbo && this.restTanData) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this._restTanVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.restTanData);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this._restTanDirty = false;
    }
    return this._vao;
  }

  destroy(scene?: ClothSceneQueue): void {
    const atlas = this.atlas;
    if (scene) {
      scene.detachGpuDirect(this);
    } else if (atlas) {
      this.atlas = null;
      atlas.removeHandle(this);
      if (atlas.activeCount === 0) atlas.destroy();
    }
    if (this._vaoGen === this._ctx.generation) {
      const vao = this._vao;
      const tan = this._restTanVbo;
      const meta = this._metaVbo;
      this._ctx.deleteResource((gl) => {
        if (vao) gl.deleteVertexArray(vao);
        if (tan) gl.deleteBuffer(tan);
        if (meta) gl.deleteBuffer(meta);
      });
    }
    this._vao = null;
    this._restTanVbo = null;
    this._metaVbo = null;
  }

  private _computeAreasAndRest(restPos: Float32Array, restWorld: Matrix): number {
    this.restAreas.fill(0);
    const simTris = this.topology.triangles;
    const simMap = this.topology.renderMap;
    for (let i = 0; i < simTris.length; i += 3) {
      const a = simMap[simTris[i]] * 3;
      const b = simMap[simTris[i + 1]] * 3;
      const c = simMap[simTris[i + 2]] * 3;
      const e1x = restPos[b] - restPos[a],
        e1y = restPos[b + 1] - restPos[a + 1],
        e1z = restPos[b + 2] - restPos[a + 2];
      const e2x = restPos[c] - restPos[a],
        e2y = restPos[c + 1] - restPos[a + 1],
        e2z = restPos[c + 2] - restPos[a + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const share = Math.hypot(cx, cy, cz) / 6;
      this.restAreas[a / 3] += share;
      this.restAreas[b / 3] += share;
      this.restAreas[c / 3] += share;
    }

    const { tileW } = this.shared;
    this.initPos.fill(0);
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    let sumArea = 0;
    for (let p = 0; p < this.particleCount; p++) {
      const x = restPos[p * 3];
      const y = restPos[p * 3 + 1];
      const z = restPos[p * 3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      sumArea += this.restAreas[p];

      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      this.initPos[o] = x;
      this.initPos[o + 1] = y;
      this.initPos[o + 2] = z;
      this.initPos[o + 3] = 1 / Math.max(this.restAreas[p] * this.density, 1e-9);
    }
    this._restMin.set(minX, minY, minZ);
    this._restMax.set(maxX, maxY, maxZ);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    let r2Max = 0;
    for (let p = 0; p < this.particleCount; p++) {
      const dx = restPos[p * 3] - cx;
      const dy = restPos[p * 3 + 1] - cy;
      const dz = restPos[p * 3 + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2Max) r2Max = d2;
    }
    this._restRadius = Math.sqrt(r2Max);

    if (this.restTanData && this.render.tangents) {
      const src = this.render.tangents;
      const pt = _vec;
      for (let i = 0; i < this.renderCount; i++) {
        pt.copyFromArray(src, i * 4);
        Vector3.transformNormal(pt, restWorld, pt);
        const len = pt.length();
        if (len > 0) pt.scale(1 / len);
        pt.copyToArray(this.restTanData, i * 4);
        this.restTanData[i * 4 + 3] = src[i * 4 + 3];
      }
      this._restTanDirty = true;
    }

    return sumArea / Math.max(1, this.particleCount);
  }

  private _extractRestWorld(): Float32Array {
    const out = new Float32Array(this.particleCount * 3);
    const { tileW } = this.shared;
    for (let p = 0; p < this.particleCount; p++) {
      const vx = p % tileW;
      const vy = Math.floor(p / tileW);
      const o = (vy * tileW + vx) * 4;
      out[p * 3] = this.initPos[o];
      out[p * 3 + 1] = this.initPos[o + 1];
      out[p * 3 + 2] = this.initPos[o + 2];
    }
    return out;
  }

  private _prepareParams(params: ClothParamsSource): void {
    if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency))) {
      throw new Error("Cloth solverFrequency must be finite and positive.");
    }
    this.wind[0] = params.windVelocity.x;
    this.wind[1] = params.windVelocity.y;
    this.wind[2] = params.windVelocity.z;
    this.turbulence = params.turbulence;
    this.drag = params.drag;
    this.lift = params.lift;
    this.density = params.surfaceDensity;
    this.tetherSlack = Math.max(0, params.tetherSlack);
    this.margin = Math.max(0, params.collisionMargin);
    this.aeroActive = params.drag !== 0 || params.lift !== 0;

    const sc = Math.max(0, params.stretchCompliance);
    const bc = Math.max(0, params.bendCompliance);
    const meanMass = Math.max(this.meanArea * this.density, 1e-9);
    const refInvH2 = params.solverFrequency * params.solverFrequency;
    const autoKs = Math.max(DFLT_KS, 50000 * meanMass * refInvH2);
    this.ks = sc === 0 ? autoKs : Math.min(autoKs, 1 / sc);
    this.kSkip =
      sc === 0 ? autoKs / 3 : this.ks > 1000 ? (this.ks / 3) * ((this.ks - 1000) / Math.max(1, autoKs - 1000)) : 0;
    this.kb = bc === 0 ? autoKs : Math.min(autoKs, 1 / bc);
  }

  private _updateConservativeBounds(renderer: MeshRenderer): void {
    const { min, max } = this.bounds;
    min.set(Infinity, Infinity, Infinity);
    max.set(-Infinity, -Infinity, -Infinity);

    if (this.hasFullTethers && this.pinTargets.length + this._skinTargetParticles.length > 0) {
      const expand = this.maxTetherLength * (1 + this.tetherSlack) + this.margin + 0.25;
      for (let i = 0; i < this.pinTargets.length; i++) {
        const e = this.pinTargets[i];
        if (e.destroyed) continue;
        const lb = i * 6;
        const lx0 = this._pinLocalBounds[lb];
        if (!Number.isFinite(lx0)) continue;
        const cx = (lx0 + this._pinLocalBounds[lb + 3]) * 0.5;
        const cy = (this._pinLocalBounds[lb + 1] + this._pinLocalBounds[lb + 4]) * 0.5;
        const cz = (this._pinLocalBounds[lb + 2] + this._pinLocalBounds[lb + 5]) * 0.5;
        const hx = (this._pinLocalBounds[lb + 3] - lx0) * 0.5;
        const hy = (this._pinLocalBounds[lb + 4] - this._pinLocalBounds[lb + 1]) * 0.5;
        const hz = (this._pinLocalBounds[lb + 5] - this._pinLocalBounds[lb + 2]) * 0.5;
        const me = e.transform.worldMatrix.elements;
        const wx = cx * me[0] + cy * me[4] + cz * me[8] + me[12];
        const wy = cx * me[1] + cy * me[5] + cz * me[9] + me[13];
        const wz = cx * me[2] + cy * me[6] + cz * me[10] + me[14];
        const ex = Math.abs(me[0]) * hx + Math.abs(me[4]) * hy + Math.abs(me[8]) * hz + expand;
        const ey = Math.abs(me[1]) * hx + Math.abs(me[5]) * hy + Math.abs(me[9]) * hz + expand;
        const ez = Math.abs(me[2]) * hx + Math.abs(me[6]) * hy + Math.abs(me[10]) * hz + expand;
        if (wx - ex < min.x) min.x = wx - ex;
        if (wy - ey < min.y) min.y = wy - ey;
        if (wz - ez < min.z) min.z = wz - ez;
        if (wx + ex > max.x) max.x = wx + ex;
        if (wy + ey > max.y) max.y = wy + ey;
        if (wz + ez > max.z) max.z = wz + ez;
      }
      if (this.hasSkinnedTargets && this.skinBoneCount > 0) {
        const skin = (renderer as SkinnedMeshRenderer).skin;
        if (skin) {
          for (let i = 0; i < skin.bones.length; i++) {
            const bone = skin.bones[i];
            if (bone) this._expandByPoint(bone.transform.worldPosition, expand + 1.0);
          }
        }
      }
      this._includeColliders(this.margin + 0.05);
      if (Number.isFinite(min.x)) return;
    }

    if (this.hasSkinnedTargets && this.skinBoneCount > 0) {
      const skin = (renderer as SkinnedMeshRenderer).skin;
      if (skin) {
        let maxD = 0;
        if (this._skinTargetMaxDists) {
          for (let i = 0; i < this._skinTargetMaxDists.length; i++) {
            const d = this._skinTargetMaxDists[i];
            if (Number.isFinite(d) && d > maxD) maxD = d;
          }
        }
        const pad = Math.max(this._restRadius, maxD) + this.margin + 0.2;
        for (let i = 0; i < skin.bones.length; i++) {
          const bone = skin.bones[i];
          if (bone) this._expandByPoint(bone.transform.worldPosition, pad);
        }
        if (Number.isFinite(min.x)) return;
      }
    }

    const stepCount = this.steps;
    const h = this.h;
    const gx = this.gravityH2[0] / (h * h);
    const gy = this.gravityH2[1] / (h * h);
    const gz = this.gravityH2[2] / (h * h);
    for (let s = 0; s < stepCount; s++) {
      this._comVel.x = this._comVel.x * this.retention + gx * h;
      this._comVel.y = this._comVel.y * this.retention + gy * h;
      this._comVel.z = this._comVel.z * this.retention + gz * h;
      this._comPos.x += this._comVel.x * h;
      this._comPos.y += this._comVel.y * h;
      this._comPos.z += this._comVel.z * h;
    }
    const r =
      this._restRadius + (this.aeroActive ? Math.hypot(this.wind[0], this.wind[1], this.wind[2]) * 0.5 : 0) + 0.25;
    min.set(this._comPos.x - r, this._comPos.y - r, this._comPos.z - r);
    max.set(this._comPos.x + r, this._comPos.y + r, this._comPos.z + r);
    this._expandByPoint(this._restMin, 0);
    this._expandByPoint(this._restMax, 0);
    this._includeColliders(this.margin + 0.05);
  }

  private _expandByPoint(p: Readonly<Vector3>, pad: number): void {
    const { min, max } = this.bounds;
    if (p.x - pad < min.x) min.x = p.x - pad;
    if (p.y - pad < min.y) min.y = p.y - pad;
    if (p.z - pad < min.z) min.z = p.z - pad;
    if (p.x + pad > max.x) max.x = p.x + pad;
    if (p.y + pad > max.y) max.y = p.y + pad;
    if (p.z + pad > max.z) max.z = p.z + pad;
  }

  private _includeColliders(pad: number): void {
    for (let i = 0; i < this.colliderCount; i++) {
      const kind = this._colliderKinds[i];
      if (kind === 3) continue; // plane is infinite
      const b = i * 10;
      const cx = this._currColliders[b];
      const cy = this._currColliders[b + 1];
      const cz = this._currColliders[b + 2];
      const dx = this._currColliders[b + 7];
      const dy = this._currColliders[b + 8];
      const dz = this._currColliders[b + 9];
      const r = kind === 0 ? dx : kind === 1 ? dz + Math.max(dx, dy) : Math.hypot(dx, dy, dz);
      _vec.set(cx, cy, cz);
      this._expandByPoint(_vec, r + pad);
    }
  }
}
