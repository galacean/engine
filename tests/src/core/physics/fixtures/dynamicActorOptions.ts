import type { DynamicActorOptions } from "@galacean/engine-design";
import type { Quaternion, Vector3 } from "@galacean/engine-math";

export function dynamicActorOptions(position: Vector3, rotation: Quaternion): DynamicActorOptions {
  return {
    position,
    rotation,
    isKinematic: false,
    useCCD: false,
    useGravity: true,
    constraints: 0,
    linearDamping: 0,
    angularDamping: 0.05,
    mass: 1,
    maxAngularVelocity: 100,
    maxDepenetrationVelocity: 10,
    sleepThreshold: 0.005,
    solverIterations: 4
  };
}
