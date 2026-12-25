import { AssetPromise, AssetType, Loader, LoadItem, resourceLoader, ResourceManager } from "@galacean/engine-core";
import { PrefabParser } from "./prefab/PrefabParser";
import { PrefabResource } from "./prefab/PrefabResource";
import type { PrefabFile } from "./schema/PrefabSchema";

@resourceLoader(AssetType.Prefab, ["prefab"])
export class PrefabLoader extends Loader<PrefabResource> {
  override load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<PrefabResource> {
    return new AssetPromise((resolve, reject, _, __, onCancel) => {
      let canceled = false;
      let parser: PrefabParser | undefined;
      const request = resourceManager._request<PrefabFile>(item.url!, { ...item, type: "json" });
      onCancel(() => {
        canceled = true;
        if (parser) parser.context._abort();
        else request.cancel();
      });
      request
        .then((data) => {
          if (canceled) return;
          parser = new PrefabParser(resourceManager.engine, item.url!, data);
          parser.start();
          parser.promise.then(resolve, reject);
        })
        .catch(reject);
    });
  }
}
