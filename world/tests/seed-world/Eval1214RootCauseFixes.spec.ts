import fs from "node:fs";
import path from "node:path";
import { Loader, type Texture2D } from "@galacean/engine";
import { createAgentProjectFiles, projectDeclarationModules } from "@galacean/engine-ai-chat/ai-chat/agent-project-files";
import { nativeFileDefinitions } from "@galacean/engine-ai-chat/ai-chat/agent-native-files";
import { AgentLoop } from "@galacean/engine-ai-chat/ai-chat/agent-loop";
import { AGENT_PROTOCOL } from "@galacean/engine-ai-chat/ai-chat/agent-protocol";
import { MODEL_REQUEST_STATUS } from "@galacean/engine-ai-chat/ai-chat/model-recovery";
import type { AgentApiDeclarationModule } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import { WorkerAgentScriptChecker, type AgentCheckRequest } from "@galacean/engine-ai-chat/ai-chat/agent-worker-checker";
import { BuildingManager } from "@galacean/engine-building/building/parts/architecture/BuildingManager";
import { wallCorner } from "@galacean/engine-building/building/partTypes/House";
import { WaterRenderContractCompiler } from "@galacean/engine-water/water/compiler/surface/WaterRenderContractCompiler";
import { OCEAN_MATERIAL_PROPERTY_RANGES } from "@galacean/engine-water/water/native/OceanMaterialPropertyUI";
import {
  createWaterMaterialDefaults,
  resolveWaterMaterialFileLook,
  WATER_MATERIAL_TEXTURE_SLOTS
} from "@galacean/engine-water/water/native/WaterMaterialFile";
import { createWaterQualityPlanV2 } from "@galacean/engine-water/water/authoring/quality/WaterQualityPlan";
import { createOceanTuningFromRenderContract } from "@galacean/engine-water/water/runtime/ocean/OceanRenderContract";
import { LAKE_WATER_LOOK_PRESET_ID, registerLakeWaterLook } from "@galacean/engine-water/water/presets/lake/LakeWaterLook";
import { WaterBodyAssetRegistry } from "@galacean/engine-water/water/runtime/body/WaterBodyAssetRegistry";
import {
  createOilPaintLakeAppearanceAsset,
  isUnmodifiedStockLakeMaterialFile,
  isUnmodifiedStockLakeMaterialLook,
  mergeOilPaintLakeMaterialLook,
  OIL_PAINT_DEFAULT_LAKE_MATERIAL_PATH,
  OIL_PAINT_LAKE_OPTICS_PROFILE,
  OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID
} from "@galacean/engine-world-planning/spatial/oil-paint/OilPaintWaterTextures";
import { WORLD_TEMPLATE_ART } from "@galacean/engine-world-planning/spatial/WorldTemplateArtDirection";
import { worldTemplatePaletteValues, createTemplatePlanningDocument } from "@galacean/engine-world-planning/spatial/WorldTemplateAuthoring";
import { generatePlanningDocument } from "@galacean/engine-world-planning/spatial/PlanningRuntime";
import { planningHeightmap } from "@galacean/engine-world-planning/semantic-study/PlanningHeightmap";
import { planningAlphamap } from "@galacean/engine-world-planning/semantic-study/PlanningAlphamap";
import { compilePlanningPopulation } from "@galacean/engine-world-planning/spatial/runtime/PlanningPopulationData";
import { planningSurfacePublicationGate } from "@galacean/engine-world-planning/spatial/runtime/PlanningWaterPublication";
import { RuntimeProjectEdit } from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { RUNTIME_PROJECT_SAVE_VERSION } from "@galacean/engine-project/runtime-editor/project/runtime-project";
import { RuntimeSceneEdit } from "@galacean/engine-runtime-editor/runtime-editor/scene/runtime-scene-edit";
import { runtimeSceneApi } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-scene-api";
import { nativeToolSchemas } from "@galacean/engine-runtime-editor/runtime-editor-agent/runtime-native-tools";
import { nativeAssetFormats } from "@galacean/engine-runtime-editor/project/runtime-native-formats";
import {
  authoredTreeClusterMaximumFootprintMetres,
  compileAuthoredVegetation
} from "@galacean/engine-world-planning/spatial/ecology/AuthoredVegetation";
import { planningEditablePlants } from "@galacean/engine-world-planning/spatial/runtime/PlanningNaturalVegetation";
import { NATURAL_VEGETATION_PALETTES } from "@galacean/engine-world-planning/runtime/NaturalVegetationLayers";
import type { PlanningResource } from "@galacean/engine-world-planning/spatial/PlanningResources";
import {
  planningSourceDocument,
  writePlanningProjectSource
} from "../../demos/seed-world/src/planning/spatial/runtime/PlanningProjectSource";
import { initializePlanningWater, preparePlanningWaterSource } from "../../demos/seed-world/src/planning/spatial/runtime/PlanningWaterInitialization";
import { WATER_COMPONENT } from "../../demos/seed-world/src/planning/spatial/PlanningWaterSource";
import { FrozenViewIdentityTexture } from "@galacean/engine-world-planning/world/FrozenViewIdentityTexture";
import { describe, expect, it, vi } from "vitest";
import { SeedWorldAgentApplication } from "../../demos/seed-world/agent-adapter/SeedWorldAgentApplication";
import { createSeedWorldWaterTools } from "../../demos/seed-world/agent-adapter/tools/water-tools";
import { createSeedWorldKnowledge } from "../../demos/seed-world/agent-adapter/SeedWorldKnowledge";
import { createSeedWorldEngineDraft } from "../../demos/seed-world/agent-adapter/SeedWorldEngineDraft";
import type { SeedWorldEnginePort, SeedWorldLiveState } from "@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort";
import { formatSeedWorldChatDisplayText } from "../../demos/seed-world/assistant/SeedWorldChatPanel";
import { projectSeedWorldTask } from "../../demos/seed-world/assistant/SeedWorldTaskPresentation";
import { SessionData } from "@galacean/engine-ai-chat/ai-chat/session-data";

const repoRoot = path.resolve(__dirname, "../../..");

describe("12.14 World Engine Audit Root-Cause Fixes (B1-B13)", () => {
  it("B1: restores emerald-forest night moonlight, titan-wasteland sunset full moon, and C1 power-toe contrast in UberPost", () => {
    expect(WORLD_TEMPLATE_ART["emerald-forest"]!.lighting.moonLightIntensity).toBeGreaterThanOrEqual(0.25);
    expect(WORLD_TEMPLATE_ART["emerald-forest"]!.lighting.starIntensity).toBeGreaterThan(0);
    expect(WORLD_TEMPLATE_ART["titan-wasteland"]!.solarPosition!.dayOfYear).toBe(170);

    const uberPost = fs.readFileSync(
      path.join(repoRoot, "packages/shader/src/ShaderLibrary/PostProcess/UberPost.glsl"),
      "utf8"
    );
    expect(uberPost).toContain("toeContrast");
    expect(uberPost).toContain("invContrastPivot");

    // Verify C1 continuity at pivot = 0.18 and strictly positive shadow preservation for k > 1.
    const pivot = 0.18;
    const k = 1.25;
    const evalContrast = (x: number) =>
      x >= pivot ? (x - pivot) * k + pivot : x > 1e-7 ? pivot * Math.pow(Math.max(x / pivot, 1e-6), k) : 0;
    expect(evalContrast(0.036)).toBeGreaterThan(0.002); // Old linear formula clipped 0.036 to 0.0!
    expect(Math.abs(evalContrast(pivot - 1e-5) - evalContrast(pivot + 1e-5))).toBeLessThan(5e-5);
    const leftSlope = (evalContrast(pivot) - evalContrast(pivot - 1e-5)) / 1e-5;
    const rightSlope = (evalContrast(pivot + 1e-5) - evalContrast(pivot)) / 1e-5;
    expect(Math.abs(leftSlope - rightSlope)).toBeLessThan(2e-3);
  });

  it("B7: unblocks oil-paint flower species while keeping initial wildflower coverage at 0 and protecting flower/pigment hues in shader", () => {
    const oilTemplate = WORLD_TEMPLATE_ART["oil-paint"]!;
    expect(oilTemplate.flowerCoverage).toBe(0);
    expect(oilTemplate.excludedVegetationIds).not.toContain("SM_Flower_01_01");
    expect(oilTemplate.excludedVegetationIds).not.toContain("SM_Flower_08_03");
    expect(oilTemplate.excludedVegetationIds).toContain("SM_Flower_09_01");
    expect(oilTemplate.initialLandscape?.["vegetation.flowers"]).toBeGreaterThan(0.5);

    const foliageLighting = fs.readFileSync(
      path.join(repoRoot, "packages/terrain/src/shaders/shared/FoliageLighting.glsl"),
      "utf8"
    );
    const vegetationShader = fs.readFileSync(
      path.join(repoRoot, "packages/terrain/src/shaders/Vegetation.shader"),
      "utf8"
    );
    expect(foliageLighting).toContain("defined(MATERIAL_VEGETATION_CLIMATE_FLOWER)");
    expect(foliageLighting).toContain("TERRAIN_PROJECT_OIL_PALETTE_SCALE(varyings)");
    expect(vegetationShader).toContain("1.0 - clamp(varyings.plantPigment.a, 0.0, 1.0)");
  });

  it("B8: preserves Ocean foam alpha 0.12156863, supports disabling Ocean caustics, and guards missing-seabed pixels in ForwardPass", () => {
    const file = createWaterMaterialDefaults("ocean");
    const compileOcean = (mutator?: (mat: typeof file) => void) => {
      const clone = structuredClone(file);
      mutator?.(clone);
      const snap = resolveWaterMaterialFileLook(clone);
      const compiled = WaterRenderContractCompiler.compile({
        sourceId: snap.look.id,
        look: snap.look,
        appearance: snap.appearance.appearance,
        fieldDependencies: snap.appearance.fieldDependencies!,
        optics: snap.optics,
        reflectionIntent: snap.reflectionPolicy,
        renderState: snap.renderState,
        resources: [],
        qualityPlan: createWaterQualityPlanV2({
          id: "ocean-test",
          geometry: "high",
          surfaceShading: "high",
          sceneFields: "scene-color-depth",
          reflectionBudget: { environment: true, screenSpace: false },
          surfaceEffectBudget: { caustics: true },
          query: "off",
          spatialField: {
            maximumHorizontalError: 1,
            maximumDepthError: 0,
            maximumGpuDepthDecodeError: 1,
            maximumGpuShoreDecodeError: 1,
            maximumAtlasPixels: 1048576
          }
        })
      });
      expect(compiled.valid).toBe(true);
      return { contract: compiled.data!, tuning: createOceanTuningFromRenderContract(compiled.data!) };
    };

    const baseline = compileOcean();
    expect(baseline.tuning.surfaceFoam.color[3]).toBeCloseTo(0.12156863, 5);
    expect(baseline.contract.optics.caustics).not.toBe(false);

    const noCaustics = compileOcean((mat) => {
      mat.shaderData.material_Water_optics_caustics.value = false;
    });
    expect(noCaustics.contract.optics.caustics).toBe(false);

    const forwardPass = fs.readFileSync(
      path.join(repoRoot, "packages/water/src/water/shaders/ocean/ForwardPass.glsl"),
      "utf8"
    );
    expect(forwardPass).toContain("seabedDepthAvailable");
    expect(forwardPass).toContain("causticsTransmission");
  });

  it("B8 (oil-paint lake SSOT): merges .mat depth/clarity/caustics edits onto oil-paint lake Look while preserving swirl normal layers", () => {
    const registry = new WaterBodyAssetRegistry();
    registerLakeWaterLook(registry);
    const preset = registry.getLookAuthoringSnapshot(LAKE_WATER_LOOK_PRESET_ID);
    const baseOilLook = {
      ...preset,
      appearance: {
        ...preset.appearance,
        appearance: createOilPaintLakeAppearanceAsset(preset.appearance.appearance, "oil-base", 1.35)
      },
      optics: {
        ...preset.optics,
        profile: { ...preset.optics.profile, ...OIL_PAINT_LAKE_OPTICS_PROFILE }
      }
    };

    const mat = createWaterMaterialDefaults("lake");
    mat.shaderData.material_AppearanceV2DepthDistance.value = 28;
    mat.shaderData.material_Water_optics_profile_reflectionIntensity.value = 0.25;
    mat.shaderData.material_Water_optics_caustics.value = false;
    const editedLook = resolveWaterMaterialFileLook(mat);

    const merged = mergeOilPaintLakeMaterialLook(baseOilLook, editedLook, [false, false], "oil-edited");
    expect("distanceMeters" in merged.appearance.appearance.depthResponse && merged.appearance.appearance.depthResponse.distanceMeters).toBe(28);
    expect(merged.optics.profile.reflectionIntensity).toBeCloseTo(0.25, 5);
    expect(merged.appearance.appearance.caustics).toBeUndefined();
    expect(merged.appearance.appearance.detailLayers[0]?.textureAssetId).toBe(OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID);
  });

  it("B2 & B9: coalesces consecutive environment transitions in SeedWorldEngineDraft.activate into one transition", async () => {
    const liveState: SeedWorldLiveState = {
      world: { rootSeed: 1, sizeMetres: 1024 },
      cameraMode: "roam",
      camera: { position: [512, 20, 512], forward: [0, 0, -1], yawDegrees: 0, pitchDegrees: 0 },
      environment: {
        timeHours: 14,
        playing: false,
        timeScale: 600,
        season: "summer",
        weatherChannels: { skyLighting: "clear", cloud: "scattered", precipitation: "none", wind: "breeze", lightning: "none" },
        atmosphere: { fogEnabled: true, fogDensity: 0.0004, sunIntensity: 3, shadowStrength: 0.8, ambientIntensity: 1, exposureCompensation: 0 }
      },
      objects: []
    };
    const updateEnvironment = vi.fn(async () => ({
      timeHours: 20,
      season: "autumn" as const,
      weatherChannels: liveState.environment.weatherChannels,
      atmosphere: liveState.environment.atmosphere
    }));
    const basePort = {
      readWorldState: () => liveState,
      updateEnvironment
    } as unknown as SeedWorldEnginePort;

    const draft = createSeedWorldEngineDraft(
      basePort,
      {
        environment: (current, input) => ({
          state: {
            ...current,
            environment: {
              ...current.environment,
              ...(input.timeHours !== undefined ? { timeHours: input.timeHours } : {}),
              ...(input.season !== undefined ? { season: input.season } : {})
            }
          },
          forward: { ...input, fromTimeHours: current.environment.timeHours },
          previous: { timeHours: current.environment.timeHours, season: current.environment.season }
        }),
        teleport: () => ({ cameraPosition: [0, 0, 0] }),
        restoreCamera: () => {},
        validateMount: () => {}
      },
      "exec-1",
      {}
    );
    const signal = new AbortController().signal;
    await draft.port.updateEnvironment({ timeHours: 20, transitionDuration: 1.5, waitForIbl: true }, signal);
    await draft.port.updateEnvironment({ season: "autumn", transitionDuration: 2.0, waitForIbl: true }, signal);
    draft.seal();
    await draft.activate(signal);

    expect(updateEnvironment).toHaveBeenCalledTimes(1);
    expect(updateEnvironment.mock.calls[0]?.[0]).toMatchObject({
      fromTimeHours: 14,
      timeHours: 20,
      season: "autumn",
      transitionDuration: 2.0,
      waitForIbl: true
    });
  });

  it("B12: registers BuildingManager with Loader, suppresses cornerStone on wooden_plank walls, and resolves per-instance pick refs", () => {
    expect(Loader.getClass("BuildingManager")).toBe(BuildingManager);
    expect(Loader.getClassName(BuildingManager)).toBe("BuildingManager");

    const makeWallParticipant = (key: string, points: [number, number, number][], source: string) =>
      ({
        key,
        group: "g1",
        type: "wall",
        geometry: {
          original: {
            elements: {
              face: {
                kind: "surface",
                surface: {
                  kind: "wallChart",
                  params: {
                    points,
                    top: points.map((p) => p[1] + 3),
                    nominalInner: 0.1,
                    nominalOuter: 0.1,
                    uOffset: key === "w1" ? 0 : 4
                  }
                }
              }
            }
          }
        },
        unit: { source, scale: [0.5, 0.4375, 0.1] },
        occupied: [],
        elements: {}
      }) as unknown as Parameters<typeof wallCorner>[0]["parts"][number];

    const brickA = makeWallParticipant("w1", [[0, 0, 0], [4, 0, 0]], "brick");
    const brickB = makeWallParticipant("w2", [[4, 0, 0], [4, 0, 4]], "brick");
    const woodA = makeWallParticipant("w1", [[0, 0, 0], [4, 0, 0]], "wooden_plank");
    const woodB = makeWallParticipant("w2", [[4, 0, 0], [4, 0, 4]], "wooden_plank");

    const brickCorner = wallCorner({ parts: [brickA, brickB], attached: [], params: {}, seed: 1 });
    expect(brickCorner.derive?.some((d) => d.type === "cornerStone")).toBe(true);

    const timberCorner = wallCorner({ parts: [woodA, woodB], attached: [], params: {}, seed: 1 });
    expect(timberCorner.derive ?? []).toHaveLength(0);

    const mockTexture = {
      width: 2,
      height: 2,
      destroyed: false,
      isGCIgnored: false,
      engine: { on: vi.fn(), off: vi.fn() },
      destroy: vi.fn()
    } as unknown as Texture2D;
    const identity = new FrozenViewIdentityTexture(
      mockTexture,
      [
        {
          base: 1,
          count: 2,
          instanced: true,
          ref: { entityId: 900, componentId: 901, componentType: "MeshRenderer" },
          keys: ["frame#part:wall-1", "frame#part:plaster-1"],
          refs: [
            { entityId: 101, componentId: 201, componentType: "BuildingPartComponent" },
            { entityId: 102, componentId: 202, componentType: "BuildingPartComponent" }
          ]
        }
      ],
      {
        identityBits: 16,
        near: 0.1,
        far: 1000,
        inverseProjection: new Array(16).fill(0),
        cameraWorld: new Array(16).fill(0),
        viewport: [0, 0, 1, 1]
      }
    );
    expect(identity.resolve(1)).toEqual({
      entityId: 101,
      componentId: 201,
      componentType: "BuildingPartComponent",
      instanceIndex: 0,
      instanceKey: "frame#part:wall-1"
    });
    expect(identity.resolve(2)).toEqual({
      entityId: 102,
      componentId: 202,
      componentType: "BuildingPartComponent",
      instanceIndex: 1,
      instanceKey: "frame#part:plaster-1"
    });
    identity.dispose();
  });

  it("B3: water.digLake carves an authored lake basin in front of the player with a safe dry-collar referenceLevel", async () => {
    const createWater = vi.fn(async () => ({
      status: "accepted" as const,
      revision: 2,
      changedIds: ["lake:authored:test"],
      diagnostics: []
    }));
    const mockEngine = {
      readWorldState: () => ({
        world: { rootSeed: 42, sizeMetres: 1024 },
        cameraMode: "roam",
        camera: { position: [512, 18, 512], forward: [0, 0, -1], yawDegrees: 0, pitchDegrees: 0 },
        environment: {
          timeHours: 12,
          playing: false,
          timeScale: 600,
          season: "summer",
          weatherChannels: { skyLighting: "clear", cloud: "scattered", precipitation: "none", wind: "breeze", lightning: "none" },
          atmosphere: { fogEnabled: true, fogDensity: 0.0004, sunIntensity: 3, shadowStrength: 0.8, ambientIntensity: 1, exposureCompensation: 0 }
        },
        objects: []
      }),
      queryWorldPoints: ({ positions }: { positions: { x: number; z: number }[] }) => ({
        samples: positions.map(() => ({
          insideWorld: true,
          height: 12.5,
          slope: 0.02,
          moisture: 0.3,
          water: false,
          riverDistanceMetres: 100,
          roadDistanceMetres: 50
        }))
      })
    } as unknown as SeedWorldEnginePort;

    const app = new SeedWorldAgentApplication(mockEngine, {
      createWater,
      riverPlacementTest: () => () => true,
      lakePlacementPlanner: () => ({
        fitsPlan: () => true,
        referenceLevel: () => 12.4
      })
    } as unknown as ConstructorParameters<typeof SeedWorldAgentApplication>[1]);

    const result = await app.digLake({ distanceMetres: 25, lengthMetres: 20, widthMetres: 16, depthMetres: 2.2 }, new AbortController().signal);
    expect(result.id).toMatch(/^lake:authored:/);
    expect(result.center.x).toBeCloseTo(512, 3);
    expect(result.center.z).toBeCloseTo(487, 3);
    expect(result.waterLevel).toBeCloseTo(12.4, 3);
    expect(result.shoreline).toHaveLength(24);
    expect(createWater).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "lake",
        parameters: expect.objectContaining({
          referenceLevel: 12.4,
          depthM: 2.2,
          allowCarving: true
        })
      })
    );
  });

  it("B4, B5, B6, B10: prewarms and caches checker declarations, uses '正在思考', filters leaked English CoT, and strips HUD Markdown", async () => {
    expect(MODEL_REQUEST_STATUS).toBe("正在思考");

    const posted: AgentCheckRequest[] = [];
    const mockWorker = {
      onmessage: undefined as ((ev: { data: unknown }) => void) | undefined,
      onerror: undefined as unknown,
      onmessageerror: undefined as unknown,
      postMessage: vi.fn((req: AgentCheckRequest) => {
        posted.push(structuredClone(req));
      }),
      terminate: vi.fn()
    };
    const checker = new WorkerAgentScriptChecker(() => mockWorker as unknown as Worker);
    const declarations: AgentApiDeclarationModule[] = [
      { id: "declare/a.d.ts", source: 'import type { M } from "./middle"; export type A = M;', imports: ["declare/middle.d.ts"] },
      { id: "declare/middle.d.ts", source: "export type M = 2;", imports: [] },
      { id: "declare/z.d.ts", source: "declare const tools: {};", imports: [] }
    ];
    // Only the host catalog needs the import graph. The checker resolves imports from the source.
    const workerDeclaration = ({ id, source }: AgentApiDeclarationModule) => ({ id, source });
    checker.prewarm(declarations);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.warmup).toBe(true);
    expect(posted[0]?.declarations).toEqual(declarations.map(workerDeclaration));
    mockWorker.onmessage?.({ data: { id: posted[0]!.id } });

    // Project through `projectDeclarationModules` (allocates a brand-new outer array as AgentLoop does on every `execute`).
    const vfs = createAgentProjectFiles({ entries: [], modules: declarations }, []);
    const projectedModules = projectDeclarationModules(vfs, declarations);
    expect(projectedModules).not.toBe(declarations);

    const checkPromise = checker.checkAndCompile("return 1;", projectedModules, new AbortController().signal);
    expect(posted).toHaveLength(2);
    expect(posted[1]).toMatchObject({
      source: "return 1;",
      declarations: [],
      declarationsCached: true
    });
    mockWorker.onmessage?.({ data: { id: posted[1]!.id, executableSource: "return 1;" } });
    expect(await checkPromise).toEqual({ executableSource: "return 1;" });

    // Next turn's `prewarm(declarations)` hits the content cache without re-posting warmup IPC.
    checker.prewarm(declarations);
    expect(posted).toHaveLength(2);

    // Modifying a middle module on the same array length invalidates the cache and re-sends full declarations.
    const mutatedMiddle = [declarations[0]!, { ...declarations[1]!, source: "export type M = 99;" }, declarations[2]!];
    const secondCheck = checker.checkAndCompile("return 2;", mutatedMiddle, new AbortController().signal);
    expect(posted).toHaveLength(3);
    expect(posted[2]?.declarationsCached).toBeUndefined();
    expect(posted[2]?.declarations).toEqual(mutatedMiddle.map(workerDeclaration));
    mockWorker.onmessage?.({ data: { id: posted[2]!.id, executableSource: "return 2;" } });
    expect(await secondCheck).toEqual({ executableSource: "return 2;" });
    checker.dispose();

    // Verify Ocean foam intensity UI range matches OceanRuntimeTuning [0, 1] and oil-paint leaves wildflower petal slots untouched.
    expect(OCEAN_MATERIAL_PROPERTY_RANGES.material_Water_look_foam_intensity).toEqual([0, 1, 0.01]);
    const oilPaletteValues = worldTemplatePaletteValues("oil-paint");
    const oilPlantMaterialKeys = Object.keys(oilPaletteValues.plantMaterial ?? {});
    expect(oilPlantMaterialKeys.some((k) => k.startsWith("SM_Flower_01_01."))).toBe(false);
    expect(oilPlantMaterialKeys.some((k) => k.startsWith("SM_Flower_08_03."))).toBe(false);

    // Verify full-scene heightTransition still blocks local publication even when dependentSolids is true.
    const gateVerdict = planningSurfacePublicationGate(
      {
        vegetation: {} as never,
        world: { settleLocalHeightTransition: () => {} } as never,
        heightTransition: { fields: { heightSamples: new Float32Array([1]) } } as never,
        data: { fields: { heightSamples: new Float32Array([2]) } } as never
      } as never,
      { entities: {} } as never,
      { entities: {} } as never,
      { waterOverlay: { mode: "overlay" } } as never,
      false,
      undefined,
      true
    );
    expect(gateVerdict).toBe("terrain-transition-active");

    const data = new SessionData();
    data.begin({ id: "in-1", text: "把面前的房子刷成白色", inputSource: "text" }, {}, 0);
    data.accept({ type: "task_started", taskId: "t-1", input: "把面前的房子刷成白色", inputSource: "text" });
    data.accept({
      type: "model_finished",
      taskId: "t-1",
      step: {
        step: 1,
        decision: { type: "snapshot" },
        attempts: [{ attempt: 1, rawContent: "Let me capture a snapshot first to locate the house.", error: null }]
      }
    });
    const projected = projectSeedWorldTask(data.snapshot("executing", false, false, []));
    expect(projected.text).toBe("查看当前画面");
    expect(projected.details).not.toContain("Let me capture");

    expect(formatSeedWorldChatDisplayText("### 调整完成 ✨\n已将**风车**的墙面改为`奶油白`。")).toBe(
      "调整完成 \n已将风车的墙面改为奶油白。"
    );
  });

  it("Round 1 CR regressions: isolates cached waterMask from Worker Transferable detach and binds oil-paint lakes to swirl-normal material", () => {
    const oilDoc = createTemplatePlanningDocument(20261214, "oil-paint");
    const generated = generatePlanningDocument(oilDoc, undefined, [], undefined, { environment: false });
    expect(generated.accepted).toBe(true);
    const plan = generated.plan;
    const height = planningHeightmap(plan);
    const alpha = planningAlphamap(plan, height);

    // 1. Detaching `first.fields.waterMask.buffer` across a Worker MessageChannel must not detach cached mask for `height`.
    const first = compilePlanningPopulation(plan, { height, alpha });
    expect(first.fields.waterMask.byteLength).toBeGreaterThan(0);
    const ch1 = new MessageChannel();
    ch1.port1.postMessage(first.fields.waterMask, [first.fields.waterMask.buffer]);
    ch1.port1.close();
    ch1.port2.close();
    expect(first.fields.waterMask.byteLength).toBe(0);

    const second = compilePlanningPopulation(plan, { height, alpha });
    expect(second.fields.waterMask.byteLength).toBeGreaterThan(0);
    const ch2 = new MessageChannel();
    expect(() => ch2.port1.postMessage(second.fields.waterMask, [second.fields.waterMask.buffer])).not.toThrow();
    ch2.port1.close();
    ch2.port2.close();

    // 2. `writePlanningProjectSource` in oil-paint generates `template-oil-paint-lake.mat` with null detail textures (preserving Van Gogh swirls)
    //    and binds newly dug authored lakes (`lake:authored:dug-pond`) to it instead of stock `Water/Materials/lake.mat`.
    const stockLakeMat = createWaterMaterialDefaults("lake");
    stockLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_0_texture = {
      type: "Texture",
      value: { $ref: "Water/Textures/grasslands-water-normal-1024.ktx2" } as unknown as null
    };
    stockLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_1_texture = {
      type: "Texture",
      value: { $ref: "Water/Textures/grasslands-water-normal-1024.ktx2" } as unknown as null
    };
    const scenePath = "Main.scene";
    const contents: Record<string, string> = {
      [scenePath]: JSON.stringify({ asset: { version: "2.0" }, scene: { rootEntities: [] }, entities: [], components: [] }),
      "Water/Materials/lake.mat": JSON.stringify(stockLakeMat),
      "Water/Materials/river.mat": JSON.stringify(createWaterMaterialDefaults("river")),
      "Water/Materials/ocean.mat": JSON.stringify(createWaterMaterialDefaults("ocean"))
    };
    const draft = new RuntimeProjectEdit(
      {
        version: RUNTIME_PROJECT_SAVE_VERSION,
        project: {
          scene: scenePath,
          files: Object.keys(contents).map((virtualPath) => ({
            virtualPath,
            path: virtualPath,
            type: virtualPath === scenePath ? "Scene" : "Material"
          }))
        },
        contents
      },
      nativeAssetFormats(() => ({}))
    );
    const planWithDugLake = {
      ...plan,
      waters: [
        ...plan.waters,
        {
          id: "lake:authored:dug-pond",
          label: "Dug Pond",
          kind: "lake" as const,
          outline: [
            { x: 500, z: 500 },
            { x: 520, z: 500 },
            { x: 510, z: 520 }
          ],
          lake: { center: { x: 510, z: 508 }, radiusM: 10, referenceLevel: 5, waterLevel: 5, depthM: 2, carved: true }
        }
      ]
    };
    const docWithWater = initializePlanningWater(draft, oilDoc, planWithDugLake);
    writePlanningProjectSource(draft, scenePath, docWithWater);

    const generatedOilLakeMatRaw = draft.read("Water/Materials/template-oil-paint-lake.mat");
    expect(typeof generatedOilLakeMatRaw).toBe("string");
    const generatedOilLakeMat = JSON.parse(generatedOilLakeMatRaw as string);
    expect(
      generatedOilLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_0_texture?.value
    ).toBeNull();
    expect(
      generatedOilLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_1_texture?.value
    ).toBeNull();
    expect(generatedOilLakeMat.shaderData.material_Water_optics_caustics?.value).toBe(true);

    const registry = new WaterBodyAssetRegistry();
    registerLakeWaterLook(registry);
    const preset = registry.getLookAuthoringSnapshot(LAKE_WATER_LOOK_PRESET_ID);
    const baseOilLook = {
      ...preset,
      appearance: {
        ...preset.appearance,
        appearance: createOilPaintLakeAppearanceAsset(preset.appearance.appearance, "oil-base", 1.35)
      },
      optics: {
        ...preset.optics,
        profile: { ...preset.optics.profile, ...OIL_PAINT_LAKE_OPTICS_PROFILE }
      }
    };
    const customSlots: [boolean, boolean] = [
      Boolean(generatedOilLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_0_texture?.value),
      Boolean(generatedOilLakeMat.shaderData.material_Water_appearance_appearance_detailLayers_1_texture?.value)
    ];
    expect(customSlots).toEqual([false, false]);
    const merged = mergeOilPaintLakeMaterialLook(
      baseOilLook,
      resolveWaterMaterialFileLook(generatedOilLakeMat),
      customSlots,
      "oil-generated"
    );
    expect(merged.appearance.appearance.detailLayers[0]?.textureAssetId).toBe(OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID);
    expect(merged.appearance.appearance.detailLayers[1]?.textureAssetId).toBe(OIL_PAINT_WATER_SWIRL_NORMAL_ASSET_ID);

    const scene = new RuntimeSceneEdit(draft, scenePath);
    const waterComps = scene
      .queryComponents({ type: WATER_COMPONENT })
      .map((rec) => scene.readComponent(rec.id).props?.authoring as { material?: { $ref?: string }; shape?: { kind?: string } } | undefined);
    const lakeRefs = waterComps.filter((a) => a?.shape?.kind === "lake").map((a) => a?.material?.$ref);
    expect(lakeRefs.length).toBeGreaterThan(0);
    expect(lakeRefs).toContain("Water/Materials/template-oil-paint-lake.mat");
    expect(lakeRefs).not.toContain("Water/Materials/lake.mat");
  });

  const stockPath = "Water/Textures/grasslands-water-normal-1024.ktx2";
  const customPath = "Art/Imported/grasslands-water-normal-1024.ktx2";
  function lakeMaterial(customSlot: number | null = null) {
    const material = createWaterMaterialDefaults("lake");
    WATER_MATERIAL_TEXTURE_SLOTS.lake.forEach(({ slot }, index) => {
      material.shaderData[slot].value = { url: index === customSlot ? customPath : stockPath };
    });
    return material;
  }

  it("recognizes scalar edits on cloned lake materials that retain the stock name and normals", () => {
    const stockMat = lakeMaterial();
    expect(isUnmodifiedStockLakeMaterialFile(createWaterMaterialDefaults("lake"))).toBe(true);
    expect(stockMat.name).toBe("lake-water-look-v1");
    expect(isUnmodifiedStockLakeMaterialFile(stockMat)).toBe(true);
    expect(isUnmodifiedStockLakeMaterialLook(resolveWaterMaterialFileLook(stockMat), [false, false])).toBe(true);

    const clonedClearPond = structuredClone(stockMat);
    clonedClearPond.shaderData.material_AppearanceV2DepthDistance = { type: "Float", value: 24 };
    expect(clonedClearPond.name).toBe("lake-water-look-v1");
    expect(isUnmodifiedStockLakeMaterialFile(clonedClearPond)).toBe(false);
    expect(isUnmodifiedStockLakeMaterialLook(resolveWaterMaterialFileLook(clonedClearPond), [false, false])).toBe(false);
  });

  it.each([
    { customSlot: null, expected: OIL_PAINT_DEFAULT_LAKE_MATERIAL_PATH },
    { customSlot: 0, expected: "Water/Materials/lake.mat" },
    { customSlot: 1, expected: "Water/Materials/lake.mat" }
  ])("resolves oil-paint lake normals on creation and save (custom slot $customSlot)", async ({ customSlot, expected }) => {
    const oilDoc = createTemplatePlanningDocument(20261218, "oil-paint");
    const scenePath = "Main.scene";
    const baseContents: Record<string, string> = {
      [scenePath]: JSON.stringify({ asset: { version: "2.0" }, scene: { rootEntities: [] }, entities: [], components: [] }),
      "Water/Materials/lake.mat": JSON.stringify(lakeMaterial(customSlot)),
      "Water/Materials/river.mat": JSON.stringify(createWaterMaterialDefaults("river")),
      "Water/Materials/ocean.mat": JSON.stringify(createWaterMaterialDefaults("ocean"))
    };
    const draft = new RuntimeProjectEdit(
      {
        version: RUNTIME_PROJECT_SAVE_VERSION,
        project: {
          scene: scenePath,
          files: [...Object.keys(baseContents), stockPath, customPath].map((virtualPath) => ({
            virtualPath,
            path: virtualPath,
            type: virtualPath === scenePath ? "Scene" : virtualPath.endsWith(".ktx2") ? "KTX2" : "Material"
          }))
        },
        contents: baseContents
      },
      nativeAssetFormats(() => ({}))
    );
    writePlanningProjectSource(draft, scenePath, oilDoc);
    const beforeNativeLake = draft.preview();

    const scene = new RuntimeSceneEdit(draft, scenePath);
    const nativeEntity = scene.create({ name: "NativeOilPond" });
    const addedComp = scene.addComponent(nativeEntity.id, {
      type: WATER_COMPONENT,
      props: {
        enabled: true,
        authoring: {
          terrain: { mode: "host" },
          material: { $ref: "Water/Materials/lake.mat" },
          shape: {
            kind: "lake",
            referenceLevel: 4,
            levelOffsetM: 0,
            depthM: 1.8,
            bankWidthM: 2,
            allowCarving: true,
            radiusM: 10,
            shoreline: [
              { id: "s0", ring: "shore", x: 480, z: 480 },
              { id: "s1", ring: "shore", x: 500, z: 480 },
              { id: "s2", ring: "shore", x: 490, z: 500 }
            ]
          }
        }
      }
    });
    await preparePlanningWaterSource(() => beforeNativeLake)({
      run: async (fn) => fn({ draft, edited() {} } as never)
    } as never);
    const binding = () => scene.readComponent(addedComp.id).props?.authoring;
    expect(binding()).toMatchObject({ material: { $ref: expected } });
    writePlanningProjectSource(draft, scenePath, planningSourceDocument(draft.preview())!);
    expect(binding()).toMatchObject({ material: { $ref: expected } });
  });

  it("Round 2 CR regressions: synchronizes the VFS prewarm declaration cache", async () => {
    // `WorkerAgentScriptChecker.prewarm()` never enumerates `projectFiles` eagerly, clears `ackedDeclarations`
    //    when posting to FIFO so overlapping `checkAndCompile(D_projected)` sends full VFS-projected declarations,
    //    preserves `D_projected` across subsequent `prewarm(D_raw)` calls, and resets the Worker on `SCRIPT_CHECK_UNAVAILABLE`.
    const posted: AgentCheckRequest[] = [];
    const mockWorker = {
      onmessage: undefined as ((ev: { data: unknown }) => void) | undefined,
      onerror: undefined as unknown,
      onmessageerror: undefined as unknown,
      postMessage: vi.fn((req: AgentCheckRequest) => {
        posted.push(req);
      }),
      terminate: vi.fn()
    };
    const checker = new WorkerAgentScriptChecker(() => mockWorker as unknown as Worker);
    const rawModules = [{ id: "declare/a.d.ts", source: "export type A = 1;", imports: [] }];
    const overriddenSource = "export type A = 2;";
    const pathsSpy = vi.fn(() => ["declare/a.d.ts"]);
    const loop = new AgentLoop({
      definition: {
        systemIdentity: "test",
        toolNames: [],
        scriptApi: { catalog: "", entries: [], modules: rawModules },
        projectFiles: [
          {
            paths: pathsSpy,
            read: (p) => (p === "declare/a.d.ts" ? overriddenSource : undefined)
          }
        ],
        captureSnapshot: async () => ({
          dataUrl: "data:image/png;base64,",
          mimeType: "image/png",
          width: 1,
          height: 1,
          capturedAt: "2026-12-18T00:00:00Z",
          metadata: {}
        })
      },
      tools: [],
      scriptChecker: checker
    });

    // `loop.prewarm()` warms the cold Worker without eagerly enumerating `projectFiles` (`pathsSpy` not called).
    loop.prewarm();
    expect(pathsSpy).not.toHaveBeenCalled();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.warmup).toBe(true);

    // Before `prewarm` acknowledges `onmessage`, `execute` calls `checkAndCompile` with VFS-projected `overriddenSource`:
    // `ackedDeclarations` is still `undefined`, so full `projectedOverride` is sent (never stale `declarationsCached: true`).
    const projectedOverride = [{ id: "declare/a.d.ts", source: overriddenSource }];
    const overlappingCheck = checker.checkAndCompile("return 1;", projectedOverride, new AbortController().signal);
    expect(posted).toHaveLength(2);
    expect(posted[1]?.declarationsCached).toBeUndefined();
    expect(posted[1]?.declarations).toEqual(projectedOverride);
    mockWorker.onmessage?.({ data: { id: posted[1]!.id, executableSource: "return 1;" } });
    expect(await overlappingCheck).toEqual({ executableSource: "return 1;" });

    // Next turn's `loop.prewarm()` must NOT clobber the already-warmed `projectedOverride` cache back to `rawModules`!
    loop.prewarm();
    expect(posted).toHaveLength(2);
    const secondTurnCheck = checker.checkAndCompile("return 2;", projectedOverride, new AbortController().signal);
    expect(posted).toHaveLength(3);
    expect(posted[2]?.declarationsCached).toBe(true);
    mockWorker.onmessage?.({ data: { id: posted[2]!.id, executableSource: "return 2;" } });
    expect(await secondTurnCheck).toEqual({ executableSource: "return 2;" });

    // If Worker responds with `SCRIPT_CHECK_UNAVAILABLE`, `checker` terminates the broken Worker and clears `ackedDeclarations`.
    const unavailableCheck = checker.checkAndCompile("return 3;", projectedOverride, new AbortController().signal);
    expect(posted).toHaveLength(4);
    expect(posted[3]?.declarationsCached).toBe(true);
    mockWorker.onmessage?.({
      data: {
        id: posted[3]!.id,
        error: { code: "SCRIPT_CHECK_UNAVAILABLE", phase: "check", message: "cache lost" }
      }
    });
    const unavailableResult = await unavailableCheck;
    expect(unavailableResult.error?.code).toBe("SCRIPT_CHECK_UNAVAILABLE");
    expect(mockWorker.terminate).toHaveBeenCalledTimes(1);

    const freshAfterReset = checker.checkAndCompile("return 4;", projectedOverride, new AbortController().signal);
    expect(posted).toHaveLength(5);
    expect(posted[4]?.declarationsCached).toBeUndefined();
    expect(posted[4]?.declarations).toEqual(projectedOverride);
    mockWorker.onmessage?.({ data: { id: posted[4]!.id, executableSource: "return 4;" } });
    expect(await freshAfterReset).toEqual({ executableSource: "return 4;" });

    loop.dispose();
  });

  it("B11 & de-overfit boundaries: keeps ai-chat AGENT_PROTOCOL domain-neutral, moves plain-text bubble rule to SeedWorldKnowledge, tightens runtime.entity.children, and preserves 256 call budget", () => {
    for (const leakedBusinessToken of [
      "poi-*:volume:*",
      "lake:authored:*",
      "wooden_plank",
      "boardCourses",
      "pending=false",
      "HUD"
    ]) {
      expect(AGENT_PROTOCOL).not.toContain(leakedBusinessToken);
    }
    expect(AGENT_PROTOCOL).toContain("过程说明与最终回复使用与用户输入一致的语言；不要在正文或过程说明中输出跨语言的内部思考草稿。");
    expect(AGENT_PROTOCOL).toContain("材质或算法枚举代号");
    expect(AGENT_PROTOCOL).toContain("也不要在自然语言描述后用括号附注这些内部标识");

    const knowledge = createSeedWorldKnowledge(["vegetation.query", "runtime.entity.children", "runtime.entity.inspect"]);
    expect(knowledge.hostNotes).toContain("当前交互界面为纯文本语音气泡");
    expect(knowledge.hostNotes).toContain("不使用 Markdown 格式标记");

    const runtimeSkill = fs.readFileSync(
      path.join(repoRoot, "world/demos/seed-world/agent-adapter/skills/runtime/SKILL.md"),
      "utf8"
    );
    expect(runtimeSkill).toContain("仅用于定位已知组件或已知运行时父节点下的有限子节点");
    expect(runtimeSkill).toContain("禁止从场景根节点递归分页枚举运行时生成网格来搜索画面或某区域内是否存在未知物体");
    expect(runtimeSkill).not.toContain("从场景根节点或已知父节点开始");

    const relationDts = fs.readFileSync(
      path.join(repoRoot, "world/demos/seed-world/agent-adapter/contracts/generated/api/common/Relation.d.ts"),
      "utf8"
    );
    for (const sceneExample of ["门前", "房前", "树前", "1.5 到 4 米"]) {
      expect(relationDts).not.toContain(sceneExample);
    }
    expect(relationDts).toContain('origin: "bounds-nearest"');

    const vegetationSkill = fs.readFileSync(
      path.join(repoRoot, "packages/vegetation/src/skills/vegetation/SKILL.md"),
      "utf8"
    );
    expect(vegetationSkill).not.toContain("（如松树、白桦等）");
    expect(vegetationSkill).toContain("用户提及具体树种名称时，直接按树木类别创建并在回复中说明按当地生态生成");

    const agentLoopSource = fs.readFileSync(
      path.join(repoRoot, "packages/ai-chat/src/ai-chat/agent-loop.ts"),
      "utf8"
    );
    expect(agentLoopSource).toContain("const DEFAULT_MAX_TOOL_CALLS_PER_TASK = 256;");
    expect(agentLoopSource).not.toContain("postCommitSnapshotCount");
  });

  it("closes decorationsNote static-prop boundary and supports spatial Target in water.digRiver & water.digLake without colliding lateral rivers into anchors", async () => {
    const createWater = vi.fn(async () => ({
      status: "accepted" as const,
      revision: 2,
      changedIds: ["water:authored:test"],
      diagnostics: []
    }));
    const mockEngine = {
      readWorldState: () => ({
        world: { id: "seed-world-42", rootSeed: 42, sizeMetres: 1024 },
        camera: { mode: "roam", position: [512, 18, 512], forward: [0, 0, -1], yawDegrees: 0, pitchDegrees: 0 },
        lighting: {
          timeHours: 12,
          phase: "day",
          playing: false,
          iblPhase: "ready",
          iblProgress: 1,
          iblPublishedRevision: 1,
          iblBakingEnabled: true
        },
        environment: {
          season: "summer",
          seasonTransitionProgress: 1,
          precipitation: "none",
          rainIntensity: 0,
          snowIntensity: 0,
          cloudCoverage: 0.2,
          fogIntensity: 0.05,
          windSpeed: 2,
          windIntensity: 0.1,
          windDirectionDegrees: 0,
          lightningFrequency: 0,
          lightningIntensity: 0
        },
        plan: { summitCount: 2, riverReachCount: 1, roadCount: 1, poiCount: 1 },
        population: { residentAcceptedCounts: { trees: 10 } },
        decorations: {},
        water: { bodyCount: 0, hostRevision: 1 },
        objects: []
      }),
      readAuthoringSnapshot: () => ({
        revision: 1,
        resources: [
          { resourceType: "terrain-feature", resourceId: "hill-1", contentHash: "h1", properties: {} },
          { resourceType: "terrain-patch", resourceId: "patch-1", contentHash: "h2", properties: {} },
          { resourceType: "object-removal", resourceId: "tree-removed-1", contentHash: "h3", properties: {} },
          { resourceType: "water-body", resourceId: "lake-1", contentHash: "h4", properties: {} },
          { resourceType: "vegetation-brush", resourceId: "tree-1", contentHash: "h5", properties: {} }
        ]
      }),
      resolveSpatialTarget: ({ anchor }: { anchor: { x: number; z: number } }) => ({
        geometry: "point" as const,
        position: [anchor.x, 12.5, anchor.z] as const,
        worldRevision: 1
      }),
      queryWorldPoints: ({ positions }: { positions: { x: number; z: number }[] }) => ({
        samples: positions.map(() => ({
          insideWorld: true,
          height: 12.5,
          slope: 0.02,
          moisture: 0.3,
          water: false,
          riverDistanceMetres: 100,
          roadDistanceMetres: 50
        }))
      })
    } as unknown as SeedWorldEnginePort;

    const app = new SeedWorldAgentApplication(mockEngine, {
      createWater,
      riverPlacementTest: () => () => true,
      lakePlacementPlanner: () => ({
        fitsPlan: () => true,
        referenceLevel: () => 12.4
      })
    } as unknown as ConstructorParameters<typeof SeedWorldAgentApplication>[1]);

    const thumbnail = app.getWorldThumbnail() as { scene: { decorationsNote: string; authoredFeatureCount: number } };
    expect(thumbnail.scene.authoredFeatureCount).toBe(1);
    expect(thumbnail.scene.decorationsNote).toContain("模板静态摆件不进入项目文件、规划配置或结构化查询且不可编辑");
    expect(thumbnail.scene.decorationsNote).toContain("snapshot");

    // River dug 15m to the right of a front anchor (512, 492) runs tangentially (front-to-back)
    // instead of slicing horizontally back through the anchor at (512, 492).
    const lateralRiver = await app.digRiver(
      {
        target: {
          anchor: { kind: "position", x: 512, y: 12.5, z: 492 },
          frame: "viewer",
          relation: { kind: "right", distanceMetres: 15 }
        },
        lengthMetres: 32,
        widthMetres: 6
      },
      new AbortController().signal
    );
    const midpoint = lateralRiver.centerline[4]!;
    expect(midpoint.x).toBeGreaterThan(522);
    for (const point of lateralRiver.centerline) {
      expect(Math.hypot(point.x - 512, point.z - 492)).toBeGreaterThan(10);
    }

    // Lake dug at explicit lateral offset from viewer
    const lateralLake = await app.digLake(
      {
        target: {
          anchor: { kind: "viewer" },
          relation: { kind: "offset", forwardMetres: 24, rightMetres: -18 }
        },
        lengthMetres: 18,
        widthMetres: 14
      },
      new AbortController().signal
    );
    expect(lateralLake.center.x).toBeCloseTo(494, 3);
    expect(lateralLake.center.z).toBeCloseTo(488, 3);

    // Simultaneous target + distanceMetres is rejected cleanly at both contract and runtime layers
    const [digRiverTool, digLakeTool] = createSeedWorldWaterTools(app);
    expect(() =>
      digRiverTool!.parseInput({
        target: { anchor: { kind: "viewer" }, relation: { kind: "right", distanceMetres: 20 } },
        distanceMetres: 20
      })
    ).toThrow(/target 与 distanceMetres 不能同时提供/);
    expect(() =>
      digLakeTool!.parseInput({
        target: { anchor: { kind: "viewer" }, relation: { kind: "left", distanceMetres: 20 } },
        distanceMetres: 20
      })
    ).toThrow(/target 与 distanceMetres 不能同时提供/);
    await expect(
      app.digRiver(
        {
          target: { anchor: { kind: "viewer" }, relation: { kind: "right", distanceMetres: 20 } },
          distanceMetres: 20
        },
        new AbortController().signal
      )
    ).rejects.toThrow(/target 与 distanceMetres 不能同时提供/);
    await expect(
      app.digLake(
        {
          target: {
            anchor: {
              kind: "position",
              x: 512,
              y: 12.5,
              z: 492
            },
            relation: { kind: "around", radiusMetres: 15 }
          }
        },
        new AbortController().signal
      )
    ).rejects.toThrow(/不支持圆形区域关系 around/);
  });

  it("V7 RC-1, RC-6, RC-7 & RC-9: realizes compact tree clusters without crown overlap, fixes single-tree bounds & interior bounds-nearest, returns terrain.patch (x,z), and unifies null contracts", async () => {
    // 1. RC-1: Compact authored tree clusters adapt crown cap to area budget without overlapping, while impossible density still throws
    for (let seed = 1; seed <= 50; seed++) {
      for (const spec of [
        { id: "compact-6-4", radiusMetres: 6, count: 4 },
        { id: "compact-8-4", radiusMetres: 8, count: 4 },
        { id: "compact-10-6", radiusMetres: 10, count: 6 },
        { id: "compact-12-10", radiusMetres: 12, count: 10 },
        { id: "compact-15-15", radiusMetres: 15, count: 15 }
      ]) {
        const resources: PlanningResource[] = [
          {
            resourceType: "vegetation-brush",
            resourceId: spec.id,
            properties: {
              category: "tree",
              plantKind: "tree",
              distributionKind: "cluster",
              x: 512,
              z: 512,
              radiusMetres: spec.radiusMetres,
              densityScale: 1,
              requestedPlantCount: spec.count,
              seed
            }
          }
        ];
        const instances = compileAuthoredVegetation(resources, 1024, seed);
        expect(instances).toHaveLength(spec.count);
        for (let i = 0; i < instances.length; i++) {
          for (let j = i + 1; j < instances.length; j++) {
            const a = instances[i]!;
            const b = instances[j]!;
            const dx = (a.normalizedPosition.x - b.normalizedPosition.x) * 1024;
            const dz = (a.normalizedPosition.y - b.normalizedPosition.y) * 1024;
            const rA = Math.max(a.footprintMetres[0], a.footprintMetres[1]) * 0.5;
            const rB = Math.max(b.footprintMetres[0], b.footprintMetres[1]) * 0.5;
            expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(rA + rB - 1e-6);
          }
        }
      }
    }
    expect(() =>
      compileAuthoredVegetation(
        [
          {
            resourceType: "vegetation-brush",
            resourceId: "impossible-10",
            properties: {
              category: "tree",
              plantKind: "tree",
              distributionKind: "cluster",
              x: 512,
              z: 512,
              radiusMetres: 1.5,
              densityScale: 1,
              requestedPlantCount: 10,
              seed: 42
            }
          }
        ],
        1024,
        42
      )
    ).toThrow(/VEGETATION_CAPACITY_EXCEEDED/);

    // RC-1b: Template worlds with treeHeightMinM..treeHeightMaxM (e.g. oil-paint 18..26m) enforce the same
    // counted-cluster crown cap in planningEditablePlants so rendered 3D crowns never blow up to 24m inside an 8m brush.
    const paletteAssets = [...NATURAL_VEGETATION_PALETTES.trees, ...NATURAL_VEGETATION_PALETTES.shrubs].map((id) => ({
      id,
      bounds: { min: [-1.8, 0, -1.8] as [number, number, number], max: [1.8, 4, 1.8] as [number, number, number] },
      height: 4,
      radius: 1.8,
      footprintArea: 12.96
    }));
    const oilPlan = {
      parameters: { width: 1024, depth: 1024, seed: 42, worldTemplate: { id: "oil-paint" as const } },
      landscapes: [],
      authoredResources: [
        {
          resourceType: "vegetation-brush" as const,
          resourceId: "oil-compact-8",
          properties: {
            category: "tree" as const,
            plantKind: "tree" as const,
            distributionKind: "cluster" as const,
            x: 512,
            z: 512,
            radiusMetres: 8,
            densityScale: 1,
            requestedPlantCount: 8,
            seed: 42
          }
        }
      ]
    } as Parameters<typeof planningEditablePlants>[0];
    const oilEditable = planningEditablePlants(oilPlan, { sample: () => 0 }, paletteAssets).filter(
      (plant) => plant.clusterId === "oil-compact-8"
    );
    const expectedOilClusterCap = authoredTreeClusterMaximumFootprintMetres(8, 8)!;
    expect(oilEditable).toHaveLength(8);
    for (const plant of oilEditable) {
      expect(3.6 * plant.scale).toBeLessThanOrEqual(expectedOilClusterCap + 1e-6);
    }

    const vegetationCreateDts = fs.readFileSync(
      path.join(repoRoot, "world/demos/seed-world/agent-adapter/contracts/generated/api/tools/vegetation.create.d.ts"),
      "utf8"
    );
    expect(vegetationCreateDts).not.toContain("radiusMetres >= 20");

    // 2. RC-6 & RC-7: Single tree realized bounds + bounds-nearest (outside & inside AABB) + terrain.patch resolvedEffect.{x,z}
    let revision = 1;
    let viewerPos: [number, number, number] = [0, 2, 12];
    const resources: Array<{
      resourceType: string;
      resourceId: string;
      contentHash: string;
      properties: Record<string, unknown>;
    }> = [];
    const worldObjects: Array<{
      objectId: string;
      objectKind: "tree";
      position: readonly [number, number, number];
      footprintMetres: readonly [number, number];
      scale: readonly [number, number, number];
      yawRadians: number;
      source: { kind: "authoring"; sourceId: string };
      properties: Record<string, unknown>;
    }> = [];

    const mockEngine = {
      readWorldState: () => ({
        world: { id: "seed-world-v7", rootSeed: 42, sizeMetres: 1024 },
        camera: { mode: "roam", position: viewerPos, forward: [0, 0, -1], yawDegrees: 0, pitchDegrees: 0 },
        lighting: {
          timeHours: 12,
          phase: "day",
          playing: false,
          iblPhase: "ready",
          iblProgress: 1,
          iblPublishedRevision: 1,
          iblBakingEnabled: true
        },
        environment: {
          season: "spring",
          seasonTransitionProgress: 1,
          precipitation: "none",
          rainIntensity: 0,
          snowIntensity: 0,
          cloudCoverage: 0.2,
          fogIntensity: 0.05,
          windSpeed: 2,
          windIntensity: 0.1,
          windDirectionDegrees: 0,
          lightningFrequency: 0,
          lightningIntensity: 0
        },
        plan: { summitCount: 0, riverReachCount: 0, roadCount: 0, poiCount: 0 },
        population: { residentAcceptedCounts: { trees: 0 } },
        decorations: {},
        water: { bodyCount: 0, hostRevision: 1 },
        objects: []
      }),
      readAuthoringSnapshot: () => ({ revision, resources }),
      queryWorldObjects: () => ({ objects: worldObjects, totalMatched: worldObjects.length }),
      queryWorldRegions: () => ({ features: [] }),
      readTerrainPatchConstraints: () => ({ heightSampleSpacingMetres: 2, minimumRadiusMetres: 5.656854249492381 }),
      resolveSpatialTarget: ({ anchor }: { anchor: { x: number; z: number } }) => ({
        geometry: "point" as const,
        position: [anchor.x, 0, anchor.z] as const,
        worldRevision: revision
      }),
      queryWorldPoints: ({ positions }: { positions: { x: number; z: number }[] }) => ({
        samples: positions.map(() => ({
          insideWorld: true,
          height: 0,
          slope: 0,
          moisture: 0.4,
          water: false,
          riverDistanceMetres: 100,
          roadDistanceMetres: 100
        }))
      }),
      mutateWorldResource: async (mutation: {
        action: string;
        resourceType: string;
        value?: Record<string, unknown>;
      }) => {
        revision += 1;
        const resourceId = `${mutation.resourceType}-${revision}`;
        const resource = {
          resourceType: mutation.resourceType,
          resourceId,
          contentHash: `hash-${revision}`,
          properties: { ...(mutation.value ?? {}) }
        };
        if (mutation.action === "create" && mutation.value) {
          resources.push(resource);
          if (mutation.resourceType === "vegetation-brush" && mutation.value.distributionKind === "single") {
            worldObjects.push({
              objectId: resourceId,
              objectKind: "tree",
              position: [Number(mutation.value.x), 0, Number(mutation.value.z)],
              footprintMetres: [4.2, 4.2],
              scale: [1, 1, 1],
              yawRadians: 0,
              source: { kind: "authoring", sourceId: resourceId },
              properties: {}
            });
          }
        }
        return {
          transactionId: `tx-${revision}`,
          results: [
            {
              action: mutation.action,
              resourceType: mutation.resourceType,
              resourceId,
              resource,
              ...(mutation.resourceType === "vegetation-brush"
                ? { realizedPlantCount: mutation.value?.distributionKind === "single" ? 1 : 4 }
                : {})
            }
          ],
          authoring: { activeRevision: revision }
        };
      }
    } as unknown as SeedWorldEnginePort;

    const signal = new AbortController().signal;
    const app = new SeedWorldAgentApplication(mockEngine);

    // RC-7: terrain.patch resolvedEffect includes resolved (x, z)
    const patchRes = await app.applyTerrainPatch(
      {
        operation: "raise",
        target: { anchor: { kind: "viewer" }, relation: { kind: "front", distanceMetres: 8 } },
        amount: { heightDeltaMetres: 2 }
      },
      signal
    );
    expect(patchRes.resolvedEffect).toMatchObject({
      operation: "raise",
      x: 0,
      z: 4,
      heightDeltaMetres: 2
    });

    // RC-6a: Single tree at (0, 6) with viewer at (0, 12) uses half-diameter default radius (8.55m, not 17.1m)
    // before realization / in preview, and uses realized 4.2m footprint (z in [3.9, 8.1]) once materialized.
    const previewSingleTree = await app.createVegetation(
      {
        plant: "tree",
        target: { anchor: { kind: "viewer" }, relation: { kind: "front", distanceMetres: 6 } },
        distribution: { kind: "single" },
        executionMode: "preview"
      },
      signal
    );
    expect(Number(previewSingleTree.resolvedEffect?.radiusMetres)).toBeCloseTo(8.55, 5);
    expect(previewSingleTree.affectedBounds?.minimum[0]).toBeCloseTo(-8.55, 5);
    expect(previewSingleTree.affectedBounds?.maximum[0]).toBeCloseTo(8.55, 5);

    const singleTree = await app.createVegetation(
      {
        plant: "tree",
        target: { anchor: { kind: "viewer" }, relation: { kind: "front", distanceMetres: 6 } },
        distribution: { kind: "single" }
      },
      signal
    );
    expect(Number(singleTree.resolvedEffect?.radiusMetres)).toBeCloseTo(8.55, 5);
    const treeNearest = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: singleTree.assetRef! },
      relation: { kind: "at" },
      origin: "bounds-nearest"
    });
    expect(treeNearest.anchor).toMatchObject({ kind: "position", x: 0, z: 8.1 });

    // RC-6b: When viewer stands strictly inside, at center, or on the boundary of a 20m-radius AABB [-20..20] x [-20..20],
    // bounds-nearest projects onto the perimeter for `at` AND offsets OUTWARD for `near` (continuous with outside!).
    const largeForest = await app.createVegetation(
      {
        plant: "shrub",
        target: { anchor: { kind: "position", x: 0, z: 0 }, relation: { kind: "at" } },
        distribution: { kind: "area", radiusMetres: 20 }
      },
      signal
    );
    const interiorNearest = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "at" },
      origin: "bounds-nearest"
    });
    expect(interiorNearest.anchor).toMatchObject({ kind: "position", x: 0, z: 20 });
    const interiorNearOffset = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "near", preferredDistanceMetres: 5 },
      origin: "bounds-nearest"
    });
    expect(interiorNearOffset.anchor).toMatchObject({ kind: "position", x: 0, z: 25 });

    viewerPos = [0, 2, 0];
    const centerNearest = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "at" },
      origin: "bounds-nearest"
    });
    expect(centerNearest.anchor).toMatchObject({ kind: "position", x: 0, z: -20 });
    const centerNearOffset = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "near", preferredDistanceMetres: 5 },
      origin: "bounds-nearest"
    });
    expect(centerNearOffset.anchor).toMatchObject({ kind: "position", x: 0, z: -25 });

    viewerPos = [5, 2, 20];
    const boundaryNearOffset = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "near", preferredDistanceMetres: 5 },
      origin: "bounds-nearest"
    });
    expect(boundaryNearOffset.anchor).toMatchObject({ kind: "position", x: 5, z: 25 });

    viewerPos = [5, 2, 20.001];
    const outsideNearOffset = app.resolveSpatialTarget({
      anchor: { kind: "world-ref", ref: largeForest.assetRef! },
      relation: { kind: "near", preferredDistanceMetres: 5 },
      origin: "bounds-nearest"
    });
    expect(outsideNearOffset.anchor).toMatchObject({ kind: "position", x: 5, z: 25 });

    // 3. RC-9: read tool description covers declare/, and entity.create / entity.list / history.query accept null
    const readToolDef = nativeFileDefinitions().find((tool) => tool.function.name === "read");
    expect(readToolDef?.function.description).toContain(
      "For skills/ and declare/ files, pass null for offset, column and limit"
    );
    expect(nativeToolSchemas["history.query"].safeParse({ cursor: null }).success).toBe(true);
    expect(runtimeSceneApi["entity.list"].input.safeParse({ scene: "Main.scene", cursor: null }).success).toBe(true);
    expect(
      runtimeSceneApi["entity.create"].input.safeParse({
        scene: "Main.scene",
        name: "RootNode",
        parentEntityId: null
      }).success
    ).toBe(true);

    const project = new RuntimeProjectEdit(
      {
        version: RUNTIME_PROJECT_SAVE_VERSION,
        project: {
          scene: "Main.scene",
          files: [{ virtualPath: "Main.scene", path: "Main.scene", type: "Scene" }]
        },
        contents: {
          "Main.scene": JSON.stringify({
            asset: { version: "2.0" },
            scene: { rootEntities: [] },
            entities: [],
            components: []
          })
        }
      },
      nativeAssetFormats(() => ({}))
    );
    const sceneContext = { scene: (scenePath: string) => new RuntimeSceneEdit(project, scenePath) };
    const createdRoot = await runtimeSceneApi["entity.create"].invoke(sceneContext, {
      scene: "Main.scene",
      name: "RootNode",
      parentEntityId: null
    });
    const listedRoots = await runtimeSceneApi["entity.list"].invoke(sceneContext, {
      scene: "Main.scene",
      parentEntityId: null,
      cursor: null
    });
    expect(listedRoots).toMatchObject({
      total: 1,
      items: [{ id: (createdRoot as { id: string }).id, name: "RootNode", parentEntityId: null }]
    });
  });
});
