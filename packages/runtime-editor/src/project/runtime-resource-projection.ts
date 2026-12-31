import { Material, type ResourceManager } from "@galacean/engine";
import type { RuntimeProjectManifest } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import type { RuntimeProjectSession } from "./runtime-project-session";

/** Native resource updates. Domain-owned clones remain the responsibility of their consumers. */
export class RuntimeResourceProjection {
  private readonly materials = new Map<string, Material>();
  // Keep publications across a failed Scene apply, even on a source-identical retry.
  private readonly publishedPrefabs = new Set<string>();

  async installScripts(
    manager: ResourceManager,
    project: RuntimeProjectSession,
    signal: AbortSignal,
    install: () => Promise<void>
  ) {
    return project.installScriptsWithResources(() => this.apply(manager, project, signal), install);
  }

  async projectScene(apply: (published: ReadonlySet<string>) => Promise<void>): Promise<void> {
    await apply(this.publishedPrefabs);
    this.publishedPrefabs.clear();
  }

  dispose(): void {
    this.publishedPrefabs.clear();
    this.materials.clear();
  }

  async apply(
    manager: ResourceManager,
    source: RuntimeProjectManifest["files"] | RuntimeProjectSession,
    signal: AbortSignal
  ): Promise<void> {
    let materials: { path: string; previous: Material }[] = [];
    signal.throwIfAborted();
    if (Array.isArray(source)) materials = this.register(manager, source);
    else
      await source.resources(signal, (resources, published, removed) => {
        signal.throwIfAborted();
        materials = this.register(manager, resources);
        // Delete only our own retired mappings. An older in-flight read has its
        // own snapshot, and another registrant may already own this path.
        for (const [path, url] of removed)
          if (manager._getRemoteUrl(path) === url) manager.unregisterVirtualResources([path]);
        for (const path of published) this.publishedPrefabs.add(path);
      });
    for (const { path, previous } of materials) {
      signal.throwIfAborted();
      const next = await manager.load<Material>({ url: path });
      signal.throwIfAborted();
      if (next === previous) continue;
      next.cloneTo(previous);
      previous.name = next.name;
      manager.replaceCachedResource(path, previous);
      next.destroy();
    }
  }

  private register(manager: ResourceManager, resources: RuntimeProjectManifest["files"]) {
    // Capture before remapping URLs, including materials only referenced through Prefabs.
    const active = new Set(resources.filter((file) => file.type === "Material").map((file) => file.virtualPath));
    const materials = resources
      .filter((file) => file.type === "Material")
      .map((file) => ({
        path: file.virtualPath,
        previous:
          this.materials.get(file.virtualPath)?.destroyed === false
            ? this.materials.get(file.virtualPath)!
            : manager.getFromCache<Material>(file.virtualPath)
      }))
      .filter(
        (entry): entry is { path: string; previous: Material } =>
          entry.previous instanceof Material && !entry.previous.destroyed
      );
    manager.registerVirtualResources(resources);
    for (const path of this.materials.keys()) if (!active.has(path)) this.materials.delete(path);
    for (const entry of materials) this.materials.set(entry.path, entry.previous);
    return materials;
  }
}
