import {
  BoxColliderShape,
  CapsuleColliderShape,
  ColliderShape,
  ColliderShapeUpAxis,
  Component,
  DynamicCollider,
  Entity,
  Matrix,
  MeshColliderShape,
  PhysicsMaterial,
  Quaternion,
  Scene,
  SkinnedMeshRenderer,
  SphereColliderShape,
  StaticCollider,
  Vector3
} from "@galacean/engine";
import type { ClothCollider } from "./ClothCollider";
import {
  ClothSimFrame,
  entityOffsetToSim,
  entityPointToSim,
  simDirToWorld,
  simPointToWorld,
  skinBoneToSimMatrix,
  worldDirToSim,
  worldQuatToSim
} from "./ClothFrame";
import type { ClothWindZone } from "./ClothWindZone";
import { ClothTopology, bindProxy, getModelMeshColliderBvh } from "./TopologyBaker";

/** Byte/word slot indices inside `ClothInstance.addresses` matching `cloth-wasm/src/abi.rs`. */
export const ClothSlot = {
  Rest: 0,
  RenderMap: 1,
  NormalGroups: 2,
  Triangles: 3,
  StretchEdges: 4,
  BendEdges: 5,
  Uv: 6,
  RestTangents: 7,
  Anchors: 8,
  TetherLengths: 9,
  Pins: 10,
  Colliders: 11,
  Params: 12,
  Output: 13,
  Bounds: 14,
  SimTriangles: 15,
  Targets: 16,
  Zones: 17,
  ConvexPlanes: 18,
  Heightfields: 19,
  MeshColliders: 20,
  ColliderImpulses: 21,
  PinImpulses: 22,
  SelfMask: 23,
  Count: 24
} as const;

export const COLLIDER_KIND_MASK = 0xff;
export const COLLIDER_DYNAMIC_FLAG = 0x100;
export const PIN_DYNAMIC_FLAG = 0x80000000;

export const ClothStride = {
  Pin: 8,
  Target: 16,
  Zone: 17,
  Collider: 22,
  Params: 55,
  ParamsRefOffset: 17
} as const;

export const ClothParamsOffset = {
  Gravity: 0,
  Wind: 3,
  Turbulence: 6,
  Drag: 7,
  Lift: 8,
  Damping: 9,
  Density: 10,
  StretchCompliance: 11,
  BendCompliance: 12,
  TetherSlack: 13,
  Margin: 14,
  Frequency: 15,
  InertiaScale: 16,
  PreviousPivot: 17,
  PreviousRotation: 20,
  CurrentPivot: 24,
  CurrentRotation: 27,
  MaxSpeed: 31,
  CollisionMassScale: 32,
  CompressionCompliance: 33,
  TetherStiffness: 34,
  LinearInertia: 35,
  AngularInertia: 38,
  CentrifugalInertia: 39,
  VirtualParticles: 40,
  SleepThreshold: 41,
  SelfCollisionDistance: 42,
  SelfCollisionStiffness: 43,
  ContinuousCollision: 44,
  ShearCompliance: 45,
  AnimDriveStiffness: 46,
  BlendWeight: 47,
  MaxUpwardSpeed: 48,
  SelfCollisionFriction: 49,
  RigidBodyCoupling: 50,
  ExternalForce: 51,
  ConstraintIterations: 54
} as const;

export const ClothColliderOffset = {
  Kind: 0,
  Friction: 1,
  PreviousCenter: 2,
  PreviousRotation: 5,
  PreviousDims: 9,
  CurrentCenter: 12,
  CurrentRotation: 15,
  CurrentDims: 19
} as const;

export const ClothPinOffset = {
  Particle: 0,
  Weight: 1,
  Previous: 2,
  Current: 5
} as const;

export const ClothTargetOffset = {
  Particle: 0,
  MaxDistance: 1,
  BackstopDistance: 2,
  BackstopRadius: 3,
  Previous: 4,
  Current: 7,
  PreviousNormal: 10,
  CurrentNormal: 13
} as const;

export const ClothZoneOffset = {
  Mode: 0,
  Center: 1,
  Rotation: 4,
  Dimensions: 8,
  Forward: 11,
  Strength: 14,
  Turbulence: 15,
  Falloff: 16
} as const;

export const ClothFlags = {
  Tangents: 1,
  Proxy: 2
} as const;

export interface ClothMemoryViews {
  addresses: Uint32Array;
  bytes: Uint8Array;
  floats: Float32Array;
  words: Uint32Array;
  vertices: Float32Array;
  bounds: Float32Array;
}

export type SceneCollider = ClothCollider | StaticCollider | DynamicCollider;
export type BoundPin = {
  particle: number;
  weight: number;
  target: Entity;
  local: Vector3;
  dynamicBody: DynamicCollider | null;
};

export interface ClothParamsSource {
  readonly gravity: Vector3;
  readonly windVelocity: Vector3;
  readonly turbulence: number;
  readonly drag: number;
  readonly lift: number;
  readonly damping: number;
  readonly surfaceDensity: number;
  readonly stretchCompliance: number;
  readonly bendCompliance: number;
  readonly tetherSlack: number;
  readonly collisionMargin: number;
  readonly solverFrequency: number;
  readonly inertiaScale: number;
  readonly maxSpeed: number;
  readonly collisionMassScale: number;
  readonly compressionCompliance: number | null;
  readonly tetherStiffness: number;
  readonly linearInertia: Vector3;
  readonly angularInertia: number;
  readonly centrifugalInertia: number;
  readonly virtualParticles: boolean;
  readonly sleepThreshold: number;
  readonly selfCollisionDistance: number;
  readonly selfCollisionStiffness: number;
  readonly continuousCollision: boolean;
  readonly shearCompliance: number;
  readonly animDriveStiffness: number;
  readonly blendWeight: number;
  readonly maxUpwardSpeed: number;
  readonly selfCollisionFriction: number;
  readonly rigidBodyCoupling: number;
  readonly externalForce: Vector3;
  readonly constraintIterations: number;
}

export interface ClothTargetSamples {
  maxDistances?: readonly number[] | Float32Array;
  backstopDistances?: readonly number[] | Float32Array;
  backstopRadii?: readonly number[] | Float32Array;
}

const _point = new Vector3();
const _blend = new Matrix();
const _q0 = new Quaternion();
const _q1 = new Quaternion();

function isActiveInScene(component: Component, scene: Scene): boolean {
  return !component.destroyed && component.enabled && component.scene === scene && component.entity.isActiveInHierarchy;
}

export function writeTopologyBuffers(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  isProxy: boolean
): void {
  const { words, addresses, floats } = views;
  const { renderMap, stretch, bend } = topology;
  const { normalGroups, triangles, uv, tangents } = render;
  if (isProxy) {
    const simTris = topology.triangles;
    const dst = addresses[ClothSlot.SimTriangles] >>> 2;
    for (let i = 0, n = simTris.length; i < n; i++) words[dst + i] = renderMap[simTris[i]];
  } else {
    words.set(renderMap, addresses[ClothSlot.RenderMap] >>> 2);
  }
  words.set(normalGroups, addresses[ClothSlot.NormalGroups] >>> 2);
  words.set(triangles, addresses[ClothSlot.Triangles] >>> 2);
  words.set(stretch, addresses[ClothSlot.StretchEdges] >>> 2);
  words.set(bend, addresses[ClothSlot.BendEdges] >>> 2);
  if (uv && tangents) floats.set(uv, addresses[ClothSlot.Uv] >>> 2);
}

function updateSkinMatrices(
  matrices: Matrix[],
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  frame: ClothSimFrame | null = null
): Matrix[] {
  for (let j = 0, n = skin.bones.length; j < n; j++) {
    const bone = skin.bones[j],
      bind = skin.inverseBindMatrices[j],
      out = (matrices[j] ||= new Matrix());
    if (frame) skinBoneToSimMatrix(bone, bind, frame, out);
    else if (bone) Matrix.multiply(bone.transform.worldMatrix, bind, out);
    else out.copyFrom(bind);
  }
  return matrices;
}

function resolveSkinMatrix(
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
  const elements = _blend.elements;
  elements.fill(0);
  let weighted = false;
  for (let k = base; k < base + 4; k++) {
    const weight = weights[k];
    if (!weight) continue;
    weighted = true;
    const m = matrices[joints[k]].elements;
    for (let j = 0; j < 16; j++) elements[j] += weight * m[j];
  }
  return weighted ? _blend : null;
}

export function writeRestPose(
  views: ClothMemoryViews,
  topology: ClothTopology,
  render: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]> | null,
  skinMatrices: Matrix[],
  restWorld: Matrix,
  winding: number,
  isProxy: boolean,
  frame: ClothSimFrame | null = null
): void {
  const { words, floats, addresses } = views;
  const { localPositions, renderMap, joints, weights } = topology;
  const localTangents = render.tangents;
  if (isProxy) bindProxy(render, topology, restWorld, winding, words, floats, addresses[ClothSlot.RenderMap] >>> 2);

  const start = addresses[ClothSlot.Rest] >>> 2;
  const count = localPositions.length / 3;
  const point = _point;
  if (skin && joints && weights) {
    const matrices = updateSkinMatrices(skinMatrices, skin, frame);
    const first = new Int32Array(count).fill(-1);
    for (let v = 0, n = renderMap.length; v < n; v++) {
      const p = renderMap[v];
      if (first[p] === -1) first[p] = v;
    }
    for (let p = 0; p < count; p++) {
      point.copyFromArray(localPositions, p * 3);
      const v = first[p];
      const m = v !== -1 ? resolveSkinMatrix(matrices, joints, weights, v) : null;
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
    const tanStart = addresses[ClothSlot.RestTangents] >>> 2;
    for (let i = 0, n = localTangents.length; i < n; i += 4) {
      point.copyFromArray(localTangents, i);
      Vector3.transformNormal(point, restWorld, point);
      point.normalize().copyToArray(floats, tanStart + i);
      floats[tanStart + i + 3] = localTangents[i + 3] * winding;
    }
  }
}

export function writeTargetConfigs(
  views: ClothMemoryViews,
  targets: number[],
  renderMap: Uint32Array,
  config: ClothTargetSamples | null,
  inactive?: Set<number> | null
): void {
  const { words, floats, addresses } = views;
  for (let i = 0, p = addresses[ClothSlot.Targets] >>> 2; i < targets.length; i++, p += ClothStride.Target) {
    const v = targets[i];
    const id = renderMap[v];
    words[p + ClothTargetOffset.Particle] = id;
    floats[p + ClothTargetOffset.MaxDistance] = inactive?.has(id) ? 0 : (config?.maxDistances?.[v] ?? Infinity);
    floats[p + ClothTargetOffset.BackstopDistance] = inactive?.has(id) ? 0 : (config?.backstopDistances?.[v] ?? 0);
    floats[p + ClothTargetOffset.BackstopRadius] = inactive?.has(id) ? 0 : (config?.backstopRadii?.[v] ?? 0);
  }
}

export function samplePins(
  views: ClothMemoryViews,
  pins: BoundPin[],
  snap: boolean,
  coupling = 1,
  frame: ClothSimFrame | null = null
): boolean {
  const { words, floats, addresses } = views;
  let moved = false;
  for (let i = 0, n = pins.length, offset = addresses[ClothSlot.Pins] >>> 2; i < n; i++, offset += ClothStride.Pin) {
    const pin = pins[i];
    const dyn = pin.dynamicBody && !pin.dynamicBody.destroyed && !pin.dynamicBody.isKinematic && coupling > 0;
    words[offset + ClothPinOffset.Particle] = dyn ? (pin.particle | PIN_DYNAMIC_FLAG) >>> 0 : pin.particle;
    if (snap) {
      floats[offset + ClothPinOffset.Weight] = pin.weight;
    }
    if (!pin.target.destroyed) {
      if (frame) {
        entityPointToSim(pin.target, pin.local, frame, floats, offset + ClothPinOffset.Current);
      } else {
        const m = pin.target.transform.worldMatrix.elements;
        const local = pin.local;
        const lx = local.x,
          ly = local.y,
          lz = local.z;
        if (lx === 0 && ly === 0 && lz === 0) {
          floats[offset + ClothPinOffset.Current] = m[12];
          floats[offset + ClothPinOffset.Current + 1] = m[13];
          floats[offset + ClothPinOffset.Current + 2] = m[14];
        } else {
          floats[offset + ClothPinOffset.Current] = lx * m[0] + ly * m[4] + lz * m[8] + m[12];
          floats[offset + ClothPinOffset.Current + 1] = lx * m[1] + ly * m[5] + lz * m[9] + m[13];
          floats[offset + ClothPinOffset.Current + 2] = lx * m[2] + ly * m[6] + lz * m[10] + m[14];
        }
      }
    } else if (snap) {
      const rest = (addresses[ClothSlot.Rest] >>> 2) + pin.particle * 3;
      floats.copyWithin(offset + ClothPinOffset.Current, rest, rest + 3);
    }
    if (snap) {
      floats.copyWithin(offset + ClothPinOffset.Previous, offset + ClothPinOffset.Current, offset + ClothStride.Pin);
    } else if (
      floats[offset + ClothPinOffset.Previous] !== floats[offset + ClothPinOffset.Current] ||
      floats[offset + ClothPinOffset.Previous + 1] !== floats[offset + ClothPinOffset.Current + 1] ||
      floats[offset + ClothPinOffset.Previous + 2] !== floats[offset + ClothPinOffset.Current + 2]
    ) {
      moved = true;
    }
  }
  return moved;
}

export function sampleTargets(
  views: ClothMemoryViews,
  targets: number[],
  topology: ClothTopology,
  skin: NonNullable<SkinnedMeshRenderer["skin"]>,
  skinMatrices: Matrix[],
  snap: boolean,
  frame: ClothSimFrame | null = null
): boolean {
  const { joints, weights, normals, renderMap, localPositions } = topology;
  const matrices = updateSkinMatrices(skinMatrices, skin, frame);
  const { floats, addresses } = views;
  const blend = _blend;
  let moved = false;
  for (let i = 0, p = addresses[ClothSlot.Targets] >>> 2; i < targets.length; i++, p += ClothStride.Target) {
    const v = targets[i];
    const me = (resolveSkinMatrix(matrices, joints!, weights!, v) ?? blend).elements;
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
    floats[p + ClothTargetOffset.Current] = lx * e0 + ly * e4 + lz * e8 + me[12];
    floats[p + ClothTargetOffset.Current + 1] = lx * e1 + ly * e5 + lz * e9 + me[13];
    floats[p + ClothTargetOffset.Current + 2] = lx * e2 + ly * e6 + lz * e10 + me[14];
    const backstop = floats[p + ClothTargetOffset.BackstopRadius] > 0;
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
        floats[p + ClothTargetOffset.CurrentNormal] = rx * inv;
        floats[p + ClothTargetOffset.CurrentNormal + 1] = ry * inv;
        floats[p + ClothTargetOffset.CurrentNormal + 2] = rz * inv;
      } else {
        floats[p + ClothTargetOffset.CurrentNormal] = 0;
        floats[p + ClothTargetOffset.CurrentNormal + 1] = 0;
        floats[p + ClothTargetOffset.CurrentNormal + 2] = 0;
      }
    }
    if (snap) {
      floats[p + ClothTargetOffset.Previous] = floats[p + ClothTargetOffset.Current];
      floats[p + ClothTargetOffset.Previous + 1] = floats[p + ClothTargetOffset.Current + 1];
      floats[p + ClothTargetOffset.Previous + 2] = floats[p + ClothTargetOffset.Current + 2];
      if (backstop) {
        floats[p + ClothTargetOffset.PreviousNormal] = floats[p + ClothTargetOffset.CurrentNormal];
        floats[p + ClothTargetOffset.PreviousNormal + 1] = floats[p + ClothTargetOffset.CurrentNormal + 1];
        floats[p + ClothTargetOffset.PreviousNormal + 2] = floats[p + ClothTargetOffset.CurrentNormal + 2];
      }
    } else if (
      floats[p + ClothTargetOffset.Previous] !== floats[p + ClothTargetOffset.Current] ||
      floats[p + ClothTargetOffset.Previous + 1] !== floats[p + ClothTargetOffset.Current + 1] ||
      floats[p + ClothTargetOffset.Previous + 2] !== floats[p + ClothTargetOffset.Current + 2] ||
      (backstop &&
        (floats[p + ClothTargetOffset.PreviousNormal] !== floats[p + ClothTargetOffset.CurrentNormal] ||
          floats[p + ClothTargetOffset.PreviousNormal + 1] !== floats[p + ClothTargetOffset.CurrentNormal + 1] ||
          floats[p + ClothTargetOffset.PreviousNormal + 2] !== floats[p + ClothTargetOffset.CurrentNormal + 2]))
    ) {
      moved = true;
    }
  }
  return moved;
}

export function sampleReferencePose(views: ClothMemoryViews, ref: Entity, continuous: boolean): boolean {
  const { floats, addresses } = views;
  const p = addresses[ClothSlot.Params] >>> 2;
  ref.transform.worldPosition.copyToArray(floats, p + ClothParamsOffset.CurrentPivot);
  ref.transform.worldRotationQuaternion.copyToArray(floats, p + ClothParamsOffset.CurrentRotation);
  if (!continuous) {
    floats.copyWithin(
      p + ClothParamsOffset.PreviousPivot,
      p + ClothParamsOffset.CurrentPivot,
      p + ClothParamsOffset.CurrentPivot + 7
    );
    return false;
  }
  for (let i = 0; i < 7; i++) {
    if (floats[p + ClothParamsOffset.PreviousPivot + i] !== floats[p + ClothParamsOffset.CurrentPivot + i]) {
      return true;
    }
  }
  return false;
}

const _shapeCenter = new Vector3();
const _shapeRotation = new Quaternion();
const _auxOffsets = new Int32Array(ClothSlot.Count);

/** Pack a supported scene shape into the solver's pose (`frame` or world space). */
export function writePhysicsShape(
  shape: ColliderShape,
  data: Float32Array,
  offset: number,
  frame: ClothSimFrame | null = null
): number {
  const entity = shape.collider!.entity;
  const transform = entity.transform;
  const scale = transform.lossyWorldScale,
    x = Math.abs(scale.x),
    y = Math.abs(scale.y),
    z = Math.abs(scale.z);
  const position = shape.position,
    angles = shape.rotation;
  if (frame) {
    entityOffsetToSim(entity, position.x * x, position.y * y, position.z * z, frame, data, offset);
  } else {
    _shapeCenter.set(position.x * x, position.y * y, position.z * z);
    Vector3.transformByQuat(_shapeCenter, transform.worldRotationQuaternion, _shapeCenter);
    _shapeCenter.add(transform.worldPosition).copyToArray(data, offset);
  }
  const rad = Math.PI / 180;
  Quaternion.rotationYawPitchRoll(angles.y * rad, angles.x * rad, angles.z * rad, _shapeRotation);
  let kind: number;
  data.fill(0, offset + 7, offset + 10);
  if (shape instanceof SphereColliderShape) {
    kind = 0;
    data[offset + 7] = shape.radius * Math.max(x, y, z);
  } else if (shape instanceof CapsuleColliderShape) {
    kind = 1;
    const axis = shape.upAxis;
    if (axis === ColliderShapeUpAxis.X) _shapeRotation.rotateZ(-Math.PI / 2);
    else if (axis === ColliderShapeUpAxis.Z) _shapeRotation.rotateX(Math.PI / 2);
    data[offset + 7] = data[offset + 8] =
      shape.radius * (axis === 0 ? Math.max(y, z) : axis === 1 ? Math.max(x, z) : Math.max(x, y));
    data[offset + 9] = 0.5 * shape.height * (axis === 0 ? x : axis === 1 ? y : z);
  } else if (shape instanceof BoxColliderShape) {
    kind = 2;
    data[offset + 7] = 0.5 * shape.size.x * x;
    data[offset + 8] = 0.5 * shape.size.y * y;
    data[offset + 9] = 0.5 * shape.size.z * z;
  } else if (shape instanceof MeshColliderShape) {
    kind = 6;
    data[offset + 8] = 0.05;
  } else kind = 3;
  Quaternion.multiply(transform.worldRotationQuaternion, _shapeRotation, _shapeRotation);
  if (frame) worldQuatToSim(_shapeRotation, frame, data, offset + 3);
  else _shapeRotation.copyToArray(data, offset + 3);
  return kind;
}

/** Measure total collider records, dynamic bodies, and auxiliary slot capacities into `caps`. */
export function measureColliderAux(
  owners: readonly SceneCollider[],
  caps: Int32Array
): { colliderCount: number; hasDynamicCollider: boolean } {
  caps.fill(0);
  let colliderCount = 0;
  let hasDynamicCollider = false;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (owner instanceof DynamicCollider && !owner.isKinematic) hasDynamicCollider = true;
    if ("shapes" in owner) {
      const shapes = owner.shapes;
      colliderCount += shapes.length;
      const s = owner.entity.transform.lossyWorldScale;
      for (let j = 0; j < shapes.length; j++) {
        const shape = shapes[j];
        if (shape instanceof MeshColliderShape && shape.mesh && !shape.isTrigger) {
          caps[ClothSlot.MeshColliders] += getModelMeshColliderBvh(
            shape.mesh,
            Math.abs(s.x),
            Math.abs(s.y),
            Math.abs(s.z)
          ).data.length;
        }
      }
    } else {
      colliderCount += 1;
      owner._measureAux?.(caps);
    }
  }
  return { colliderCount, hasDynamicCollider };
}

export function writeColliders(
  views: ClothMemoryViews,
  owners: readonly SceneCollider[],
  scene: Scene,
  colliderOwners: SceneCollider[],
  colliderSources: (ColliderShape | Entity | null)[],
  dynamicBodies: (DynamicCollider | null)[],
  coupling = 1,
  frame: ClothSimFrame | null = null
): number {
  const { words, floats, addresses } = views;
  let count = 0;
  _auxOffsets.fill(0);
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    const shapes = "shapes" in owner ? owner.shapes : null;
    const dynBody = owner instanceof DynamicCollider && !owner.isKinematic && coupling > 0 ? owner : null;
    for (let j = 0, m = shapes?.length ?? 1; j < m; j++) {
      const shape = shapes?.[j] ?? null;
      if (shape && shape.isTrigger) continue;
      if (shape instanceof MeshColliderShape && !shape.mesh) continue;
      const p = (addresses[ClothSlot.Colliders] >>> 2) + count * ClothStride.Collider;
      const end = shape ? null : (owner as ClothCollider)._getSourceEntity();
      const source = shape ?? (end && !end.destroyed ? end : null);
      const sameSlot = colliderOwners[count] === owner && colliderSources[count] === source;
      let kind: number;
      if (shape) {
        kind = writePhysicsShape(shape, floats, p + ClothColliderOffset.CurrentCenter, frame);
        floats[p + ClothColliderOffset.Friction] =
          shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
        if (shape instanceof MeshColliderShape) {
          const s = shape.collider!.entity.transform.lossyWorldScale;
          const bvh = getModelMeshColliderBvh(shape.mesh!, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
          if (!bvh.data.length) continue;
          const meshOffset = _auxOffsets[ClothSlot.MeshColliders];
          const base = addresses[ClothSlot.MeshColliders] >>> 2;
          floats.set(bvh.data, base + meshOffset);
          floats[p + ClothColliderOffset.CurrentDims] = meshOffset;
          floats[p + ClothColliderOffset.CurrentDims + 2] = bvh.boundingRadius;
          _auxOffsets[ClothSlot.MeshColliders] = meshOffset + bvh.data.length;
        }
      } else {
        const collider = owner as ClothCollider;
        kind = collider._kind;
        floats[p + ClothColliderOffset.Friction] = collider.friction;
        collider._writePose(
          floats,
          p + ClothColliderOffset.CurrentCenter,
          sameSlot ? p + ClothColliderOffset.PreviousRotation : -1,
          frame
        );
        if (
          collider._writeAux &&
          !collider._writeAux(views, _auxOffsets, floats, p + ClothColliderOffset.CurrentDims)
        ) {
          continue;
        }
      }
      words[p + ClothColliderOffset.Kind] = dynBody ? (kind | COLLIDER_DYNAMIC_FLAG) >>> 0 : kind;
      dynamicBodies[count] = dynBody;
      if (!sameSlot) {
        floats.copyWithin(
          p + ClothColliderOffset.PreviousCenter,
          p + ClothColliderOffset.CurrentCenter,
          p + ClothStride.Collider
        );
        colliderOwners[count] = owner;
        colliderSources[count] = source;
      }
      count++;
    }
  }
  colliderOwners.length = colliderSources.length = dynamicBodies.length = count;
  return count;
}

export function writeZones(
  views: ClothMemoryViews,
  windZones: readonly ClothWindZone[],
  scene: Scene,
  frame: ClothSimFrame | null = null
): number {
  const { addresses, floats, words } = views;
  let count = 0;
  for (let i = 0, n = windZones.length; i < n; i++) {
    const zone = windZones[i];
    if (isActiveInScene(zone, scene)) {
      const p = (addresses[ClothSlot.Zones] >>> 2) + ClothStride.Zone * count++;
      words[p + ClothZoneOffset.Mode] = zone.mode;
      zone._write(floats, p, frame);
    }
  }
  return count;
}

export function writeParams(
  views: ClothMemoryViews,
  params: ClothParamsSource,
  inertiaActive: boolean,
  frame: ClothSimFrame | null = null
): void {
  if (!(params.solverFrequency > 0 && Number.isFinite(params.solverFrequency)))
    throw new Error("Cloth solverFrequency must be finite and positive.");
  const { floats, addresses } = views;
  const base = addresses[ClothSlot.Params] >>> 2;
  if (frame) {
    worldDirToSim(
      params.gravity.x,
      params.gravity.y,
      params.gravity.z,
      frame,
      floats,
      base + ClothParamsOffset.Gravity
    );
    worldDirToSim(
      params.windVelocity.x,
      params.windVelocity.y,
      params.windVelocity.z,
      frame,
      floats,
      base + ClothParamsOffset.Wind
    );
  } else {
    params.gravity.copyToArray(floats, base + ClothParamsOffset.Gravity);
    params.windVelocity.copyToArray(floats, base + ClothParamsOffset.Wind);
  }
  floats[base + ClothParamsOffset.Turbulence] = params.turbulence;
  floats[base + ClothParamsOffset.Drag] = params.drag;
  floats[base + ClothParamsOffset.Lift] = params.lift;
  floats[base + ClothParamsOffset.Damping] = params.damping;
  floats[base + ClothParamsOffset.Density] = params.surfaceDensity;
  floats[base + ClothParamsOffset.StretchCompliance] = params.stretchCompliance;
  floats[base + ClothParamsOffset.BendCompliance] = params.bendCompliance;
  floats[base + ClothParamsOffset.TetherSlack] = params.tetherSlack;
  floats[base + ClothParamsOffset.Margin] = params.collisionMargin;
  floats[base + ClothParamsOffset.Frequency] = params.solverFrequency;
  const applyInertia = inertiaActive || frame !== null;
  floats[base + ClothParamsOffset.InertiaScale] = applyInertia ? params.inertiaScale : 1;
  floats[base + ClothParamsOffset.MaxSpeed] = params.maxSpeed;
  floats[base + ClothParamsOffset.CollisionMassScale] = params.collisionMassScale;
  floats[base + ClothParamsOffset.CompressionCompliance] = params.compressionCompliance ?? -1;
  floats[base + ClothParamsOffset.TetherStiffness] = params.tetherStiffness;
  if (applyInertia) {
    params.linearInertia.copyToArray(floats, base + ClothParamsOffset.LinearInertia);
    floats[base + ClothParamsOffset.AngularInertia] = params.angularInertia;
    floats[base + ClothParamsOffset.CentrifugalInertia] = params.centrifugalInertia;
  } else {
    floats.fill(1, base + ClothParamsOffset.LinearInertia, base + ClothParamsOffset.CentrifugalInertia + 1);
  }
  floats[base + ClothParamsOffset.VirtualParticles] = params.virtualParticles ? 1 : 0;
  floats[base + ClothParamsOffset.SleepThreshold] = params.sleepThreshold;
  floats[base + ClothParamsOffset.SelfCollisionDistance] = params.selfCollisionDistance;
  floats[base + ClothParamsOffset.SelfCollisionStiffness] = params.selfCollisionStiffness;
  floats[base + ClothParamsOffset.ContinuousCollision] = params.continuousCollision ? 1 : 0;
  floats[base + ClothParamsOffset.ShearCompliance] = params.shearCompliance;
  floats[base + ClothParamsOffset.AnimDriveStiffness] = params.animDriveStiffness;
  floats[base + ClothParamsOffset.BlendWeight] = params.blendWeight;
  floats[base + ClothParamsOffset.MaxUpwardSpeed] = params.maxUpwardSpeed;
  floats[base + ClothParamsOffset.SelfCollisionFriction] = params.selfCollisionFriction;
  floats[base + ClothParamsOffset.RigidBodyCoupling] = params.rigidBodyCoupling;
  if (frame) {
    worldDirToSim(
      params.externalForce.x,
      params.externalForce.y,
      params.externalForce.z,
      frame,
      floats,
      base + ClothParamsOffset.ExternalForce
    );
  } else {
    params.externalForce.copyToArray(floats, base + ClothParamsOffset.ExternalForce);
  }
  floats[base + ClothParamsOffset.ConstraintIterations] = params.constraintIterations;
}

const _couplingForce = new Vector3();
const _couplingTorque = new Vector3();

/** Convert accumulated frame impulses (N*s) back into forces & torques on coupled PhysX DynamicColliders. */
export function applyCouplingFeedback(
  views: ClothMemoryViews,
  dt: number,
  colliderCount: number,
  colliderBodies: readonly (DynamicCollider | null)[],
  pins: readonly BoundPin[],
  clothMass = 0,
  frame: ClothSimFrame | null = null
): void {
  if (!(dt > 0)) return;
  const invDt = 1 / Math.max(dt, 1e-4);
  const { floats, addresses } = views;
  const colAddr = addresses[ClothSlot.ColliderImpulses];
  if (colAddr) {
    const base = colAddr >>> 2;
    for (let i = 0; i < colliderCount; i++) {
      const body = colliderBodies[i];
      if (!body || body.destroyed || body.isKinematic) continue;
      const bodyMass = body.mass;
      const scale = (bodyMass > 0 && clothMass > 0 ? bodyMass / (bodyMass + clothMass) : 1) * invDt;
      const off = base + i * 6;
      const jx = floats[off],
        jy = floats[off + 1],
        jz = floats[off + 2];
      if (jx !== 0 || jy !== 0 || jz !== 0) {
        if (frame) simDirToWorld(jx * scale, jy * scale, jz * scale, frame, _couplingForce);
        else _couplingForce.set(jx * scale, jy * scale, jz * scale);
        body.applyForce(_couplingForce);
      }
      const tx = floats[off + 3],
        ty = floats[off + 4],
        tz = floats[off + 5];
      if (tx !== 0 || ty !== 0 || tz !== 0) {
        if (frame) simDirToWorld(tx * scale, ty * scale, tz * scale, frame, _couplingTorque);
        else _couplingTorque.set(tx * scale, ty * scale, tz * scale);
        body.applyTorque(_couplingTorque);
      }
    }
  }
  const pinAddr = addresses[ClothSlot.PinImpulses];
  if (pinAddr) {
    const base = pinAddr >>> 2;
    const pinData = addresses[ClothSlot.Pins] >>> 2;
    for (let i = 0, n = pins.length; i < n; i++) {
      const body = pins[i].dynamicBody;
      if (!body || body.destroyed || body.isKinematic) continue;
      const bodyMass = body.mass;
      const scale = (bodyMass > 0 && clothMass > 0 ? bodyMass / (bodyMass + clothMass) : 1) * invDt;
      const off = base + i * 3;
      const jx = floats[off],
        jy = floats[off + 1],
        jz = floats[off + 2];
      if (jx !== 0 || jy !== 0 || jz !== 0) {
        const pOff = pinData + i * ClothStride.Pin + ClothPinOffset.Current;
        if (frame) {
          simDirToWorld(jx * scale, jy * scale, jz * scale, frame, _couplingForce);
          simPointToWorld(floats[pOff], floats[pOff + 1], floats[pOff + 2], frame, _point);
        } else {
          _couplingForce.set(jx * scale, jy * scale, jz * scale);
          _point.set(floats[pOff], floats[pOff + 1], floats[pOff + 2]);
        }
        body.applyForceAtPosition(_couplingForce, _point);
      }
    }
  }
}

export function advanceHistory(
  views: ClothMemoryViews,
  inertiaActive: boolean,
  pinCount: number,
  targetCount: number,
  colliderCount: number,
  t: number
): void {
  const { floats, words, addresses } = views;
  if (t === 1) {
    if (inertiaActive) {
      const p = (addresses[ClothSlot.Params] >>> 2) + ClothParamsOffset.PreviousPivot;
      for (let j = 0; j < 7; j++) floats[p + j] = floats[p + 7 + j];
    }
    for (
      let i = 0, p = (addresses[ClothSlot.Pins] >>> 2) + ClothPinOffset.Previous;
      i < pinCount;
      i++, p += ClothStride.Pin
    ) {
      floats[p] = floats[p + 3];
      floats[p + 1] = floats[p + 4];
      floats[p + 2] = floats[p + 5];
    }
    for (
      let i = 0, p = (addresses[ClothSlot.Targets] >>> 2) + ClothTargetOffset.Previous;
      i < targetCount;
      i++, p += ClothStride.Target
    ) {
      floats[p] = floats[p + 3];
      floats[p + 1] = floats[p + 4];
      floats[p + 2] = floats[p + 5];
      floats[p + 6] = floats[p + 9];
      floats[p + 7] = floats[p + 10];
      floats[p + 8] = floats[p + 11];
    }
    for (
      let i = 0, p = (addresses[ClothSlot.Colliders] >>> 2) + ClothColliderOffset.PreviousCenter;
      i < colliderCount;
      i++, p += ClothStride.Collider
    ) {
      for (let j = 0; j < 10; j++) floats[p + j] = floats[p + 10 + j];
    }
    return;
  }
  const q0 = _q0;
  const q1 = _q1;
  if (inertiaActive) {
    const p = (addresses[ClothSlot.Params] >>> 2) + ClothParamsOffset.PreviousPivot;
    for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 7 + j] - floats[p + j]) * t;
    q0.copyFromArray(floats, p + 3);
    q1.copyFromArray(floats, p + 10);
    Quaternion.slerp(q0, q1, t, q0);
    q0.copyToArray(floats, p + 3);
  }
  for (
    let i = 0, p = (addresses[ClothSlot.Pins] >>> 2) + ClothPinOffset.Previous;
    i < pinCount;
    i++, p += ClothStride.Pin
  ) {
    for (let j = 0; j < 3; j++) floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
  }
  for (
    let i = 0, p = (addresses[ClothSlot.Targets] >>> 2) + ClothTargetOffset.Previous;
    i < targetCount;
    i++, p += ClothStride.Target
  ) {
    for (let j = 0; j < 3; j++) {
      floats[p + j] += (floats[p + 3 + j] - floats[p + j]) * t;
      floats[p + 6 + j] += (floats[p + 9 + j] - floats[p + 6 + j]) * t;
    }
  }
  for (
    let i = 0, p = (addresses[ClothSlot.Colliders] >>> 2) + ClothColliderOffset.PreviousCenter;
    i < colliderCount;
    i++, p += ClothStride.Collider
  ) {
    for (let j = 0; j < 3; j++) {
      floats[p + j] += (floats[p + 10 + j] - floats[p + j]) * t;
    }
    if ((words[p - ClothColliderOffset.PreviousCenter] & COLLIDER_KIND_MASK) >= 4) {
      floats[p + 7] = floats[p + 17];
      floats[p + 8] = floats[p + 18];
      floats[p + 9] = floats[p + 19];
    } else {
      for (let j = 7; j < 10; j++) {
        floats[p + j] += (floats[p + 10 + j] - floats[p + j]) * t;
      }
    }
    q0.copyFromArray(floats, p + 3);
    q1.copyFromArray(floats, p + 13);
    Quaternion.slerp(q0, q1, t, q0);
    q0.copyToArray(floats, p + 3);
  }
}
