import {
  AnimationClip,
  AnimationVector3Curve,
  dependentComponents,
  DependentMode,
  BoxCollider,
  CharacterController,
  Collider,
  Entity,
  ShapeCollider,
  Vector3
} from "@galacean/engine";

declare const entity: Entity;
const controller = entity.addComponent(CharacterController);
const box = entity.addComponent(BoxCollider);
box.isTrigger = true;

const colliders: Collider[] = entity.getComponents(Collider, []);
const shapes: ShapeCollider[] = entity.getComponentsIncludeChildren(ShapeCollider, []);
const first = entity.getComponent(Collider);
if (first instanceof ShapeCollider) {
  first.isTrigger = true;
  first.getClosestPoint(new Vector3(), new Vector3());
}
const trigger: boolean = colliders[0].isTrigger;
// @ts-expect-error Only concrete components can be added.
entity.addComponent(Collider);
// @ts-expect-error ShapeCollider also needs a concrete geometry.
entity.addComponent(ShapeCollider);
// @ts-expect-error A query result may be a character controller.
colliders[0].isTrigger = true;
// @ts-expect-error The controller exposes a read-only trigger flag.
controller.isTrigger = false;
// @ts-expect-error The controller has no shape distance query.
controller.getClosestPoint(new Vector3(), new Vector3());

new AnimationClip("move").addCurveBinding("", Collider, "center", new AnimationVector3Curve());
dependentComponents(Collider);
dependentComponents([ShapeCollider], DependentMode.CheckOnly);
dependentComponents(BoxCollider, DependentMode.AutoAdd);
// @ts-expect-error AutoAdd must be able to construct the dependency.
dependentComponents(Collider, DependentMode.AutoAdd);
