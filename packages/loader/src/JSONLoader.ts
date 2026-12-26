import {
  resourceLoader,
  Loader,
  AssetPromise,
  AssetType,
  LoadItem,
  ResourceManager,
  JSONAsset
} from "@galacean/engine-core";
import { loadRawAsset } from "./loadRawAsset";

@resourceLoader(AssetType.JSON, ["json"])
class JSONLoader extends Loader<JSONAsset> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<JSONAsset> {
    const request = resourceManager._request<object>(item.url!, { ...item, type: "json" });
    return loadRawAsset(request, (data) => {
      const asset = new JSONAsset(resourceManager.engine);
      asset.data = data;
      return asset;
    });
  }
}
