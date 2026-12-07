import { Loader } from "@galacean/engine";
import { Cloth, ClothPin, ClothSkinnedConstraints, Samples } from "./Cloth";
import {
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider,
  ClothPlaneCollider,
  ClothSphereCollider,
  ClothWindZone,
  ClothWindZoneMode
} from "./ClothCollider";
import { ClothSimulationSpace } from "./ClothFrame";
import { ClothRuntime, ClothRuntimeOptions } from "./ClothRuntime";

export {
  Cloth,
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider,
  ClothPlaneCollider,
  ClothRuntime,
  ClothSimulationSpace,
  ClothSphereCollider,
  ClothWindZone,
  ClothWindZoneMode
};
export type { ClothCollider, ClothPin, ClothRuntimeOptions, ClothSkinnedConstraints, Samples };

const CLASSES = {
  Cloth,
  ClothSphereCollider,
  ClothCapsuleCollider,
  ClothBoxCollider,
  ClothPlaneCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider,
  ClothWindZone
};
for (const [name, cls] of Object.entries(CLASSES)) Loader.registerClass(name, cls);
