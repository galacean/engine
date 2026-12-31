import {
  AssetPromise,
  AssetType,
  EngineObject,
  Loader,
  LoadItem,
  resourceLoader,
  ResourceManager
} from "@galacean/engine-core";
import { PrefabParser } from "./prefab/PrefabParser";
import { PrefabResource } from "./prefab/PrefabResource";
import { ParserContext, ParserType } from "./resource-deserialize/resources/parser/ParserContext";
import type { RefItem } from "./schema/CommonSchema";
import type { PrefabFile } from "./schema/PrefabSchema";

// Only a nested read whose mapping was replaced needs the old text. The original
// URL still identifies the resource in the manager's normal cache/loading table.
class PendingTemplate {
  constructor(
    readonly text: string,
    readonly bindings: PrefabBindings
  ) {}
}

type PrefabBindings = {
  classes: ReturnType<typeof Loader._captureClassBindings>;
  sources: ReturnType<ResourceManager["_captureVirtualSources"]>;
};

class PrefabContext extends ParserContext {
  constructor(
    resource: PrefabResource,
    private readonly bindings: PrefabBindings
  ) {
    super(resource.engine, ParserType.Prefab, resource);
  }

  override getClass(name: string) {
    return this.bindings.classes[name];
  }

  override getResourceByRef<T extends EngineObject>(ref: RefItem): AssetPromise<T | null> {
    const source = this.bindings.sources.get(ref.url);
    if (!source || source.path === this.resourceManager._getRemoteUrl(ref.url)) return super.getResourceByRef<T>(ref);

    return this.resourceManager.load<T>({
      type: AssetType.Prefab,
      url: ref.key ? source.path + "?q=" + ref.key : source.path,
      params: new PendingTemplate(source.text, this.bindings)
    });
  }
}

@resourceLoader(AssetType.Prefab, ["prefab"])
export class PrefabLoader extends Loader<PrefabResource> {
  override load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<PrefabResource> {
    const url = item.url!;
    // Capture before requesting JSON. Neither an async child nor a module swap
    // should change the meaning of names inside this load.
    const previous = item.params instanceof PendingTemplate ? item.params : undefined;
    const bindings = previous?.bindings ?? {
      classes: Loader._captureClassBindings(),
      sources: resourceManager._captureVirtualSources()
    };
    const data = previous
      ? AssetPromise.resolve().then(() => JSON.parse(previous.text) as PrefabFile)
      : resourceManager._request<PrefabFile>(url, { ...item, type: "json" });
    return data.then((file) =>
      PrefabParser.parse(resourceManager.engine, url, file, (resource) => new PrefabContext(resource, bindings))
    );
  }
}
