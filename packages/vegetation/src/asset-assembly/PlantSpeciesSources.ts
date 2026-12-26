import { Vector4, MeshRenderer, type Entity, type Material, type ModelMesh } from "@galacean/engine";
import { PLANT_SPECIES_CATALOG, PLANT_SPECIES } from "./PlantSpeciesCatalog";
import { preparePlantPopulationMaterialColor } from "./ProceduralPlantMaterialBindings";
import { loadTreeSpeciesCandidates } from "./TreeSpeciesCandidates";
import { loadCatalogShrubSource } from "./ProceduralShrubSource";
import { loadPlantJSON } from "./ProceduralPlantResources";
import { plantSpeciesResourceUrl } from "./PlantSpeciesResources";
import {
  createProceduralTreeMeshesForLods,
  createProceduralTreeFoliageGeometryTuning,
  type ProceduralTreeSourceLodIndex
} from "./ProceduralTreeGenerator";
import { ProceduralTreeLeafGpuData } from "./ProceduralTreeLeafGpuData";
import {
  configureAssetAssemblyRendererInstance,
  createProceduralBarkPbrMaterial,
  createProceduralLeafPbrMaterial,
  expandProceduralTreeWindBounds,
  resolveProceduralTreeLeafFlutterRadius
} from "./TreeAssemblyRuntime";
import { VEGETATION_AUTHORING_REFERENCE_SCALE } from "./AssetAssemblyRenderProfile";
import type { ProceduralPlantLibraryRuntime } from "./ProceduralPlantLibraryRuntime";

type Source = ReturnType<ProceduralPlantLibraryRuntime["getPlacementSources"]>[number];

export interface PlantSpeciesLoadOptions {
  readonly signal?: AbortSignal;
  readonly frameBudget?: {
    yieldIfNeeded(signal?: AbortSignal): Promise<unknown>;
  };
}

function abortReason(signal?: AbortSignal): unknown {
  if (signal?.reason !== undefined) return signal.reason;
  return typeof DOMException !== "undefined" ? new DOMException("Aborted", "AbortError") : new Error("Aborted");
}

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(abortReason(signal));
          return;
        }
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function detachSpeciesRenderer(renderer: MeshRenderer | undefined): void {
  if (!renderer || renderer.destroyed) return;
  renderer.mesh = null!;
  if (typeof renderer.setMaterials === "function") {
    renderer.setMaterials([]);
  } else if (typeof renderer.setMaterial === "function") {
    renderer.setMaterial(null!);
  }
  renderer.shaderData?.setTexture?.("renderer_ProceduralTreeLeafFrames", null!);
}

function destroySpeciesMesh(mesh: ModelMesh | undefined): void {
  if (!mesh) return;
  const vbs = (mesh.vertexBufferBindings ?? []).map((binding) => binding?.buffer).filter(Boolean);
  const meshWithIndex = mesh as unknown as {
    indexBufferBinding?: { buffer?: { destroy?(force?: boolean): void } };
    _primitive?: { indexBufferBinding?: { buffer?: { destroy?(force?: boolean): void } } };
  };
  const ib = meshWithIndex.indexBufferBinding?.buffer ?? meshWithIndex._primitive?.indexBufferBinding?.buffer;
  mesh.destroy(true);
  for (const buf of vbs) {
    buf?.destroy?.(true);
  }
  ib?.destroy?.(true);
}

function createFallbackSpeciesFrameBudget(budgetMs = 4.5): { yieldIfNeeded(signal?: AbortSignal): Promise<boolean> } {
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  let sliceStartedAt = now();
  let pending: Promise<void> | undefined;
  const yieldOnce = (): Promise<void> => {
    if (
      typeof requestAnimationFrame === "function" &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      return new Promise<void>((resolve) => {
        let done = false;
        let rafId: number | undefined;
        const finish = () => {
          if (done) return;
          done = true;
          if (rafId !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
          clearTimeout(timerId);
          resolve();
        };
        const timerId = setTimeout(finish, 24);
        rafId = requestAnimationFrame(() => finish());
      });
    }
    if (typeof MessageChannel !== "undefined") {
      return new Promise<void>((resolve, reject) => {
        const channel = new MessageChannel();
        const close = () => {
          channel.port1.onmessage = null;
          channel.port1.close();
          channel.port2.close();
        };
        channel.port1.onmessage = () => {
          close();
          resolve();
        };
        try {
          channel.port2.postMessage(null);
        } catch (error) {
          close();
          reject(error);
        }
      });
    }
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  return {
    async yieldIfNeeded(signal?: AbortSignal): Promise<boolean> {
      signal?.throwIfAborted();
      if (pending !== undefined || now() - sliceStartedAt >= budgetMs) {
        if (!pending) {
          pending = yieldOnce().finally(() => {
            pending = undefined;
            sliceStartedAt = now();
          });
        }
        await waitWithAbort(pending, signal);
        return true;
      }
      return false;
    }
  };
}

/** Catalog formats keep their native compiler and material contract; populations borrow the same renderer interface. */
export class PlantSpeciesSources {
  readonly levels: Map<string, Source>[];
  readonly transitionHeights = new Map<string, readonly number[]>();
  private readonly meshes = new Set<ModelMesh>();
  private readonly materials = new Set<Material>();
  private readonly renderers = new Set<MeshRenderer>();
  private readonly frames: ProceduralTreeLeafGpuData[] = [];
  private readonly loadedIds = new Set<string>();
  private ensureQueue: Promise<void> = Promise.resolve();
  private destroyed = false;
  private constructor(
    private readonly root: Entity,
    private readonly sourceLods: readonly ProceduralTreeSourceLodIndex[]
  ) {
    root.isActive = false;
    this.levels = Array.from({ length: sourceLods.length }, () => new Map());
  }

  static async load(
    owner: Entity,
    sourceLods: readonly ProceduralTreeSourceLodIndex[],
    assetIds: ReadonlySet<string>,
    options?: PlantSpeciesLoadOptions
  ): Promise<PlantSpeciesSources> {
    const resources = new PlantSpeciesSources(owner.createChild("Catalog plant sources"), sourceLods);
    try {
      await resources.ensureAssets(assetIds, options);
      return resources;
    } catch (error) {
      resources.destroy();
      throw error;
    }
  }

  async ensureAssets(assetIds: ReadonlySet<string>, options?: PlantSpeciesLoadOptions): Promise<void> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (this.destroyed) return;
    const isUnloadedKnown = (id: string) =>
      !this.loadedIds.has(id) &&
      (PLANT_SPECIES_CATALOG.treeRecipes.some((entry) => entry.id === id) ||
        PLANT_SPECIES_CATALOG.shrubRecipes.some((entry) => entry.id === id));
    if (![...assetIds].some(isUnloadedKnown)) return;

    const prev = this.ensureQueue;
    let releaseQueue!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    this.ensureQueue = prev.then(
      () => gate,
      () => gate
    );
    try {
      await waitWithAbort(prev, signal);
    } catch (error) {
      releaseQueue();
      throw error;
    }
    try {
      signal?.throwIfAborted();
      if (this.destroyed) return;
      await this._ensureAssetsLocked(assetIds, options);
    } finally {
      releaseQueue();
    }
  }

  private async _ensureAssetsLocked(assetIds: ReadonlySet<string>, options?: PlantSpeciesLoadOptions): Promise<void> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (this.destroyed) return;
    const pendingTreeIds = new Set(
      [...assetIds].filter(
        (id) => !this.loadedIds.has(id) && PLANT_SPECIES_CATALOG.treeRecipes.some((entry) => entry.id === id)
      )
    );
    const pendingShrubIds = new Set(
      [...assetIds].filter(
        (id) => !this.loadedIds.has(id) && PLANT_SPECIES_CATALOG.shrubRecipes.some((entry) => entry.id === id)
      )
    );
    if (!pendingTreeIds.size && !pendingShrubIds.size) return;

    const budget = options?.frameBudget ?? (signal ? createFallbackSpeciesFrameBudget(4.5) : undefined);
    const engine = this.root.engine,
      scale = VEGETATION_AUTHORING_REFERENCE_SCALE;
    if (pendingTreeIds.size > 0) {
      const recipes = await loadTreeSpeciesCandidates(engine, pendingTreeIds);
      signal?.throwIfAborted();
      if (this.destroyed) return;
      for (const recipe of recipes) {
        if (budget) await budget.yieldIfNeeded(signal);
        signal?.throwIfAborted();
        if (this.destroyed) return;
        if (this.loadedIds.has(recipe.id)) continue;
        const tuning = recipe.proceduralRuntime!;
        const stagedMeshes: ModelMesh[] = [];
        const stagedMaterials: Material[] = [];
        const stagedRenderers: MeshRenderer[] = [];
        let stagedFrames: ProceduralTreeLeafGpuData | undefined;
        const stagedChildren: Entity[] = [];
        try {
          const lods = createProceduralTreeMeshesForLods(
            engine,
            recipe,
            this.sourceLods,
            tuning.leafCountTuning,
            tuning.distributionTuning,
            {
              ...createProceduralTreeFoliageGeometryTuning(tuning.leafCardTuning, tuning.billboardTuning),
              lodScales: tuning.foliageLodScales
            },
            tuning.triangleBudget
          );
          for (const lod of lods) {
            stagedMeshes.push(lod.trunk, lod.crown);
          }
          if (budget) await budget.yieldIfNeeded(signal);
          signal?.throwIfAborted();
          if (this.destroyed) {
            for (const mesh of stagedMeshes) destroySpeciesMesh(mesh);
            return;
          }
          const parts = [lods[0].trunk, lods[0].crown];
          const coordinates = (mesh: ModelMesh, maximum: boolean) => {
            const v = maximum ? mesh.bounds.max : mesh.bounds.min;
            return [v.x, v.y, v.z];
          };
          const bounds = {
            min: [0, 1, 2].map((axis) => Math.min(...parts.map((mesh) => coordinates(mesh, false)[axis])) * scale) as [
              number,
              number,
              number
            ],
            max: [0, 1, 2].map((axis) => Math.max(...parts.map((mesh) => coordinates(mesh, true)[axis])) * scale) as [
              number,
              number,
              number
            ]
          };
          stagedFrames = new ProceduralTreeLeafGpuData(
            engine,
            lods[0].leafGpuFrames,
            recipe.label,
            lods[0].leafNormalField
          );
          const bark = createProceduralBarkPbrMaterial(recipe.trunkMaterial, lods[0].generatedHeight);
          stagedMaterials.push(bark);
          const leaves = createProceduralLeafPbrMaterial(
            recipe.leafMaterial,
            recipe.leafMask,
            lods[0].generatedHeight,
            tuning.preserveLeafMaterialFeatures
          );
          stagedMaterials.push(leaves);
          const colors = {
            bark: preparePlantPopulationMaterialColor(bark),
            leaf: preparePlantPopulationMaterialColor(leaves)
          };
          const entry = PLANT_SPECIES.find((item) => item.id === recipe.id)!;
          const levelEntries: Source[] = [];
          for (let level = 0; level < lods.length; level++) {
            const lod = lods[level];
            expandProceduralTreeWindBounds(lod.trunk, 0);
            expandProceduralTreeWindBounds(
              lod.crown,
              resolveProceduralTreeLeafFlutterRadius(lod.leafGpuFrames, lod.leafGpuFrameScale)
            );
            const bindings = (
              [
                ["bark", lod.trunk, bark],
                ["leaf", lod.crown, leaves]
              ] as const
            ).map(([materialId, mesh, material]) => {
              const child = this.root.createChild(`${entry.id}/${level}/${materialId}`);
              stagedChildren.push(child);
              child.transform.setScale(scale, scale, scale);
              const renderer = child.addComponent(MeshRenderer);
              stagedRenderers.push(renderer);
              renderer.mesh = mesh;
              renderer.setMaterial(material);
              renderer.enableVertexColor = true;
              configureAssetAssemblyRendererInstance(renderer);
              if (materialId === "leaf") {
                stagedFrames!.bind(renderer, lod.leafGpuFrameScale);
              }
              renderer.shaderData.setVector4("renderer_AssetAssemblyColor", new Vector4(...colors[materialId], 1));
              return { materialId, renderer, authoredColorScale: colors[materialId] };
            });
            levelEntries.push({
              entry,
              bounds,
              rendererBindings: bindings,
              renderers: bindings.map((b) => b.renderer)
            });
          }
          for (const mesh of stagedMeshes) this.meshes.add(mesh);
          for (const material of stagedMaterials) this.materials.add(material);
          for (const renderer of stagedRenderers) this.renderers.add(renderer);
          this.frames.push(stagedFrames);
          this.transitionHeights.set(entry.id, [...recipe.lodGroup.screenRelativeTransitionHeights, 0]);
          levelEntries.forEach((sourceEntry, level) => {
            this.levels[level].set(entry.id, sourceEntry);
          });
          this.loadedIds.add(entry.id);
        } catch (error) {
          for (const renderer of stagedRenderers) detachSpeciesRenderer(renderer);
          for (const child of stagedChildren) child.destroy();
          for (const mesh of stagedMeshes) destroySpeciesMesh(mesh);
          for (const material of stagedMaterials) material.destroy(true);
          stagedFrames?.destroy();
          throw error;
        }
      }
    }
    if (pendingShrubIds.size > 0) {
      signal?.throwIfAborted();
      if (this.destroyed) return;
      const catalog = await loadPlantJSON<typeof PLANT_SPECIES_CATALOG>(
        engine,
        plantSpeciesResourceUrl("plant-species.json", engine)
      );
      signal?.throwIfAborted();
      if (this.destroyed) return;
      const pendingShrubDescriptors = catalog.shrubRecipes.filter(
        (entry) => pendingShrubIds.has(entry.id) && !this.loadedIds.has(entry.id)
      );
      if (!pendingShrubDescriptors.length) return;
      const settledShrubs = await Promise.allSettled(
        pendingShrubDescriptors.map(async (descriptor) => ({
          descriptor,
          source: await loadCatalogShrubSource(engine, descriptor)
        }))
      );
      const destroyUnadoptedShrubs = (fromIndex: number) => {
        const destroyedMeshes = new Set<ModelMesh>();
        for (let i = fromIndex; i < settledShrubs.length; i++) {
          const result = settledShrubs[i];
          if (result.status !== "fulfilled") continue;
          for (const lod of result.value.source.lods) {
            for (const part of lod.renderers) {
              const mesh = part.mesh as ModelMesh | undefined;
              if (mesh && !this.meshes.has(mesh) && !destroyedMeshes.has(mesh)) {
                destroyedMeshes.add(mesh);
                destroySpeciesMesh(mesh);
              }
            }
          }
        }
      };
      const firstRejected = settledShrubs.find(
        (result): result is PromiseRejectedResult => result.status === "rejected"
      );
      if (firstRejected || signal?.aborted || this.destroyed) {
        destroyUnadoptedShrubs(0);
        if (firstRejected) throw firstRejected.reason;
        signal?.throwIfAborted();
        return;
      }
      const loadedShrubs = settledShrubs.map(
        (result) =>
          (
            result as PromiseFulfilledResult<{
              descriptor: (typeof pendingShrubDescriptors)[number];
              source: Awaited<ReturnType<typeof loadCatalogShrubSource>>;
            }>
          ).value
      );
      for (let shrubIndex = 0; shrubIndex < loadedShrubs.length; shrubIndex++) {
        try {
          if (budget) await budget.yieldIfNeeded(signal);
          signal?.throwIfAborted();
          if (this.destroyed) {
            destroyUnadoptedShrubs(shrubIndex);
            return;
          }
        } catch (error) {
          destroyUnadoptedShrubs(shrubIndex);
          throw error;
        }
        const { descriptor, source } = loadedShrubs[shrubIndex];
        if (this.loadedIds.has(descriptor.id)) continue;
        const stagedChildren: Entity[] = [];
        const stagedRenderers: MeshRenderer[] = [];
        const stagedMaterials: Material[] = [];
        try {
          if (source.lods.length > this.levels.length) {
            throw new Error(`Unsupported shrub LOD count: ${descriptor.id}`);
          }
          const entry = PLANT_SPECIES.find((item) => item.id === descriptor.id)!;
          const bounds = {
            min: source.geometryBounds!.min.map((value) => value * scale) as [number, number, number],
            max: source.geometryBounds!.max.map((value) => value * scale) as [number, number, number]
          };
          const appearances = new Map<Material, { material: Material; color: readonly [number, number, number] }>();
          const levelEntries: Source[] = [];
          // Shrub descriptors preserve their authored sequential LODs, unlike the four-slot tree contract.
          source.lods.forEach((lod, level) => {
            const bindings = lod.renderers.map((part) => {
              const child = this.root.createChild(`${entry.id}/${level}`);
              stagedChildren.push(child);
              child.transform.setScale(scale, scale, scale);
              const renderer = child.addComponent(MeshRenderer);
              stagedRenderers.push(renderer);
              let appearance = appearances.get(part.material);
              if (!appearance) {
                const material = part.material.clone();
                stagedMaterials.push(material);
                appearance = { material, color: preparePlantPopulationMaterialColor(material) };
                appearances.set(part.material, appearance);
              }
              renderer.mesh = part.mesh;
              renderer.setMaterial(appearance.material);
              configureAssetAssemblyRendererInstance(renderer);
              renderer.shaderData.setVector4("renderer_AssetAssemblyColor", new Vector4(...appearance.color, 1));
              return {
                renderer,
                materialId: Object.keys(descriptor.materialFiles)[0],
                authoredColorScale: appearance.color
              };
            });
            levelEntries.push({
              entry,
              bounds,
              rendererBindings: bindings,
              renderers: bindings.map((b) => b.renderer)
            });
          });
          for (const lod of source.lods) {
            for (const part of lod.renderers) {
              if (part.mesh) this.meshes.add(part.mesh as ModelMesh);
            }
          }
          for (const material of stagedMaterials) this.materials.add(material);
          for (const renderer of stagedRenderers) this.renderers.add(renderer);
          this.transitionHeights.set(entry.id, source.lodGroup!.screenRelativeTransitionHeights);
          levelEntries.forEach((sourceEntry, level) => {
            this.levels[level].set(entry.id, sourceEntry);
          });
          this.loadedIds.add(entry.id);
        } catch (error) {
          for (const renderer of stagedRenderers) detachSpeciesRenderer(renderer);
          for (const child of stagedChildren) child.destroy();
          for (const material of stagedMaterials) material.destroy(true);
          destroyUnadoptedShrubs(shrubIndex);
          throw error;
        }
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const renderer of this.renderers) detachSpeciesRenderer(renderer);
    this.renderers.clear();
    this.root.destroy();
    for (const mesh of this.meshes) destroySpeciesMesh(mesh);
    for (const material of this.materials) material.destroy(true);
    for (const frames of this.frames) frames.destroy();
    this.meshes.clear();
    this.materials.clear();
    this.frames.length = 0;
    this.loadedIds.clear();
    this.transitionHeights.clear();
    for (const level of this.levels) level.clear();
  }
}
