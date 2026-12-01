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
    const { engine } = resourceManager;
    return new AssetPromise((resolve, reject, onTaskCompleteProgress, _onTaskDetailProgress, onCancel) => {
      let canceled = false;
      let scenePromise: AssetPromise<Scene> | undefined;
      const requestPromise = resourceManager._request<IProject>(item.url!, { ...item, type: "json" });
      onCancel(() => {
        canceled = true;
        requestPromise.cancel();
        scenePromise?.cancel();
      });
      requestPromise
        .then((data) => {
          if (canceled) return;
          engine.resourceManager.registerVirtualResources(data.files);
          scenePromise = engine.sceneManager.loadScene(data.scene);
          return scenePromise.onProgress(onTaskCompleteProgress).then(() => {
            if (!canceled) resolve();
          });
        })
        .catch(reject);
    });
  }
}
