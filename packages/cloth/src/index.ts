import { Loader } from "@galacean/engine";
import { Cloth, ClothPin, ClothSkinnedConstraints, Samples } from "./Cloth";
import type {
  ClothDynamicSlot,
  ClothFabricDescriptor,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance
} from "./ClothBackend";
import {
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothCollider,
  ClothPlaneCollider,
  ClothSphereCollider
} from "./ClothCollider";
import type { SceneCollider } from "./ClothColliderSync";
import { ClothSimulationSpace } from "./ClothFrame";
import { ClothRuntime, ClothRuntimeOptions } from "./ClothRuntime";

export {
  Cloth,
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothPlaneCollider,
  ClothRuntime,
  ClothSimulationSpace,
  ClothSphereCollider
};
export type {
  ClothCollider,
  ClothDynamicSlot,
  ClothFabricDescriptor,
  ClothPin,
  ClothRuntimeOptions,
  ClothSkinnedConstraints,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance,
  Samples,
  SceneCollider
};

Loader.registerClass("Cloth", Cloth);
Loader.registerClass("ClothSphereCollider", ClothSphereCollider);
Loader.registerClass("ClothCapsuleCollider", ClothCapsuleCollider);
Loader.registerClass("ClothBoxCollider", ClothBoxCollider);
Loader.registerClass("ClothPlaneCollider", ClothPlaneCollider);
