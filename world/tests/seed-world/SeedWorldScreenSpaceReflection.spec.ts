import { readFileSync } from "node:fs";
import {
  Camera,
  HemisphereShape,
  type Material,
  ParticleCurveMode,
  ParticleRenderer,
  PrefabResource,
  ScreenSpaceReflectionQuality,
  ScreenSpaceReflectionSettings,
  Shader,
  SSRRuntimeState,
  Texture2D,
  TextureFormat,
  WeatherSystem
} from "@galacean/engine";
import { TERRAIN_SCREEN_SPACE_REFLECTION_SETTINGS } from "@galacean/engine-environment/terrain/lighting/TerrainScreenSpaceReflectionTuning";
import { createSurfaceMaterial } from "@galacean/engine-terrain/surface/SurfaceMaterial";
import {
  TERRAIN_SCREEN_SPACE_REFLECTION_CONFIGURATION,
  applyScreenSpaceReflectionConfiguration,
  inspectScreenSpaceReflectionPanelStatus
} from "@galacean/engine-terrain/terrain/debug/TerrainScreenSpaceReflectionPanel";
import { createWaterMaterialDefaults } from "@galacean/engine-water/water/native/WaterMaterialFile";
import {
  TERRAIN_DEFAULT_SURFACE_WATER_TUNING,
  WorldEnvironmentRuntime
} from "@galacean/engine-world-planning/integrations/terrain/environment/WorldEnvironmentRuntime";
import { TerrainPrecipitationVfx } from "@galacean/engine-world-planning/integrations/terrain/environment/TerrainPrecipitationVfx";
import { SeedWorldTerrainRuntime } from "@galacean/engine-world-planning/runtime/SeedWorldTerrainRuntime";
import { describe, expect, it, vi } from "vitest";

function createMaterial(intensity = 0): Material {
  return {
    screenSpaceReflectionIntensity: intensity
  } as Material;
}

function fixture(requiresRain = true) {
  const sceneSettings = new ScreenSpaceReflectionSettings();
  let cameraOverride: ScreenSpaceReflectionSettings | null = null;
  const diagnostics = {
    active: false,
    state: SSRRuntimeState.Skipped,
    traceWidth: 640,
    traceHeight: 360,
    estimatedBytes: 2_097_152,
    unsupportedReason: null as string | null,
    opaqueReceiverCount: 0,
    transparentReceiverCount: 1,
    useHardwareStencil: true,
    usesPackedDepthRG8: false,
    usesPackedNormalOct8: true,
    useLinearTrace: true
  };
  const camera = {
    scene: { screenSpaceReflection: sceneSettings },
    enableScreenSpaceReflection: true,
    get screenSpaceReflectionOverride() {
      return cameraOverride;
    },
    set screenSpaceReflectionOverride(value: ScreenSpaceReflectionSettings | null) {
      cameraOverride = value;
    },
    screenSpaceReflectionDiagnostics: diagnostics
  } as unknown as Camera;

  const weather = Object.assign(Object.create(WorldEnvironmentRuntime.prototype), {
    _camera: camera,
    _surface: { puddles: 0.4 },
    _surfaceWater: { ...TERRAIN_DEFAULT_SURFACE_WATER_TUNING, puddleStorageBias: 0.3 },
    _surfaceWaterSsrDemandState: {},
    _surfaceWaterSsrRequiresRain: requiresRain,
    _surfaceWaterSsrRequested: false
  }) as WorldEnvironmentRuntime;

  const near = createMaterial(0);
  const far = createMaterial(0);
  const clipmap = {
    material: near,
    get renderMaterials() {
      return [this.material, far];
    }
  };
  const terrain = Object.assign(Object.create(SeedWorldTerrainRuntime.prototype), {
    clipmap,
    _surfaceWaterSsrEnabled: false
  }) as SeedWorldTerrainRuntime;

  const updateRain = (rate: number) => {
    weather["_synchronizeSurfaceWaterScreenSpaceReflection"](rate);
    terrain.setSurfaceWaterSsrEnabled(weather.surfaceWaterSsrRequested);
  };

  return { sceneSettings, camera, diagnostics, clipmap, terrain, weather, updateRain };
}

describe("Seed World SSR v2 configuration, diagnostics, and terrain wetness gating", () => {
  it("applies the world SSR v2 preset to scene.screenSpaceReflection and supports isolated camera overrides", () => {
    const { sceneSettings, camera, diagnostics } = fixture();
    applyScreenSpaceReflectionConfiguration(camera, TERRAIN_SCREEN_SPACE_REFLECTION_CONFIGURATION);
    expect(camera.enableScreenSpaceReflection).toBe(true);
    expect(camera.screenSpaceReflectionOverride).toBeNull();
    expect(TERRAIN_SCREEN_SPACE_REFLECTION_SETTINGS.quality).toBe(ScreenSpaceReflectionQuality.Medium);
    expect(TERRAIN_SCREEN_SPACE_REFLECTION_SETTINGS.useLinearTrace).toBe(true);
    expect(sceneSettings).toMatchObject(TERRAIN_SCREEN_SPACE_REFLECTION_SETTINGS);

    applyScreenSpaceReflectionConfiguration(camera, {
      useCameraOverride: true,
      quality: "high",
      thickness: 0.45,
      useLinearTrace: false
    });
    expect(camera.screenSpaceReflectionOverride).not.toBeNull();
    expect(camera.screenSpaceReflectionOverride!.quality).toBe(ScreenSpaceReflectionQuality.High);
    expect(camera.screenSpaceReflectionOverride!.thickness).toBe(0.45);
    expect(camera.screenSpaceReflectionOverride!.useLinearTrace).toBe(false);
    expect(sceneSettings.quality).toBe(ScreenSpaceReflectionQuality.Medium);
    expect(sceneSettings.useLinearTrace).toBe(true);
    expect(sceneSettings.thickness).toBe(TERRAIN_SCREEN_SPACE_REFLECTION_SETTINGS.thickness);

    diagnostics.active = true;
    diagnostics.state = SSRRuntimeState.ActiveSteady;
    const status = inspectScreenSpaceReflectionPanelStatus(camera);
    expect(status.configuration).toMatchObject({
      globalEnabled: true,
      cameraEnabled: true,
      useCameraOverride: true,
      quality: "high",
      thickness: 0.45,
      useLinearTrace: false
    });
    expect(status).toMatchObject({
      active: true,
      state: SSRRuntimeState.ActiveSteady,
      supported: true,
      traceWidth: 640,
      traceHeight: 360,
      estimatedBytes: 2_097_152,
      transparentReceiverCount: 1,
      useHardwareStencil: true,
      usesPackedDepthRG8: false,
      usesPackedNormalOct8: true
    });

    applyScreenSpaceReflectionConfiguration(camera, { useCameraOverride: false });
    expect(camera.screenSpaceReflectionOverride).toBeNull();
  });

  it("gates near terrain material.screenSpaceReflectionIntensity by rainfall and keeps far terrain at 0", () => {
    const { clipmap, updateRain, weather } = fixture();
    updateRain(0);
    expect(weather.surfaceWaterSsrRequested).toBe(false);
    expect(clipmap.material.screenSpaceReflectionIntensity).toBe(0);
    expect(clipmap.renderMaterials[1]!.screenSpaceReflectionIntensity).toBe(0);

    updateRain(0.3);
    expect(weather.surfaceWaterSsrRequested).toBe(true);
    expect(clipmap.material.screenSpaceReflectionIntensity).toBe(1);
    expect(clipmap.renderMaterials[1]!.screenSpaceReflectionIntensity).toBe(0);

    updateRain(0);
    expect(weather.surfaceWaterSsrRequested).toBe(false);
    expect(clipmap.material.screenSpaceReflectionIntensity).toBe(0);
  });

  it("reapplies intensity onto a replaced near material without rewriting stable materials", () => {
    const { clipmap, updateRain, terrain } = fixture();
    updateRain(0.3);
    expect(clipmap.material.screenSpaceReflectionIntensity).toBe(1);

    let writes = 0;
    const trackedMaterial = {
      _value: 0,
      get screenSpaceReflectionIntensity() {
        return this._value;
      },
      set screenSpaceReflectionIntensity(v: number) {
        writes++;
        this._value = v;
      }
    } as unknown as Material;

    clipmap.material = trackedMaterial;
    terrain.setSurfaceWaterSsrEnabled(true);
    expect(writes).toBe(1);
    expect(trackedMaterial.screenSpaceReflectionIntensity).toBe(1);

    terrain.setSurfaceWaterSsrEnabled(true);
    expect(writes).toBe(1);

    terrain.setSurfaceWaterSsrEnabled(false);
    expect(writes).toBe(2);
    expect(trackedMaterial.screenSpaceReflectionIntensity).toBe(0);
  });

  it("keeps retained-puddle demand when rain is not required", () => {
    const { clipmap, weather, updateRain } = fixture(false);
    updateRain(0);
    expect(weather.surfaceWaterSsrRequested).toBe(true);
    expect(clipmap.material.screenSpaceReflectionIntensity).toBe(1);
  });

  it("opts Water and Terrain/Surface materials out of Forward bilateral SSR sampling", () => {
    expect(createWaterMaterialDefaults("lake").screenSpaceReflectionBilateral).toBe(false);
    expect(createWaterMaterialDefaults("river").screenSpaceReflectionBilateral).toBe(false);
    const lakeMat = JSON.parse(
      readFileSync(
        new URL("../../../packages/water/src/water/native/assets/Water/Materials/lake.mat", import.meta.url),
        "utf8"
      )
    );
    const riverMat = JSON.parse(
      readFileSync(
        new URL("../../../packages/water/src/water/native/assets/Water/Materials/river.mat", import.meta.url),
        "utf8"
      )
    );
    expect(lakeMat.screenSpaceReflectionBilateral).toBe(false);
    expect(riverMat.screenSpaceReflectionBilateral).toBe(false);

    const mockShader = { name: "MockSurface", destroyed: false, _addReferCount() {} } as any;
    const mockEngine = { resourceManager: { _addReferResource() {} } } as any;
    const findSpy = vi.spyOn(Shader, "find").mockImplementation((name: string) =>
      name === "PBR" || name === "Terrain/Surface" ? mockShader : null!
    );
    try {
      const surfaceMat = createSurfaceMaterial(mockEngine);
      expect(surfaceMat.screenSpaceReflectionIntensity).toBe(0);
      expect(surfaceMat.screenSpaceReflectionBilateral).toBe(false);
    } finally {
      findSpy.mockRestore();
    }
  });

  it("mounts TerrainPrecipitationVfx with both scene and camera roots inactive when startHidden is true until revealed", async () => {
    const { HeadlessEngine } = await import("../../../packages/rhi-null/src/HeadlessEngine");
    const { ShaderCompiler } = await import("@galacean/engine-shader-compiler");
    const engine = await HeadlessEngine.create({ shaderCompiler: new ShaderCompiler() });
    try {
      const scene = engine.sceneManager.activeScene;
      const parent = scene.createRootEntity("EnvRoot");
      const cameraEntity = scene.createRootEntity("CamRoot");
      const camera = cameraEntity.addComponent(Camera);

      const carrier = new Texture2D(engine, 256, 128, TextureFormat.R8G8B8A8_UNorm, false, false);
      const snowTexture = new Texture2D(engine, 64, 64, TextureFormat.R8G8B8A8_UNorm, false, false);
      const snowTemplate = scene.createRootEntity("SnowTemplate");
      snowTemplate.isActive = false;
      const snowRenderer = snowTemplate.addComponent(ParticleRenderer);
      snowRenderer.generator.emission.shape = new HemisphereShape();
      snowRenderer.generator.emission.rateOverTime.constant = 40;
      snowRenderer.generator.main.startLifetime.mode = ParticleCurveMode.Constant;
      snowRenderer.generator.main.startLifetime.constant = 2;

      const fakePrefab = Object.create(PrefabResource.prototype) as PrefabResource;
      (fakePrefab as unknown as { instantiate: () => typeof snowTemplate }).instantiate = () => snowTemplate.clone();

      const loadSpy = vi
        .spyOn(engine.resourceManager, "load")
        .mockImplementation((async (item: { url?: string }) => {
          if (item?.url?.includes("precipitation-ring")) return carrier;
          if (item?.url?.includes("Snowflake")) return snowTexture;
          if (item?.url?.includes("P_VFX_Snow_01")) return fakePrefab;
          return {};
        }) as any);

      try {
        const vfx = await TerrainPrecipitationVfx.create(
          engine,
          parent,
          camera,
          {
            sampleHeightInterpolated: () => 0,
            sampleRainImpact: () => false
          },
          undefined,
          { startHidden: true }
        );
        expect(vfx.isHidden).toBe(true);
        expect(vfx.shaderWarmupRenderers).toHaveLength(5);
        expect(vfx.shaderWarmupWindRenderers).toHaveLength(2);
        const precipRoot = parent.children.find((c) => c.name === "Terrain Precipitation")!;
        const snowChild = cameraEntity.children[0]!;
        expect(precipRoot.isActive).toBe(false);
        expect(snowChild.isActive).toBe(false);

        // Ticking update while hidden must NOT activate either root or emit particles.
        vfx.update(0.016, 0.8, 0.5, 0.4, [0, 0, 0], [0, 0, 0], 0, 0);
        expect(precipRoot.isActive).toBe(false);
        expect(snowChild.isActive).toBe(false);

        // Atomically revealing and updating rain activates only the rain root (snow stays inactive when snowRate=0).
        vfx.setHidden(false);
        vfx.update(0.016, 0.8, 0, 0.4, [0, 0, 0], [0, 0, 0], 0, 0);
        expect(precipRoot.isActive).toBe(true);
        expect(snowChild.isActive).toBe(false);

        // Also verify WorldEnvironmentRuntime.preparePrecipitationForWarmup holds hidden until activatePreparedPrecipitation.
        const envParent = scene.createRootEntity("EnvRuntimeRoot");
        const envRuntime = Object.assign(Object.create(WorldEnvironmentRuntime.prototype), {
          weatherSystem: new WeatherSystem(),
          _scene: scene,
          _root: envParent,
          _camera: camera,
          _ground: { sampleHeightInterpolated: () => 0, sampleRainImpact: () => false },
          _waterSurface: undefined,
          _precipitation: null,
          _precipitationLoading: null,
          _holdingPreparedPrecipitationCount: 0,
          _destroyed: false
        }) as WorldEnvironmentRuntime;
        await envRuntime.preparePrecipitationForWarmup();
        expect(envRuntime.hasPrecipitationVfx).toBe(true);
        expect(envRuntime.shaderWarmupPrecipitationRenderers).toHaveLength(5);
        expect(envParent.children[0]!.isActive).toBe(false);
        envRuntime.activatePreparedPrecipitation();
        expect((envRuntime as unknown as { _precipitation: TerrainPrecipitationVfx })._precipitation.isHidden).toBe(
          false
        );

        vfx.destroy();
      } finally {
        loadSpy.mockRestore();
      }
    } finally {
      engine.destroy();
    }
  });
});
