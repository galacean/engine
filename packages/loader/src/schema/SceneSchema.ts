import {
  BackgroundMode,
  BackgroundTextureFillMode,
  DiffuseMode,
  FogColorMode,
  FogMode,
  FogVolumetricQuality,
  ShadowCascadesMode,
  ShadowResolution
} from "@galacean/engine-core";
import type { HierarchyFile } from "./HierarchySchema";
import type { Vec3Tuple, Vec4Tuple } from "./CommonSchema";

export interface SceneFile extends HierarchyFile {
  scene: {
    name?: string;
    rootEntities: number[];
    background: {
      mode: BackgroundMode;
      color: Vec4Tuple;
      texture?: number;
      textureFillMode?: BackgroundTextureFillMode;
      skyMesh?: number;
      skyMaterial?: number;
    };
    ambient?: {
      diffuseMode: DiffuseMode;
      ambientLight?: number;
      diffuseSolidColor?: Vec4Tuple;
      diffuseIntensity: number;
      specularIntensity: number;
    };
    shadow?: {
      castShadows?: boolean;
      enableTransparentShadow?: boolean;
      shadowResolution?: ShadowResolution;
      shadowDistance?: number;
      shadowCascades?: ShadowCascadesMode;
      shadowTwoCascadeSplits?: number;
      shadowFourCascadeSplits?: Vec3Tuple;
      shadowFadeBorder?: number;
    };
    environment?: {
      fog?: {
        mode?: FogMode;
        density?: number;
        baseHeight?: number;
        heightFalloff?: number;
        startDistance?: number;
        maxOpacity?: number;
        colorMode?: FogColorMode;
        color?: Vec4Tuple;
        volumetricQuality?: FogVolumetricQuality;
        volumetricMaxDistance?: number;
        scatteringIntensity?: number;
        scatteringAnisotropy?: number;
        scatteringAlbedo?: Vec4Tuple;
      };
    };
    ambientOcclusion?: {
      enabledAmbientOcclusion?: boolean;
      quality?: number;
      intensity?: number;
      radius?: number;
      bias?: number;
      power?: number;
      bilateralThreshold?: number;
      minHorizonAngle?: number;
    };
    /** Not supported in scene yet; presence triggers a warning. */
    postProcess?: unknown;
  };
}
