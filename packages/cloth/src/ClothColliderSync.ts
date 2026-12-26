import {
  BoxColliderShape,
  CapsuleColliderShape,
  CharacterController,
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
import * as AbiLayout from "./ClothAbiLayout";
import type { ClothStepViews } from "./ClothBackend";
import type { ClothCollider } from "./ClothCollider";
import { ClothSimFrame, entityOffsetToSim, writeQuat } from "./ClothFrame";

export type SceneCollider = ClothCollider | StaticCollider | DynamicCollider | CharacterController;

const _shapeCenter = new Vector3();
const _shapeRot = new Quaternion();
const isActiveInScene = (c: Component, scene: Scene) =>
  !c.destroyed && c.enabled && c.scene === scene && c.entity.isActiveInHierarchy;

function rotationFromUpDirection(up: Readonly<Vector3>, out: Quaternion): void {
  const len = up.length();
  if (!(len > 1e-6)) {
    out.set(0, 0, 0, 1);
    return;
  }
  const ux = up.x / len;
  const uy = up.y / len;
  const uz = up.z / len;
  if (uy > 1 - 1e-6) out.set(0, 0, 0, 1);
  else if (uy < -1 + 1e-6) out.set(1, 0, 0, 0);
  else out.set(uz, 0, -ux, 1 + uy).normalize();
}

/** Pack a supported scene shape into the solver's pose (`frame` or world space). */
function writeColliderPose(
  owner: SceneCollider,
  shape: ColliderShape | null,
  data: Float32Array,
  offset: number,
  prevRotOffset: number,
  frame: ClothSimFrame | null,
  movedFrom: ClothSimFrame | null
): number {
  if (!shape) {
    const collider = owner as ClothCollider;
    collider._writePose(data, offset, prevRotOffset, frame, movedFrom);
    return collider._kind;
  }
  const entity = owner.entity;
  const t = entity.transform;
  const s = t.lossyWorldScale;
  const x = Math.abs(s.x);
  const y = Math.abs(s.y);
  const z = Math.abs(s.z);
  const isController = owner instanceof CharacterController;
  const ox = shape.position.x * x;
  const oy = shape.position.y * y;
  const oz = shape.position.z * z;
  if (frame) entityOffsetToSim(entity, ox, oy, oz, frame, data, offset, !isController);
  else {
    _shapeCenter.set(ox, oy, oz);
    if (!isController) Vector3.transformByQuat(_shapeCenter, t.worldRotationQuaternion, _shapeCenter);
    _shapeCenter.add(t.worldPosition).copyToArray(data, offset);
  }
  const rotOff = offset + (AbiLayout.COLLIDER_CURRENT_ROTATION - AbiLayout.COLLIDER_CURRENT_CENTER);
  const dimsOff = offset + (AbiLayout.COLLIDER_CURRENT_DIMS - AbiLayout.COLLIDER_CURRENT_CENTER);
  const dimsEnd = offset + (AbiLayout.STRIDE_COLLIDER - AbiLayout.COLLIDER_CURRENT_CENTER);
  let kind = AbiLayout.COLLIDER_KIND_PLANE;
  data.fill(0, dimsOff, dimsEnd);

  if (isController) {
    rotationFromUpDirection(owner.upDirection, _shapeRot);
  } else {
    const rad = Math.PI / 180;
    Quaternion.rotationYawPitchRoll(shape.rotation.y * rad, shape.rotation.x * rad, shape.rotation.z * rad, _shapeRot);
  }

  if (shape instanceof SphereColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_SPHERE;
    data[dimsOff] = shape.radius * Math.max(x, y, z);
  } else if (shape instanceof CapsuleColliderShape) {
    kind = AbiLayout.COLLIDER_KIND_CAPSULE;
    const axis = shape.upAxis;
    if (!isController) {
      if (axis === ColliderShapeUpAxis.X) _shapeRot.rotateZ(-Math.PI / 2);
      else if (axis === ColliderShapeUpAxis.Z) _shapeRot.rotateX(Math.PI / 2);
    }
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
  }

  if (!isController) Quaternion.multiply(t.worldRotationQuaternion, _shapeRot, _shapeRot);
  writeQuat(_shapeRot, frame, data, rotOff);
  return kind;
}

export function countColliders(owners: readonly SceneCollider[], scene: Scene): number {
  let count = 0;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    if ("shapes" in owner) {
      const shapes = owner.shapes;
      for (let j = 0, m = shapes.length; j < m; j++) {
        const shape = shapes[j];
        if (!shape.isTrigger && !(shape instanceof MeshColliderShape)) count++;
      }
    } else count++;
  }
  return count;
}

export function writeColliders(
  views: ClothStepViews,
  owners: readonly SceneCollider[],
  scene: Scene,
  colOwners: SceneCollider[],
  colSources: (ColliderShape | Entity | null)[],
  frame: ClothSimFrame | null,
  movedFrom: ClothSimFrame | null
): number {
  const { colliders: floats, collidersU32: words } = views;
  let count = 0;
  for (let i = 0, n = owners.length; i < n; i++) {
    const owner = owners[i];
    if (!isActiveInScene(owner, scene)) continue;
    const shapes = "shapes" in owner ? owner.shapes : null;
    for (let j = 0, m = shapes?.length ?? 1; j < m; j++) {
      const shape = shapes?.[j] ?? null;
      if (shape && (shape.isTrigger || shape instanceof MeshColliderShape)) continue;
      const p = count * AbiLayout.STRIDE_COLLIDER;
      const end = shape ? null : (owner as ClothCollider)._getSourceEntity();
      const source = shape ?? (end && !end.destroyed ? end : null);
      const sameSlot = colOwners[count] === owner && colSources[count] === source;
      const prev = p + AbiLayout.COLLIDER_PREVIOUS_CENTER;
      const cur = p + AbiLayout.COLLIDER_CURRENT_CENTER;
      // A newly bound shape starts at its current world pose in both sampled frames.
      if (!sameSlot && movedFrom) writeColliderPose(owner, shape, floats, prev, -1, movedFrom, null);
      words[p + AbiLayout.COLLIDER_KIND] = writeColliderPose(
        owner,
        shape,
        floats,
        cur,
        sameSlot || movedFrom ? p + AbiLayout.COLLIDER_PREVIOUS_ROTATION : -1,
        frame,
        movedFrom
      );
      floats[p + AbiLayout.COLLIDER_FRICTION] = shape
        ? (shape.material?.dynamicFriction ?? PhysicsMaterial._defaultProperties.dynamicFriction)
        : (owner as ClothCollider).friction;
      if (!sameSlot) {
        if (!movedFrom) floats.copyWithin(prev, cur, p + AbiLayout.STRIDE_COLLIDER);
        colOwners[count] = owner;
        colSources[count] = source;
      }
      count++;
    }
  }
  colOwners.length = colSources.length = count;
  return count;
}
