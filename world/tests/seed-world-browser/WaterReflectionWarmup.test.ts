import { expect, it } from "vitest";
import {
  AssetType,
  BufferAsset,
  Camera,
  JSONAsset,
  Material,
  MeshRenderer,
  ShaderMacro,
  TextureCube,
  TextureFormat,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import {
  collectSeedWorldRendererVariants,
  warmupSeedWorldShaderVariants
} from "@galacean/engine-world-planning/world/SeedWorldShaderWarmup";
import {
  encodeWaterTerrainAssets,
  registerNativeWater,
  WaterBodyComponent,
  WaterSystem
} from "../../../packages/water/src/water/native/index";
import { createWaterMaterialDefaults } from "../../../packages/water/src/water/native/WaterMaterial";
import { createWaterQualitySettings } from "../../../packages/water/src/water/native/WaterQualitySettings";
import { lake, terrain } from "../../../packages/water/tests/WaterFixtures";
import { installSeedWorldShaderAudit } from "../../demos/seed-world/src/SeedWorldShaderAudit";

it.each([
  { policy: "analytic", staged: false, expectedVariants: [false] },
  { policy: "environment", staged: false, expectedVariants: [true] },
  { policy: "environment", staged: true, expectedVariants: [false, true] }
])(
  "prewarms the first Forward draw for $policy water (staged: $staged)",
  async ({ policy, staged, expectedVariants }) => {
    registerNativeWater();
    const engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      shaderCompiler: new ShaderCompiler()
    });
    engine.canvas.setResolution(96, 96);
    const scene = engine.sceneManager.activeScene!;
    const system = scene.createRootEntity("Water owner").addComponent(WaterSystem);
    const audit = installSeedWorldShaderAudit();
    const reflectionMacro = "MATERIAL_WATER_ENVIRONMENT_REFLECTION";
    try {
      const camera = scene.createRootEntity("Camera").addComponent(Camera);
      camera.entity.transform.setPosition(4, 7, 10);
      camera.entity.transform.lookAt(new Vector3(4, 0, 4));
      system.camera = camera;
      const cube = new TextureCube(engine, 4, TextureFormat.R8G8B8A8_UNorm, false);
      const pixels = new Uint8Array(64).fill(128);
      for (let face = 0; face < 6; face++) cube.setPixelBuffer(face, pixels);
      if (staged) scene.ambientLight.specularTexture = cube;

      const file = createWaterMaterialDefaults("lake");
      file.shaderData.material_Water_reflectionPolicy_policy_preferred.value = policy === "analytic" ? 2 : 0;
      file.shaderData.material_WaterReflectionFallback0.value = -1;
      file.shaderData.material_WaterReflectionFallback1.value = -1;
      const material = await engine.resourceManager.load<Material>({
        type: AssetType.Material,
        url: "data:application/json," + encodeURIComponent(JSON.stringify(file))
      });
      const encoded = encodeWaterTerrainAssets({
        ...terrain,
        origin: [-32, -32],
        columns: 65,
        rows: 65,
        heights: Array(65 * 65).fill(-2)
      });
      const description = new JSONAsset(engine);
      description.data = encoded.description;
      const heights = new BufferAsset(engine);
      heights.buffer = encoded.heights.buffer;
      system.beginInputUpdate();
      const body = scene.createRootEntity("Lake").addComponent(WaterBodyComponent);
      body.authoring = {
        shape: lake,
        terrain: { mode: "asset", description, heights },
        material,
        quality: createWaterQualitySettings("lake")
      };
      const batch = await system.prepareBatch([{ body, configuration: body._compileAuthoring() }]);
      const stagedRoots = batch.shaderWarmupRoots;
      if (!staged) {
        await batch.commit().retiredCleanup;
        const renderers = system.shaderWarmupRoots.flatMap((root) =>
          root.getComponentsIncludeChildren(MeshRenderer, [])
        );
        const liveMaterial = renderers
          .find((renderer) => renderer.getMaterial()?.shader.name === "Water/Lake.v1")!
          .getMaterial()!;
        expect(liveMaterial.shaderData._macroCollection.isEnable(ShaderMacro.getByName(reflectionMacro))).toBe(false);
        scene.ambientLight.specularTexture = cube;
        system.runtimeHost.refreshReflectionBindings();
      }
      const variants = collectSeedWorldRendererVariants(
        engine,
        scene,
        camera,
        staged ? stagedRoots : scene.rootEntities,
        {
          includeInactiveRoots: staged ? stagedRoots : undefined,
          includeStagedWaterEnvironmentReflection: staged,
          includeSurfaceRelief: false
        }
      ).filter((variant) => variant.shader === "Water/Lake.v1" && variant.pi === 0);
      expect(new Set(variants.map((variant) => variant.macros.some(({ n }) => n === reflectionMacro)))).toEqual(
        new Set(expectedVariants)
      );
      audit.setPhase("startup-warmup");
      await warmupSeedWorldShaderVariants(engine, variants, { strict: true });
      if (staged) await batch.commit().retiredCleanup;
      system.endInputUpdate(true, false);
      audit.setPhase("reveal");
      engine.update();

      const receipt = audit.snapshot();
      const visiblePrograms = receipt.compiled.filter(
        (entry) =>
          entry.shader === "Water/Lake.v1" && entry.pi === 0 && receipt.boundByPhase.reveal?.includes(entry.programId)
      );
      expect(visiblePrograms.length).toBeGreaterThan(0);
      for (const program of visiblePrograms) {
        expect(program.phase).toBe("startup-warmup");
        expect(program.macros.includes(reflectionMacro)).toBe(policy === "environment");
      }
    } finally {
      audit.dispose();
      await system.dispose();
      engine.destroy();
    }
  }
);
