import { Engine, Entity } from "@galacean/engine-core";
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
    contextFactory?: (resource: PrefabResource) => ParserContext
  ): Promise<PrefabResource> {
    HierarchyParser._validateVersion(data, ParserType.Prefab);
    const prefabResource = new PrefabResource(engine, url);
    prefabResource._isLoading = true;
    const context = contextFactory?.(prefabResource) ?? new ParserContext(engine, ParserType.Prefab, prefabResource);
    const parser = new PrefabParser(data, context, prefabResource);
    parser.start();
    return parser.promise.catch((e) => {
      // Instance overrides may still have detached entities even after the root was assigned.
      for (const entity of context.entityInstances) {
        if (entity && entity !== prefabResource._root && !entity.parent && !entity.destroyed) entity.destroy();
      }
      context.clear();
      prefabResource.destroy();
      throw e;
    });
  }

  constructor(
    data: HierarchyFile,
    context: ParserContext,
    public readonly prefabResource: PrefabResource
  ) {
    super(data, context);
  }

  protected override _onEntityCreated(entity: Entity): void {
    // @ts-ignore
    const previousResource = entity._markAsTemplate(this.context.resource);
    if (previousResource && previousResource !== this.context.resource) {
      this.prefabResource._addDependenceAsset(previousResource);
    }
  }

  protected override _getRootIndices(): number[] {
    return [(this.data as PrefabFile).root];
  }

  protected override _handleRootEntity(index: number): void {
    this.prefabResource._root = this.context.entityInstances[index];
  }

  protected override _clearAndResolve(): PrefabResource {
    this.context.assertActive();
    this.context.clear();
    this.prefabResource._isLoading = false;
    return this.prefabResource;
  }
}
