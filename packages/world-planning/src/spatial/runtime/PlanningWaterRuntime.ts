import { WorldLayer } from "@galacean/engine-project/rendering/WorldLayer";
import { createImmutableWaterSnapshot } from "@galacean/engine-water/water/authoring/identity/WaterImmutableSnapshot";
import {
  createRiverWaterBodyAsset,
  createRiverWaterBodyAssetAsync
} from "@galacean/engine-water/water/authoring/river/RiverWaterBodyAuthoring";
import { createFarmlandsWaterResourceFactories } from "@galacean/engine-water/water/resources/river/FarmlandsWaterRuntimeResources";
import { Vector3, type Camera, type Engine, type Entity, type MeshRenderer, type Texture2D } from "@galacean/engine";
import {
  SeedWorldArrayPickBatch,
  type SeedWorldPickVisitor
} from "@galacean/engine-project/rendering/SeedWorldPickBatch";
import { hashRiverStableValue, hashStableValue } from "@galacean/engine-water/water/compiler/index";
import {
  createRiverWaterBodyInstance,
  createWaterBodyAsset,
  createWaterBodyInstance,
  WaterBodySourceKind,
  WaterBodySourceSchemaVersion
} from "@galacean/engine-water/water/index";
import {
  WaterBodyComponent,
  WaterBodyResource,
  WaterLookResource,
  WaterQualityResource,
  WaterSystem,
  type PreparedNativeWaterBatch,
  type WaterBodyConfiguration
} from "@galacean/engine-water/water/native/index";
import {
  WATER_MATERIAL_TEXTURE_SLOTS,
  resolveWaterMaterialLook,
  waterMaterialFactories,
  waterMaterialKey
} from "@galacean/engine-water/water/native/WaterMaterial";
import { scopedLook } from "@galacean/engine-water/water/native/WaterResources";
import { LAKE_WATER_LOOK_PRESET_ID, registerLakeWaterLook } from "@galacean/engine-water/water/presets/lake/index";
import { registerOceanAuthoring } from "@galacean/engine-water/water/presets/ocean/index";
import {
  registerFarmlandsRiverLook,
  registerRiverValleyLook,
  registerRiverWaterBodyPresets,
  riverQualityPlanIdForQuality
} from "@galacean/engine-water/water/presets/river/index";
import { createLakeNormalResourceFactory } from "@galacean/engine-water/water/resources/lake/index";
import {
  readSeedWorldWaterColor,
  withSeedWorldWaterColor,
  type SeedWorldWaterColorRgb
} from "@galacean/engine-water/world/SeedWorldWaterColor";
import { WORLD_TEMPLATE_ART } from "../WorldTemplateArtDirection";
import {
  createOilPaintLakeAppearanceAsset,
  createOilPaintWaterResourceFactories,
  isUnmodifiedStockLakeMaterialLook,
  mergeOilPaintLakeMaterialLook,
  OIL_PAINT_LAKE_OPTICS_PROFILE,
  OIL_PAINT_WATER_SWIRL_COLOR_RESOURCE,
  OIL_PAINT_WATER_SWIRL_NORMAL_RESOURCE,
  STOCK_LAKE_NORMAL_TEXTURE_NAME,
  STOCK_LAKE_NORMAL_TEXTURE_PATH
} from "../oil-paint/OilPaintWaterTextures";
import { planningLakeRequests } from "../../semantic-study/PlanningLakeSource";
import { planningWaterDependency } from "../../semantic-study/PlanningWaterDependency";
import { hashCanonicalKey, planningHeightmap, type PlanningHeightmap } from "../../semantic-study/PlanningHeightmap";
import type { PlanningWaterUpdate } from "../hydrology/PlanningWaterEdits";

import {
  createWaterSpatialFieldSample,
  createWaterSurfaceSample,
  resetWaterSurfaceSample,
  WaterSceneRuntimeHost,
  WaterSurfacePickingState,
  type PublishedWaterSceneBodySet,
  type WaterEnvironmentReflectionSource,
  type WaterSceneBodyRequest,
  type WaterSurfaceSample,
  type WaterTerrainOcclusionProvider
} from "@galacean/engine-water/water/runtime/index";
import waterPresentation from "../../planning-data/water-rendering.json";
import { registerSeedWorldAuthoredBasinAuthoringV1 } from "../../runtime/hydrology-v1/SeedWorldWaterAuthoringPresetsV1.ts";
import type { IslandPlan } from "../../semantic-study/IslandPlanModel";
import { planningLakeAssets } from "../../semantic-study/PlanningLakeSource";
import { compilePlanningOcean, planningOceanRepresentation } from "../../semantic-study/PlanningOceanSource";
import { planningRiverDescriptors } from "../../semantic-study/PlanningRiverSource";
import { planningWaterRegions } from "./PlanningWaterQueries";

import type { SeedWorldRef } from "../../agent-adapter/ports/SeedWorldEnginePort";

/** Preserve cleanup order while attempting every resource owned by this layer. */
async function finishPlanningWaterCleanup(
  actions: readonly (() => unknown | Promise<unknown>)[],
  message: string,
  errors: unknown[] = []
): Promise<void> {
  for (const action of actions) {
    try {
      await action();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, message);
}

/** Production Water consumes only the current published planning snapshot and scene lighting. */
export interface PlanningWaterRuntimeOptions {
  engine: Engine;
  root: Entity;
  camera: Camera;
  environmentReflection?: WaterEnvironmentReflectionSource;
  /** Project hosts lend Source components; planning previews may own generated runtime components. */
  readBody?: (planningId: string) => WaterBodyComponent | undefined;
  pickId?: (planningId: string) => string | undefined;
}

/** A prepared body set owns hidden resources until exactly one commit or rollback. */
export interface PreparedPlanningWater {
  readonly revision: number;
  readonly shaderWarmupRoots: readonly Entity[];
  discard(): Promise<void>;
  commit(): PublishedWaterSceneBodySet;
  rollback(): Promise<void>;
}

/** Owns production river/ocean rendering. Geometry, water levels and river widths stay in IslandPlan. */
function makeOceanRuntimeContextFactory(engine: Engine, camera: Camera) {
  return (root: Entity) => ({
    engine,
    root,
    cameraPositionProvider: () => camera.entity.transform.worldPosition,
    sceneFogEnabled: false
  });
}

function makeRiverRuntimeContextFactory(engine: Engine) {
  return (root: Entity) => ({
    engine,
    root,
    logicalBodyOrigin: [0, 0] as [number, number]
  });
}

function makeLakeRuntimeContextFactory(engine: Engine) {
  return (root: Entity) => ({ engine, root });
}

export class PlanningWaterRuntime {
  private get host(): WaterSceneRuntimeHost {
    return this.system.runtimeHost;
  }
  readonly system: WaterSystem;
  private readonly components = new Map<string, WaterBodyComponent>();
  private readonly componentRoot: Entity;
  private readonly queryPosition = new Vector3();
  private readonly queryBounds = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
  private cachedSpatialFieldsNavRevision = -1;
  private cachedSpatialFieldsSystemRevision = -1;
  private cachedSpatialFieldsHost?: WaterSceneRuntimeHost;
  private cachedSpatialFieldsConservative = false;
  private readonly cachedSpatialFields: {
    handle: { readonly active: boolean; readonly queryEnabled: boolean };
    field: {
      maximumSurfaceHeightInBounds(bounds: { minX: number; minZ: number; maxX: number; maxZ: number }): number | null;
    };
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
  }[] = [];
  private readonly contactSample = createWaterSurfaceSample();
  /** Animal navigation consumes static base water surfaces and retains cross-frame water caches until publication changes. */
  readonly staticNavigationWater = true;

  private pending?: AbortController;
  private readonly preparations = new Set<Promise<unknown>>();
  private readonly retirements = new Set<Promise<void>>();
  private visibilityRevision = 0;
  private activeIds = new Set<string>();
  private revision = 0;
  private publishedRevision = 0;
  private destroyed = false;
  private destroyPromise?: Promise<void>;
  private oceanVisible = true;
  private riversVisible = true;
  private terrainOcclusionProvider?: WaterTerrainOcclusionProvider & { readonly revision?: number };
  private plan?: IslandPlan;
  private latestPlan?: IslandPlan;
  private runtimePlan?: IslandPlan;
  private metadataRevision = 0;
  private readonly requestCache = new Map<
    string,
    { dependency: string; request: WaterSceneBodyRequest; baseLookId: string }
  >();
  private oceanRequest?: WaterSceneBodyRequest;
  private requestInputs?: { bed: PlanningHeightmap; source: string };
  private publishedRequests = new Map<
    string,
    { signature: string; asset: WaterBodyResource; quality: WaterQualityResource }
  >();

  /** Existing Water devtools observe the same published bodies; no second Water runtime is created. */
  get loader() {
    return this.system.developmentTargets;
  }

  /** Committed water render roots whose inactive presentation subtrees (e.g. Ocean near-field in far-only) still need shader warmup. */
  get shaderWarmupRoots(): readonly Entity[] {
    return this.destroyed ? [] : this.system.shaderWarmupRoots;
  }

  private readonly ownedLookResources = new WeakSet<WaterLookResource>();
  constructor(private readonly options: PlanningWaterRuntimeOptions) {
    this.componentRoot = options.root.createChild("Planning native water");
    this.system = this.componentRoot.addComponent(WaterSystem);
    this.system.camera = options.camera;
    this.system.configureRuntime(
      {
        waterLayer: WorldLayer.Water,
        cacheEntryLimit: 24,
        cacheBudgetBytes: 128 * 1024 * 1024,
        cacheIdleEntryLimit: 0,
        maximumConcurrentBodyPreparations: 4,
        yieldBetweenBodyPreparationBatches: true,
        reflection: {
          cullingMask: options.camera.cullingMask,
          waterLayerMask: WorldLayer.Water
        }
      },
      options.environmentReflection,
      {
        initialize: (host) => {
          host.setTerrainOcclusionProvider(this.terrainOcclusionProvider);
          host.registerAuthoring(registerLakeWaterLook);
          for (const factory of createFarmlandsWaterResourceFactories(options.engine))
            host.ensureRuntimeResource(factory);
          host.ensureRuntimeResource(createLakeNormalResourceFactory(options.engine));
          for (const factory of createOilPaintWaterResourceFactories(options.engine))
            host.ensureRuntimeResource(factory);
          host.registerAuthoring(registerRiverWaterBodyPresets);
          host.registerAuthoring(registerRiverValleyLook);
          host.registerAuthoring(registerFarmlandsRiverLook);
        },
        beforeUnload: async () => {
          this.pending?.abort();
          await Promise.allSettled([...this.preparations, ...this.retirements]);
        },
        afterUnload: () => this.releaseComponents(),
        isCurrent: () => this.runtimePlan === this.latestPlan,
        restore: async () => {
          let restored: IslandPlan | undefined;
          while (this.latestPlan && this.latestPlan !== restored) {
            const latest = this.latestPlan;
            await this.synchronize(latest, undefined, true);
            restored = latest;
          }
        }
      }
    );
  }

  /** Prepare hidden bodies without changing published queries, IDs or the current plan. */
  prepare(
    plan: IslandPlan,
    signal?: AbortSignal,
    visibility?: { ocean: boolean; rivers: boolean },
    onResourcesPrepared?: (completed: number, total: number) => Promise<void>,
    runtimeRestoration = false,
    waterUpdate?: PlanningWaterUpdate
  ): Promise<PreparedPlanningWater> {
    if (this.destroyed) return Promise.reject(new Error("Planning water runtime has been destroyed"));
    if (
      !this.system.runtimeState.requestedEnabled ||
      (this.system.runtimeState.phase === "enabling" && !runtimeRestoration)
    ) {
      const revision = ++this.metadataRevision;
      let consumed = false;
      const discard = async () => {
        consumed = true;
      };
      return Promise.resolve({
        revision,
        shaderWarmupRoots: [],
        discard,
        rollback: discard,
        commit: () => {
          signal?.throwIfAborted();
          if (
            consumed ||
            this.destroyed ||
            revision !== this.metadataRevision ||
            this.system.runtimeState.phase === "enabled"
          )
            throw new Error("Planning water preparation is stale");
          consumed = true;
          this.plan = plan;
          this.latestPlan = plan;
          if (visibility) {
            this.oceanVisible = visibility.ocean;
            this.riversVisible = visibility.rivers;
          }
          return { revision: this.publishedRevision, retiredCleanup: Promise.resolve() };
        }
      });
    }
    this.pending?.abort();
    const pending = new AbortController();
    this.pending = pending;
    const revision = ++this.revision;
    // Replacement leases remain owned until finalization or rollback completes.
    const previous = [...this.preparations, ...this.retirements];
    let prepared: PreparedNativeWaterBatch | undefined;
    const fresh: WaterBodyComponent[] = [];
    const allocated = new Set<WaterBodyResource | WaterLookResource | WaterQualityResource>();
    const own = <T extends WaterBodyResource | WaterLookResource | WaterQualityResource>(resource: T): T => {
      allocated.add(resource);
      return resource;
    };
    let restoreRequests: (() => void) | undefined;
    let finished = false;
    let rollbackTask: Promise<void> | undefined;
    const detach = () => {
      signal?.removeEventListener("abort", abort);
      pending.signal.removeEventListener("abort", discard);
      if (this.pending === pending) this.pending = undefined;
    };
    const rollback = (): Promise<void> => {
      if (rollbackTask) return rollbackTask;
      if (finished) return Promise.resolve();
      finished = true;
      restoreRequests?.();
      detach();
      rollbackTask = finishPlanningWaterCleanup(
        [
          () => prepared?.rollback(),
          ...fresh.flatMap((body) => [() => body.dispose(), () => body.entity.destroy()]),
          ...[...allocated].map((resource) => () => resource.destroy())
        ],
        "Planning Water candidate rollback cleanup failed"
      );
      this.trackRetirement(rollbackTask);
      return rollbackTask;
    };
    const discard = () => {
      if (prepared) void rollback().catch(() => {});
    };
    const abort = () => pending.abort();
    signal?.addEventListener("abort", abort, { once: true });
    pending.signal.addEventListener("abort", discard, { once: true });
    if (signal?.aborted) abort();
    const task = (async (): Promise<PreparedPlanningWater> => {
      try {
        await Promise.allSettled(previous);
        pending.signal.throwIfAborted();
        const visibilityRevision = this.visibilityRevision;
        const savedRequests = new Map(this.requestCache),
          savedOcean = this.oceanRequest,
          savedInputs = this.requestInputs;
        restoreRequests = () => {
          this.requestCache.clear();
          for (const [id, entry] of savedRequests) this.requestCache.set(id, entry);
          this.oceanRequest = savedOcean;
          this.requestInputs = savedInputs;
        };
        const requests = (await this.requests(plan, waterUpdate, pending.signal))
          .filter(
            (request) =>
              !this.options.readBody || request.bodyId !== "planning-ocean" || this.options.readBody(request.bodyId)
          )
          .map((request) => ({
            ...request,
            instance: { ...request.instance }
          }));
        const nextPublished = new Map<
          string,
          { signature: string; asset: WaterBodyResource; quality: WaterQualityResource }
        >();
        if (visibility)
          for (const request of requests)
            Object.assign(request, {
              instance: {
                ...request.instance,
                visible: request.asset.kind === "ocean" ? visibility.ocean : visibility.rivers
              }
            });
        const ids = new Set(requests.map((request) => request.bodyId));
        const updates: Array<{ body: WaterBodyComponent; configuration: WaterBodyConfiguration }> = [];
        for (const request of requests) {
          pending.signal.throwIfAborted();
          let body =
            this.options.readBody?.(request.bodyId) ??
            (this.options.readBody ? undefined : this.components.get(request.bodyId));
          if (this.options.readBody && !body)
            throw new Error(`MISSING_DEPENDENCY: Source Water '${request.bodyId}' is missing.`);
          const input = body?._readAuthoring();
          const signature = hashStableValue({
            source: request.asset.sourceHash,
            representation: request.asset.representationDataHash,
            kind: request.asset.kind,
            instance: request.instance,
            authoring: input && body!._authoringKey()
          });
          const published = this.publishedRequests.get(request.bodyId);
          if (
            body?.configuration &&
            published?.signature === signature &&
            published.asset === body.configuration.asset &&
            published.quality === body.configuration.quality
          ) {
            nextPublished.set(request.bodyId, published);
            continue;
          }
          if (!body) {
            body = this.componentRoot.createChild(request.bodyId).addComponent(WaterBodyComponent);
            body.waterId = request.bodyId;
            fresh.push(body);
          }
          const useOilPaintLook = plan.parameters.worldTemplate?.id === "oil-paint" && request.asset.kind === "lake";
          const ownLook = (lookResource: WaterLookResource): WaterLookResource => {
            this.ownedLookResources.add(lookResource);
            return own(lookResource);
          };
          let resolvedLook: WaterLookResource | undefined;
          if (useOilPaintLook) {
            const baseOilPaintLook = this.host.assets.getLookAuthoringSnapshot(request.instance.lookPresetId)!;
            if (input?.material) {
              const stockNormalTexture =
                this.options.engine.resourceManager.getFromCache<Texture2D>(STOCK_LAKE_NORMAL_TEXTURE_PATH);
              const customDetailSlots = WATER_MATERIAL_TEXTURE_SLOTS.lake.map(({ slot }) => {
                const tex = input.material!.shaderData.getTexture(slot);
                if (tex == null) return false;
                if (stockNormalTexture && tex === stockNormalTexture) return false;
                if (tex.name === STOCK_LAKE_NORMAL_TEXTURE_NAME) return false;
                return true;
              });
              const materialLook = resolveWaterMaterialLook(input.material);
              if (!isUnmodifiedStockLakeMaterialLook(materialLook, customDetailSlots)) {
                for (const factory of waterMaterialFactories(input.material)) {
                  this.host.ensureRuntimeResource(factory);
                  this.host.registerAuthoringOnce(factory.descriptor.id, factory.descriptor.contentHash, (registry) =>
                    registry.registerResource(factory.descriptor)
                  );
                }
                const mergedLook = mergeOilPaintLakeMaterialLook(
                  baseOilPaintLook,
                  materialLook,
                  customDetailSlots,
                  `${request.instance.lookPresetId}:mat:${waterMaterialKey(input.material)}`
                );
                resolvedLook = ownLook(new WaterLookResource(this.options.engine, mergedLook));
              } else {
                resolvedLook = ownLook(new WaterLookResource(this.options.engine, baseOilPaintLook));
              }
            } else {
              resolvedLook = ownLook(new WaterLookResource(this.options.engine, baseOilPaintLook));
            }
          } else if (!input) {
            resolvedLook = ownLook(
              new WaterLookResource(
                this.options.engine,
                this.host.assets.getLookAuthoringSnapshot(request.instance.lookPresetId)!
              )
            );
          }
          const configuration: WaterBodyConfiguration = {
            ...(this.options.readBody ? { sourceSpace: "world" as const } : {}),
            asset:
              waterUpdate?.bodyId === request.bodyId && !waterUpdate.surface && body.configuration
                ? body.configuration.asset
                : own(new WaterBodyResource(this.options.engine, request.asset)),
            look: resolvedLook,
            quality: input
              ? body!._compileQuality()
              : waterUpdate?.bodyId === request.bodyId && !waterUpdate.surface && body.configuration
                ? body.configuration.quality
                : own(
                    new WaterQualityResource(
                      this.options.engine,
                      this.host.assets.getQualityPlan(request.instance.qualityPlanId)!
                    )
                  ),
            material: useOilPaintLook ? undefined : input?.material,
            visible: input?.visible ?? request.instance.visible,
            priority: input?.priority ?? request.instance.priority,
            interaction: input?.interaction ?? request.instance.interaction,
            representationState:
              input?.shape.kind === "ocean" ? input.shape.layout : request.instance.representationState
          };
          updates.push({ body, configuration });
          nextPublished.set(request.bodyId, { signature, asset: configuration.asset, quality: configuration.quality });
          await onResourcesPrepared?.(updates.length, requests.length);
          pending.signal.throwIfAborted();
        }
        const removed = [...this.components]
          .filter(([id, body]) => !ids.has(id) || (this.options.readBody && this.options.readBody(id) !== body))
          .map(([, body]) => body)
          .filter((body) => !updates.some((update) => update.body.waterId === body.waterId));
        const replaced = [...this.components.values()].filter((body) =>
          updates.some((update) => update.body !== body && update.body.waterId === body.waterId)
        );
        const previousConfigurations = [...new Set([...updates.map((update) => update.body), ...removed, ...replaced])]
          .map((body) => body.configuration!)
          .filter(Boolean);
        prepared =
          updates.length || removed.length
            ? await this.system.prepareBatch(updates, pending.signal, removed)
            : {
                shaderWarmupRoots: [],
                rollback: async () => {},
                commit: () => ({ revision: this.publishedRevision, retiredCleanup: Promise.resolve() })
              };
        pending.signal.throwIfAborted();
        const runtime = this;
        return {
          revision,
          get shaderWarmupRoots() {
            pending.signal.throwIfAborted();
            if (finished || runtime.destroyed || revision !== runtime.revision)
              throw new Error("Planning water candidate already consumed");
            return prepared!.shaderWarmupRoots;
          },
          discard: rollback,
          commit: () => {
            if (finished) throw new Error("Planning water preparation is no longer active");
            pending.signal.throwIfAborted();
            if (this.destroyed || revision !== this.revision || visibilityRevision !== this.visibilityRevision) {
              throw new Error("Planning water preparation is stale");
            }
            const publication = prepared!.commit();
            this.publishedRevision = publication.revision;
            // The Host has already installed these visibility flags and query routes synchronously.
            for (const [id, body] of this.components) if (removed.includes(body)) this.components.delete(id);
            this.publishedRequests = nextPublished;
            for (const request of requests) {
              const body =
                this.options.readBody?.(request.bodyId) ??
                updates.find((update) => update.body.waterId === request.bodyId)?.body;
              if (body) {
                this.components.set(request.bodyId, body);
                const published = nextPublished.get(request.bodyId);
                if (published && body.configuration) published.asset = body.configuration.asset;
              }
            }

            if (visibility) {
              this.oceanVisible = visibility.ocean;
              this.riversVisible = visibility.rivers;
            }
            this.activeIds = new Set(
              [...ids].filter((id) => {
                const body = this.components.get(id);
                return body?.enabled && body.entity.isActiveInHierarchy;
              })
            );
            this.plan = plan;
            this.runtimePlan = plan;
            if (!runtimeRestoration) this.latestPlan = plan;
            finished = true;
            detach();
            // Entity lifecycle callbacks and resource disposal belong to retirement,
            // never to the synchronous accepted-state publication boundary.
            const retiredCleanup = Promise.allSettled([
              publication.retiredCleanup,
              ...replaced.filter((body) => body.destroyed || body.pendingDestroy).map((body) => body.dispose()),
              ...removed.map(async (body) => {
                if (this.options.readBody) return;
                try {
                  await body.dispose();
                } finally {
                  body.entity.destroy();
                }
              })
            ]).then((results) => {
              const errors = results
                .filter((result): result is PromiseRejectedResult => result.status === "rejected")
                .map((result) => result.reason);
              const retained = new Set(
                updates.flatMap(({ configuration }) => [configuration.asset, configuration.look, configuration.quality])
              );
              for (const resource of new Set(
                previousConfigurations.flatMap((config) => [config.asset, config.look, config.quality])
              )) {
                if (
                  !resource ||
                  retained.has(resource) ||
                  (this.options.readBody &&
                    !(resource instanceof WaterBodyResource) &&
                    !(resource instanceof WaterLookResource && this.ownedLookResources.has(resource)))
                )
                  continue;
                try {
                  resource.destroy();
                } catch (error) {
                  errors.push(error);
                }
              }
              if (errors.length) throw new AggregateError(errors, "Planning Water retired-resource cleanup failed");
            });
            this.trackRetirement(retiredCleanup);
            return { ...publication, retiredCleanup };
          },
          rollback
        };
      } catch (error) {
        try {
          await rollback();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Planning Water preparation failed during candidate cleanup");
        }
        throw error;
      }
    })();
    this.preparations.add(task);
    void task.then(
      () => this.preparations.delete(task),
      () => this.preparations.delete(task)
    );
    return task;
  }

  /** Single-body projection over the current accepted bed; disabled state retains latest metadata. */
  prepareWater(plan: IslandPlan, update: PlanningWaterUpdate, signal?: AbortSignal): Promise<PreparedPlanningWater> {
    return this.prepare(plan, signal, undefined, undefined, false, update);
  }

  /** Convenience path shares the prepared publication implementation. */
  async synchronize(plan: IslandPlan, signal?: AbortSignal, runtimeRestoration = false): Promise<void> {
    if (
      !this.options.readBody &&
      this.plan === plan &&
      !this.pending &&
      !this.destroyed &&
      this.system.runtimeState.phase === "enabled"
    )
      return;
    const prepared = await this.prepare(plan, signal, undefined, undefined, runtimeRestoration);
    try {
      await prepared.commit().retiredCleanup;
    } catch (error) {
      await prepared.rollback();
      throw error;
    }
  }

  private trackRetirement(task: Promise<void>): void {
    this.retirements.add(task);
    void task.then(
      () => this.retirements.delete(task),
      () => this.retirements.delete(task)
    );
  }

  /** Connects active finite Water chunks to the active World's shared Terrain Horizon. */
  setTerrainOcclusionProvider(provider?: WaterTerrainOcclusionProvider & { readonly revision?: number }): void {
    if (provider === this.terrainOcclusionProvider) return;
    this.terrainOcclusionProvider = provider;
    if (!this.destroyed && this.system.activeRuntimeHost) {
      this.host.setTerrainOcclusionProvider(provider);
    }
  }

  /** Refreshes finite Water Terrain Horizon occlusion alongside WaterSystem frame animation. */
  update(_deltaSeconds: number): void {
    this.refreshTerrainOcclusion();
  }

  private refreshTerrainOcclusion(): void {
    if (
      !this.terrainOcclusionProvider ||
      this.destroyed ||
      !this.system.runtimeState.effectiveEnabled ||
      !this.system.activeRuntimeHost
    ) {
      return;
    }
    this.host.refreshTerrainOcclusion();
  }

  /** Summarizes active vs Horizon-occluded finite Water chunks for performance telemetry. */
  getPerformanceSummary(): string {
    if (this.destroyed || !this.system.runtimeState.effectiveEnabled || !this.system.activeRuntimeHost) {
      return "Off";
    }
    const { finiteTotal, finiteVisible, finiteOccluded, oceanTotal, oceanVisible } = this.host.summarizeBodyRenderers();
    const parts: string[] = [];
    if (finiteTotal > 0) parts.push(`Lakes/Rivers ${finiteVisible}/${finiteTotal} vis (${finiteOccluded} horizon)`);
    if (oceanTotal > 0) parts.push(`Ocean ${oceanVisible}/${oceanTotal}`);
    return parts.length > 0 ? parts.join(" · ") : "None";
  }

  /** Visibility does not change layout, river profiles or the canonical terrain. */
  setVisible(ocean: boolean, rivers: boolean): void {
    if (ocean !== this.oceanVisible || rivers !== this.riversVisible) this.visibilityRevision++;
    this.oceanVisible = ocean;
    this.riversVisible = rivers;
    if (this.destroyed) return;
    this.system.setPresentationVisible("ocean", ocean);
    this.system.setPresentationVisible("river", rivers);
    this.system.setPresentationVisible("lake", rivers);
  }

  /** Audio follows actually published, visible bodies, including OBB comparison visibility. */
  isAudioBodyVisible(kind: "river" | "ocean"): boolean {
    if (this.destroyed || !this.system.runtimeState.effectiveEnabled) return false;
    return kind === "ocean"
      ? this.oceanVisible && this.activeIds.has("planning-ocean")
      : this.riversVisible &&
          !!this.plan?.waters.some((water) => water.kind === "river" && this.activeIds.has(water.id));
  }

  readColor(id: string) {
    const body = this.components.get(id),
      config = body?.configuration;
    return body && !body.destroyed && !body.pendingDestroy && config
      ? readSeedWorldWaterColor(scopedLook(config.look, config.material))
      : undefined;
  }

  /** Monotonic state key for navigation water caches; changes on water publication or runtime enable toggle. */
  get navigationWaterRevision(): number {
    return this.publishedRevision * 2 + (!this.destroyed && this.system.runtimeState.effectiveEnabled ? 1 : 0);
  }

  /**
   * Mathematically conservative broad-phase test: returns false ONLY when every active queryable
   * water body proves zero wet surface inside [minX, maxX] × [minZ, maxZ].
   */
  hasWaterInBounds(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    if (this.destroyed) return false;
    const runtimeState = this.system.runtimeState;
    if (!runtimeState.effectiveEnabled) return runtimeState.requestedEnabled === true;
    const activeHost = this.system.activeRuntimeHost;
    if (!activeHost) return true;
    const navRev = this.navigationWaterRevision;
    const sysRev = this.system.revision;
    if (
      navRev !== this.cachedSpatialFieldsNavRevision ||
      sysRev !== this.cachedSpatialFieldsSystemRevision ||
      activeHost !== this.cachedSpatialFieldsHost
    ) {
      this.cachedSpatialFieldsNavRevision = navRev;
      this.cachedSpatialFieldsSystemRevision = sysRev;
      this.cachedSpatialFieldsHost = activeHost;
      this.cachedSpatialFieldsConservative = false;
      const fields = this.cachedSpatialFields;
      fields.length = 0;
      const bodies = this.system.bodies;
      for (let i = 0; i < bodies.length; i++) {
        const handle = activeHost.getBodyHandle(bodies[i].waterId);
        if (!handle) continue;
        if (!handle.active || !handle.queryEnabled) continue;
        const field = handle.runtimeInterfaces.spatialField;
        if (!field?.maximumSurfaceHeightInBounds) {
          this.cachedSpatialFieldsConservative = true;
          fields.length = 0;
          break;
        }
        const b = field.metadata.bounds;
        fields.push({
          handle,
          field: field as {
            maximumSurfaceHeightInBounds(bounds: {
              minX: number;
              minZ: number;
              maxX: number;
              maxZ: number;
            }): number | null;
          },
          minX: b.minX,
          minZ: b.minZ,
          maxX: b.maxX,
          maxZ: b.maxZ
        });
      }
    }
    if (this.cachedSpatialFieldsConservative) return true;
    const fields = this.cachedSpatialFields;
    const len = fields.length;
    if (len === 0) return false;
    const queryBounds = this.queryBounds;
    queryBounds.minX = minX;
    queryBounds.minZ = minZ;
    queryBounds.maxX = maxX;
    queryBounds.maxZ = maxZ;
    for (let i = 0; i < len; i++) {
      const f = fields[i];
      if (!f.handle.active || !f.handle.queryEnabled) continue;
      if (maxX < f.minX || minX > f.maxX || maxZ < f.minZ || minZ > f.maxZ) continue;
      if (f.field.maximumSurfaceHeightInBounds(queryBounds) !== null) return true;
    }
    return false;
  }

  /** Allocation-free query of the Host's actually published active body set. */
  sampleSurface(x: number, z: number, out: WaterSurfaceSample): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError("Water query coordinates must be finite.");
    if (this.destroyed || !this.system.runtimeState.effectiveEnabled) {
      resetWaterSurfaceSample(out);
      return false;
    }
    this.queryPosition.set(x, 0, z);
    return this.host.world.sampleSurface(this.queryPosition, out);
  }

  /** Static agricultural facts use the actually accepted Water bodies, without following future publications. */
  captureGrounding() {
    const fields = (this.system.runtimeState.effectiveEnabled ? this.system.bodies : []).flatMap((component) => {
      const id = component.waterId,
        body = this.system.activeRuntimeHost?.getBodyHandle(id);
      if (!body?.active || !body.queryEnabled) return [];
      const field = body.runtimeInterfaces.spatialField;
      if (!field?.capture) throw new Error(`Published water ${id} cannot capture static grounding facts`);
      return [field.capture()];
    });
    const sample = createWaterSpatialFieldSample();
    return Object.freeze({
      revision: this.system.revision,
      spatialFields: Object.freeze(fields),
      underwater: (x: number, z: number, height: number) =>
        fields.some(
          (field) =>
            field.sampleSpatialField(x, z, sample) &&
            sample.wet &&
            sample.waterDepth > 0 &&
            height <= sample.surfaceHeight
        )
    });
  }

  querySurface(x: number, z: number) {
    const out = this.contactSample;
    const water = this.sampleSurface(x, z, out);
    return water
      ? {
          water,
          bodyId: out.waterBodyId,
          surfaceElevationMetres: out.surfacePosition.y,
          waterDepthMetres: out.waterDepth
        }
      : { water };
  }

  /** Legacy EnginePort name; reads the same published Host, never an authored shape registry. */
  queryAuthoredSurface(x: number, z: number) {
    return this.querySurface(x, z);
  }

  private readonly pickBatches = new WeakMap<MeshRenderer, PlanningWaterPickBatch>();
  private pickVisitor?: SeedWorldPickVisitor;
  private readonly visitPickRendererBound = this.visitPickRenderer.bind(this);
  private visitPickRenderer(bodyId: string, renderer: MeshRenderer): void {
    bodyId = [...this.components].find(([, body]) => body.waterId === bodyId)?.[0] ?? bodyId;
    let kind: string | undefined = bodyId === "planning-ocean" ? "ocean" : undefined;
    if (!kind && this.plan) {
      for (let i = 0; i < this.plan.waters.length; i++) {
        const body = this.plan.waters[i]!;
        if (body.id === bodyId) {
          kind = body.kind;
          break;
        }
      }
    }
    if (!kind) return;
    let batch = this.pickBatches.get(renderer);
    if (!batch || batch.bodyId !== bodyId || batch.kind !== kind) {
      batch = new PlanningWaterPickBatch(renderer, bodyId, kind, this.options.pickId?.(bodyId));
      this.pickBatches.set(renderer, batch);
    }
    this.pickVisitor!(batch);
  }
  /** Natural refs keep the published planner body IDs. Descriptors follow renderer lifetime. */
  visitPickBatches(visitor: SeedWorldPickVisitor): void {
    if (!this.system.runtimeState.effectiveEnabled) return;
    this.pickVisitor = visitor;
    try {
      this.host.visitBodyRenderers(this.visitPickRendererBound);
    } finally {
      this.pickVisitor = undefined;
    }
  }

  resolveColorBodyId(ref: Readonly<SeedWorldRef>): string | undefined {
    if (ref.domain !== "water") return undefined;
    const id = ref.source === "natural" ? ref.id.replace(/^natural:(river|lake|ocean):/, "") : ref.id;
    return this.activeIds.has(id) ? id : undefined;
  }

  queryRegions(kind: "river" | "lake" | "ocean", limit: number) {
    return this.plan && this.system.runtimeState.effectiveEnabled
      ? planningWaterRegions(this.plan, kind, limit, this.activeIds)
      : { kind, features: [] };
  }

  private async releaseComponents(): Promise<void> {
    const bodies = [...this.components.values()].map((body) => ({ body, config: body.configuration }));
    try {
      await finishPlanningWaterCleanup(
        bodies.flatMap(({ body, config }) =>
          this.options.readBody
            ? config?.look && this.ownedLookResources.has(config.look)
              ? [() => config.look!.destroy()]
              : []
            : [
                () => body.dispose(),
                () => body.entity.destroy(),
                ...(config
                  ? [config.asset, config.quality, ...(config.look ? [config.look] : [])].map(
                      (resource) => () => resource.destroy()
                    )
                  : [])
              ]
        ),
        "Planning Water unloaded-resource cleanup failed"
      );
    } finally {
      this.components.clear();
      this.publishedRequests.clear();
      this.requestCache.clear();
      this.requestInputs = undefined;
      this.activeIds.clear();
      this.runtimePlan = undefined;
    }
  }

  /** Release only this view's Water services and material textures. */
  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise;
    this.destroyed = true;
    this.cachedSpatialFields.length = 0;
    this.cachedSpatialFieldsHost = undefined;
    this.plan = undefined;
    this.latestPlan = undefined;
    this.pending?.abort();
    this.destroyPromise = (async () => {
      const retirements = new Set(this.retirements);
      await Promise.allSettled([...this.preparations]);
      for (const retirement of this.retirements) retirements.add(retirement);
      const settled = await Promise.allSettled([...retirements]);
      const errors = settled
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => result.reason);
      const bodies = [...this.components.values()].map((body) => ({ body, config: body.configuration }));
      await finishPlanningWaterCleanup(
        [
          () => this.system.dispose(),
          ...bodies.flatMap(({ body, config }) =>
            this.options.readBody
              ? config?.look && this.ownedLookResources.has(config.look)
                ? [() => config.look!.destroy()]
                : []
              : [
                  () => body.dispose(),
                  ...(config
                    ? [config.asset, config.quality, ...(config.look ? [config.look] : [])].map(
                        (resource) => () => resource.destroy()
                      )
                    : [])
                ]
          ),
          () => this.componentRoot.destroy()
        ],
        "Planning Water shutdown cleanup failed",
        errors
      );
    })().finally(() => {
      this.components.clear();
      this.publishedRequests.clear();
      this.requestCache.clear();
      this.requestInputs = undefined;
      this.activeIds.clear();
    });
    return this.destroyPromise;
  }

  private async requests(
    plan: IslandPlan,
    update?: PlanningWaterUpdate,
    signal?: AbortSignal
  ): Promise<WaterSceneBodyRequest[]> {
    const { engine, camera } = this.options;
    // Plan objects can receive new authoring or a newly adopted terrain. Compare
    // exact source values plus the owned bed snapshot, not just plan identity.
    const waterRelevantResources = plan.authoredResources?.filter(
      (r) =>
        r.resourceType !== "vegetation-brush" &&
        r.resourceType !== "vegetation-color" &&
        r.resourceType !== "tree-variation" &&
        r.resourceType !== "object-removal"
    );
    const inputs = {
      bed: planningHeightmap(plan),
      source: hashCanonicalKey(
        JSON.stringify([
          plan.parameters,
          plan.waters,
          waterRelevantResources,
          plan.planning?.profiles,
          plan.land,
          plan.islands
        ])
      )
    };
    const unchangedPlan = this.requestInputs?.bed === inputs.bed && this.requestInputs.source === inputs.source;
    const oceanRequest = (): WaterSceneBodyRequest => {
      const prepared = compilePlanningOcean(plan);
      const descriptor = { schemaVersion: 2 as const, id: prepared.data.sourceId, config: prepared.data.config };
      const authoring = this.host.registerAuthoring((assets) => registerOceanAuthoring(assets, descriptor.config));
      const asset = createImmutableWaterSnapshot(
        createWaterBodyAsset({
          id: "planning-ocean-asset:" + prepared.sourceHash,
          kind: "ocean",
          representation: { domain: "world-space-ocean", macroSurface: "gerstner" },
          representationData: prepared,
          representationDataHash: prepared.compileKey,
          sourceHash: prepared.sourceHash,
          source: {
            schemaVersion: WaterBodySourceSchemaVersion.V1,
            kind: WaterBodySourceKind.OceanNearshore,
            capabilities: { localBathymetry: true, shoreSdf: true, current: false },
            descriptor
          }
        })
      );
      return {
        bodyId: "planning-ocean",
        asset,
        instance: createWaterBodyInstance({
          id: "planning-ocean",
          assetId: asset.id,
          ...authoring,
          lookPresetId: authoring.lookPresetId,
          transform: { position: [0, 0, 0], yawDegrees: 0, scaleXZ: [1, 1] },
          priority: 0,
          visible: this.oceanVisible,
          interaction: { query: true, buoyancy: false, wake: false },
          representationState: planningOceanRepresentation(plan)
        }),
        bodyOrigin: [0, 0],
        canonicalDescriptorHash: asset.sourceHash,
        createRuntimeContext: makeOceanRuntimeContextFactory(engine, camera)
      };
    };
    const requests: WaterSceneBodyRequest[] = [];
    if (plan.parameters.landMode === "continuous") {
      this.oceanRequest = undefined;
    } else {
      const ocean = update || unchangedPlan ? this.oceanRequest : oceanRequest();
      if (!ocean) throw new Error("Water edit has no published ocean base");
      this.oceanRequest = ocean;
    }
    const dependencies = new Map(
      plan.waters.map((water) => [
        water.id,
        (update && water.id !== update.bodyId) || (!update && unchangedPlan)
          ? (this.requestCache.get(water.id)?.dependency ?? "")
          : planningWaterDependency(plan, water)
      ])
    );
    const changed = new Set(
      [...dependencies]
        .filter(
          ([id, dependency]) =>
            (!update || (update.surface && id === update.bodyId)) &&
            this.requestCache.get(id)?.dependency !== dependency
        )
        .map(([id]) => id)
    );
    for (const id of changed) this.requestCache.delete(id);
    const riverDescriptors = changed.size ? planningRiverDescriptors(plan, changed) : [];
    // During initial boot (no active water bodies yet, behind the opaque loading screen),
    // hash synchronously to avoid 2ms MessageChannel macrotask yields that defer
    // RiverCompileWorker behind terrain/solids/building main-thread work.
    const initialStartup = this.components.size === 0 && !update;
    const riverAssets = initialStartup
      ? riverDescriptors.map((river) =>
          createImmutableWaterSnapshot(createRiverWaterBodyAsset(river, "planning-river-asset:" + river.id))
        )
      : await Promise.all(
          riverDescriptors.map((river) =>
            createRiverWaterBodyAssetAsync(river, "planning-river-asset:" + river.id, signal).then((asset) =>
              createImmutableWaterSnapshot(asset)
            )
          )
        );
    for (let i = 0; i < riverDescriptors.length; i++) {
      const river = riverDescriptors[i]!;
      const asset = riverAssets[i]!;
      const points = river.segments.flatMap((segment) => segment.curve.points);
      const reach = (point: (typeof points)[number]) => (point.width ?? river.defaults.shape.width) / 2;
      requests.push({
        bodyId: river.id,
        asset,
        instance: createRiverWaterBodyInstance({
          id: river.id,
          assetId: asset.id,
          lookPresetId: waterPresentation.riverLookId,
          qualityPlanId: riverQualityPlanIdForQuality(river.defaults.quality.material.level),
          visible: this.riversVisible,
          priority: 12
        }),
        bodyOrigin: [0, 0],
        logicalBounds: {
          minX: points.reduce((min, p) => Math.min(min, p.position[0] - reach(p)), Infinity),
          minZ: points.reduce((min, p) => Math.min(min, p.position[2] - reach(p)), Infinity),
          maxX: points.reduce((max, p) => Math.max(max, p.position[0] + reach(p)), -Infinity),
          maxZ: points.reduce((max, p) => Math.max(max, p.position[2] + reach(p)), -Infinity)
        },
        canonicalDescriptorHash: asset.sourceHash,
        createRuntimeContext: makeRiverRuntimeContextFactory(engine)
      });
    }
    if (changed.size) {
      const lakeRequests = planningLakeRequests(plan, this.host, engine, this.riversVisible, changed);
      const templateId = plan.parameters.worldTemplate?.id;
      const templateWaters = templateId ? WORLD_TEMPLATE_ART[templateId]?.water : undefined;
      const isOilPaint = templateId === "oil-paint";
      const registerTemplateLakeLook = (
        bodyId: string,
        authoredColor: SeedWorldWaterColorRgb,
        depthMeters: number
      ): string | undefined => {
        const lookId = `${LAKE_WATER_LOOK_PRESET_ID}:${templateId}:${bodyId}`;
        const baseSnapshot = this.host.assets.getLookAuthoringSnapshot(LAKE_WATER_LOOK_PRESET_ID);
        if (!baseSnapshot) return undefined;
        const tinted = withSeedWorldWaterColor(baseSnapshot, authoredColor);
        const appearanceAsset = tinted.appearance.appearance;
        const depthResponse =
          appearanceAsset.depthResponse && "distanceMeters" in appearanceAsset.depthResponse
            ? { ...appearanceAsset.depthResponse, distanceMeters: depthMeters }
            : appearanceAsset.depthResponse;
        const opticsProfile = isOilPaint
          ? {
              ...tinted.optics.profile,
              ...OIL_PAINT_LAKE_OPTICS_PROFILE
            }
          : {
              ...tinted.optics.profile,
              absorptionCoefficient: [1.75, 0.16, 0.3] as const,
              scatteringCoefficient: 0.48,
              scatteringColor: [0.05, 0.72, 0.58] as const,
              maximumSurfaceOpticalDistance: 2.2,
              reflectionIntensity: 0.62,
              refractionStrength: 0.03
            };
        const appearanceId = `${lookId}:appearance`;
        const opticsId = `${lookId}:optics`;
        this.host.registerAuthoringOnce(
          lookId,
          hashRiverStableValue([authoredColor, depthMeters, isOilPaint ? "oil-paint-swirl-uastc-v6" : "default"]),
          (registry) => {
            if (isOilPaint) {
              if (!registry.getResource(OIL_PAINT_WATER_SWIRL_NORMAL_RESOURCE.id)) {
                registry.registerResource(OIL_PAINT_WATER_SWIRL_NORMAL_RESOURCE);
              }
              if (!registry.getResource(OIL_PAINT_WATER_SWIRL_COLOR_RESOURCE.id)) {
                registry.registerResource(OIL_PAINT_WATER_SWIRL_COLOR_RESOURCE);
              }
            }
            registry.registerAppearancePreset({
              ...tinted.appearance,
              id: appearanceId,
              appearance: isOilPaint
                ? createOilPaintLakeAppearanceAsset(appearanceAsset, `${appearanceId}:asset`, depthMeters)
                : { ...appearanceAsset, id: `${appearanceId}:asset`, depthResponse }
            });
            registry.registerOpticsPreset({
              ...tinted.optics,
              id: opticsId,
              caustics: isOilPaint ? true : tinted.optics.caustics,
              profile: opticsProfile
            });
            registry.registerLookPreset({
              ...tinted.look,
              id: lookId,
              appearanceAssetId: `${appearanceId}:asset`,
              opticalProfileId: opticsId
            });
          }
        );
        return lookId;
      };
      requests.push(
        ...lakeRequests.map((lakeRequest) => {
          const pool =
            templateWaters?.find((entry) => lakeRequest.bodyId.endsWith(`:${entry.id}`)) ??
            (isOilPaint ? templateWaters?.[0] : undefined);
          const authoredColor =
            (pool?.color as SeedWorldWaterColorRgb | undefined) ?? (isOilPaint ? ([38, 92, 114] as const) : undefined);
          if (!authoredColor) return lakeRequest;
          const lookId = registerTemplateLakeLook(lakeRequest.bodyId, authoredColor, pool?.depthTintDistanceM ?? 0.65);
          if (!lookId) return lakeRequest;
          return { ...lakeRequest, instance: { ...lakeRequest.instance, lookPresetId: lookId } };
        })
      );
      for (const { id, asset } of planningLakeAssets(plan, changed)) {
        const authoring = this.host.registerAuthoring(registerSeedWorldAuthoredBasinAuthoringV1);
        const pool =
          templateWaters?.find((entry) => id.endsWith(`:${entry.id}`)) ??
          (isOilPaint ? templateWaters?.[0] : undefined);
        const oilLookId = isOilPaint
          ? registerTemplateLakeLook(
              id,
              (pool?.color as SeedWorldWaterColorRgb | undefined) ?? ([38, 92, 114] as const),
              pool?.depthTintDistanceM ?? 0.45
            )
          : undefined;
        requests.push({
          bodyId: id,
          asset,
          instance: createWaterBodyInstance({
            id,
            assetId: asset.id,
            ...authoring,
            ...(oilLookId ? { lookPresetId: oilLookId } : {}),
            transform: { position: [0, 0, 0], yawDegrees: 0, scaleXZ: [1, 1] },
            visible: this.riversVisible,
            priority: 14,
            interaction: { query: true, buoyancy: false, wake: false }
          }),
          canonicalDescriptorHash: asset.sourceHash,
          createRuntimeContext: makeLakeRuntimeContextFactory(engine)
        });
      }
    }
    for (const request of requests)
      if (dependencies.has(request.bodyId))
        this.requestCache.set(request.bodyId, {
          dependency: dependencies.get(request.bodyId)!,
          request,
          baseLookId: request.asset.kind === "river" ? waterPresentation.riverLookId : request.instance.lookPresetId
        });
    for (const id of this.requestCache.keys()) if (!dependencies.has(id)) this.requestCache.delete(id);
    // Partial edits do not establish that every cached body's source was checked.
    this.requestInputs = update ? undefined : inputs;
    // Presentation is per publication. Retain each physical request and its original preset,
    // including when undo removes a colour override or the basin is temporarily dry.
    return [
      ...(this.oceanRequest ? [this.oceanRequest] : []),
      ...plan.waters.flatMap((water) => {
        const cached = this.requestCache.get(water.id);
        if (!cached) return [];
        const request = {
          ...cached.request,
          instance: {
            ...cached.request.instance,
            visible: this.riversVisible,
            lookPresetId: cached.baseLookId
          }
        };
        this.requestCache.set(water.id, { ...cached, request });
        return [request];
      })
    ];
  }
}

class PlanningWaterPickBatch extends SeedWorldArrayPickBatch {
  private readonly state = new WaterSurfacePickingState();
  constructor(
    renderer: MeshRenderer,
    readonly bodyId: string,
    readonly kind: string,
    sourceId?: string
  ) {
    super(renderer);
    this.count = 1;
    this.id = sourceId ?? `natural:${kind}:${bodyId}`;
  }
  prepare(): void {
    this.state.prepare(this.renderer.getMaterials());
  }
  restore(): void {
    this.state.restore();
  }
}
