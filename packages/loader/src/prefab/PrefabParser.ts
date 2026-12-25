import { Engine, Entity } from "@galacean/engine-core";
import type { GLTFResource } from "../gltf/GLTFResource";
import type { HierarchyFile } from "../schema/HierarchySchema";
import type { PrefabFile } from "../schema/PrefabSchema";
import { HierarchyParser } from "../resource-deserialize/resources/parser/HierarchyParser";
import { ParserContext, ParserType } from "../resource-deserialize/resources/parser/ParserContext";
import { PrefabResource } from "./PrefabResource";

export class PrefabParser extends HierarchyParser<PrefabResource, ParserContext> {
  static parse(
    engine: Engine,
    url: string,
    data: PrefabFile,
    onCancel?: (callback: () => void) => void
  ): Promise<PrefabResource> {
    HierarchyParser._validateVersion(data, ParserType.Prefab);
    const prefabResource = new PrefabResource(engine, url);
    prefabResource._isLoading = true;
    const context = new ParserContext(engine, ParserType.Prefab, prefabResource);
    const parser = new PrefabParser(data, context, prefabResource);
    // Once the request has finished, cancellation belongs to the parser.
    onCancel?.(() => context._abort());
    parser.start();
    return parser.promise;
  }

  constructor(
    data: HierarchyFile,
    context: ParserContext,
    public readonly prefabResource: PrefabResource
  ) {
    super(data, context);
  }

  protected override _onEntityCreated(entity: Entity): void {
    entity._markAsTemplate(this.prefabResource);
  }

  protected override _instantiateNestedResource(resource: PrefabResource | GLTFResource): Entity {
    const owner = this.prefabResource;
    owner._addDependenceAsset(resource);
    const root = resource instanceof PrefabResource ? resource._root : resource._defaultSceneRoot;
    return root._clone(owner);
  }

  protected override _getRootIndices(): number[] {
    return [(this.data as PrefabFile).root];
  }

  protected override _handleRootEntity(index: number): void {
    this.prefabResource._root = this.context.entityInstances[index];
  }

  protected override _clearAndResolve(): PrefabResource {
    this.context.clear();
    this.prefabResource._isLoading = false;
    return this.prefabResource;
  }
}
