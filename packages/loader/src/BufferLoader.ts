import {
  resourceLoader,
  Loader,
  AssetPromise,
  AssetType,
  LoadItem,
  ResourceManager,
  BufferAsset
} from "@galacean/engine-core";
import { loadRawAsset } from "./loadRawAsset";

const base64Regex = /^data:(.+?);base64,/;

@resourceLoader(AssetType.Buffer, ["bin"])
class BufferLoader extends Loader<BufferAsset> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<BufferAsset> {
    const url = item.url!;
    const base64Match = base64Regex.exec(url);
    const request = base64Match
      ? AssetPromise.resolve(
          Uint8Array.from(atob(url.slice(13 + base64Match[1].length)), (c) => c.charCodeAt(0)).buffer
        )
      : resourceManager._request<ArrayBuffer>(url, { ...item, type: "arraybuffer" });

    return loadRawAsset(
      request,
      (buffer) => {
        const asset = new BufferAsset(resourceManager.engine);
        asset.buffer = buffer;
        return asset;
      },
      // Both network and base64 buffers historically settle one microtask after text and JSON.
      true
    );
  }
}
