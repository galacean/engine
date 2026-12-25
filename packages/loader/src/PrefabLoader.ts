import { AssetPromise, AssetType, Loader, LoadItem, resourceLoader, ResourceManager } from "@galacean/engine-core";
import { PrefabParser } from "./prefab/PrefabParser";
import { PrefabResource } from "./prefab/PrefabResource";
import type { PrefabFile } from "./schema/PrefabSchema";

@resourceLoader(AssetType.Prefab, ["prefab"])
export class PrefabLoader extends Loader<PrefabResource> {
  override load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<PrefabResource> {
    const engine = resourceManager.engine;

    return new AssetPromise((resolve, reject, _, __, onCancel) => {
      let canceled = false;
      const request = resourceManager._request<PrefabFile>(item.url!, { ...item, type: "json" });
      onCancel(() => {
        canceled = true;
        request.cancel();
      });
      request
        .then((data) => {
          if (canceled) return;
          PrefabParser.parse(engine, item.url!, data, onCancel).then(resolve, reject);
        })
        .catch(reject);
    });
  }
}
