export { Cloth } from "./Cloth";
export type { ClothPin } from "./Cloth";
export { ClothSimulationSpace } from "./ClothFrame";
export { ClothRuntime } from "./ClothRuntime";
export type { ClothRuntimeOptions } from "./ClothRuntime";
export {
  ClothSphereCollider,
  ClothCapsuleCollider,
  ClothBoxCollider,
  ClothPlaneCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider
} from "./ClothCollider";
export type { ClothCollider } from "./ClothCollider";
export { ClothWindZone, ClothWindZoneMode } from "./ClothWindZone";
export type { ClothSkinnedConstraints, Samples } from "./Cloth";

import { Loader } from "@galacean/engine";
import { Cloth } from "./Cloth";
import {
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider,
  ClothPlaneCollider,
  ClothSphereCollider
} from "./ClothCollider";
import { ClothWindZone } from "./ClothWindZone";

Loader.registerClass("Cloth", Cloth);
Loader.registerClass("ClothSphereCollider", ClothSphereCollider);
Loader.registerClass("ClothCapsuleCollider", ClothCapsuleCollider);
Loader.registerClass("ClothBoxCollider", ClothBoxCollider);
Loader.registerClass("ClothPlaneCollider", ClothPlaneCollider);
Loader.registerClass("ClothConvexCollider", ClothConvexCollider);
Loader.registerClass("ClothHeightfieldCollider", ClothHeightfieldCollider);
Loader.registerClass("ClothMeshCollider", ClothMeshCollider);
Loader.registerClass("ClothWindZone", ClothWindZone);
