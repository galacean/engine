import type { Camera, Engine, Entity } from "@galacean/engine";
import type { AgentEditorExtension } from "@galacean/engine-ai-chat/ai-chat/agent-extensions";
import type { ProjectFileProvider } from "@galacean/engine-project/project-files/virtual-project-files";
import type { RuntimeNativeEditor } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-editor";
import type { TerrainNavigationRuntime } from "@galacean/engine-terrain/terrain/project/TerrainNavigationRuntime";
import type { OrbitControl } from "@galacean/engine-toolkit-controls";
import { useProjectPlantResources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesResources";
import type {
  SeedWorldMountCommandInput,
  SeedWorldMountCommandResult
} from "@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort";
import type { WorldEnvironmentRuntime } from "@galacean/engine-world-planning/integrations/terrain/environment/WorldEnvironmentRuntime";
import type { TerrainLightingRuntime } from "@galacean/engine-world-planning/integrations/terrain/lighting/TerrainLightingRuntime";
import { sampleSeedWorldHeight, type SeedWorldFields } from "@galacean/engine-world-planning/runtime/SeedWorldFields";
import type { SeedWorldSurfaceMaterialIntent } from "@galacean/engine-world-planning/runtime/SeedWorldSurfaceIntent";
import type { SeedWorldTerrainRuntime } from "@galacean/engine-world-planning/runtime/SeedWorldTerrainRuntime";
import type { IslandPlan } from "@galacean/engine-world-planning/semantic-study/IslandPlanModel";
import {
  adoptPlanningHeightmap,
  cachedPlanningHeightmap,
  planningGroundSurface
} from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import type { PlanningEditOptions } from "@galacean/engine-world-planning/spatial/hydrology/PlanningWaterEdits";
import {
  planningRemovedObjectIds,
  planningResourceSnapshot,
  planningTerrainAuthoringInputs,
  type PlanningResource
} from "@galacean/engine-world-planning/spatial/PlanningResources";
import type {
  PlanningParameterCommand,
  PlanningSession
} from "@galacean/engine-world-planning/spatial/PlanningSession";
import { planningEditablePlants } from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetation";
import type { PlanningNaturalVegetationRuntime } from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetationRuntime";
import { invalidatePlanningPopulationResources } from "@galacean/engine-world-planning/spatial/runtime/PlanningPopulationRuntime";
import type { PlanningWaterRuntime } from "@galacean/engine-world-planning/spatial/runtime/PlanningWaterRuntime";
import { planningPickAssets } from "@galacean/engine-world-planning/spatial/runtime/PlanningWorldPicking";
import type { SeedWorldRuntimePlan } from "@galacean/engine-world-planning/world/SeedWorldRuntimePlan";
import type { SeedWorldAnimalService } from "../../../../agent-adapter/ports/SeedWorldAnimalService.ts";
import {
  SeedWorldRuntimeEnginePort,
  type SeedWorldRuntimeEnginePortOptions
} from "../../../../agent-adapter/runtime/SeedWorldRuntimeEnginePort.ts";
import { SeedWorldAgentApplication } from "../../../../agent-adapter/SeedWorldAgentApplication.ts";
import { SeedWorldPlanningService } from "../../../../agent-adapter/SeedWorldPlanningService.ts";
import { beginSeedWorldProjectEdit } from "../../../../agent-adapter/SeedWorldProjectEdit.ts";
import { mountSeedWorldChatPanel, type SeedWorldChatPanel } from "../../../../assistant/SeedWorldChatPanel.ts";
import { planningSolidObjects } from "./PlanningObjectCatalog.ts";
import { planningVegetationCatalog, planningVegetationObjects } from "./PlanningVegetationCatalog.ts";

declare global {
  interface Window {
    seedWorldAI?: SeedWorldChatPanel;
    seedWorldAIError?: string;
    seedWorldPlanning?: PlanningSeedWorldSession["parameterDebug"];
  }
}

/** Real published scene input. A pending planner draft must never be returned here. */
export interface PlanningSeedWorldPublished {
  readonly vegetation?: PlanningNaturalVegetationRuntime;
  readonly templateVegetation?: ReturnType<typeof planningPickAssets>;
  readonly plan: SeedWorldRuntimePlan;
  readonly fields: SeedWorldFields;
  readonly world: SeedWorldTerrainRuntime;
  readonly surface: SeedWorldSurfaceMaterialIntent;
  readonly publicationRevision?: number;
  readonly sourcePlan?: IslandPlan;
}
export interface PlanningSeedWorldSessionOptions {
  readonly animals?: SeedWorldAnimalService;
  readonly editorExtensions?: readonly AgentEditorExtension[];
  readonly loadEditorExtensions?: () => Promise<readonly AgentEditorExtension[]>;
  readonly nativeEditor?: RuntimeNativeEditor;
  readonly projectFiles?: readonly ProjectFileProvider[];
  readonly querySubjectCapsules?: NonNullable<
    import("@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort").SeedWorldEnginePort["querySubjectCapsules"]
  >;
  readonly querySubjectSegments?: NonNullable<
    import("@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort").SeedWorldEnginePort["querySubjectSegments"]
  >;
  readonly planning: PlanningSession;
  readonly engine: Engine;
  readonly root: Entity;
  readonly camera: Camera;
  readonly navigation: TerrainNavigationRuntime;
  readonly orbit: OrbitControl;
  readonly lighting: TerrainLightingRuntime;
  readonly environment: WorldEnvironmentRuntime;
  readonly water: PlanningWaterRuntime;
  readonly readPublished: () => PlanningSeedWorldPublished | undefined;
  readonly setWorldInputEnabled: (enabled: boolean) => void;
  readonly isActive: () => boolean;
  /** Persist the accepted document and publish its native scene before resolving. */
  readonly onParametersChanged?: () => Promise<void>;
  /** Optional pre-commit async shader warmup hook before environment/weather/time macros flip. */
  readonly prepareEnvironmentTransition?: SeedWorldRuntimeEnginePortOptions["prepareEnvironmentTransition"];
  readonly initiallyOpen?: boolean;
  readonly traceEnabled?: boolean;
}

function sameTerrainAuthoringResources(
  prevResources?: readonly PlanningResource[],
  nextResources?: readonly PlanningResource[]
): boolean {
  if (prevResources === nextResources) return true;
  const prevTerrain = planningTerrainAuthoringInputs(prevResources ?? []);
  const nextTerrain = planningTerrainAuthoringInputs(nextResources ?? []);
  if (prevTerrain.length !== nextTerrain.length) return false;
  for (let i = 0; i < prevTerrain.length; i++) {
    if (prevTerrain[i] !== nextTerrain[i] && JSON.stringify(prevTerrain[i]) !== JSON.stringify(nextTerrain[i])) {
      return false;
    }
  }
  return true;
}

function canReusePublishedNaturalGround(
  plan: IslandPlan,
  publishedSource: IslandPlan | undefined
): publishedSource is IslandPlan {
  if (!publishedSource) return false;
  if (plan === publishedSource) return true;
  const p = plan.parameters;
  const s = publishedSource.parameters;
  return (
    p.seed === s.seed &&
    (p.worldTemplate?.id ?? "") === (s.worldTemplate?.id ?? "") &&
    p.width === s.width &&
    p.depth === s.depth &&
    p.landformSeed === s.landformSeed &&
    p.reliefNearAmplitudeM === s.reliefNearAmplitudeM &&
    p.reliefAmplitudeM === s.reliefAmplitudeM &&
    p.reliefFarAmplitudeM === s.reliefFarAmplitudeM &&
    p.reliefScaleM === s.reliefScaleM &&
    (p.terrainPatches === s.terrainPatches || JSON.stringify(p.terrainPatches) === JSON.stringify(s.terrainPatches)) &&
    (p.worldElevation === s.worldElevation || JSON.stringify(p.worldElevation) === JSON.stringify(s.worldElevation)) &&
    plan.regionFields?.elevation === publishedSource.regionFields?.elevation &&
    plan.waters === publishedSource.waters &&
    plan.roadApproaches === publishedSource.roadApproaches &&
    plan.authoredWaterLayer === publishedSource.authoredWaterLayer &&
    sameTerrainAuthoringResources(publishedSource.authoredResources, plan.authoredResources)
  );
}

/** Original Seed HUD and Agent share one published scene and one parameter authority. */
export class PlanningSeedWorldSession {
  private readonly planningService: SeedWorldPlanningService;
  readonly port: SeedWorldRuntimeEnginePort;
  readonly application: SeedWorldAgentApplication;
  private panel?: SeedWorldChatPanel;
  private unsubscribeSessionEvents?: () => void;
  private activeSessionToolCount = 0;
  private activeSessionScriptCount = 0;
  private localEditDepth = 0;
  private presentationShown = false;
  private disposed = false;
  private readonly authoringLifetime = new AbortController();
  private async moveHistory(direction: "undo" | "redo") {
    const editor = this.options.nativeEditor;
    if (!editor) throw new Error("Project editor is not mounted");
    const signal = new AbortController().signal,
      edit = editor.beginEdit(crypto.randomUUID(), signal);
    this.localEditDepth++;
    try {
      const entry = edit.history()[direction][0];
      if (!entry) throw new Error(`No transaction to ${direction}`);
      await edit.moveHistory({ direction, transactionIds: [entry.transactionId] });
      await edit.prepare(signal);
      const receipt = await edit.commit();
      await edit.activate(signal);
      return receipt;
    } finally {
      this.localEditDepth = Math.max(0, this.localEditDepth - 1);
      edit.discard();
    }
  }
  /** Development console forwards the existing validated component commands, never generated arrays. */
  readonly parameterDebug = Object.freeze({
    sampleWater: (x: number, z: number, id?: string) => this.options.water.system.sample(x, z, id),
    sampleDrops: (x: number, y: number, z: number, id?: string) => this.options.water.system.sampleDrops(x, y, z, id),
    undo: () => this.moveHistory("undo"),
    redo: () => this.moveHistory("redo"),
    describe: () => this.describeParameters(),
    query: (filter: Parameters<PlanningSession["query"]>[0] = {}) => this.queryElements(filter),
    inspect: (id: string) => this.inspectElement(id),
    createWater: async (input: Parameters<PlanningSession["createWater"]>[0], expectedRevision?: number) => {
      return this.editPlanning((session) => session.createWater(input, expectedRevision));
    },
    removeWater: async (id: string, expectedRevision?: number) => {
      return this.editPlanning((session) => session.removeWater(id, expectedRevision));
    },
    dispatch: (commands: PlanningParameterCommand[], expectedRevision?: number, options?: PlanningEditOptions) =>
      this.dispatchParameters(commands, expectedRevision, options)
  });

  constructor(private readonly options: PlanningSeedWorldSessionOptions) {
    this.planningService = new SeedWorldPlanningService(
      options.planning,
      () => {
        if (this.disposed || !options.isActive() || !options.readPublished())
          throw new Error("Seed World is not published");
      },
      (references) => {
        useProjectPlantResources(options.engine, references);
        invalidatePlanningPopulationResources(options.engine);
      }
    );
    const unsupported = (): never => {
      throw new Error(
        "NOT_SUPPORTED: 此空间规划工程仅支持组件参数修改；旧版实体增删、笔刷和撤销未映射到 PlanningSession，未执行修改。"
      );
    };
    this.port = new SeedWorldRuntimeEnginePort({
      readAdditionalObjects: (revision) => {
        const published = options.readPublished(),
          plan = published?.sourcePlan;
        return published && plan
          ? [
              ...planningSolidObjects(plan, revision),
              ...(published.vegetation
                ? planningVegetationObjects(published.vegetation.getAuthoringSnapshot(), revision)
                : [])
            ]
          : [];
      },
      querySubjectSegments: options.querySubjectSegments,
      querySubjectCapsules: options.querySubjectCapsules,
      readContext: () => {
        const published = options.readPublished();
        if (this.disposed || !published || !options.isActive()) return null;
        return {
          ...published,
          cameraMode: "roam",
          camera: options.camera,
          navigation: options.navigation,
          orbit: options.orbit,
          lighting: options.lighting,
          environment: options.environment,
          water: options.water
        };
      },
      readVegetationAssets: () => {
        const runtime = options.readPublished()?.vegetation;
        return runtime ? planningVegetationCatalog(runtime) : undefined;
      },
      readAdditionalResidentVegetationCounts: () => options.readPublished()?.vegetation?.residentAcceptedCounts,
      isDestroyed: () => this.disposed,
      sampleNavigationHeight: (_plan, fields, x, z) => sampleSeedWorldHeight(fields, x, z),
      commandMount: (input, signal) => this.commandMount(input, signal),
      queryWaterRegions: (kind, limit) => options.water.queryRegions(kind, limit),
      resolveWaterColorBodyId: (ref) => options.water.resolveColorBodyId(ref),
      prepareEnvironmentTransition: options.prepareEnvironmentTransition,
      readAuthoringSnapshot: () => planningResourceSnapshot(options.planning.document),
      mutateWorldResource: unsupported,
      mutateWorldResources: unsupported
    });
    let cachedDraftNativeCatalog:
      | {
          plan: IslandPlan;
          revision: number;
          treeInstancesRef: readonly unknown[] | undefined;
          runtime: PlanningNaturalVegetationRuntime;
          value: {
            assets: ReturnType<typeof planningVegetationCatalog>;
            objects: ReturnType<typeof planningVegetationObjects>;
          };
        }
      | undefined;
    this.application = new SeedWorldAgentApplication(
      this.port,
      this.planningService,
      () => {
        const published = options.readPublished();
        return published?.sourcePlan ? planningPickAssets(published.sourcePlan, published.templateVegetation) : [];
      },
      this.parameterAuthoring(options.planning),
      {
        preparePlan: (plan) => {
          const published = options.readPublished();
          const runtime = published?.vegetation;
          if (
            runtime?.terrainHeightmap &&
            !cachedPlanningHeightmap(plan) &&
            canReusePublishedNaturalGround(plan, published?.sourcePlan)
          ) {
            adoptPlanningHeightmap(plan, runtime.terrainHeightmap);
          }
        },
        templateCatalog: (plan) => {
          const published = options.readPublished();
          if (!published) return undefined;
          if (plan === options.planning.result?.plan || plan === published.sourcePlan) {
            return published.templateVegetation;
          }
          if (
            published.sourcePlan &&
            canReusePublishedNaturalGround(plan, published.sourcePlan) &&
            plan.worldTemplateSite === published.sourcePlan.worldTemplateSite
          ) {
            return published.templateVegetation;
          }
          return undefined;
        },
        nativeCatalog: (plan, revision, population) => {
          const published = options.readPublished();
          const runtime = published?.vegetation;
          if (!runtime) return undefined;
          const resolvedPopulation = typeof population === "function" ? population() : population;
          const treeInstancesRef = resolvedPopulation?.treeInstances;
          if (
            cachedDraftNativeCatalog &&
            cachedDraftNativeCatalog.plan === plan &&
            cachedDraftNativeCatalog.revision === revision &&
            cachedDraftNativeCatalog.treeInstancesRef === treeInstancesRef &&
            cachedDraftNativeCatalog.runtime === runtime
          ) {
            return cachedDraftNativeCatalog.value;
          }
          let snapshot: Parameters<typeof planningVegetationObjects>[0];
          if (plan === published.sourcePlan && typeof runtime.getAuthoringSnapshot === "function") {
            snapshot = runtime.getAuthoringSnapshot();
          } else {
            const canReuseGround = canReusePublishedNaturalGround(plan, published.sourcePlan);
            if (canReuseGround && !cachedPlanningHeightmap(plan) && runtime.terrainHeightmap) {
              adoptPlanningHeightmap(plan, runtime.terrainHeightmap);
            }
            const generatedTrees = runtime.generatedNaturalTrees;
            let cachedGeneratedTrees: typeof generatedTrees;
            if (
              canReuseGround &&
              published.sourcePlan &&
              plan.landscapes === published.sourcePlan.landscapes &&
              generatedTrees !== undefined
            ) {
              const prevRemoved = planningRemovedObjectIds(published.sourcePlan.authoredResources ?? []);
              const currRemoved = planningRemovedObjectIds(plan.authoredResources ?? []);
              let removedMonotonic = true;
              for (const id of prevRemoved) {
                if (!currRemoved.has(id)) {
                  removedMonotonic = false;
                  break;
                }
              }
              if (removedMonotonic) {
                cachedGeneratedTrees =
                  currRemoved.size === prevRemoved.size
                    ? generatedTrees
                    : generatedTrees.filter((t) => !currRemoved.has(t.id));
              }
            }
            snapshot = {
              trees: planningEditablePlants(
                plan,
                planningGroundSurface(plan),
                runtime.plantAssets,
                resolvedPopulation,
                runtime.activeExcludedAssetIds,
                cachedGeneratedTrees
              ),
              authoredPlantIds: (plan.authoredResources ?? [])
                .filter(
                  (resource) =>
                    resource.resourceType === "vegetation-brush" &&
                    ["tree", "shrub", "flower"].includes(resource.properties.category)
                )
                .map((resource) => resource.resourceId),
              flowers: plan.flowerRegions ?? [],
              seed: plan.parameters.seed
            };
          }
          const value = {
            assets: planningVegetationCatalog({ getAuthoringSnapshot: () => snapshot }),
            objects: planningVegetationObjects(snapshot, revision)
          };
          cachedDraftNativeCatalog = { plan, revision, treeInstancesRef, runtime, value };
          return value;
        }
      },
      options.animals
    );
  }

  private parameterAuthoring(
    session: PlanningSession
  ): import("../../../../agent-adapter/tools/parameter-tools.ts").SeedWorldParameterAuthoring {
    return {
      forSession: (draft) => this.parameterAuthoring(draft),
      describe: (component) => session.describe().filter((item) => !component || item.type === component),
      query: (filter) => session.query(filter),
      inspect: (id) => ({ ...session.inspect(id), versionToken: String(session.document.revision) }),
      apply: async (commands, token, signal) => {
        signal.throwIfAborted();
        if (!/^(0|[1-9]\d*)$/.test(token) || !Number.isSafeInteger(Number(token)))
          throw new Error("Invalid versionToken");
        const receipt = await (session === this.options.planning
          ? this.dispatchParameters(commands, Number(token))
          : session.dispatchParameters(commands, Number(token)));
        return { ...receipt, versionToken: String(receipt.revision) };
      }
    };
  }

  get assistant(): SeedWorldChatPanel | undefined {
    return this.panel;
  }
  get listening(): boolean {
    return this.panel?.listening ?? false;
  }
  /** True across the entire assistant turn, including idle network waits for remote LLM token streaming. */
  get isAssistantBusy(): boolean {
    return Boolean(this.panel?.busy);
  }
  /** True only while local heavy work (agent initialization, tool/script execution, or planning commit) is active. */
  get isLocalTransactionActive(): boolean {
    if (this.localEditDepth > 0) return true;
    const session = this.panel?.session;
    if (!session?.running) return false;
    if (session.state === "preparing") return true;
    return this.activeSessionToolCount > 0 || this.activeSessionScriptCount > 0;
  }
  /**
   * True when voice capture or local heavy transaction work is active.
   * Remote LLM streaming waits (`isAssistantBusy && !isLocalTransactionActive`) keep this false
   * so post-ready background shader warmup can run asynchronously instead of starving at 0%.
   */
  get isAssistantActive(): boolean {
    return Boolean(this.panel?.listening) || this.isLocalTransactionActive;
  }

  /** Create hidden presentation resources while Loading still owns the screen.
   * The public assistant and input entry remain gated by show() after publication. */
  preparePresentation(): SeedWorldChatPanel {
    if (this.disposed) throw new Error("Seed World session has been disposed");
    if (!this.panel) {
      const panel = mountSeedWorldChatPanel({
        nativeEditor: this.options.nativeEditor,
        projectFiles: this.options.projectFiles,
        application: this.application,
        editorExtensions: this.options.editorExtensions,
        loadEditorExtensions: this.options.loadEditorExtensions,
        engine: this.options.engine,
        root: this.options.root,
        camera: this.options.camera,
        setWorldInputEnabled: this.options.setWorldInputEnabled,
        initiallyOpen: false,
        traceEnabled: false
      });
      this.panel = panel;
      this.attachSessionActivityTracker(panel);
    }
    return this.panel;
  }

  private attachSessionActivityTracker(panel: SeedWorldChatPanel): void {
    this.unsubscribeSessionEvents?.();
    this.activeSessionToolCount = 0;
    this.activeSessionScriptCount = 0;
    if (typeof panel.session?.subscribe !== "function") return;
    this.unsubscribeSessionEvents = panel.session.subscribe((event) => {
      switch (event.type) {
        case "task_started":
          this.activeSessionToolCount = 0;
          this.activeSessionScriptCount = 0;
          break;
        case "tool_started":
          this.activeSessionToolCount++;
          break;
        case "tool_finished":
          this.activeSessionToolCount = Math.max(0, this.activeSessionToolCount - 1);
          break;
        case "script_started":
          this.activeSessionScriptCount++;
          break;
        case "script_finished":
          this.activeSessionScriptCount = Math.max(0, this.activeSessionScriptCount - 1);
          break;
        case "task_completed":
        case "task_failed":
          this.activeSessionToolCount = 0;
          this.activeSessionScriptCount = 0;
          break;
      }
    });
  }

  /** Mounts the original Galacean UI panel, with its real Agent and speech lifecycle. */
  show(): void {
    if (this.disposed) throw new Error("Seed World session has been disposed");
    if (!this.options.readPublished() || !this.options.isActive()) throw new Error("Seed World is not published");
    const panel = this.preparePresentation();
    if (!this.presentationShown) {
      this.presentationShown = true;
      if (this.options.traceEnabled) panel.debug.enable();
    }
    if (typeof window !== "undefined") {
      window.seedWorldAI = panel;
      window.seedWorldAIError = undefined;
      if (import.meta.env.DEV) window.seedWorldPlanning = this.parameterDebug;
    }
    panel.show();
  }
  hide(): void {
    this.panel?.hide();
  }

  /** Authoring always crosses the same validated component boundary as the planning inspector. */
  async dispatchParameters(
    commands: PlanningParameterCommand[],
    expectedRevision?: number,
    options?: PlanningEditOptions
  ) {
    if (this.disposed) throw new Error("Seed World session has been disposed");
    return this.editPlanning((session) => session.dispatchParameters(commands, expectedRevision, options));
  }
  private async editPlanning(
    operation: (
      session: PlanningSession
    ) => Promise<import("@galacean/engine-world-planning/spatial/PlanningSession").EditReceipt>
  ) {
    if (this.disposed) throw new Error("Seed World session has been disposed");
    const editor = this.options.nativeEditor;
    if (!editor) throw new Error("Project editor is not mounted");
    const signal = this.authoringLifetime.signal;
    const edit = beginSeedWorldProjectEdit(this.application, editor, crypto.randomUUID(), signal);
    this.localEditDepth++;
    try {
      const receipt = await edit.runPlanning(operation);
      if (receipt.status !== "accepted") return receipt;
      await edit.prepare(signal);
      await edit.commit();
      await edit.activate(signal);
      return receipt;
    } finally {
      this.localEditDepth = Math.max(0, this.localEditDepth - 1);
      edit.discard();
    }
  }
  describeParameters() {
    return this.options.planning.describe();
  }
  queryElements(filter: Parameters<PlanningSession["query"]>[0] = {}) {
    return this.options.planning.query(filter);
  }
  inspectElement(id: string) {
    return this.options.planning.inspect(id);
  }

  /** Compatibility port rejects removed legacy horse commands; current tool discovery does not expose them. */
  async commandMount(
    _input: Readonly<SeedWorldMountCommandInput>,
    signal: AbortSignal
  ): Promise<SeedWorldMountCommandResult> {
    signal.throwIfAborted();
    throw new Error("NOT_SUPPORTED: 当前动物注册没有骑乘能力，旧马入口已移除。");
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.authoringLifetime.abort(new Error("Seed World session disposed"));
    if (typeof window !== "undefined" && window.seedWorldAI === this.panel) window.seedWorldAI = undefined;
    if (typeof window !== "undefined" && window.seedWorldPlanning === this.parameterDebug)
      window.seedWorldPlanning = undefined;
    this.unsubscribeSessionEvents?.();
    this.unsubscribeSessionEvents = undefined;
    this.activeSessionToolCount = 0;
    this.activeSessionScriptCount = 0;
    this.panel?.session.dispose();
    this.panel?.destroy();
    this.panel = undefined;
  }
}
