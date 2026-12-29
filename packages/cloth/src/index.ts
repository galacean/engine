import { Loader } from "@galacean/engine";
import { Cloth } from "./Cloth";
import { ClothBoxCollider, ClothCapsuleCollider, ClothPlaneCollider, ClothSphereCollider } from "./ClothCollider";

export { Cloth, ClothBoxCollider, ClothCapsuleCollider, ClothPlaneCollider, ClothSphereCollider };
export type { ClothPin, ClothSkinnedConstraints, Samples } from "./Cloth";
export type {
  ClothDynamicSlot,
  ClothFabricDescriptor,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance
} from "./ClothBackend";
export type { ClothCollider } from "./ClothCollider";
export type { SceneCollider } from "./ClothColliderSync";
export { ClothSimulationSpace } from "./ClothFrame";
export { ClothRuntime, type ClothRuntimeOptions } from "./ClothRuntime";

Loader.registerClass("Cloth", Cloth);
Loader.registerClass("ClothSphereCollider", ClothSphereCollider);
Loader.registerClass("ClothCapsuleCollider", ClothCapsuleCollider);
Loader.registerClass("ClothBoxCollider", ClothBoxCollider);
Loader.registerClass("ClothPlaneCollider", ClothPlaneCollider);
