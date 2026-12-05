import { linkAbortSignals } from "@galacean/engine-project/async/link-abort-signals";
import { WorldLayer } from "@galacean/engine-project/rendering/WorldLayer";
import { RiverCompileWorkerClient } from "../runtime/river/RiverCompileWorkerClient";
import { isWaterBuiltinShader } from "./WaterBuiltinShaders";
import { Camera, ignoreClone, Script, type Entity, type Scene } from "@galacean/engine-core";
import { Vector3 } from "@galacean/engine-math";
import { createWaterBodyAsset } from "../authoring/body/WaterBodyAsset";
import { createWaterBodyInstance } from "../authoring/body/WaterBodyInstance";
import { sampleRiverDrop } from "../authoring/river/RiverDrop";
import { createLakeNormalResourceFactory } from "../resources/lake/LakeNormalRuntimeResource";
import { createFarmlandsWaterResourceFactories } from "../resources/river/FarmlandsWaterRuntimeResources";
import {
  compileWaterPlanarTransform,
  waterLocalPointToWorld,
  waterWorldPointToLocal
} from "../runtime/body/WaterPlanarTransform";
import { HeightfieldWaterBackend } from "../runtime/heightfield/HeightfieldWaterBackend";
import type { WaterEnvironmentReflectionProviderHandle, WaterEnvironmentReflectionSource } from "../runtime/index";
import { describeOceanTextures, type OceanTextures } from "../runtime/ocean/OceanTextures";
import { OceanTextureLibrary } from "../runtime/ocean/OceanTextureLibrary";
import { OceanWaterBackend } from "../runtime/ocean/OceanWaterBackend";
import { createWaterSurfaceSample } from "../runtime/query/WaterSurfaceProvider";
import { RiverWaterBackend } from "../runtime/river/RiverWaterBackend";
import type {
  PreparedWaterSceneBodySetTransaction,
  PublishedWaterSceneBodySet,
  WaterSceneBodySetTransaction,
  WaterSceneRuntimeHostOptions
} from "../runtime/scene/WaterSceneRuntimeHost";
import { WaterSceneRuntimeHost } from "../runtime/scene/WaterSceneRuntimeHost";
import { createWaterSpatialFieldSample, WaterSpatialFieldChannel } from "../runtime/spatial/WaterSpatialFieldProvider";
import { resolveWaterMaterialProfile, validateWaterWorldTransform } from "./WaterAuthoring";
import {
  freezeConfiguration,
  nativeWaterOwners,
  WaterBodyComponent,
  type PreparedWaterBodyConfiguration,
  type WaterBodyConfiguration
} from "./WaterBodyComponent";
import { compileNativeWaterConnections } from "./WaterConnections";
import {
  WATER_MATERIAL_TEXTURE_SLOTS,
  prepareWaterMaterial,
  waterMaterialFactories,
  waterMaterialKey
} from "./WaterMaterial";
import { installLook, scopedLook } from "./WaterResources";
import {
  WaterDevelopmentRelay,
  WaterRuntimeDrafts,
  type WaterRuntimeControl,
  type WaterRuntimeState
} from "./WaterRuntimeControl";

export interface WaterBatchUpdate {
  readonly body: WaterBodyComponent;
  readonly configuration: Readonly<WaterBodyConfiguration>;
}
export interface PreparedNativeWaterBatch {
  readonly shaderWarmupRoots: readonly Entity[];
  commit(): PublishedWaterSceneBodySet;
  rollback(): Promise<void>;
}

/** Host-specific initialization and latest accepted publication; neither callback owns the global gate. */
export interface WaterRuntimeIntegration {
  initialize?(host: WaterSceneRuntimeHost): void;
  beforeUnload?(): Promise<void>;
  afterUnload?(): Promise<void>;
  restore?(): Promise<void>;
  isCurrent?(): boolean;
}

function runtimeErrorMessage(error: unknown): string {
  return error instanceof AggregateError
    ? `${error.message}: ${error.errors.map(runtimeErrorMessage).join("; ")}`
    : error instanceof Error
      ? error.message
      : String(error);
}

interface WaterBatchRenderRoots {
  roots?: Entity[];
}

// Published body requests can outlive their preparation. Construct this callback
// outside stageBody/prepareBatch so it cannot retain their transaction scopes.
function nativeWaterRuntimeContext(
  system: WaterSystem,
  textures: Readonly<OceanTextures> | Promise<Readonly<OceanTextures>> | undefined,
  capture?: WaterBatchRenderRoots,
  surfaceShader?: import("@galacean/engine-core").Shader
) {
  return (root: Entity) => {
    capture?.roots?.push(root);
    return {
      engine: system.engine,
      root,
      textures,
      surfaceShader,
      cameraPositionProvider: () => system.camera!.entity.transform.worldPosition,
      sceneFogEnabled: false
    };
  };
}

/** One Scene owner, reusing the existing transactional host and three backends. */
export class WaterSystem extends Script implements WaterRuntimeControl {
  private _authoringDepth = 0;
  private _authoringBodies = new Set<WaterBodyComponent>();
  private _authoringDirty = false;
  private _authoringTask?: Promise<void>;
  private _authoringAbort?: AbortController;
  private _authoringKeys = new Map<WaterBodyComponent, string>();
  private _authoringDetaches = new Map<WaterBodyComponent, { resolve(): void; promise: Promise<void> }>();

  /** Public host transaction barrier. Finish installs one complete multi-body candidate. */
  beginInputUpdate(): void {
    this.assertLive();
    this._authoringDepth++;
    this._authoringAbort?.abort();
  }
  endInputUpdate(accept = true, flush = true): void {
    if (this._authoringDepth === 0) throw new Error("CONFLICT: Water input update was not started.");
    this._authoringDepth--;
    if (!accept) {
      this._authoringDirty = false;
      this._authoringAbort?.abort();
    }
    if (flush && !this._authoringDepth) void this.flushAuthoring().catch(() => {});
  }
  requestAuthoringUpdate(body: WaterBodyComponent): Promise<void> {
    if (body._readAuthoring()?.terrain.mode === "host") return Promise.resolve();
    this.assertLive();
    this._authoringBodies.add(body);
    this._authoringDirty = true;
    this._authoringAbort?.abort();
    return this._authoringDepth ? Promise.resolve() : this.flushAuthoring();
  }
  flushAuthoring(): Promise<void> {
    if (this._authoringTask) return this._authoringTask;
    const task = Promise.resolve()
      .then(async () => {
        while (this._authoringDirty && !this._authoringDepth && !this._disposed) {
          this._authoringDirty = false;
          const pending = (this._authoringAbort = new AbortController());
          let prepared: PreparedNativeWaterBatch | undefined;
          try {
            const updates: WaterBatchUpdate[] = [];
            const keys = new Map<WaterBodyComponent, string>();
            for (const body of this._authoringBodies) {
              if (body.destroyed || body.pendingDestroy || body.entity.scene !== this.entity.scene) {
                this._authoringBodies.delete(body);
                this._authoringKeys.delete(body);
                continue;
              }
              if (body._readAuthoring()) {
                const key = body._authoringKey();
                if (this._authoringKeys.get(body) === key) {
                  body._clearAuthoringError();
                  continue;
                }
                updates.push({ body, configuration: body._compileAuthoring() });
                keys.set(body, key);
              }
            }
            const replacing = new Set(updates.map(({ body }) => body.waterId));
            const removals = [...this._authoringDetaches.keys()].filter(
              (body) =>
                !replacing.has(body.waterId) &&
                (body.destroyed || body.pendingDestroy || body.entity.scene !== this.entity.scene) &&
                this._bodies.get(body.waterId) === body
            );
            if (!updates.length && !removals.length) {
              for (const [body, detach] of this._authoringDetaches) {
                this._authoringDetaches.delete(body);
                detach.resolve();
              }
              continue;
            }
            prepared = await this.prepareBatch(updates, pending.signal, removals);
            pending.signal.throwIfAborted();
            await prepared.commit().retiredCleanup;
            for (const [body, key] of keys) this._authoringKeys.set(body, key);
            for (const [body, detach] of this._authoringDetaches) {
              this._authoringDetaches.delete(body);
              detach.resolve();
            }
          } catch (error) {
            await prepared?.rollback();
            if (!pending.signal.aborted || !this._authoringDirty) throw error;
          } finally {
            for (const body of this._authoringBodies) body._releaseAuthoringAssets();
            if (this._authoringAbort === pending) this._authoringAbort = undefined;
          }
        }
      })
      .finally(() => {
        if (this._authoringTask === task) this._authoringTask = undefined;
      });
    this._authoringTask = task;
    void task.catch(() => {});
    return task;
  }
  readonly developmentTargets = new WaterDevelopmentRelay();
  private readonly _runtimeDrafts = new WaterRuntimeDrafts();
  private readonly _runtimeObservers = new Set<(state: Readonly<WaterRuntimeState>) => void>();
  private _runtimeState: Readonly<WaterRuntimeState> = Object.freeze({
    requestedEnabled: true,
    effectiveEnabled: true,
    phase: "enabled"
  });
  private _runtimeIntegration?: WaterRuntimeIntegration;
  private _runtimeTail: Promise<unknown> = Promise.resolve();
  private _runtimeGeneration = 0;
  private _runtimeInitialized = false;
  get runtimeState(): Readonly<WaterRuntimeState> {
    return this._runtimeState;
  }
  /** Non-allocating access for disabled queries and diagnostics. */
  get activeRuntimeHost(): WaterSceneRuntimeHost | undefined {
    return this._host;
  }
  /** Resolve a generated render descendant to its current author component without exposing backend state. */
  resolveRenderOwner(entity: Entity): WaterBodyComponent | undefined {
    if (this._disposed || !this.enabled || !this.entity.isActiveInHierarchy || !this._runtimeState.effectiveEnabled)
      return undefined;
    const id = this._host?.resolveRenderBodyId(entity);
    const body = id === undefined ? undefined : this._bodies.get(id);
    return body && !body.destroyed && !body.pendingDestroy && body.enabled && body.entity.isActiveInHierarchy
      ? body
      : undefined;
  }
  get activeEnvironment(): WaterEnvironmentReflectionProviderHandle | undefined {
    return this._environment;
  }
  observeRuntimeState(observer: (state: Readonly<WaterRuntimeState>) => void): () => void {
    this._runtimeObservers.add(observer);
    observer(this._runtimeState);
    return () => {
      this._runtimeObservers.delete(observer);
    };
  }
  private setRuntimeState(state: WaterRuntimeState): void {
    this._runtimeState = Object.freeze(state);
    for (const observer of this._runtimeObservers) {
      try {
        observer(this._runtimeState);
      } catch (error) {
        console.error("[water] Runtime observer failed", error);
      }
    }
  }

  /** Unloads all Water-owned runtime resources; authoring and the Scene itself remain intact. */
  setRuntimeEnabled(enabled: boolean): Promise<void> {
    this.assertLive();
    if (typeof enabled !== "boolean") return Promise.reject(new TypeError("Water runtime enablement must be boolean."));
    if (this._runtimeState.requestedEnabled === enabled && this._runtimeState.phase !== "error") {
      return this._runtimeTail.then(() => {});
    }
    const generation = ++this._runtimeGeneration;
    const withdrawalErrors: unknown[] = [];
    if (!enabled) {
      try {
        if (this._runtimeState.effectiveEnabled)
          this._runtimeDrafts.capture(
            this._host?.loader,
            (id) => {
              const config = this._bodies.get(id)?.configuration;
              return config ? scopedLook(config.look, config.material, config.quality.data) : undefined;
            },
            (target) =>
              this._presentationVisibility.get(target.bodyKind) === false
                ? (this._bodyPresentationVisibility.get(target.bodyId) ??
                  this._bodies.get(target.bodyId)?.configuration?.visible ??
                  true)
                : target.handle.visible
          );
      } catch (error) {
        withdrawalErrors.push(error);
      }
      this.developmentTargets.bind();
      this._activation.abort();
      if (this._runtimeRoot) this._runtimeRoot.isActive = false;
    }
    this.setRuntimeState({
      requestedEnabled: enabled,
      effectiveEnabled: false,
      phase: enabled ? "enabling" : "disabling"
    });
    if (!enabled) {
      try {
        this._host?.withdrawRuntime();
      } catch (error) {
        withdrawalErrors.push(error);
      }
    }
    const task = this._runtimeTail
      .catch(() => {})
      .then(async () => {
        try {
          if (this._disposed) return;
          if (!enabled) {
            await this.unloadRuntime(withdrawalErrors);
          } else {
            if (generation !== this._runtimeGeneration) return;
            // A failed unload retains owners for retry. Never reuse its withdrawn Host.
            if (this._host || this._lookTextures || this._runtimeRoot) {
              await this._runtimeIntegration?.beforeUnload?.();
              await this._tail;
              await this.releaseRuntime();
              await this._runtimeIntegration?.afterUnload?.();
            }
            this._activation = new AbortController();
            const host = this.host();
            if (this._runtimeRoot) this._runtimeRoot.isActive = false;
            if (!this._runtimeIntegration?.restore) {
              const updates = this.bodies
                .filter((body) => body.configuration)
                .map((body) => ({ body, configuration: body.configuration! }));
              if (updates.length) {
                const prepared = await this.prepareBatch(updates, this._activation.signal);
                await prepared.commit().retiredCleanup;
              }
            }
            do {
              this._activation.signal.throwIfAborted();
              await this._runtimeIntegration?.restore?.();
              await this._runtimeDrafts.restore(host.loader, this._activation.signal);
            } while (this._runtimeIntegration?.isCurrent?.() === false);
            this._activation.signal.throwIfAborted();
            if (generation !== this._runtimeGeneration || this._disposed) return;
            for (const [kind, visible] of this._presentationVisibility)
              if (!visible) host.setVisible(false, kind as "river" | "lake" | "ocean");
            if (this._runtimeRoot) this._runtimeRoot.isActive = true;
          }
          if (generation !== this._runtimeGeneration || this._disposed) return;
          this.setRuntimeState({
            requestedEnabled: enabled,
            effectiveEnabled: enabled,
            phase: enabled ? "enabled" : "disabled"
          });
          if (enabled) this.developmentTargets.bind(this._host?.loader);
        } catch (error) {
          if (enabled) {
            this._activation.abort();
            try {
              await this.releaseRuntime();
              await this._runtimeIntegration?.afterUnload?.();
            } catch (cleanupError) {
              error = new AggregateError([error, cleanupError], "Water enablement cleanup failed.");
            }
          }
          if (generation === this._runtimeGeneration && !this._disposed)
            this.setRuntimeState({
              requestedEnabled: enabled,
              effectiveEnabled: false,
              phase: "error",
              error: runtimeErrorMessage(error),
              residualResources: this.describeRuntimeResidue()
            });
          throw error;
        }
      });
    this._runtimeTail = task;
    return task;
  }
  private _presentationVisibility = new Map<string, boolean>();
  private describeRuntimeResidue(): string {
    const facts: string[] = [];
    if (this._host) {
      facts.push("Host retained / Host 保留待清理");
    }
    if (this._lookTextures) facts.push("Ocean Look texture owner retained / Ocean Look 纹理引用保留待清理");
    if (this._runtimeRoot && !this._runtimeRoot.destroyed) facts.push("Runtime root retained / 运行实体保留");
    return facts.join("; ") || "Native runtime released; host cleanup incomplete / 原生运行资源已释放，宿主清理未完成";
  }
  private _bodyPresentationVisibility = new Map<string, boolean>();
  /** View-layer visibility is distinct from authored per-body visibility and query participation. */
  setPresentationVisible(kind: "river" | "lake" | "ocean", visible: boolean): void {
    this.assertLive();
    if (!this._runtimeState.effectiveEnabled) {
      this._presentationVisibility.set(kind, visible);
      return;
    }
    const changed: Array<{
      handle: NonNullable<ReturnType<WaterSceneRuntimeHost["getBodyHandle"]>>;
      visible: boolean;
    }> = [];
    try {
      for (const body of this.bodies) {
        const config = body.configuration,
          handle = this._host?.getBodyHandle(body.waterId);
        if (config?.asset.kind !== kind || !handle?.active) continue;
        changed.push({ handle, visible: handle.instance?.visible ?? true });
        if (this._presentationVisibility.get(kind) !== false)
          this._bodyPresentationVisibility.set(body.waterId, handle.visible);
        handle.setVisible(visible && (this._bodyPresentationVisibility.get(body.waterId) ?? config.visible ?? true));
      }
      this._presentationVisibility.set(kind, visible);
    } catch (error) {
      for (const previous of changed.reverse()) previous.handle.setVisible(previous.visible);
      throw error;
    }
  }
  private _camera?: Camera;
  private _runtimeOptions: Omit<WaterSceneRuntimeHostOptions, "engine" | "scene" | "camera" | "root"> = {};
  /** Host integration tuning must be supplied before the first publication. */
  private _environmentSource?: WaterEnvironmentReflectionSource;
  private _environment?: WaterEnvironmentReflectionProviderHandle;
  get environment(): WaterEnvironmentReflectionProviderHandle {
    this.host();
    return this._environment!;
  }
  configureRuntime(
    options: typeof this._runtimeOptions,
    environment?: WaterEnvironmentReflectionSource,
    integration?: WaterRuntimeIntegration
  ): void {
    if (this._host || this._runtimeInitialized) throw new Error("CONFLICT: Water runtime is already initialized.");
    this._runtimeOptions = { ...options };
    this._environmentSource = environment;
    this._runtimeIntegration = integration;
  }
  /** @internal Host adapters use this owner; never create a parallel scene runtime. */
  get runtimeHost(): WaterSceneRuntimeHost {
    return this.host();
  }

  get camera(): Camera | undefined {
    return this._camera;
  }
  set camera(camera: Camera | undefined) {
    if ((this._host || this._runtimeInitialized) && camera !== this._camera)
      throw new Error("NOT_SUPPORTED: Recreate WaterSystem to change its bound Camera.");
    this._camera = camera;
  }
  private _ocean = new OceanWaterBackend();
  private _host?: WaterSceneRuntimeHost;
  private _runtimeRoot?: Entity;
  private _bodies = new Map<string, WaterBodyComponent>();
  private _tail: Promise<void> = Promise.resolve();
  private _lookTextures?: Promise<OceanTextureLibrary>;
  private _disposed = false;
  private _scene?: Scene;
  private _revision = 0;
  private _disposeTask?: Promise<void>;
  private _lifetime = new AbortController();
  private _activation = new AbortController();
  private _updateDeltaSeconds = 0;
  private readonly _updateBody = (body: WaterBodyComponent): void => {
    if (this._host?.getBodyHandle(body.waterId)?.active)
      this._ocean.updateRuntime(body.waterId, this._updateDeltaSeconds);
  };

  get revision(): number {
    return this._revision;
  }
  get bodies(): readonly WaterBodyComponent[] {
    this.reconcileMembership();
    return [...this._bodies.values()].filter(
      (b) => !b.destroyed && !b.pendingDestroy && b.entity.scene === this.entity.scene
    );
  }
  get ready(): Promise<void> {
    return this._tail.then(() => {});
  }
  /** Active committed water render roots whose inactive LOD/far-only subtrees still require deferred shader warmup. */
  get shaderWarmupRoots(): readonly Entity[] {
    return this._disposed || !this._host ? [] : this._host.shaderWarmupRoots;
  }

  override onEnable(): void {
    const scene = this.entity.scene!;
    if (this._scene && this._scene !== scene)
      throw new Error("NOT_SUPPORTED: Recreate WaterSystem when moving to another Scene.");
    if (nativeWaterOwners.has(scene) && nativeWaterOwners.get(scene) !== this)
      throw new Error("CONFLICT: A Scene can have only one WaterSystem.");
    this._scene = scene;
    nativeWaterOwners.set(scene, this);
    this._activation = new AbortController();
    for (const body of this.bodies)
      if (body.enabled && body.entity.isActiveInHierarchy) void body.refresh().catch(() => {});
  }
  override onDisable(): void {
    this._activation.abort();
    for (const body of this.bodies) {
      this.withdraw(body);
      void this.detach(body).catch(() => {});
    }
  }
  override onUpdate(deltaSeconds: number): void {
    if (!this._runtimeState.effectiveEnabled) return;
    // Discovery is an authoring operation; never traverse the Scene in the frame loop.
    this._updateDeltaSeconds = deltaSeconds;
    this._bodies.forEach(this._updateBody);
  }
  override onDestroy(): void {
    void this.dispose().catch(() => {});
  }

  /** Membership persists while disabled; runtime publication remains transactional. */
  register(body: WaterBodyComponent): void {
    this.assertLive();
    if (body.entity.scene !== this.entity.scene)
      throw new Error("INVALID_ARGUMENT: Water component belongs to another Scene.");
    const existing = this._bodies.get(body.waterId);
    if (existing && existing !== body) throw new Error("CONFLICT: Duplicate Water identity.");
    this._bodies.set(body.waterId, body);
  }

  async publish(
    body: WaterBodyComponent,
    config: Readonly<WaterBodyConfiguration>,
    requestSignal: AbortSignal
  ): Promise<number> {
    const { signal, dispose } = linkAbortSignals(
      requestSignal,
      this._lifetime.signal,
      this._runtimeState.requestedEnabled && this.enabled && this.entity.isActiveInHierarchy
        ? this._activation.signal
        : undefined
    );
    return this.enqueue(async () => {
      this.assertLive();
      signal.throwIfAborted();
      if (body.entity.scene !== this.entity.scene)
        throw new Error("INVALID_ARGUMENT: Water component belongs to another Scene.");
      const existing = this._bodies.get(body.waterId);
      if (existing && existing !== body) throw new Error("CONFLICT: Duplicate Water identity.");
      if (!body.waterId) throw new Error("INVALID_ARGUMENT: Water identity is required.");
      this.validateOceanSet([{ body, configuration: config }]);
      if (!this._runtimeState.requestedEnabled) {
        this._bodies.set(body.waterId, body);
        return ++this._revision;
      }
      const transaction = this.host().beginBodySetTransaction();
      let prepared: PreparedWaterSceneBodySetTransaction | undefined;
      try {
        await this.stageBody(body, config, transaction, signal);
        prepared = await transaction.prepare(signal);
        signal.throwIfAborted();
        this.assertLive();
        const published = prepared.commit();
        this._bodies.set(body.waterId, body);
        this._runtimeDrafts.acceptBaseline(this._host?.loader, new Set([body.waterId]), () => config.visible ?? true);
        this._revision++;
        // Retirement is owned and joined by Host.destroy, not part of mutation success.
        void published.retiredCleanup.catch(() => {});
        return this._revision;
      } catch (error) {
        await (prepared ?? transaction).rollback();
        throw error;
      }
    }).finally(dispose);
  }

  private async prepareStagedBody(
    body: WaterBodyComponent,
    config: Readonly<WaterBodyConfiguration>,
    signal: AbortSignal,
    renderRoots?: WaterBatchRenderRoots
  ): Promise<
    | { kind: "stage"; request: Parameters<WaterSceneBodySetTransaction["stage"]>[0] }
    | { kind: "remove"; bodyId: string }
  > {
    const t = body.entity.transform,
      p = t.worldPosition,
      q = t.worldRotationQuaternion,
      scale = t.lossyWorldScale;
    validateWaterWorldTransform(config.asset.kind as "lake" | "river" | "ocean", false, {
      position: [p.x, p.y, p.z],
      rotationQuaternion: [q.x, q.y, q.z, q.w],
      scale: [scale.x, scale.y, scale.z]
    });
    const host = this.host();
    if (config.material) {
      resolveWaterMaterialProfile(
        config.material.shaderData.getInt("material_WaterProfile"),
        config.material.shaderData.getInt("material_WaterRiverDrops"),
        config.asset.kind === "pool" ? "lake" : config.asset.kind
      );
      await prepareWaterMaterial(config.material, signal);
      for (const factory of waterMaterialFactories(config.material)) {
        host.ensureRuntimeResource(factory);
        host.registerAuthoringOnce(factory.descriptor.id, factory.descriptor.contentHash, (registry) =>
          registry.registerResource(factory.descriptor)
        );
      }
    }
    const source = config.asset.runtimeData();
    const asset = createWaterBodyAsset({ ...source, id: `native-body:${config.asset.contentHash}` });
    const look = scopedLook(config.look, config.material, config.quality.data);
    const quality = { ...config.quality.data, id: `native-quality:${config.quality.contentHash}` };
    host.registerAuthoringOnce(
      look.look.id,
      config.material ? waterMaterialKey(config.material)! : config.look!.contentHash,
      (registry) => installLook(registry, look)
    );
    host.registerAuthoringOnce(quality.id, config.quality.contentHash, (registry) =>
      registry.registerQualityPlan(quality)
    );
    const instance = createWaterBodyInstance({
      id: body.waterId,
      assetId: asset.id,
      lookPresetId: look.look.id,
      qualityPlanId: quality.id,
      transform:
        config.sourceSpace === "world"
          ? { position: [0, 0, 0], yawDegrees: 0, scaleXZ: [1, 1] }
          : {
              position: [p.x, p.y, p.z],
              yawDegrees: (Math.atan2(2 * q.w * q.y, 1 - 2 * q.y * q.y) * 180) / Math.PI,
              scaleXZ: [1, 1]
            },
      visible: (config.visible ?? true) && (this._presentationVisibility.get(source.kind) ?? true),
      priority: config.priority ?? (source.kind === "ocean" ? 0 : 10),
      interaction: config.interaction ?? { query: true, buoyancy: false, wake: false },
      representationState: config.representationState
    });
    if (!this._runtimeState.requestedEnabled) {
      return { kind: "remove", bodyId: body.waterId };
    }
    const shouldStage =
      body.enabled && body.entity.isActiveInHierarchy && this.enabled && this.entity.isActiveInHierarchy;
    let textures: Readonly<OceanTextures> | Promise<Readonly<OceanTextures>> | undefined;
    if (source.kind === "ocean" && shouldStage) {
      if (config.material)
        textures = describeOceanTextures(
          WATER_MATERIAL_TEXTURE_SLOTS.ocean.map(({ slot }) => config.material!.shaderData.getTexture(slot) ?? null)
        );
      else {
        this._lookTextures ??= OceanTextureLibrary.create(this.engine).catch((error) => {
          this._lookTextures = undefined;
          throw error;
        });
        // Attach side-channel rejection handlers so early abort / sibling failure before consumption
        // never emits UnhandledPromiseRejection, while actual awaiters still receive the original error.
        void this._lookTextures.catch(() => {});
        // Pass the in-flight Ocean texture promise directly into OceanWaterBackend.createRuntime so
        // transaction.prepare() launches RiverCompileWorker and HeightfieldWaterBackend concurrently.
        textures = this._lookTextures.then((library) => library.textures);
        void textures.catch(() => {});
      }
    }
    signal.throwIfAborted();
    if (shouldStage) {
      return {
        kind: "stage",
        request: {
          bodyId: body.waterId,
          asset,
          instance,
          // Built-ins are precompiled at full complexity. Lower tiers must retain the
          // backend shader compiled from the derived appearance, rather than overwrite it.
          createRuntimeContext: nativeWaterRuntimeContext(
            this,
            textures,
            renderRoots,
            config.material && (quality.surfaceShading === "high" || !isWaterBuiltinShader(config.material.shader))
              ? config.material.shader
              : undefined
          )
        }
      };
    }
    return { kind: "remove", bodyId: body.waterId };
  }

  private async stageBody(
    body: WaterBodyComponent,
    config: Readonly<WaterBodyConfiguration>,
    transaction: WaterSceneBodySetTransaction,
    signal: AbortSignal,
    renderRoots?: WaterBatchRenderRoots
  ): Promise<void> {
    const action = await this.prepareStagedBody(body, config, signal, renderRoots);
    if (action.kind === "stage") transaction.stage(action.request);
    else transaction.remove(action.bodyId);
  }

  private validateOceanSet(updates: readonly WaterBatchUpdate[], removals: readonly WaterBodyComponent[] = []): void {
    const replacements = new Map(updates.map((update) => [update.body, update.configuration]));
    const bodies = new Set([...this.bodies, ...replacements.keys()]);
    let oceans = 0;
    for (const body of bodies) {
      if (removals.includes(body)) continue;
      const config = replacements.get(body) ?? body.configuration;
      if (config?.asset.kind === "ocean" && body.enabled && body.entity.isActiveInHierarchy) oceans++;
    }
    if (oceans > 1) throw new Error("NOT_SUPPORTED: The current Ocean backend supports one active Ocean per Scene.");
  }

  /** Prepare native components together. Nothing becomes effective until the caller commits once. */
  prepareBatch(
    updates: readonly WaterBatchUpdate[],
    requestSignal?: AbortSignal,
    removals: readonly WaterBodyComponent[] = []
  ): Promise<PreparedNativeWaterBatch> {
    const removed = [...removals];
    const batch = updates.map(({ body, configuration }) => ({
      body,
      configuration: freezeConfiguration(configuration)
    }));
    return this.enqueue(async () => {
      this.assertLive();
      const runtimeGeneration = this._runtimeGeneration;
      const publishRuntime = this._runtimeState.requestedEnabled;
      const lifetime = this._lifetime.signal;
      const activation = publishRuntime ? this._activation.signal : undefined;
      lifetime.throwIfAborted();
      activation?.throwIfAborted();
      requestSignal?.throwIfAborted();
      const members = new Set<WaterBodyComponent>();
      const ids = new Set<string>();
      for (const { body } of batch) {
        if (body.destroyed || body.entity.scene !== this.entity.scene || members.has(body) || ids.has(body.waterId))
          throw new Error("INVALID_ARGUMENT: Batch requires unique live components in this Scene.");
        const existing = this._bodies.get(body.waterId);
        if (existing && existing !== body && !this._authoringDetaches.has(existing))
          throw new Error("CONFLICT: Duplicate Water identity.");
        members.add(body);
        ids.add(body.waterId);
      }
      for (const body of removed) {
        if (
          members.has(body) ||
          ids.has(body.waterId) ||
          !body.configuration ||
          this._bodies.get(body.waterId) !== body
        )
          throw new Error("INVALID_ARGUMENT: Removal requires a unique published component.");
        members.add(body);
        ids.add(body.waterId);
      }
      const configurations = new Map(
        this.bodies
          .filter(
            (body) =>
              body._readAuthoring() &&
              !removed.includes(body) &&
              !body.destroyed &&
              !body.pendingDestroy &&
              body.configuration
          )
          .map((body) => [body, body.configuration!])
      );
      for (const update of batch)
        if (update.body._readAuthoring()) configurations.set(update.body, update.configuration);
      for (const update of compileNativeWaterConnections(
        [...configurations].map(([body, configuration]) => ({ body, configuration }))
      )) {
        const existing = batch.find((entry) => entry.body === update.body);
        if (existing) existing.configuration = freezeConfiguration(update.configuration);
        else batch.push({ ...update, configuration: freezeConfiguration(update.configuration) });
      }
      this.validateOceanSet(batch, removed);
      const operation = linkAbortSignals(lifetime, activation, requestSignal);
      const signal = operation.signal;
      const candidates: Array<{ body: WaterBodyComponent; candidate: PreparedWaterBodyConfiguration }> = [];
      let prepared: PreparedWaterSceneBodySetTransaction | undefined;
      let transaction: WaterSceneBodySetTransaction | undefined;
      let finalized = false;
      let rollbackTask: Promise<void> | undefined;
      let combined = signal;
      let candidateScope: ReturnType<typeof linkAbortSignals> | undefined;
      const renderRoots: WaterBatchRenderRoots = { roots: [] };
      const releaseReferences = () => {
        candidateScope?.dispose();
        operation.dispose();
        // Clear the shared capture as well as its current contents: requests
        // reused by later activations must never repopulate a retired batch.
        if (renderRoots.roots) renderRoots.roots.length = 0;
        renderRoots.roots = undefined;
        for (const { body } of batch) body._releaseAuthoringAssets();
        candidates.length = 0;
        batch.length = 0;
        removed.length = 0;
        prepared = undefined;
        transaction = undefined;
      };
      const rollback = (error?: unknown): Promise<void> => {
        if (rollbackTask) return rollbackTask;
        if (finalized) return Promise.resolve();
        finalized = true;
        combined.removeEventListener("abort", aborted);
        for (const { candidate } of candidates) candidate.rollback(error);
        rollbackTask = ((prepared ?? transaction)?.rollback() ?? Promise.resolve()).finally(releaseReferences);
        return rollbackTask;
      };
      const aborted = () => {
        void rollback(combined.reason).catch(() => {});
      };
      try {
        for (const { body, configuration } of batch)
          candidates.push({ body, candidate: body._prepareConfiguration(this, configuration, signal) });
        for (const body of removed)
          if (!body.destroyed && !body.pendingDestroy)
            candidates.push({ body, candidate: body._prepareConfiguration(this, body.configuration!, signal) });
        candidateScope = linkAbortSignals(signal, ...candidates.map(({ candidate }) => candidate.signal));
        combined = candidateScope.signal;
        combined.addEventListener("abort", aborted, { once: true });
        combined.throwIfAborted();
        transaction = publishRuntime ? this.host().beginBodySetTransaction() : undefined;
        for (const body of removed) transaction?.remove(body.waterId);
        if (transaction) {
          const activeTransaction = transaction;
          const removedSet = new Set(removed);
          const toStage: Array<{ body: WaterBodyComponent; configuration: Readonly<WaterBodyConfiguration> }> = [];
          for (const { body, candidate } of candidates) {
            if (removedSet.has(body)) activeTransaction.remove(body.waterId);
            else toStage.push({ body, configuration: candidate.configuration });
          }
          const stagedActions = await Promise.all(
            toStage.map(({ body, configuration }) => this.prepareStagedBody(body, configuration, combined, renderRoots))
          );
          for (const action of stagedActions) {
            if (action.kind === "stage") activeTransaction.stage(action.request);
            else activeTransaction.remove(action.bodyId);
          }
        }
        try {
          prepared = await transaction?.prepare(combined);
        } catch (error) {
          if (combined.aborted) combined.throwIfAborted();
          throw error;
        }
        // Aborting while prepare awaited must also retire the newly returned candidate.
        if (finalized || combined.aborted) {
          try {
            await prepared?.rollback();
          } finally {
            releaseReferences();
          }
          combined.throwIfAborted();
          throw new Error("CANCELLED: Water batch discarded.");
        }
        return {
          get shaderWarmupRoots() {
            return finalized ? [] : Object.freeze([...new Set(renderRoots.roots ?? [])]);
          },
          commit: () => {
            try {
              this.assertLive();
              if (finalized) throw new Error("CONFLICT: Water batch is no longer active.");
              combined.throwIfAborted();
              if (
                runtimeGeneration !== this._runtimeGeneration ||
                publishRuntime !== this._runtimeState.requestedEnabled
              )
                throw new Error("CONFLICT: Water batch crossed a runtime enablement change.");
              for (const { body, candidate } of candidates) {
                candidate.check();
                const existing = this._bodies.get(body.waterId);
                if (existing && existing !== body && !this._authoringDetaches.has(existing))
                  throw new Error("CONFLICT: Duplicate Water identity.");
              }
              const publication = prepared?.commit() ?? {
                revision: this._revision + 1,
                retiredCleanup: Promise.resolve()
              };
              this._revision++;
              for (const { body, candidate } of candidates) {
                candidate.commit(this._revision);
                if (removed.includes(body)) {
                  this._bodies.delete(body.waterId);
                } else this._bodies.set(body.waterId, body);
              }
              for (const body of removed)
                if (this._bodies.get(body.waterId) === body) this._bodies.delete(body.waterId);
              // Host retirement may await a destroyed Source component before ending its
              // input update. Complete its detach at this publication boundary; waiting
              // for flushAuthoring would make the two lifetimes wait on each other.
              for (const [body, detach] of this._authoringDetaches) {
                if (!members.has(body) && this._bodies.get(body.waterId) === body) continue;
                this._authoringDetaches.delete(body);
                void publication.retiredCleanup.then(detach.resolve, detach.resolve);
              }
              if (prepared)
                this._runtimeDrafts.acceptBaseline(
                  this._host?.loader,
                  new Set(batch.map(({ body }) => body.waterId)),
                  (target) => this._bodies.get(target.bodyId)?.configuration?.visible ?? true
                );
              finalized = true;
              combined.removeEventListener("abort", aborted);
              void publication.retiredCleanup.catch(() => {});
              releaseReferences();
              return publication;
            } catch (error) {
              void rollback(error).catch(() => {});
              throw error;
            }
          },
          rollback: () => rollback()
        };
      } catch (error) {
        await rollback(error);
        throw error;
      }
    });
  }

  /** Stop participation now; queued authoring publication owns cleanup and future reactivation. */
  withdraw(body: WaterBodyComponent): void {
    // Projection may temporarily deactivate or replace components inside a
    // public input batch. Its final prepared state owns that atomic boundary.
    if (this._authoringDepth) return;
    if (this._bodies.get(body.waterId) !== body) return;
    this._authoringKeys.delete(body);
    this._host?.withdrawBodyRuntime(body.waterId);
    this._revision++;
  }

  detach(body: WaterBodyComponent, forget = false): Promise<void> {
    if (this._authoringDepth && body._readAuthoring()) {
      const existing = this._authoringDetaches.get(body);
      if (existing) return existing.promise;
      let resolve!: () => void;
      const promise = new Promise<void>((complete) => {
        resolve = complete;
      });
      this._authoringDetaches.set(body, { promise, resolve });
      this._authoringDirty = true;
      return promise;
    }
    return this.enqueue(async () => {
      if (this._bodies.get(body.waterId) !== body) return;
      let cleanup: Promise<void> | undefined;
      if (this._host?.getBodyHandle(body.waterId)?.active) {
        const transaction = this._host.beginBodySetTransaction();
        transaction.remove(body.waterId);
        const prepared = await transaction.prepare();
        try {
          const published = prepared.commit();
          // Query withdrawal and its version are published in the same synchronous turn.
          this._revision++;
          cleanup = published.retiredCleanup;
        } catch (error) {
          await prepared.rollback();
          throw error;
        }
      }
      if (forget || body.destroyed || body.pendingDestroy || body.entity.scene !== this.entity.scene)
        this._bodies.delete(body.waterId);
      // Cleanup cannot undo publication. Host records retirement failures separately.
      await cleanup;
    });
  }

  getBodyState(id: string) {
    if (!this._bodies.has(id)) this.reconcileMembership();
    const body = this._bodies.get(id);
    if (!body || body.destroyed) throw new Error("NOT_FOUND: Water body does not exist in this Scene.");
    const handle = this._runtimeState.effectiveEnabled ? this._host?.getBodyHandle(id) : undefined;
    return {
      id,
      kind: body.configuration!.asset.kind,
      enabled: body.enabled && body.entity.isActiveInHierarchy,
      visible:
        this._runtimeState.effectiveEnabled && (handle?.instance?.visible ?? body.configuration!.visible ?? true),
      active: this._runtimeState.effectiveEnabled && (handle?.active ?? false),
      revision: this._revision,
      instance: handle?.active ? handle.instance : undefined,
      lastError: body.lastError
    };
  }

  sampleDrops(x: number, y: number, z: number, id?: string) {
    if (![x, y, z].every(Number.isFinite)) throw new Error("INVALID_ARGUMENT: Query coordinates must be finite.");
    if (id !== undefined) this.getBodyState(id);
    if (!this._runtimeState.effectiveEnabled) return { revision: this._revision, drops: [] };
    const hits = [];
    for (const body of this.bodies) {
      if (id !== undefined && body.waterId !== id) continue;
      const handle = this._host?.getBodyHandle(body.waterId);
      if (!handle?.active || !handle.instance || !handle.queryEnabled || body.configuration?.asset.kind !== "river")
        continue;
      const drops = body.configuration.asset.riverDrops;
      const transform = compileWaterPlanarTransform(handle.instance.transform);
      const local = waterWorldPointToLocal(transform, { x, y, z });
      for (const drop of drops) {
        const hit = sampleRiverDrop(drop, [local.x, local.y, local.z]);
        const world = waterLocalPointToWorld(transform, { x: hit.closest[0], y: hit.closest[1], z: hit.closest[2] });
        hits.push({ ...hit, bodyId: body.waterId, closest: [world.x, world.y, world.z] });
      }
    }
    return { revision: this._revision, drops: hits.sort((a, b) => a.distance - b.distance) };
  }

  sample(x: number, z: number, id?: string) {
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new Error("INVALID_ARGUMENT: Query coordinates must be finite.");
    if (id !== undefined && !this._bodies.has(id)) this.reconcileMembership();
    if (id !== undefined && !this._bodies.has(id))
      throw new Error("NOT_FOUND: Water body does not exist in this Scene.");
    if (!this._runtimeState.effectiveEnabled)
      return { water: false, revision: this._revision, status: "unresolved" } as const;
    const surface = createWaterSurfaceSample();
    const requested = id === undefined ? undefined : this._host?.getBodyHandle(id);
    const hit =
      id === undefined
        ? this._host?.world.sampleSurface(new Vector3(x, 0, z), surface)
        : requested?.active &&
          requested.queryEnabled &&
          requested.runtimeInterfaces.surface?.sampleSurface(new Vector3(x, 0, z), surface);
    const handle = requested ?? (hit ? this._host?.getBodyHandle(surface.waterBodyId) : undefined);
    const field = createWaterSpatialFieldSample();
    const resolved = !!(
      handle?.active &&
      handle.queryEnabled &&
      handle.runtimeInterfaces.spatialField?.sampleSpatialField(x, z, field)
    );
    if (!hit && !resolved) return { water: false, revision: this._revision, status: "unresolved" } as const;
    const body = this._bodies.get(id ?? surface.waterBodyId)!;
    const ocean = body.configuration!.asset.kind === "ocean";
    const bathymetry = resolved && !!(field.validChannels & WaterSpatialFieldChannel.Bathymetry);
    const shore = resolved && !!(field.validChannels & WaterSpatialFieldChannel.ShoreSignedDistance);
    const surfaceElevation = hit ? surface.surfacePosition.y : field.surfaceHeight;
    const depthValue = hit ? surface.waterDepth : field.waterDepth;
    const hasVelocity =
      hit &&
      handle!.runtimeInterfaces.surfaceFeatures.velocity &&
      Number.isFinite(surface.waterVelocity.x) &&
      Number.isFinite(surface.waterVelocity.y) &&
      Number.isFinite(surface.waterVelocity.z);
    return {
      water: !!hit,
      id: body.waterId,
      revision: this._revision,
      status: "resolved" as const,
      ...(Number.isFinite(surfaceElevation) ? { surfaceElevationMetres: surfaceElevation } : {}),
      surfaceModel: ocean ? "ocean-datum-excludes-gerstner" : "published-surface",
      depth: Number.isFinite(depthValue)
        ? { value: depthValue, quality: bathymetry ? "actual" : "proxy" }
        : { quality: "unsupported" },
      bed:
        bathymetry && Number.isFinite(field.bedHeight)
          ? { value: field.bedHeight, quality: "actual" }
          : { quality: "unsupported" },
      velocity: hasVelocity
        ? { value: [surface.waterVelocity.x, surface.waterVelocity.y, surface.waterVelocity.z], quality: "actual" }
        : { quality: "unsupported" },
      shoreDistance:
        shore && Number.isFinite(field.shoreSignedDistance)
          ? { value: field.shoreSignedDistance, quality: field.insideField ? "actual" : "proxy" }
          : { quality: "unsupported" }
    };
  }

  dispose(): Promise<void> {
    if (this._disposeTask) return this._disposeTask;
    this._disposed = true;
    this._authoringAbort?.abort();
    for (const detach of this._authoringDetaches.values()) detach.resolve();
    this._authoringDetaches.clear();
    ++this._runtimeGeneration;
    this._activation.abort();
    this._riverCompiler?.dispose();
    if (this._runtimeRoot) this._runtimeRoot.isActive = false;
    this.setRuntimeState({ requestedEnabled: false, effectiveEnabled: false, phase: "disabling" });
    const withdrawalErrors: unknown[] = [];
    try {
      this._host?.withdrawRuntime();
    } catch (error) {
      withdrawalErrors.push(error);
    }
    this.developmentTargets.destroy();
    this._runtimeObservers.clear();
    this._lifetime.abort();
    for (const body of this.bodies) body.cancel();
    if (this._scene && nativeWaterOwners.get(this._scene) === this) nativeWaterOwners.delete(this._scene);
    this._disposeTask = Promise.allSettled([this._tail, this._runtimeTail, this._authoringTask])
      .catch(() => {})
      .then(async () => {
        try {
          await this.unloadRuntime(withdrawalErrors);
          this.setRuntimeState({ requestedEnabled: false, effectiveEnabled: false, phase: "disabled" });
        } catch (error) {
          this.setRuntimeState({
            requestedEnabled: false,
            effectiveEnabled: false,
            phase: "error",
            error: runtimeErrorMessage(error),
            residualResources: this.describeRuntimeResidue()
          });
          throw error;
        } finally {
          this._bodies.clear();
          this._authoringBodies.clear();
          this._authoringKeys.clear();
          this._runtimeDrafts.clear();
        }
      });
    return this._disposeTask;
  }
  private async unloadRuntime(errors: unknown[] = []): Promise<void> {
    for (const release of [
      () => this._runtimeIntegration?.beforeUnload?.(),
      () => this._tail,
      () => this.releaseRuntime(),
      () => this._runtimeIntegration?.afterUnload?.()
    ]) {
      try {
        await release();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Water runtime cleanup failed.");
  }
  private async releaseRuntime(): Promise<void> {
    this.developmentTargets.bind();
    const errors: unknown[] = [];
    for (const action of [
      () => this._riverCompiler?.dispose(),
      () => this._host?.destroy(),
      async () => (await this._lookTextures?.catch(() => undefined))?.destroy(),
      () => this._runtimeRoot?.destroy()
    ]) {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "WaterSystem runtime cleanup failed.");
    this._host = undefined;
    this._riverCompiler = undefined;
    this._environment = undefined;
    this._lookTextures = undefined;
    this._runtimeRoot = undefined;
    this._ocean = new OceanWaterBackend();
    this._revision++;
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this._tail.then(work, work);
    this._tail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }
  private assertLive(): void {
    if (this._disposed) throw new Error("DESTROYED: WaterSystem was destroyed.");
    if (nativeWaterOwners.get(this.entity.scene!) !== this)
      throw new Error("CONFLICT: This WaterSystem does not own its Scene.");
  }
  private reconcileMembership(): void {
    if (this._disposed || nativeWaterOwners.get(this.entity.scene!) !== this) return;
    // Inactive Entity/Prefab instances do not receive Awake when added to a Scene.
    // Reconcile discovery from the native hierarchy, without activating or compiling them.
    const components: WaterBodyComponent[] = [];
    for (const root of this.entity.scene!.rootEntities) {
      root.getComponentsIncludeChildren(WaterBodyComponent, components);
      for (const body of components) body._registerWith(this);
    }
    for (const body of this._bodies.values()) {
      if (body.entity.scene !== this.entity.scene) void this.detach(body, true).catch(() => {});
    }
  }
  private _riverCompiler?: RiverCompileWorkerClient;

  private host(): WaterSceneRuntimeHost {
    this.assertLive();
    if (!this._runtimeState.requestedEnabled)
      throw new Error("DISABLED: Water runtime is unloaded; enable it before requesting a Host.");
    if (this._host) return this._host;
    if (!this.camera || this.camera.entity.scene !== this.entity.scene)
      throw new Error("MISSING_DEPENDENCY: WaterSystem requires a Camera in its Scene.");
    // Published instance transforms are world-space. Do not inherit the owner's transform a second time.
    const root = (this._runtimeRoot = this.entity.scene!.createRootEntity("WaterSystem runtime"));
    const host = new WaterSceneRuntimeHost({
      engine: this.engine,
      root,
      scene: this.entity.scene!,
      camera: this.camera,
      waterLayer: WorldLayer.Water,
      reflection: { cullingMask: this.camera.cullingMask, waterLayerMask: WorldLayer.Water },
      ...this._runtimeOptions
    });
    this._environment = host.createEnvironmentReflectionProvider({
      id: "native-water-environment",
      source: this._environmentSource ?? {
        ambientLight: this.entity.scene!.ambientLight,
        rotationDegrees: 0,
        exposure: 1,
        hdr: true
      }
    });
    host.registerBackend(new HeightfieldWaterBackend());
    // Use the same validated compiler/metadata builder off the render thread.
    // Non-browser hosts retain the existing synchronous compiler.
    const riverCompiler = typeof Worker === "undefined" ? undefined : new RiverCompileWorkerClient();
    this._riverCompiler = riverCompiler;
    host.registerBackend(
      new RiverWaterBackend(
        riverCompiler
          ? {
              compile: (descriptor, context, physicalSourceHash) =>
                riverCompiler.compile(descriptor, context.signal, physicalSourceHash)
            }
          : undefined
      )
    );
    host.registerBackend(this._ocean);
    // Legacy Looks refer to these canonical resources. Factories load lazily;
    // native Material generations acquire only their authored handle descriptors.
    const lookResources = [
      createLakeNormalResourceFactory(this.engine),
      ...createFarmlandsWaterResourceFactories(this.engine)
    ];
    for (const factory of lookResources) host.ensureRuntimeResource(factory);
    this._host = host;
    this._runtimeInitialized = true;
    this._runtimeIntegration?.initialize?.(host);
    host.registerAuthoring((assets) => {
      for (const { descriptor } of lookResources)
        if (!assets.getResource(descriptor.id)) assets.registerResource(descriptor);
    });
    if (this._runtimeState.effectiveEnabled) this.developmentTargets.bind(host.loader);
    return host;
  }
}

for (const key of [
  "_authoringDepth",
  "_authoringBodies",
  "_authoringDirty",
  "_authoringTask",
  "_authoringAbort",
  "_authoringKeys",
  "_authoringDetaches",
  "_presentationVisibility",
  "_bodyPresentationVisibility",
  "_runtimeOptions",
  "_environmentSource",
  "_environment",
  "_ocean",
  "_host",
  "_riverCompiler",
  "_runtimeRoot",
  "_bodies",
  "_tail",
  "_lookTextures",
  "_disposed",
  "_scene",
  "_revision",
  "_disposeTask",
  "_lifetime",
  "_activation",
  "developmentTargets",
  "_runtimeDrafts",
  "_runtimeObservers",
  "_runtimeState",
  "_runtimeIntegration",
  "_runtimeTail",
  "_runtimeGeneration",
  "_runtimeInitialized"
])
  ignoreClone(WaterSystem.prototype, key);
