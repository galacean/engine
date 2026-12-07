import {
  BoxColliderShape,
  CapsuleColliderShape,
  ColliderShape,
  ColliderShapeUpAxis,
  Component,
  DynamicCollider,
  Entity,
  MeshColliderShape,
  PhysicsMaterial,
  Quaternion,
  Scene,
  SphereColliderShape,
  StaticCollider,
  Vector3
} from "@galacean/engine";
import type { BoundPin, ClothMemoryViews } from "./ClothAbi";
import * as A from "./ClothAbiLayout";
import type { ClothCollider } from "./ClothCollider";
import { ClothSimFrame, entityOffsetToSim, simDirToWorld, simPointToWorld, worldQuatToSim } from "./ClothFrame";
import { getModelMeshBlob } from "./ClothRuntime";
import type { ClothWindZone } from "./ClothWindZone";

export type SceneCollider = ClothCollider | StaticCollider | DynamicCollider;

const _shapeCenter = new Vector3();
const _shapeRotation = new Quaternion();
const _auxOffsets = new Int32Array(A.SLOT_COUNT);
const _couplingVec = new Vector3();
const _point = new Vector3();

function isActiveInScene(c: Component, scene: Scene): boolean {
  return !c.destroyed && c.enabled && c.scene === scene && c.entity.isActiveInHierarchy;
}

/** Pack a supported scene shape into the solver's pose (`frame` or world space). */
export function writePhysicsShape(
  shape: ColliderShape,
  data: Float32Array,
  offset: number,
  frame: ClothSimFrame | null = null
): number {
  const entity = shape.collider!.entity,
    t = entity.transform,
    s = t.lossyWorldScale;
  const x = Math.abs(s.x),
    y = Math.abs(s.y),
    z = Math.abs(s.z),
    pos = shape.position,
    ang = shape.rotation;
  if (frame) entityOffsetToSim(entity, pos.x * x, pos.y * y, pos.z * z, frame, data, offset);
  else {
    Vector3.transformByQuat(_shapeCenter.set(pos.x * x, pos.y * y, pos.z * z), t.worldRotationQuaternion, _shapeCenter);
    _shapeCenter.add(t.worldPosition).copyToArray(data, offset);
  }
  const rad = Math.PI / 180;
  Quaternion.rotationYawPitchRoll(ang.y * rad, ang.x * rad, ang.z * rad, _shapeRotation);
  let kind = A.COLLIDER_KIND_PLANE;
  data.fill(0, offset + 7, offset + 10);
  if (shape instanceof SphereColliderShape) {
    kind = A.COLLIDER_KIND_SPHERE;
    data[offset + 7] = shape.radius * Math.max(x, y, z);
  } else if (shape instanceof CapsuleColliderShape) {
    kind = A.COLLIDER_KIND_CAPSULE;
    const axis = shape.upAxis;
    if (axis === ColliderShapeUpAxis.X) _shapeRotation.rotateZ(-Math.PI / 2);
    else if (axis === ColliderShapeUpAxis.Z) _shapeRotation.rotateX(Math.PI / 2);
    data[offset + 7] = data[offset + 8] =
      shape.radius * (axis === 0 ? Math.max(y, z) : axis === 1 ? Math.max(x, z) : Math.max(x, y));
    data[offset + 9] = 0.5 * shape.height * (axis === 0 ? x : axis === 1 ? y : z);
  } else if (shape instanceof BoxColliderShape) {
    kind = A.COLLIDER_KIND_BOX;
    data[offset + 7] = 0.5 * shape.size.x * x;
    data[offset + 8] = 0.5 * shape.size.y * y;
    data[offset + 9] = 0.5 * shape.size.z * z;
  } else if (shape instanceof MeshColliderShape) {
    kind = A.COLLIDER_KIND_MESH;
    data[offset + 8] = 0.05;
  }
  Quaternion.multiply(t.worldRotationQuaternion, _shapeRotation, _shapeRotation);
  if (frame) worldQuatToSim(_shapeRotation, frame, data, offset + 3);
  else _shapeRotation.copyToArray(data, offset + 3);
  return kind;
}

export function measureColliderAux(
  owners: readonly SceneCollider[],
  scene: Scene,
  caps: Int32Array
): { colliderCount: number; hasDynamicCollider: boolean } {
  caps.fill(0);
  let colliderCount = 0,
    hasDynamicCollider = false;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    if (owner instanceof DynamicCollider && !owner.isKinematic) hasDynamicCollider = true;
    if ("shapes" in owner) {
      const shapes = owner.shapes,
        s = owner.entity.transform.lossyWorldScale;
      colliderCount += shapes.length;
      for (let j = 0; j < shapes.length; j++) {
        const shape = shapes[j];
        if (shape instanceof MeshColliderShape && shape.mesh && !shape.isTrigger)
          getModelMeshBlob(shape.mesh, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
      }
    } else {
      colliderCount++;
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
      if (shape && (shape.isTrigger || (shape instanceof MeshColliderShape && !shape.mesh))) continue;
      const p = (addresses[A.SLOT_COLLIDERS] >>> 2) + count * A.STRIDE_COLLIDER;
      const end = shape ? null : (owner as ClothCollider)._getSourceEntity();
      const source = shape ?? (end && !end.destroyed ? end : null);
      const sameSlot = colliderOwners[count] === owner && colliderSources[count] === source;
      let kind: number;
      if (shape) {
        kind = writePhysicsShape(shape, floats, p + A.COLLIDER_CURRENT_CENTER, frame);
        floats[p + A.COLLIDER_FRICTION] =
          shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
        if (shape instanceof MeshColliderShape) {
          const s = shape.collider!.entity.transform.lossyWorldScale;
          const cached = getModelMeshBlob(shape.mesh!, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
          if (!cached) continue;
          floats[p + A.COLLIDER_CURRENT_DIMS] = cached.blob.id;
          floats[p + A.COLLIDER_CURRENT_DIMS + 2] = cached.boundingRadius;
        }
      } else {
        const c = owner as ClothCollider;
        kind = c._kind;
        floats[p + A.COLLIDER_FRICTION] = c.friction;
        c._writePose(floats, p + A.COLLIDER_CURRENT_CENTER, sameSlot ? p + A.COLLIDER_PREVIOUS_ROTATION : -1, frame);
        if (c._writeAux && !c._writeAux(views, _auxOffsets, floats, p + A.COLLIDER_CURRENT_DIMS)) continue;
      }
      words[p + A.COLLIDER_KIND] = dynBody ? (kind | A.COLLIDER_DYNAMIC_FLAG) >>> 0 : kind;
      dynamicBodies[count] = dynBody;
      if (!sameSlot) {
        floats.copyWithin(p + A.COLLIDER_PREVIOUS_CENTER, p + A.COLLIDER_CURRENT_CENTER, p + A.STRIDE_COLLIDER);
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
      const p = (addresses[A.SLOT_ZONES] >>> 2) + A.STRIDE_ZONE * count++;
      words[p + A.ZONE_MODE] = zone.mode;
      zone._write(floats, p, frame);
    }
  }
  return count;
}

function readCouplingVec(
  floats: Float32Array,
  off: number,
  scale: number,
  frame: ClothSimFrame | null,
  out: Vector3
): boolean {
  const x = floats[off],
    y = floats[off + 1],
    z = floats[off + 2];
  if (!x && !y && !z) return false;
  if (frame) simDirToWorld(x * scale, y * scale, z * scale, frame, out);
  else out.set(x * scale, y * scale, z * scale);
  return true;
}

function couplingScale(body: DynamicCollider | null, clothMass: number, invDt: number): number {
  if (!body || body.destroyed || body.isKinematic) return 0;
  const m = body.mass;
  return (m > 0 && clothMass > 0 ? m / (m + clothMass) : 1) * invDt;
}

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
  const invDt = 1 / Math.max(dt, 1e-4),
    { floats, addresses } = views;
  const colAddr = addresses[A.SLOT_COLLIDER_IMPULSES];
  if (colAddr) {
    for (let i = 0, base = colAddr >>> 2; i < colliderCount; i++) {
      const body = colliderBodies[i],
        scale = couplingScale(body, clothMass, invDt);
      if (!scale) continue;
      const off = base + i * 6;
      if (readCouplingVec(floats, off, scale, frame, _couplingVec)) body!.applyForce(_couplingVec);
      if (readCouplingVec(floats, off + 3, scale, frame, _couplingVec)) body!.applyTorque(_couplingVec);
    }
  }
  const pinAddr = addresses[A.SLOT_PIN_IMPULSES];
  if (pinAddr) {
    for (let i = 0, base = pinAddr >>> 2, pinData = addresses[A.SLOT_PINS] >>> 2, n = pins.length; i < n; i++) {
      const body = pins[i].dynamicBody,
        scale = couplingScale(body, clothMass, invDt);
      if (!scale || !readCouplingVec(floats, base + i * 3, scale, frame, _couplingVec)) continue;
      const pOff = pinData + i * A.STRIDE_PIN + A.PIN_CURRENT;
      if (frame) simPointToWorld(floats[pOff], floats[pOff + 1], floats[pOff + 2], frame, _point);
      else _point.set(floats[pOff], floats[pOff + 1], floats[pOff + 2]);
      body!.applyForceAtPosition(_couplingVec, _point);
    }
  }
}
