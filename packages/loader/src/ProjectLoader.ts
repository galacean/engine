import {
  AssetPromise,
  AssetType,
  Loader,
  LoadItem,
  resourceLoader,
  ResourceManager,
  Scene
} from "@galacean/engine-core";
import { IProject } from "./resource-deserialize";

@resourceLoader(AssetType.Project, ["project"], false)
class ProjectLoader extends Loader<void> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<void> {
    const { sceneManager } = resourceManager.engine;
    return new AssetPromise<void>((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress, onCancel) => {
      let canceled = false;
      let loadedScene: Scene | undefined;
      let scenePromise: AssetPromise<Scene> | undefined;
      const requestPromise = resourceManager._request<IProject>(item.url!, { ...item, type: "json" });
      onCancel(() => {
        canceled = true;
        requestPromise.cancel();
        scenePromise?.cancel();
      });

      requestPromise
        .onProgress(undefined, setTaskDetailProgress)
        .then(async (data) => {
          if (canceled) return;
          resourceManager.registerVirtualResources(data.files);
          scenePromise = resourceManager.load<Scene>({ url: data.scene, type: AssetType.Scene });
          const scene = await scenePromise.onProgress(setTaskCompleteProgress, setTaskDetailProgress);
          if (canceled) {
            scene.destroy();
            return;
          }
          loadedScene = scene;
          sceneManager.scenes[0]?.destroy();
          loadedScene = undefined;
          if (canceled) {
            scene.destroy();
            return;
          }
          sceneManager.addScene(0, scene);
          resolve();
        })
        .catch((error) => {
          reject(error);
          loadedScene?.destroy();
        });
    });
  }
}
