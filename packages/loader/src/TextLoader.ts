import {
  resourceLoader,
  Loader,
  AssetPromise,
  AssetType,
  LoadItem,
  ResourceManager,
  TextAsset
} from "@galacean/engine-core";
import { loadRawAsset } from "./loadRawAsset";

@resourceLoader(AssetType.Text, ["txt"])
class TextLoader extends Loader<TextAsset> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<TextAsset> {
    const request = resourceManager._request<string>(item.url!, { ...item, type: "text" });
    return loadRawAsset(request, (text) => {
      const asset = new TextAsset(resourceManager.engine);
      asset.text = text;
      return asset;
    });
  }
}
