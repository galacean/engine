import {
  AssetPromise,
  AssetType,
  BackgroundMode,
  DiffuseMode,
  EngineObject,
  Loader,
  LoadItem,
  Logger,
  Mesh,
  resourceLoader,
  ResourceManager,
  Scene
} from "@galacean/engine-core";
import { resolveRefItem } from "./schema/refs";
import type { RefItem } from "./schema/CommonSchema";
import type { SceneFile } from "./schema/SceneSchema";
import { ParserContext, ParserType, SceneParser } from "./resource-deserialize";

function loadRef<T extends EngineObject>(
  refs: RefItem[],
  index: number,
  resourceManager: ResourceManager,
  label: string
): Promise<T | null> {
  const ref = resolveRefItem(refs, index, "SceneLoader", label);
  return resourceManager.getResourceByRef<T>(ref);
}

/**
 * Apply scene-level data (ambient, background, shadow, fog, AO) to a Scene.
 * @internal
 */
export function applySceneData(
  scene: Scene,
  sceneData: SceneFile["scene"],
  resourceManager: ResourceManager,
  refs: RefItem[]
): Promise<void> {
  const promises: Promise<unknown>[] = [];

  try {
    // parse ambient light
    const ambient = sceneData.ambient;
    if (ambient) {
      const useSH = ambient.diffuseMode === DiffuseMode.SphericalHarmonics;

      scene.ambientLight.diffuseIntensity = ambient.diffuseIntensity;
      scene.ambientLight.specularIntensity = ambient.specularIntensity;
      scene.ambientLight.diffuseMode = ambient.diffuseMode;
      const solidColor = ambient.diffuseSolidColor;
      if (solidColor) {
        scene.ambientLight.diffuseSolidColor.set(solidColor[0], solidColor[1], solidColor[2], solidColor[3]);
      }

      if (ambient.ambientLight != null) {
        promises.push(
          loadRef<any>(refs, ambient.ambientLight, resourceManager, "scene.ambient.ambientLight").then(
            (ambientLight) => {
              if (scene.destroyed) return;
              scene.ambientLight.specularTexture = ambientLight?.specularTexture;
              if (useSH) {
                scene.ambientLight.diffuseSphericalHarmonics = ambientLight?.diffuseSphericalHarmonics;
              }
            }
          )
        );
      }
    }

    // parse background
    const background = sceneData.background;
    scene.background.mode = background.mode;

    switch (scene.background.mode) {
      case BackgroundMode.SolidColor: {
        const color = background.color;
        scene.background.solidColor.set(color[0], color[1], color[2], color[3]);
        break;
      }
      case BackgroundMode.Sky:
        if (background.skyMesh != null && background.skyMaterial != null) {
          promises.push(
            loadRef<Mesh>(refs, background.skyMesh, resourceManager, "scene.background.skyMesh").then((mesh) => {
              if (scene.destroyed) return;
              scene.background.sky.mesh = mesh;
            }),
            loadRef<any>(refs, background.skyMaterial, resourceManager, "scene.background.skyMaterial").then(
              (material) => {
                if (scene.destroyed) return;
                scene.background.sky.material = material;
              }
            )
          );
        } else {
          Logger.warn("Sky background mode requires skyMesh and skyMaterial");
        }
        break;
      case BackgroundMode.Texture:
        if (background.texture != null) {
          promises.push(
            loadRef<any>(refs, background.texture, resourceManager, "scene.background.texture").then((texture) => {
              if (scene.destroyed) return;
              scene.background.texture = texture;
            })
          );
          scene.background.textureFillMode = background.textureFillMode ?? scene.background.textureFillMode;
        }
        break;
    }
  } catch (error) {
    return Promise.reject(error);
  }

  // parse shadow
  const shadow = sceneData.shadow;
  if (shadow) {
    if (shadow.castShadows != undefined) scene.castShadows = shadow.castShadows;
    if (shadow.shadowResolution != undefined) scene.shadowResolution = shadow.shadowResolution;
    if (shadow.shadowDistance != undefined) scene.shadowDistance = shadow.shadowDistance;
    if (shadow.shadowCascades != undefined) scene.shadowCascades = shadow.shadowCascades;
    if (shadow.enableTransparentShadow != undefined) scene.enableTransparentShadow = shadow.enableTransparentShadow;
    if (shadow.shadowTwoCascadeSplits != undefined) scene.shadowTwoCascadeSplits = shadow.shadowTwoCascadeSplits;
    if (shadow.shadowFourCascadeSplits) {
      const splits = shadow.shadowFourCascadeSplits;
      scene.shadowFourCascadeSplits.set(splits[0], splits[1], splits[2]);
    }
    if (shadow.shadowFadeBorder != undefined) scene.shadowFadeBorder = shadow.shadowFadeBorder;
  }

  // parse environment
  const envFog = sceneData.environment?.fog;
  if (envFog) {
    const fog = scene.environment.fog;
    if (envFog.mode != undefined) fog.mode = envFog.mode;
    if (envFog.density != undefined) fog.density = envFog.density;
    if (envFog.baseHeight != undefined) fog.baseHeight = envFog.baseHeight;
    if (envFog.heightFalloff != undefined) fog.heightFalloff = envFog.heightFalloff;
    if (envFog.startDistance != undefined) fog.startDistance = envFog.startDistance;
    if (envFog.maxOpacity != undefined) fog.maxOpacity = envFog.maxOpacity;
    if (envFog.colorMode != undefined) fog.colorMode = envFog.colorMode;
    if (envFog.color) fog.color.set(envFog.color[0], envFog.color[1], envFog.color[2], envFog.color[3]);
    if (envFog.volumetricQuality != undefined) fog.volumetricQuality = envFog.volumetricQuality;
    if (envFog.volumetricMaxDistance != undefined) fog.volumetricMaxDistance = envFog.volumetricMaxDistance;
    if (envFog.scatteringIntensity != undefined) fog.scatteringIntensity = envFog.scatteringIntensity;
    if (envFog.scatteringAnisotropy != undefined) fog.scatteringAnisotropy = envFog.scatteringAnisotropy;
    if (envFog.scatteringAlbedo) {
      fog.scatteringAlbedo.set(
        envFog.scatteringAlbedo[0],
        envFog.scatteringAlbedo[1],
        envFog.scatteringAlbedo[2],
        envFog.scatteringAlbedo[3]
      );
    }
  }

  // Post Process
  if (sceneData.postProcess) {
    Logger.warn("Post Process is not supported in scene yet, please add PostProcess component in entity instead.");
  }

  // Ambient Occlusion
  const ambientOcclusion = sceneData.ambientOcclusion;
  if (ambientOcclusion) {
    const sceneAO = scene.ambientOcclusion;
    if (ambientOcclusion.enabledAmbientOcclusion != undefined)
      sceneAO.enabled = ambientOcclusion.enabledAmbientOcclusion;
    if (ambientOcclusion.quality != undefined) sceneAO.quality = ambientOcclusion.quality;
    if (ambientOcclusion.intensity != undefined) sceneAO.intensity = ambientOcclusion.intensity;
    if (ambientOcclusion.radius != undefined) sceneAO.radius = ambientOcclusion.radius;
    if (ambientOcclusion.bias != undefined) sceneAO.bias = ambientOcclusion.bias;
    if (ambientOcclusion.power != undefined) sceneAO.power = ambientOcclusion.power;
    if (ambientOcclusion.bilateralThreshold != undefined)
      sceneAO.bilateralThreshold = ambientOcclusion.bilateralThreshold;
    if (ambientOcclusion.minHorizonAngle != undefined) sceneAO.minHorizonAngle = ambientOcclusion.minHorizonAngle;
  }

  return Promise.all(promises).then(() => {});
}

@resourceLoader(AssetType.Scene, ["scene"], false)
class SceneLoader extends Loader<Scene> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<Scene> {
    const { engine } = resourceManager;
    return new AssetPromise((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress, onCancel) => {
      let aborted = false;
      let scene: Scene | undefined;
      const requestPromise = resourceManager._request<SceneFile>(item.url!, { ...item, type: "json" });
      const abort = () => {
        if (aborted) return;
        aborted = true;
        requestPromise.cancel();
        scene?.destroy();
      };
      onCancel(abort);
      requestPromise
        .onProgress(undefined, setTaskDetailProgress)
        .then(async (data: SceneFile) => {
          if (aborted) return;
          scene = new Scene(engine, data.scene.name ?? "");
          const context = new ParserContext(engine, ParserType.Scene, scene);
          const parser = new SceneParser(data, context, scene);
          context._setTaskCompleteProgress = setTaskCompleteProgress;
          parser._collectDependentAssets(data);
          parser.start();
          await parser.promise;
          if (aborted) return;
          await applySceneData(scene, data.scene, resourceManager, data.refs);
          if (!aborted) resolve(scene);
        })
        .catch((error) => {
          reject(error);
          abort();
        });
    });
  }
}
