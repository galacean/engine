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
import { BoundPin, isActiveDynamicBody } from "./ClothAbi";
import * as AbiLayout from "./ClothAbiLayout";
import type { ClothCollider, ClothWindZone } from "./ClothCollider";
import { ClothSimFrame, entityOffsetToSim, simToWorld, writeQuat } from "./ClothFrame";
import { ClothMemoryViews, getModelMeshBlob } from "./ClothRuntime";

export type SceneCollider = ClothCollider | StaticCollider | DynamicCollider;

const _shapeCenter = new Vector3();
const _shapeRot = new Quaternion();
const _auxOffsets = new Int32Array(AbiLayout.SLOT_COUNT);
const _couplingVec = new Vector3();
const _point = new Vector3();
const isActiveInScene = (c: Component, scene: Scene) =>
  !c.destroyed && c.enabled && c.scene === scene && c.entity.isActiveInHierarchy;

/** Pack a supported scene shape into the solver's pose (`frame` or world space). */
function writePhysicsShape(
  shape: ColliderShape,
  data: Float32Array,
  offset: number,
  frame: ClothSimFrame | null
): number {
  const entity = shape.collider!.entity;
  const t = entity.transform;
  const s = t.lossyWorldScale;
  const x = Math.abs(s.x);
  const y = Math.abs(s.y);
  const z = Math.abs(s.z);
  if (frame)
    entityOffsetToSim(entity, shape.position.x * x, shape.position.y * y, shape.position.z * z, frame, data, offset);
  else {
    Vector3.transformByQuat(
      _shapeCenter.set(shape.position.x * x, shape.position.y * y, shape.position.z * z),
      t.worldRotationQuaternion,
      _shapeCenter
    );
    _shapeCenter.add(t.worldPosition).copyToArray(data, offset);
  }
  const rad = Math.PI / 180;
  Quaternion.rotationYawPitchRoll(shape.rotation.y * rad, shape.rotation.x * rad, shape.rotation.z * rad, _shapeRot);
  const rotOff = offset + (AbiLayout.COLLIDER_CURRENT_ROTATION - AbiLayout.COLLIDER_CURRENT_CENTER);
  const dimsOff = offset + (AbiLayout.COLLIDER_CURRENT_DIMS - AbiLayout.COLLIDER_CURRENT_CENTER);
  const dimsEnd = offset + (AbiLayout.STRIDE_COLLIDER - AbiLayout.COLLIDER_CURRENT_CENTER);
  let kind = AbiLayout.COLLIDER_KIND_PLANE;
  data.fill(0, dimsOff, dimsEnd);
  if (shape instanceof SphereColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_SPHERE;
    data[dimsOff] = shape.radius * Math.max(x, y, z);
  } else if (shape instanceof CapsuleColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_CAPSULE;
    const axis = shape.upAxis;
    if (axis === ColliderShapeUpAxis.X) _shapeRot.rotateZ(-Math.PI / 2);
    else if (axis === ColliderShapeUpAxis.Z) _shapeRot.rotateX(Math.PI / 2);
    data[dimsOff] = data[dimsOff + 1] =
      shape.radius *
      (axis === ColliderShapeUpAxis.X
        ? Math.max(y, z)
        : axis === ColliderShapeUpAxis.Y
          ? Math.max(x, z)
          : Math.max(x, y));
    data[dimsOff + 2] =
      0.5 * shape.height * (axis === ColliderShapeUpAxis.X ? x : axis === ColliderShapeUpAxis.Y ? y : z);
  } else if (shape instanceof BoxColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_BOX;
    data[dimsOff] = 0.5 * shape.size.x * x;
    data[dimsOff + 1] = 0.5 * shape.size.y * y;
    data[dimsOff + 2] = 0.5 * shape.size.z * z;
  } else if (shape instanceof MeshColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_MESH;
    data[dimsOff + 1] = 0.05;
  }
  Quaternion.multiply(t.worldRotationQuaternion, _shapeRot, _shapeRot);
  writeQuat(_shapeRot, frame, data, rotOff);
  return kind;
}

export function measureColliderAux(owners: readonly SceneCollider[], scene: Scene, caps: Int32Array): boolean {
  caps.fill(0);
  let colliderCount = 0;
  let hasDynamicCollider = false;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    if (owner instanceof DynamicCollider && !owner.isKinematic) hasDynamicCollider = true;
    if ("shapes" in owner) {
      const s = owner.entity.transform.lossyWorldScale;
      const shapes = owner.shapes;
      colliderCount += shapes.length;
      for (let j = 0, m = shapes.length; j < m; j++) {
        const shape = shapes[j];
        if (shape instanceof MeshColliderShape && shape.mesh && !shape.isTrigger)
          getModelMeshBlob(shape.mesh, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
      }
    } else {
      colliderCount++;
      owner._measureAux?.(caps);
    }
  }
  caps[AbiLayout.SLOT_COLLIDERS] = colliderCount;
  return hasDynamicCollider;
}

export function writeColliders(
  views: ClothMemoryViews,
  owners: readonly SceneCollider[],
  scene: Scene,
  colOwners: SceneCollider[],
  colSources: (ColliderShape | Entity | null)[],
  dynBodies: (DynamicCollider | null)[],
  coupling: number,
  frame: ClothSimFrame | null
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
      const p = (addresses[AbiLayout.SLOT_COLLIDERS] >>> 2) + count * AbiLayout.STRIDE_COLLIDER;
      const end = shape ? null : (owner as ClothCollider)._getSourceEntity();
      const source = shape ?? (end && !end.destroyed ? end : null);
      const sameSlot = colOwners[count] === owner && colSources[count] === source;
      let kind: number;
      if (shape) {
        kind = writePhysicsShape(shape, floats, p + AbiLayout.COLLIDER_CURRENT_CENTER, frame);
        floats[p + AbiLayout.COLLIDER_FRICTION] =
          shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction;
        if (shape instanceof MeshColliderShape) {
          const s = shape.collider!.entity.transform.lossyWorldScale;
          const cached = getModelMeshBlob(shape.mesh!, Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
          if (!cached) continue;
          floats[p + AbiLayout.COLLIDER_CURRENT_DIMS] = cached.blob.id;
          floats[p + AbiLayout.COLLIDER_CURRENT_DIMS + 2] = cached.boundingRadius;
        }
      } else {
        const c = owner as ClothCollider;
        kind = c._kind;
        floats[p + AbiLayout.COLLIDER_FRICTION] = c.friction;
        c._writePose(
          floats,
          p + AbiLayout.COLLIDER_CURRENT_CENTER,
          sameSlot ? p + AbiLayout.COLLIDER_PREVIOUS_ROTATION : -1,
          frame
        );
        if (c._writeAux && !c._writeAux(views, _auxOffsets, floats, p + AbiLayout.COLLIDER_CURRENT_DIMS)) continue;
      }
      words[p + AbiLayout.COLLIDER_KIND] = dynBody ? (kind | AbiLayout.COLLIDER_DYNAMIC_FLAG) >>> 0 : kind;
      dynBodies[count] = dynBody;
      if (!sameSlot) {
        floats.copyWithin(
          p + AbiLayout.COLLIDER_PREVIOUS_CENTER,
          p + AbiLayout.COLLIDER_CURRENT_CENTER,
          p + AbiLayout.STRIDE_COLLIDER
        );
        colOwners[count] = owner;
        colSources[count] = source;
      }
      count++;
    }
  }
  colOwners.length = colSources.length = dynBodies.length = count;
  return count;
}

export function writeZones(
  views: ClothMemoryViews,
  windZones: readonly ClothWindZone[],
  scene: Scene,
  frame: ClothSimFrame | null
): number {
  let count = 0;
  for (let i = 0, n = windZones.length; i < n; i++) {
    const zone = windZones[i];
    if (!isActiveInScene(zone, scene)) continue;
    const p = (views.addresses[AbiLayout.SLOT_ZONES] >>> 2) + AbiLayout.STRIDE_ZONE * count++;
    views.words[p + AbiLayout.ZONE_MODE] = zone.mode;
    zone._write(views.floats, p, frame);
  }
  return count;
}

function readVecScaled(f: Float32Array, o: number, s: number, frame: ClothSimFrame | null, out: Vector3): boolean {
  const x = f[o];
  const y = f[o + 1];
  const z = f[o + 2];
  if (!x && !y && !z) return false;
  simToWorld(x * s, y * s, z * s, frame, out);
  return true;
}

function couplingScale(body: DynamicCollider | null, clothMass: number, invDt: number): number {
  if (!isActiveDynamicBody(body)) return 0;
  const m = body.mass;
  return (m > 0 && clothMass > 0 ? m / (m + clothMass) : 1) * invDt;
}

export function applyCouplingFeedback(
  views: ClothMemoryViews,
  dt: number,
  colliderCount: number,
  colBodies: readonly (DynamicCollider | null)[],
  pins: readonly BoundPin[],
  clothMass: number,
  frame: ClothSimFrame | null
): void {
  if (!(dt > 0)) return;
  const invDt = 1 / Math.max(dt, 1e-4);
  const { floats, addresses } = views;
  const colAddr = addresses[AbiLayout.SLOT_COLLIDER_IMPULSES];
  if (colAddr) {
    for (let i = 0, base = colAddr >>> 2; i < colliderCount; i++) {
      const body = colBodies[i];
      const scale = couplingScale(body, clothMass, invDt);
      if (!scale) continue;
      const off = base + i * 6;
      if (readVecScaled(floats, off, scale, frame, _couplingVec)) body!.applyForce(_couplingVec);
      if (readVecScaled(floats, off + 3, scale, frame, _couplingVec)) body!.applyTorque(_couplingVec);
    }
  }
  const pinAddr = addresses[AbiLayout.SLOT_PIN_IMPULSES];
  if (pinAddr) {
    for (let i = 0, base = pinAddr >>> 2, pinData = addresses[AbiLayout.SLOT_PINS] >>> 2, n = pins.length; i < n; i++) {
      const scale = couplingScale(pins[i].dynamicBody, clothMass, invDt);
      if (!scale || !readVecScaled(floats, base + i * 3, scale, frame, _couplingVec)) continue;
      const pOff = pinData + i * AbiLayout.STRIDE_PIN + AbiLayout.PIN_CURRENT;
      simToWorld(floats[pOff], floats[pOff + 1], floats[pOff + 2], frame, _point, true);
      pins[i].dynamicBody!.applyForceAtPosition(_couplingVec, _point);
    }
  }
}
