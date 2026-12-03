import {
  AnimationClip,
  AssetPromise,
  AssetType,
  Loader,
  LoadItem,
  ResourceManager,
  resourceLoader
} from "@galacean/engine-core";
import { decode } from "./resource-deserialize";

@resourceLoader(AssetType.AnimationClip, ["anim"])
class AnimationClipLoader extends Loader<AnimationClip> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<AnimationClip> {
    return resourceManager
      ._request<ArrayBuffer>(item.url!, { ...item, type: "arraybuffer" })
      .then((data) =>
        decode<AnimationClip>(data, resourceManager.engine, resourceManager.getResourceByRef.bind(resourceManager))
      );
  }
}
