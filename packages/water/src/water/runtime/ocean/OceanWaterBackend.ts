import { assertSupportedOceanRenderContract } from "./OceanRenderContract";
/** WaterBody backend for the finite Ocean with published surface queries. */
import type { Engine, Entity } from "@galacean/engine-core";
import type { ResolvedWaterBodyInstance } from "../../authoring/body/ResolvedWaterBodyInstance";
import { WaterBodySourceKind } from "../../authoring/body/WaterBodyAuthoringTypes";
import type { WaterCompiledResource } from "../../compiler/body/WaterCompiledResource";
import { createWaterBackendControl } from "../body/WaterBackendControl";
import type {
  WaterBackendCompileIdentityContext,
  WaterBackendRuntime,
  WaterBackendRuntimeContext,
  WaterBackendUpdateDecision,
  WaterBackendUpdateRequest,
  WaterBodyBackend
} from "../body/WaterBackendRegistry";
import { WaterBodyRuntimeAdapter } from "../body/WaterBodyRuntime";
import { WaterReflectionBindingLifecycle } from "../optics/WaterReflectionBindingLifecycle";
import type { EffectiveWaterRuntimeSnapshot } from "../state/EffectiveWaterRuntimeSnapshot";
import { resolveOceanRuntimeColor } from "./OceanRuntimeTuning";
import type { OceanTextures } from "./OceanTextures";
import {
  OceanWaterCompiledResource,
  assertOceanWaterBodyDescriptor,
  computeOceanWaterCompileKey,
  computeOceanWaterPhysicalSourceHash,
  computeOceanWaterSourceHash,
  createEffectiveOceanWaterBodyDescriptor,
  isOceanWaterCompiledTransferV1,
  type OceanWaterBodyDescriptorV1,
  type OceanWaterCompiledTransferV1
} from "./OceanWaterCompiledResource";
import {
  OceanWaterRuntimeController,
  type OceanCameraPositionProvider,
  type OceanWaterRuntimeCompiledInput
} from "./OceanWaterRuntimeController";
import type { OceanWaterRuntimeConfig } from "./OceanWaterRuntimeTypes";

export const OCEAN_WATER_BACKEND_ID = "ocean";

export interface OceanWaterBackendRuntimeContext {
  readonly engine: Engine;
  readonly surfaceShader?: import("@galacean/engine-core").Shader;
  readonly root: Entity;
  readonly textures: Readonly<OceanTextures> | Promise<Readonly<OceanTextures>>;
  readonly cameraPositionProvider: OceanCameraPositionProvider;
  readonly sceneFogEnabled: boolean;
  readonly surfaceTimeOverride?: number;
  readonly surfaceLevelOffsetMetres?: number;
}

interface OceanWaterRuntimeState {
  readonly instanceId: string;
  readonly parentRoot: Entity;
  readonly controller: OceanWaterRuntimeController;
  readonly reflection: WaterReflectionBindingLifecycle;
}

export interface OceanWaterBackendOptions {
  readonly createController?: (
    engine: Engine,
    parent: Entity,
    config: OceanWaterRuntimeConfig,
    compiled: Readonly<OceanWaterRuntimeCompiledInput>,
    cameraPositionProvider: OceanCameraPositionProvider
  ) => OceanWaterRuntimeController;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOceanTextures(value: unknown): value is Readonly<OceanTextures> {
  if (!isRecord(value)) return false;
  return (
    typeof value.textureCount === "number" &&
    Number.isInteger(value.textureCount) &&
    value.textureCount >= 0 &&
    value.textureCount <= 5 &&
    value.containerFormat === "native" &&
    typeof value.compressedTextureCount === "number" &&
    Number.isInteger(value.compressedTextureCount) &&
    typeof value.uncompressedFallbackTextureCount === "number" &&
    Number.isInteger(value.uncompressedFallbackTextureCount) &&
    value.compressedTextureCount + value.uncompressedFallbackTextureCount === value.textureCount &&
    Number.isFinite(value.resourceBytes)
  );
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as PromiseLike<T>).then === "function"
  );
}

function awaitWithAbort<T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  const settled = Promise.resolve(promise);
  if (!signal) return settled;
  if (signal.aborted) {
    void settled.catch(() => {});
    return Promise.reject(new DOMException("Ocean runtime activation was aborted.", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      void settled.catch(() => {});
      reject(new DOMException("Ocean runtime activation was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    settled.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}

function isRuntimeContext(value: unknown): value is OceanWaterBackendRuntimeContext {
  if (!isRecord(value) || !isRecord(value.root)) return false;
  const texturesValid = isOceanTextures(value.textures) || isPromiseLike(value.textures);
  if (!texturesValid) return false;
  return (
    typeof value.engine === "object" &&
    value.engine !== null &&
    typeof value.root.createChild === "function" &&
    typeof value.cameraPositionProvider === "function" &&
    typeof value.sceneFogEnabled === "boolean" &&
    (value.surfaceLevelOffsetMetres === undefined ||
      (typeof value.surfaceLevelOffsetMetres === "number" && Number.isFinite(value.surfaceLevelOffsetMetres))) &&
    (value.surfaceTimeOverride === undefined ||
      (typeof value.surfaceTimeOverride === "number" && Number.isFinite(value.surfaceTimeOverride)))
  );
}

function assertIdentityTransform(effective: WaterBackendRuntimeContext["effectiveSnapshot"]): void {
  const transform = effective.instance.transform;
  if (
    transform.position[0] !== 0 ||
    transform.position[1] !== 0 ||
    transform.position[2] !== 0 ||
    transform.yawDegrees !== 0 ||
    transform.scaleXZ[0] !== 1 ||
    transform.scaleXZ[1] !== 1
  ) {
    throw new Error(
      "Finite Ocean uses authoritative world-space coordinates and requires an identity instance transform."
    );
  }
}

function assertOceanContract(effective: Readonly<ResolvedWaterBodyInstance | EffectiveWaterRuntimeSnapshot>): void {
  assertSupportedOceanRenderContract(effective.renderContract);
  if (effective.instance.interaction.buoyancy || effective.instance.interaction.wake) {
    throw new Error("Ocean does not support buoyancy or wake.");
  }
  const policy =
    "effectiveReflectionPolicy" in effective ? effective.effectiveReflectionPolicy : effective.reflectionPolicy.policy;
  if (policy.preferred !== "environment" || policy.fallbacks.some((source) => source === "ssr")) {
    throw new Error("Ocean reflection policy must be environment with analytic fallback only.");
  }
  if (effective.qualityPlan.sceneFields !== "scene-color-depth") {
    throw new Error("Ocean requires Camera Scene Color and Scene Depth for Ocean refraction and intersections.");
  }
}

function assertRepresentation(effective: WaterBackendRuntimeContext["effectiveSnapshot"]): void {
  const state = effective.instance.representationState;
  if (!state || state.kind !== "ocean-surface-layout" || state.surfaceTopology !== "finite") {
    throw new Error("Ocean requires one finite ocean-surface-layout Representation state.");
  }
}

function readPreparedOceanCompilation(
  asset: Parameters<NonNullable<WaterBodyBackend["getCompileKey"]>>[0],
  source: Readonly<OceanWaterBodyDescriptorV1>
): Readonly<OceanWaterCompiledTransferV1> | undefined {
  const prepared = asset.representationData;
  if (prepared === undefined) return undefined;
  if (!isOceanWaterCompiledTransferV1(prepared)) {
    throw new Error(`Ocean '${asset.id}' has invalid prepared compiler data.`);
  }
  if (
    prepared.data.sourceId !== source.id ||
    prepared.data.sourceHash !== prepared.sourceHash ||
    prepared.nearshoreData.sourceId !== source.config.nearshoreDescriptor.id
  ) {
    throw new Error(`Ocean '${asset.id}' prepared compiler data does not match its source identity.`);
  }
  return prepared;
}

function createRuntimeConfig(
  resource: OceanWaterCompiledResource,
  effective: WaterBackendRuntimeContext["effectiveSnapshot"],
  runtime: OceanWaterBackendRuntimeContext,
  textures: Readonly<OceanTextures>
): OceanWaterRuntimeConfig {
  const representation = effective.instance.representationState!;
  return Object.freeze({
    renderContract: effective.renderContract,
    surfaceShader: runtime.surfaceShader,
    waterLevel: resource.data.config.waterLevel,
    nearshoreDescriptor: resource.data.config.nearshoreDescriptor,
    connections: resource.data.config.connections,
    waterBodyId: effective.instance.id,
    color: resolveOceanRuntimeColor(effective.renderContract.surfaceClosure.appearance.depthResponse),
    surfaceCenterXZ: representation.centerXZ,
    size: representation.size,
    surfaceTopology: "finite",
    capabilityMode: "render-and-query",
    textures,
    sceneFogEnabled: runtime.sceneFogEnabled,
    surfaceTimeOverride: runtime.surfaceTimeOverride
  });
}

function checkInstanceUpdate(request: WaterBackendUpdateRequest): WaterBackendUpdateDecision {
  if (request.changedFields.length === 0) {
    throw new Error("OceanWaterBackend update check requires at least one changed field.");
  }
  const field = request.changedFields[0]!;
  const path = field === "transform" ? "$.transform" : field === "quality" ? "$.qualityPlanId" : "$.priority";
  return Object.freeze({
    supported: false,
    path,
    reason: "Finite Ocean instance changes are applied through atomic runtime replacement."
  });
}

export class OceanWaterBackend implements WaterBodyBackend {
  readonly id = OCEAN_WATER_BACKEND_ID;
  readonly transformModel = "world-space" as const;
  readonly representationMatchers = Object.freeze([
    Object.freeze({
      domain: "world-space-ocean" as const,
      macroSurface: "gerstner" as const,
      sourceKinds: Object.freeze([WaterBodySourceKind.OceanNearshore])
    })
  ]);

  private readonly _createController: NonNullable<OceanWaterBackendOptions["createController"]>;
  private readonly _runtimes = new Map<string, OceanWaterRuntimeState>();

  constructor(options: OceanWaterBackendOptions = {}) {
    this._createController =
      options.createController ??
      ((engine, parent, config, compiled, cameraPositionProvider) =>
        new OceanWaterRuntimeController(engine, parent, config, compiled, cameraPositionProvider));
  }

  get activeRuntimeCount(): number {
    return this._runtimes.size;
  }

  getRuntimeController(instanceId: string): OceanWaterRuntimeController | undefined {
    return this._runtimes.get(instanceId)?.controller;
  }

  setRuntimeSurfaceTimeOverride(instanceId: string, timeSeconds: number | undefined): boolean {
    const runtime = this._runtimes.get(instanceId);
    if (!runtime) return false;
    runtime.controller.setSurfaceTimeOverride(timeSeconds);
    return true;
  }

  setRuntimeSurfaceLevelOffset(instanceId: string, offsetMetres: number): boolean {
    const runtime = this._runtimes.get(instanceId);
    if (!runtime) return false;
    runtime.controller.setSurfaceLevelOffsetMetres(offsetMetres);
    return true;
  }

  updateRuntime(instanceId: string, deltaTime: number): boolean {
    const runtime = this._runtimes.get(instanceId);
    if (!runtime) return false;
    runtime.controller.update(deltaTime);
    return true;
  }

  checkInstanceUpdate(request: WaterBackendUpdateRequest): WaterBackendUpdateDecision {
    return checkInstanceUpdate(request);
  }

  getCompileKey(
    asset: Parameters<NonNullable<WaterBodyBackend["getCompileKey"]>>[0],
    resolvedSource: unknown,
    _context?: WaterBackendCompileIdentityContext
  ): string {
    assertOceanWaterBodyDescriptor(resolvedSource);
    const source = createEffectiveOceanWaterBodyDescriptor(resolvedSource);
    return readPreparedOceanCompilation(asset, source)?.compileKey ?? computeOceanWaterCompileKey(source);
  }

  getSourceHash(
    asset: Parameters<NonNullable<WaterBodyBackend["getSourceHash"]>>[0],
    resolvedSource: unknown,
    _context?: WaterBackendCompileIdentityContext
  ): string {
    assertOceanWaterBodyDescriptor(resolvedSource);
    const source = createEffectiveOceanWaterBodyDescriptor(resolvedSource);
    return readPreparedOceanCompilation(asset, source)?.sourceHash ?? computeOceanWaterSourceHash(source);
  }

  resolveAsset(
    asset: Parameters<NonNullable<WaterBodyBackend["resolveAsset"]>>[0],
    _context: Parameters<NonNullable<WaterBodyBackend["resolveAsset"]>>[1]
  ): unknown {
    if (asset.source.kind !== WaterBodySourceKind.OceanNearshore) {
      throw new Error(`Ocean requires '${WaterBodySourceKind.OceanNearshore}'.`);
    }
    assertOceanWaterBodyDescriptor(asset.source.descriptor);
    return createEffectiveOceanWaterBodyDescriptor(asset.source.descriptor);
  }

  compile(resolvedSource: unknown, context: Parameters<WaterBodyBackend["compile"]>[1]): OceanWaterCompiledResource {
    if (context.signal?.aborted) throw new DOMException("Ocean compilation was aborted.", "AbortError");
    assertOceanContract(context.resolvedInstance);
    assertOceanWaterBodyDescriptor(resolvedSource);
    const source = createEffectiveOceanWaterBodyDescriptor(resolvedSource);
    const route = {
      resolvedBackendId: this.id,
      representation: context.asset.representation,
      sourceKind: context.asset.source.kind
    };
    const prepared = readPreparedOceanCompilation(context.asset, source);
    const resource = prepared
      ? OceanWaterCompiledResource.createFromTransfer(prepared, route)
      : OceanWaterCompiledResource.compile(source, route, computeOceanWaterPhysicalSourceHash(source));
    if (context.signal?.aborted) {
      resource.dispose();
      throw new DOMException("Ocean compilation was aborted.", "AbortError");
    }
    return resource;
  }

  createRuntime(
    resource: WaterCompiledResource,
    context: WaterBackendRuntimeContext
  ): WaterBackendRuntime | Promise<WaterBackendRuntime> {
    if (!(resource instanceof OceanWaterCompiledResource)) {
      throw new Error("OceanWaterBackend received a non-Ocean compiled resource.");
    }
    if (!isRuntimeContext(context.runtimeContext)) {
      throw new Error(
        "OceanWaterBackend runtimeContext requires Engine, root, camera position provider, and the five Ocean textures."
      );
    }
    if (context.signal?.aborted) throw new DOMException("Ocean runtime activation was aborted.", "AbortError");
    const runtimeContext = context.runtimeContext;
    if (isPromiseLike<Readonly<OceanTextures>>(runtimeContext.textures)) {
      return awaitWithAbort(runtimeContext.textures, context.signal).then((resolvedTextures) => {
        if (context.signal?.aborted) throw new DOMException("Ocean runtime activation was aborted.", "AbortError");
        if (!isOceanTextures(resolvedTextures)) {
          throw new Error(
            "OceanWaterBackend runtimeContext requires Engine, root, camera position provider, and the five Ocean textures."
          );
        }
        return this._createRuntimeWithTextures(resource, context, runtimeContext, resolvedTextures);
      });
    }
    return this._createRuntimeWithTextures(resource, context, runtimeContext, runtimeContext.textures);
  }

  private _createRuntimeWithTextures(
    resource: OceanWaterCompiledResource,
    context: WaterBackendRuntimeContext,
    runtimeContext: OceanWaterBackendRuntimeContext,
    textures: Readonly<OceanTextures>
  ): WaterBackendRuntime {
    if (context.signal?.aborted) throw new DOMException("Ocean runtime activation was aborted.", "AbortError");
    const effective = context.effectiveSnapshot;
    assertIdentityTransform(effective);
    assertOceanContract(effective);
    assertRepresentation(effective);
    if (!context.reflection) throw new Error("Ocean requires the shared environment reflection service.");

    const instanceId = effective.instance.id;
    const staged = context.activationMode === "replacement-staging";
    const differentOcean = [...this._runtimes.keys()].find((activeId) => activeId !== instanceId);
    if (differentOcean) throw new Error(`Ocean '${differentOcean}' is already active.`);
    if (!staged && this._runtimes.has(instanceId)) throw new Error(`Ocean runtime '${instanceId}' is already active.`);

    const parentRoot = runtimeContext.root.createChild(`water-body-${instanceId}`);
    let controller: OceanWaterRuntimeController | undefined;
    let reflection: WaterReflectionBindingLifecycle | undefined;
    try {
      const config = createRuntimeConfig(resource, effective, runtimeContext, textures);
      controller = this._createController(
        runtimeContext.engine,
        parentRoot,
        config,
        {
          physicalSurfaceHash: resource.identity.physicalSurfaceHash,
          sourceHash: resource.identity.sourceHash,
          compiledHash: resource.identity.compiledHash,
          nearshoreResource: resource.nearshoreResource
        },
        runtimeContext.cameraPositionProvider
      );
      controller.setSurfaceLevelOffsetMetres(runtimeContext.surfaceLevelOffsetMetres ?? 0);
      controller.setRenderPriority(effective.renderContract.renderState.priorityOffset);
      const runtimeVisible = staged ? false : effective.instance.visible;
      controller.root.isActive = runtimeVisible;
      // Tie MATERIAL_OCEAN_CAMERA_FEATURES strictly to camera capability rather than staged/visibility,
      // because hidden or staged Ocean meshes do not draw and warmup must match the committed macro set.
      controller.setExternalCameraFeatureAvailability(
        effective.runtimeAvailability.sceneColor && effective.runtimeAvailability.sceneDepth
      );
      const activeController = controller;
      reflection = new WaterReflectionBindingLifecycle({
        service: context.reflection.service,
        activationMode: context.activationMode,
        request: {
          id: `water-body:${instanceId}:reflection`,
          policy: effective.effectiveReflectionPolicy,
          quality: "high",
          visible: runtimeVisible,
          priority: effective.instance.priority,
          ssrEligible: false,
          cullingMask: context.reflection.cullingMask,
          waterLayerMask: context.reflection.waterLayerMask
        },
        applyBinding: (binding) => activeController.setReflectionBinding(binding)
      });
      controller.setCameraSceneFieldDemandListener((required) => reflection!.setCameraSurfaceFieldsRequired(required));

      const body = new WaterBodyRuntimeAdapter({
        id: instanceId,
        resolvedBackendId: this.id,
        kind: effective.bodyKind,
        representation: effective.representation,
        sourceKind: effective.sourceKind,
        surfaceFeatures: { velocity: false, deformation: false, latencyFrames: 0 },
        surface: controller,
        spatialField: controller.spatialField,
        opticalProfile: controller.opticalProfile,
        bounds: controller.spatialField.metadata.bounds,
        priority: effective.instance.priority,
        enabled: effective.instance.interaction.query
      });
      const record: OceanWaterRuntimeState = Object.freeze({
        instanceId,
        parentRoot,
        controller,
        reflection
      });
      if (!staged) this._runtimes.set(instanceId, record);
      let active = true;
      let published = !staged;
      let activeEffective = effective;
      const canUpdateEffectiveState = (next: Readonly<EffectiveWaterRuntimeSnapshot>): boolean =>
        next.lookContentHash === activeEffective.lookContentHash &&
        next.renderContractHash === activeEffective.renderContractHash &&
        next.qualityPlanId === activeEffective.qualityPlanId;
      return {
        body,
        reflection,
        development: Object.freeze({
          backendId: this.id,
          adapter: createWaterBackendControl(controller),
          reflection
        }),
        setVisible: (visible) => {
          if (!active) return;
          controller!.root.isActive = visible;
          controller!.setExternalCameraFeatureAvailability(
            activeEffective.runtimeAvailability.sceneColor && activeEffective.runtimeAvailability.sceneDepth
          );
          reflection!.setVisible(visible);
        },
        refreshTerrainOcclusion: (provider) => {
          controller!.refreshTerrainOcclusion(provider);
        },
        refreshCameraVisibility: (provider) => {
          reflection!.observeCameraFrustumVisibility(controller!.hasCameraVisibleSurfaceChunk(provider));
        },
        refreshReflectionBinding: () => reflection!.refresh(),
        canUpdateEffectiveState,
        updateEffectiveState: (next) => {
          if (!active) throw new Error(`Ocean runtime '${instanceId}' is inactive.`);
          assertOceanContract(next);
          if (!canUpdateEffectiveState(next)) {
            throw new Error("Ocean Look and fixed render budget changes require atomic runtime replacement.");
          }
          controller!.setExternalCameraFeatureAvailability(
            next.runtimeAvailability.sceneColor && next.runtimeAvailability.sceneDepth
          );
          activeEffective = next;
        },
        commitReplacement: staged
          ? () => {
              if (!active) throw new Error(`Ocean runtime '${instanceId}' is inactive.`);
              if (published) return;
              reflection!.commitReplacement();
              published = true;
              this._runtimes.set(instanceId, record);
            }
          : undefined,
        restoreReplacement: () => {
          if (!active) throw new Error(`Ocean runtime '${instanceId}' is inactive.`);
          reflection!.restoreReplacement();
          this._runtimes.set(instanceId, record);
        },
        destroy: () => {
          if (!active) return;
          active = false;
          if (this._runtimes.get(instanceId) === record) this._runtimes.delete(instanceId);
          const errors: unknown[] = [];
          try {
            controller!.setCameraSceneFieldDemandListener(undefined);
          } catch (error) {
            errors.push(error);
          }
          try {
            reflection!.destroy();
          } catch (error) {
            errors.push(error);
          }
          try {
            controller!.destroy();
          } catch (error) {
            errors.push(error);
          }
          try {
            parentRoot.destroy();
          } catch (error) {
            errors.push(error);
          }
          if (errors.length === 1) throw errors[0];
          if (errors.length > 1) throw new AggregateError(errors, "Ocean runtime cleanup reported multiple errors.");
        }
      };
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      try {
        controller?.setCameraSceneFieldDemandListener(undefined);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      try {
        reflection?.destroy();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      try {
        controller?.destroy();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      try {
        parentRoot.destroy();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      if (cleanupErrors.length > 0) {
        throw new AggregateError([error, ...cleanupErrors], "Ocean activation rollback reported cleanup errors.");
      }
      throw error;
    }
  }
}
