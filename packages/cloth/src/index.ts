export { Cloth } from "./Cloth";
export type { ClothPin } from "./Cloth";
export { ClothRuntime } from "./ClothRuntime";
export type { ClothRuntimeOptions } from "./ClothRuntime";
export {
  ClothSphereCollider,
  ClothCapsuleCollider,
  ClothBoxCollider,
  ClothPlaneCollider,
  ClothConvexCollider
} from "./ClothCollider";
export type { ClothCollider } from "./ClothCollider";
export { ClothWindZone, ClothWindZoneMode } from "./ClothWindZone";
export type { ClothSkinnedConstraints, Samples } from "./Cloth";

import { Loader } from "@galacean/engine";
import { Cloth } from "./Cloth";
import {
  ClothSphereCollider,
  ClothCapsuleCollider,
  ClothBoxCollider,
  ClothPlaneCollider,
  ClothConvexCollider
} from "./ClothCollider";
import { ClothWindZone } from "./ClothWindZone";

Loader.registerClass("Cloth", Cloth);
Loader.registerClass("ClothSphereCollider", ClothSphereCollider);
Loader.registerClass("ClothCapsuleCollider", ClothCapsuleCollider);
Loader.registerClass("ClothBoxCollider", ClothBoxCollider);
Loader.registerClass("ClothPlaneCollider", ClothPlaneCollider);
Loader.registerClass("ClothConvexCollider", ClothConvexCollider);
Loader.registerClass("ClothWindZone", ClothWindZone);
