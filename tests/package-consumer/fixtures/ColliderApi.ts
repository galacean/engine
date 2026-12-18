import {
  AnimationClip,
  AnimationVector3Curve,
  BoxCollider,
  CharacterController,
  Collider,
  dependentComponents,
  Entity,
  HitResult,
  Vector3
} from "@galacean/engine";

// @ts-expect-error ShapeCollider is an implementation detail.
import type { ShapeCollider } from "@galacean/engine";

declare const entity: Entity;
declare const hit: HitResult;
const controller = entity.addComponent(CharacterController);
const box: Collider = entity.addComponent(BoxCollider);
box.isTrigger = true;
entity.getComponentsIncludeChildren(Collider, []);
const collider = hit.collider;
if (collider) {
  collider.isTrigger = true;
  collider.getClosestPoint(new Vector3(), new Vector3());
}
controller.attachedRigidbody?.mass;
controller.isTrigger = false;
controller.getClosestPoint(new Vector3(), new Vector3());
entity.addComponent(Collider);
new AnimationClip("move").addCurveBinding("", Collider, "center", new AnimationVector3Curve());
dependentComponents(Collider);
