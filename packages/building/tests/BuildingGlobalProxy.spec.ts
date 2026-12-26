import { afterEach, describe, expect, it } from "vitest";
import { Camera, Entity, Logger, MeshRenderer, Scene, Script, Shader, ShaderFactory, ShaderLanguage, ShaderMacro, type Engine, type Material } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { HeadlessEngine } from "../../rhi-null/src/HeadlessEngine";
import { ShaderMacroProcessor } from "../../core/src/shader/ShaderMacroProcessor";
import { registerConstructionSceneLighting } from "../src/building/runtime/ConstructionSceneLighting";
import { constructionPlasterGLSL } from "../src/building/runtime/ConstructionPlasterShader";
import { masonryAppearance } from "../src/building/runtime/MasonryAppearance";
import { BuildingGlobalProxy } from "../src/building/runtime/BuildingGlobalProxy";
import { createBuildingDistanceView } from "../src/building/runtime/BuildingDistanceView";
import { BuildingManager } from "../src/building/parts/architecture/BuildingManager";
import { CONSTRUCTION_EXIT_SECONDS } from "../src/building/runtime/ConstructionEntrance";
import { buildingGroupKey, buildingInstanceKey } from "../src/building/runtime/BuildingObjectIdentity";
import type { ConstructionPreview } from "../src/building/runtime/ConstructionPreview";
import globalProxyShaderSource from "../src/building/runtime/MasonryGlobalProxy.shader?raw";
import globalProxyShadowOnlyShaderSource from "../src/building/runtime/MasonryGlobalProxyShadowOnly.shader?raw";
import globalProxyShadowCasterGlsl from "../src/building/runtime/MasonryGlobalProxyShadowCaster.glsl?raw";
import lodDither from "../src/building/runtime/MasonryLodDither.glsl?raw";
import type { ConstructionPreviewPart } from "../src/building/runtime/ConstructionPreview";

function createMockEngine(): Engine {
  const noop = () => {};
  const mockRhi = {
    supportsRendering: true,
    canIUse: () => true,
    createPlatformBuffer: () => ({
      bind: noop,
      setData: noop,
      getData: noop,
      destroy: noop
    }),
    createPlatformPrimitive: () => ({
      draw: noop,
      destroy: noop
    })
  };
  return {
    _hardwareRenderer: mockRhi,
    _isDeviceLost: false,
    time: { frameCount: 0 },
    _renderingStatistics: { _bufferMemory: 0 },
    canvas: { width: 800, height: 600 },
    resourceManager: {
      _deleteAsset: noop,
      addContentRestorer: noop,
      _addContentRestorer: noop,
      _deleteContentRestorer: noop,
      _addReferResource: noop,
      _deleteReferResource: noop,
      _addGraphicResource: noop,
      _deleteGraphicResource: noop
    }
  } as unknown as Engine;
}

function createMockScene(engine: Engine): Scene {
  const noop = () => {};
  return Object.assign(Object.create(Scene.prototype), {
    _engine: engine,
    _rootEntities: [],
    _isActiveInEngine: true,
    _componentsManager: {
      getActiveChangedTempList: () => [],
      putActiveChangedTempList: noop,
      addRenderer: noop,
      removeRenderer: noop,
      addOnStartScript: noop,
      removeOnStartScript: noop,
      addOnUpdateScript: noop,
      removeOnUpdateScript: noop,
      addOnLateUpdateScript: noop,
      removeOnLateUpdateScript: noop
    }
  }) as Scene;
}

function makeNonBoxWallPart(owner: string, xOffset = 0): ConstructionPreviewPart {
  return {
    owner,
    role: "brick",
    placement: "surface",
    color: [0.6, 0.5, 0.4],
    positions: [xOffset, 0, 0, xOffset + 4, 0, 0, xOffset + 4, 3, 0, xOffset, 3, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1]
  };
}

function makePlasterPart(owner: string): ConstructionPreviewPart {
  return {
    owner,
    role: "brick",
    placement: "surface",
    color: [0.8, 0.75, 0.7],
    positions: [0, 0, 0.1, 4, 0, 0.1, 4, 3, 0.1, 0, 3, 0.1],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    plaster: { wear: 0.3, wallLength: 4, edgeDistances: [1, 1, 1, 1] }
  };
}

function makeUnitBoxPart(owner: string): ConstructionPreviewPart {
  const faces: readonly { n: [number, number, number]; corners: [number, number, number][] }[] = [
    { n: [1, 0, 0], corners: [[1, 0, 0], [1, 2, 0], [1, 2, 1], [1, 0, 1]] },
    { n: [-1, 0, 0], corners: [[0, 0, 1], [0, 2, 1], [0, 2, 0], [0, 0, 0]] },
    { n: [0, 1, 0], corners: [[0, 2, 1], [1, 2, 1], [1, 2, 0], [0, 2, 0]] },
    { n: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 2, 1], [0, 2, 1]] },
    { n: [0, 0, -1], corners: [[1, 0, 0], [0, 0, 0], [0, 2, 0], [1, 2, 0]] }
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  faces.forEach((f, fi) => {
    const base = fi * 4;
    for (const c of f.corners) {
      positions.push(c[0], c[1], c[2]);
      normals.push(f.n[0], f.n[1], f.n[2]);
    }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return {
    owner,
    role: "brick",
    placement: "unit",
    color: [0.5, 0.5, 0.5],
    positions,
    normals,
    indices,
    uvs
  };
}

function registerIncludes(): ShaderCompiler {
  registerConstructionSceneLighting();
  if (!ShaderFactory.includeMap["Masonry/GlobalProxyShadowCaster.glsl"]) {
    ShaderFactory.registerInclude("Masonry/GlobalProxyShadowCaster.glsl", globalProxyShadowCasterGlsl);
  }
  if (!ShaderFactory.includeMap["Masonry/LodDither.glsl"]) {
    ShaderFactory.registerInclude("Masonry/LodDither.glsl", lodDither);
  }
  if (!ShaderFactory.includeMap["Masonry/Plaster.glsl"]) {
    ShaderFactory.registerInclude("Masonry/Plaster.glsl", constructionPlasterGLSL);
  }
  const compiler = new ShaderCompiler();
  compiler._setIncludeMap(ShaderFactory.includeMap);
  return compiler;
}

describe("BuildingGlobalProxy shader & spatial bucketing contract", () => {
  const activeScenes: Scene[] = [];
  let previousCompiler: ShaderCompiler | undefined;
  let compilerOverridden = false;

  afterEach(() => {
    for (const s of activeScenes.splice(0)) {
      BuildingGlobalProxy.existing(s)?.destroy();
      for (const root of [...s.rootEntities]) root.destroy();
    }
    if (compilerOverridden) {
      (Shader as unknown as { _shaderCompiler: ShaderCompiler | undefined })._shaderCompiler = previousCompiler;
      compilerOverridden = false;
    }
  });

  function installShaderCompiler(): void {
    const compiler = registerIncludes();
    const shaderCtor = Shader as unknown as { _shaderCompiler: ShaderCompiler | undefined };
    if (!compilerOverridden) {
      previousCompiler = shaderCtor._shaderCompiler;
      compilerOverridden = true;
    }
    shaderCtor._shaderCompiler = compiler;
  }

  it("compiles Masonry/GlobalProxy (3 passes) and explicit Masonry/GlobalProxyShadowOnly (1 ShadowCaster pass only)", () => {
    const compiler = registerIncludes();

    const fullParsed = compiler._parseShaderSource(globalProxyShaderSource);
    expect(fullParsed.subShaders[0].passes).toHaveLength(3);

    const shadowOnlyParsed = compiler._parseShaderSource(globalProxyShadowOnlyShaderSource);
    expect(shadowOnlyParsed.subShaders[0].passes).toHaveLength(1);
    expect(shadowOnlyParsed.subShaders[0].passes[0].name).toBe("ShadowCaster");

    for (const parsed of [fullParsed, shadowOnlyParsed]) {
      const pass = parsed.subShaders[0].passes[0];
      for (const instanced of [false, true]) {
        const macros = new Map<string, string>([
          ["GRAPHICS_API_WEBGL2", ""],
          ["RENDERER_HAS_NORMAL", ""]
        ]);
        if (instanced) macros.set("GLOBAL_PROXY_INSTANCED", "");
        const compiled = compiler._parseShaderPass(
          pass.contents,
          pass.vertexEntry,
          pass.fragmentEntry,
          ShaderLanguage.GLSLES300,
          undefined,
          pass.contentScopeStarts
        );
        expect(compiled).toBeDefined();
        const vs = ShaderMacroProcessor.evaluate([...compiled!.vertexShaderInstructions!], macros);
        const fs = ShaderMacroProcessor.evaluate([...compiled!.fragmentShaderInstructions!], macros);
        expect(vs).toContain("material_ProxyState");
        expect(fs.length).toBeGreaterThan(0);
      }
    }
  });

  it("buckets by 64m spatial cells, splits shadow/non-shadow chunks, toggles ShadowOnly material, preserves LOD2 picking, and prunes empty buckets", () => {
    installShaderCompiler();

    const engine = createMockEngine();
    const s = createMockScene(engine);
    activeScenes.push(s);

    const proxy = BuildingGlobalProxy.forScene(s);
    const appearance = masonryAppearance({});

    const frameNearA = s.createRootEntity("bldg-near-a");
    frameNearA.transform.setPosition(10, 0, 10);
    const rootNearA = frameNearA.createChild("view");

    const frameNearB = s.createRootEntity("bldg-near-b");
    frameNearB.transform.setPosition(30, 0, 20);
    const rootNearB = frameNearB.createChild("view");

    const frameFar = s.createRootEntity("bldg-far");
    frameFar.transform.setPosition(220, 0, 220);
    const rootFar = frameFar.createChild("view");

    const ownerPalette = [{ id: "wall", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }];
    const slotNearA = proxy.register({
      root: rootNearA,
      frame: frameNearA,
      parts: [makeNonBoxWallPart("wall", 10), makePlasterPart("wall"), makeUnitBoxPart("wall")],
      colorOwners: ownerPalette,
      appearance,
      hiddenOwners: new Set()
    });
    const slotNearB = proxy.register({
      root: rootNearB,
      frame: frameNearB,
      parts: [makeNonBoxWallPart("wall")],
      colorOwners: ownerPalette,
      appearance,
      hiddenOwners: new Set()
    });
    const slotFar = proxy.register({
      root: rootFar,
      frame: frameFar,
      parts: [makeNonBoxWallPart("wall"), makePlasterPart("wall")],
      colorOwners: ownerPalette,
      appearance,
      hiddenOwners: new Set()
    });

    slotNearA.updateState(true, true, 1, false);
    slotNearB.updateState(true, true, 1, false);
    slotFar.updateState(true, true, 1, false);
    proxy.flushIfDirty();

    // 1. Spatial bucketing: NearA + NearB share cell 0:0, Far is in cell 3:3
    const structRenderers = proxy.root.children
      .filter((c) => c.name.startsWith("GlobalProxyStruct_"))
      .map((c) => c.getComponent(MeshRenderer)!);
    const boxRenderers = proxy.root.children
      .filter((c) => c.name.startsWith("GlobalProxyBoxes_") && c.isActive)
      .map((c) => c.getComponent(MeshRenderer)!);

    expect(structRenderers).toHaveLength(4);
    expect(structRenderers.filter((r) => r.castShadows)).toHaveLength(2);
    expect(structRenderers.filter((r) => !r.castShadows)).toHaveLength(2);
    expect(boxRenderers).toHaveLength(1);

    // 2. Tight local AABBs
    const nearShadowRenderer = structRenderers.find((r) => r.castShadows && r.mesh!.bounds.max.x < 100)!;
    const farShadowRenderer = structRenderers.find((r) => r.castShadows && r.mesh!.bounds.min.x > 200)!;
    expect(nearShadowRenderer).toBeDefined();
    expect(farShadowRenderer).toBeDefined();
    expect(boxRenderers[0]!.mesh!.bounds.max.x).toBeLessThan(12);

    // 3. LOD2 picking returns batches for both visible cells
    const pickedAll: string[] = [];
    proxy.visitPickBatches((batch) => {
      for (let i = 0; i < batch.count; i++) {
        const id = batch.resolve(i);
        if (id) pickedAll.push(id);
      }
    });
    expect(pickedAll.length).toBeGreaterThanOrEqual(3);

    // 4. Switch Far cell to LOD1 -> ShadowOnly material, non-shadow chunk disabled, omitted from LOD2 picking
    slotFar.updateState(false, true, 1, false);
    const farNoShadowRenderer = structRenderers.find((r) => !r.castShadows && r.mesh!.bounds.min.x > 200)!;
    expect(farNoShadowRenderer.enabled).toBe(false);
    expect(farShadowRenderer.enabled).toBe(true);
    expect(farShadowRenderer.castShadows).toBe(true);
    expect(farShadowRenderer.getMaterial()!.shader.name).toBe("Masonry/GlobalProxyShadowOnly");

    const pickedFarScoped: string[] = [];
    proxy.visitPickBatches((batch) => {
      for (let i = 0; i < batch.count; i++) {
        const id = batch.resolve(i);
        if (id) pickedFarScoped.push(id);
      }
    }, frameFar);
    expect(pickedFarScoped).toEqual([]);

    // Restore Far cell back to LOD2
    slotFar.updateState(true, true, 1, false);
    expect(farNoShadowRenderer.enabled).toBe(true);
    expect(farShadowRenderer.getMaterial()!.shader.name).toBe("Masonry/GlobalProxy");
    proxy.visitPickBatches((batch) => {
      for (let i = 0; i < batch.count; i++) {
        const id = batch.resolve(i);
        if (id) pickedFarScoped.push(id);
      }
    }, frameFar);
    expect(pickedFarScoped.length).toBeGreaterThan(0);

    // 5. Cross-cell migration via updateState prunes vacated empty bucket
    frameFar.transform.setPosition(400, 0, 400);
    slotFar.updateState(true, true, 1, false);
    proxy.flushIfDirty();
    const afterMoveStruct = proxy.root.children
      .filter((c) => c.name.startsWith("GlobalProxyStruct_"))
      .map((c) => c.getComponent(MeshRenderer)!);
    expect(afterMoveStruct).toHaveLength(4);
    expect(afterMoveStruct.some((r) => r.mesh!.bounds.min.x >= 400)).toBe(true);
    expect(afterMoveStruct.some((r) => r.mesh!.bounds.min.x >= 200 && r.mesh!.bounds.max.x < 300)).toBe(false);

    // 6. Cross-cell move followed by refreshColors() + flushIfDirty() WITHOUT calling updateState()
    // must still migrate NearB out of cell 0:0 instead of stretching cell 0:0's AABB.
    frameNearB.transform.setPosition(600, 0, 600);
    slotNearB.refreshColors();
    proxy.flushIfDirty();
    const afterRefreshMoveStruct = proxy.root.children
      .filter((c) => c.name.startsWith("GlobalProxyStruct_"))
      .map((c) => c.getComponent(MeshRenderer)!);
    const cell0Shadow = afterRefreshMoveStruct.find((r) => r.castShadows && r.mesh!.bounds.min.x < 64)!;
    const cell600Shadow = afterRefreshMoveStruct.find((r) => r.castShadows && r.mesh!.bounds.min.x >= 600)!;
    expect(cell0Shadow).toBeDefined();
    expect(cell0Shadow.mesh!.bounds.max.x).toBeLessThan(64);
    expect(cell600Shadow).toBeDefined();

    // 7. Unregistering all slots cleanly destroys proxy
    slotNearA.destroy();
    slotNearB.destroy();
    slotFar.destroy();
    expect(BuildingGlobalProxy.existing(s)).toBeUndefined();
  });

  it("deactivates entities before in-frame mesh detach/destroy so Engine._render never logs 'mesh is null.' and handles scene destroy before microtask flush", async () => {
    installShaderCompiler();
    const g = globalThis as { cancelAnimationFrame?: (id: number) => void };
    const hadCancelAnimationFrame = Object.prototype.hasOwnProperty.call(g, "cancelAnimationFrame");
    const prevCancelAnimationFrame = g.cancelAnimationFrame;
    if (!g.cancelAnimationFrame) g.cancelAnimationFrame = () => {};

    const loggedErrors: string[] = [];
    const origLoggerError = Logger.error;
    Logger.error = (...args: unknown[]) => {
      loggedErrors.push(args.map(String).join(" "));
    };

    const runInFrameScenario = async (action: "rebuild" | "destroyLast" | "destroySceneBeforeMicrotask") => {
      const engine = await HeadlessEngine.create({ width: 64, height: 64 });
      try {
        (engine._hardwareRenderer as unknown as { supportsRendering: boolean }).supportsRendering = true;
        const scene = engine.sceneManager.activeScene;
        const camEnt = scene.createRootEntity("cam");
        camEnt.transform.setPosition(0, 0, 10);
        const camera = camEnt.addComponent(Camera);
        // Bypass final GL shader program compile while still running Engine._render -> _prepareRender -> MeshRenderer._render.
        (camera as unknown as { _renderPipeline: { _drawRenderPass: () => void } })._renderPipeline._drawRenderPass =
          () => {};

        const proxy = BuildingGlobalProxy.forScene(scene);
        const frame = scene.createRootEntity("bldg");
        const handle = proxy.register({
          root: frame,
          frame,
          parts: [makeNonBoxWallPart("wall"), makeUnitBoxPart("wall")],
          colorOwners: [{ id: "wall", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }],
          appearance: masonryAppearance(engine),
          hiddenOwners: new Set()
        });
        proxy.flushIfDirty();
        handle.updateState(true, true, 1, false);
        engine.update();
        loggedErrors.length = 0;

        if (action === "rebuild") {
          class RebuildScript extends Script {
            private done = false;
            override onUpdate(): void {
              if (!this.done) {
                this.done = true;
                handle.markTopologyDirty();
              }
            }
          }
          scene.createRootEntity("rebuild-trigger").addComponent(RebuildScript);
          engine.update();
          expect(loggedErrors).toEqual([]);
        } else if (action === "destroyLast") {
          class DestroyScript extends Script {
            private done = false;
            override onUpdate(): void {
              if (!this.done) {
                this.done = true;
                handle.destroy();
              }
            }
          }
          scene.createRootEntity("destroy-trigger").addComponent(DestroyScript);
          engine.update();
          expect(loggedErrors).toEqual([]);
          expect(BuildingGlobalProxy.existing(scene)).toBeUndefined();
        } else {
          handle.markTopologyDirty();
          expect(proxy.destroyed).toBe(false);
          engine.destroy();
          expect(proxy.destroyed).toBe(true);
          await Promise.resolve();
          expect(loggedErrors).toEqual([]);
        }
      } finally {
        if (!engine.destroyed) engine.destroy();
        await Promise.resolve();
      }
    };

    try {
      await runInFrameScenario("rebuild");
      await runInFrameScenario("destroyLast");
      await runInFrameScenario("destroySceneBeforeMicrotask");
    } finally {
      Logger.error = origLoggerError;
      if (hadCancelAnimationFrame) g.cancelAnimationFrame = prevCancelAnimationFrame;
      else delete g.cancelAnimationFrame;
    }
  });

  it("supports CRUD sweep [2, 3) and dissolve [0, 1) rainbow entrance on GlobalProxy without blinking shadows during sweep", async () => {
    installShaderCompiler();
    const g = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
    const hadCaf = "cancelAnimationFrame" in g;
    const prevCaf = g.cancelAnimationFrame;
    if (!hadCaf) g.cancelAnimationFrame = () => {};
    const engine = await HeadlessEngine.create();
    try {
      const scene = engine.sceneManager.activeScene!;
      const camera = scene.createRootEntity("cam").addComponent(Camera);
      const frame = scene.createRootEntity("house");
      frame.transform.setPosition(10, 5, -3);
      const preview: ConstructionPreview = {
        bounds: { min: [0, 0, 0], max: [4, 4, 4] },
        parts: [makeNonBoxWallPart("g1")],
        stones: [],
        decorationParts: [],
        frames: [],
        woodArchFrames: [],
        woodArchPillars: [],
        archGroups: [],
        retainedWallUnits: []
      } as unknown as ConstructionPreview;

      const view = await createBuildingDistanceView(
        engine,
        frame,
        {
          colorOwners: [{ id: "g1", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }],
          paletteSlots: [{ seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }]
        },
        preview,
        undefined as any,
        camera,
        undefined,
        { unifiedGlobalProxy: true }
      );
      await view.ready;
      view.setVisualVisible(true);
      view.setFarProxyActive(true);
      const proxy = BuildingGlobalProxy.existing(scene)!;
      proxy.flushIfDirty();
      const bucket = (proxy as any).buckets[0];

      // CRUD edit sweep progress in [2, 3): enables GLOBAL_PROXY_ENTRANCE, preserves shadow, writes progress & worldMinY.
      view.setEntrance(new Map([["g1", { progress: 2.5, minimumY: 0, height: 4 }]]));
      proxy.flushIfDirty();
      expect(bucket.entranceEnabled).toBe(true);
      expect(bucket.entranceUniform[0]).toBeCloseTo(2.5, 4);
      expect(bucket.entranceUniform[1]).toBeCloseTo(5, 4);
      expect(bucket.statesUniform[0]).toBe(1);
      expect(bucket.statesUniform[1]).toBe(1);

      // CRUD create/delete dissolve progress in [0, 1): enables GLOBAL_PROXY_ENTRANCE and hides shadow.
      view.setEntrance(new Map([["g1", { progress: 0.5, minimumY: 0, height: 4 }]]));
      proxy.flushIfDirty();
      expect(bucket.entranceEnabled).toBe(true);
      expect(bucket.entranceUniform[0]).toBeCloseTo(0.5, 4);
      expect(bucket.statesUniform[0]).toBe(1);
      expect(bucket.statesUniform[1]).toBe(0);

      // Settled progress = 1: disables GLOBAL_PROXY_ENTRANCE and restores shadow.
      view.setEntrance(new Map([["g1", { progress: 1, minimumY: 0, height: 4 }]]));
      proxy.flushIfDirty();
      expect(bucket.entranceEnabled).toBe(false);
      expect(bucket.entranceUniform[0]).toBe(1);
      expect(bucket.statesUniform[1]).toBe(1);

      // Verify compiled Masonry/GlobalProxy Forward shader includes rainbow sweep/edge and state.x > 1.5 pick cull.
      const compiler = registerIncludes();
      const parsed = compiler._parseShaderSource(globalProxyShaderSource);
      const forwardPass = parsed.subShaders[0]!.passes[2]!;
      const compiled = compiler._parseShaderPass(
        forwardPass.contents,
        forwardPass.vertexEntry,
        forwardPass.fragmentEntry,
        ShaderLanguage.GLSLES300,
        undefined,
        forwardPass.contentScopeStarts
      );
      const forwardFrag = ShaderMacroProcessor.evaluate(
        [...compiled!.fragmentShaderInstructions!],
        new Map<string, string>([
          ["GRAPHICS_API_WEBGL2", ""],
          ["GLOBAL_PROXY_ENTRANCE", ""]
        ])
      );
      expect(forwardFrag).toContain("rainbowEdge");
      expect(forwardFrag).toContain("sweepP");
      const pickVert = ShaderMacroProcessor.evaluate(
        [...compiled!.vertexShaderInstructions!],
        new Map<string, string>([
          ["GRAPHICS_API_WEBGL2", ""],
          ["RENDERER_WORLD_PICK", ""]
        ])
      );
      expect(pickVert).toContain("state.x > 1.5");

      view.destroy();
    } finally {
      if (!engine.destroyed) engine.destroy();
      if (hadCaf) g.cancelAnimationFrame = prevCaf;
      else delete g.cancelAnimationFrame;
    }
  });

  it("keeps exitingViews anchored under non-identity parents, disables picking, and syncs visible=false on GlobalProxy", async () => {
    installShaderCompiler();
    const g = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
    const hadCaf = "cancelAnimationFrame" in g;
    const prevCaf = g.cancelAnimationFrame;
    if (!hadCaf) g.cancelAnimationFrame = () => {};

    const runExitCase = async (destroyFrame: boolean) => {
      const engine = await HeadlessEngine.create();
      try {
        const scene = engine.sceneManager.activeScene!;
        const camera = scene.createRootEntity("cam").addComponent(Camera);
        const manager = BuildingManager.forScene(scene);

        const cluster = scene.createRootEntity("VillageCluster");
        cluster.transform.setPosition(10, 20, 30);
        const frame = cluster.createChild("HouseFrame");
        frame.transform.setPosition(1, 2, 3); // world = (11, 22, 33)
        const siblingFrame = cluster.createChild("SiblingFrame");
        siblingFrame.transform.setPosition(5, 2, 3);

        const preview: ConstructionPreview = {
          bounds: { min: [0, 0, 0], max: [4, 4, 4] },
          parts: [makeNonBoxWallPart("g1")],
          stones: [],
          decorationParts: [],
          frames: [],
          woodArchFrames: [],
          woodArchPillars: [],
          archGroups: [],
          retainedWallUnits: []
        } as unknown as ConstructionPreview;
        const appearance = {
          colorOwners: [{ id: "g1", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }],
          paletteSlots: [{ seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }]
        };

        const view = await createBuildingDistanceView(engine, frame, appearance, preview, undefined as any, camera, undefined, {
          unifiedGlobalProxy: true
        });
        await view.ready;
        view.setVisualVisible(true);
        view.setFarProxyActive(true);

        const siblingView = await createBuildingDistanceView(
          engine,
          siblingFrame,
          appearance,
          preview,
          undefined as any,
          camera,
          undefined,
          { unifiedGlobalProxy: true }
        );
        await siblingView.ready;
        siblingView.setVisualVisible(true);
        siblingView.setFarProxyActive(true);

        const proxy = BuildingGlobalProxy.existing(scene)!;
        proxy.flushIfDirty();
        const bucket = (proxy as any).buckets[0];
        const slot0 = bucket.slots[0];
        expect(slot0.lastWorldMatrix[13]).toBeCloseTo(22, 4);

        const runtimeView: any = {
          kind: "profile",
          frame,
          signature: "sig",
          visible: true,
          entranceStates: new Map([["g1", { progress: 1, minimumY: 0, height: 4 }]]),
          entranceInstanceKeys: [],
          worldMatrix: new Float64Array(16),
          occupancyMatrix: new Float64Array(16),
          lights: [],
          diagnostics: [],
          focus: new Map(),
          cpu: { valid: true, dispose() {} },
          view
        };
        (manager as any).views.set(frame, runtimeView);
        (manager as any).entries.push(runtimeView);
        (manager as any).entranceEnabled = true;
        (manager as any).entranceStarted = true;

        (manager as any).retire(runtimeView, true);
        if (destroyFrame) {
          frame.destroy();
        } else {
          // Component-removal retire while frame remains alive and moves elsewhere
          frame.transform.setPosition(99, -50, 99);
        }

        // Advance exit dissolve: worldMinY must remain anchored at Y=22 (not detached/moved frame Y).
        (manager as any).advanceExitingViews(CONSTRUCTION_EXIT_SECONDS * 0.5);
        proxy.flushIfDirty();
        expect(bucket.entranceUniform[1]).toBeCloseTo(22, 4);

        // Exiting slot stays visible in Forward/DepthOnly (state.x=2) but disabled for GPU pick & visitPickBatches.
        expect(bucket.statesUniform[0]).toBe(2);
        const pickedKeys: string[] = [];
        manager.visitPickBatches((batch) => {
          for (let i = 0; i < batch.count; i++) {
            const key = batch.resolve(i);
            if (key) pickedKeys.push(key);
          }
        });
        expect(pickedKeys).not.toContain(buildingInstanceKey(frame, buildingGroupKey("g1")));
        expect(pickedKeys).toContain(buildingInstanceKey(siblingFrame, buildingGroupKey("g1")));

        // Sibling bucket rebuild must keep exiting slot anchored at Y=22 (no teleport).
        siblingView.setOwnerVisible("g1", false);
        proxy.flushIfDirty();
        expect(slot0.lastWorldMatrix[13]).toBeCloseTo(22, 4);

        // manager.visible = false synchronously zeroes exiting slot state.x without waiting for onLateUpdate.
        manager.visible = false;
        expect(bucket.statesUniform[0]).toBe(0);

        (manager as any).clearExitingViews();
        siblingView.destroy();
      } finally {
        if (!engine.destroyed) engine.destroy();
      }
    };

    try {
      await runExitCase(true);
      await runExitCase(false);
    } finally {
      if (hadCaf) g.cancelAnimationFrame = prevCaf;
      else delete g.cancelAnimationFrame;
    }
  });

  it("preserves exiting view LOD exclusivity when BuildingRuntime.visible toggles false then true", async () => {
    installShaderCompiler();
    const g = globalThis as unknown as { cancelAnimationFrame?: (id: number) => void };
    const hadCaf = "cancelAnimationFrame" in g;
    const prevCaf = g.cancelAnimationFrame;
    if (!hadCaf) g.cancelAnimationFrame = () => {};

    const runLodToggle = async (lod: "lod0" | "lod2") => {
      const engine = await HeadlessEngine.create();
      try {
        const scene = engine.sceneManager.activeScene!;
        const camera = scene.createRootEntity("cam").addComponent(Camera);
        const manager = BuildingManager.forScene(scene);
        const frame = scene.createRootEntity("house");
        const preview: ConstructionPreview = {
          bounds: { min: [0, 0, 0], max: [4, 4, 4] },
          parts: [makeNonBoxWallPart("g1")],
          stones: [],
          decorationParts: [],
          frames: [],
          woodArchFrames: [],
          woodArchPillars: [],
          archGroups: [],
          retainedWallUnits: []
        } as unknown as ConstructionPreview;

        const view = await createBuildingDistanceView(
          engine,
          frame,
          {
            colorOwners: [{ id: "g1", seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }],
            paletteSlots: [{ seed: 1, wallColor: 0, roofColor: 0, woodColor: 0 }]
          },
          preview,
          undefined as any,
          camera,
          undefined,
          { unifiedGlobalProxy: true }
        );
        await view.ready;
        view.setVisualVisible(lod === "lod2");
        view.setFarProxyActive(lod === "lod2");

        const fineRoot = frame.createChild("MasonryFine");
        fineRoot.isActive = lod === "lod0";

        const proxy = BuildingGlobalProxy.existing(scene)!;
        proxy.flushIfDirty();
        const bucket = (proxy as any).buckets[0];

        const runtimeView: any = {
          kind: "profile",
          frame,
          signature: "sig",
          visible: true,
          entranceStates: new Map([["g1", { progress: 1, minimumY: 0, height: 4 }]]),
          entranceInstanceKeys: [],
          worldMatrix: new Float64Array(16),
          occupancyMatrix: new Float64Array(16),
          lights: [],
          diagnostics: [],
          focus: new Map(),
          cpu: { valid: true, dispose() {} },
          view,
          fine: {
            runtime: { root: fineRoot, setEntrance() {} },
            destroy() {
              if (!fineRoot.destroyed) fineRoot.destroy();
            }
          }
        };
        (manager as any).views.set(frame, runtimeView);
        (manager as any).entries.push(runtimeView);
        (manager as any).entranceEnabled = true;
        (manager as any).entranceStarted = true;

        (manager as any).retire(runtimeView, true);
        frame.destroy();
        proxy.flushIfDirty();

        manager.visible = false;
        expect(bucket.statesUniform[0]).toBe(0);
        expect(fineRoot.isActive).toBe(false);

        manager.visible = true;
        proxy.flushIfDirty();
        await Promise.resolve();

        const visualActive = view.root.children.find((c) => c.name === "Visual surfaces")?.isActive ?? false;
        if (lod === "lod0") {
          expect(bucket.statesUniform[0]).toBe(0);
          expect(visualActive).toBe(false);
          expect(fineRoot.isActive).toBe(true);
        } else {
          expect(bucket.statesUniform[0]).toBe(2);
          expect(visualActive).toBe(false);
          expect(fineRoot.isActive).toBe(false);
        }

        (manager as any).clearExitingViews();
      } finally {
        if (!engine.destroyed) engine.destroy();
      }
    };

    try {
      await runLodToggle("lod0");
      await runLodToggle("lod2");
    } finally {
      if (hadCaf) g.cancelAnimationFrame = prevCaf;
      else delete g.cancelAnimationFrame;
    }
  });

  it("coalesces staggered multi-building registrations into one bucket rebuild under beginSceneBatch/endSceneBatch", async () => {
    const engine = createMockEngine();
    const scene = createMockScene(engine);
    const appearance = masonryAppearance(engine);

    BuildingGlobalProxy.beginSceneBatch(scene);
    const proxy = BuildingGlobalProxy.forScene(scene);
    let rebuildCount = 0;
    const origRebuild = (proxy as any).rebuildBucket.bind(proxy);
    (proxy as any).rebuildBucket = (bucket: any) => {
      rebuildCount++;
      return origRebuild(bucket);
    };

    const handles = [];
    for (let i = 0; i < 5; i++) {
      const frame = scene.createRootEntity(`House_${i}`);
      const root = frame.createChild(`Distance_${i}`);
      handles.push(
        proxy.register({
          root,
          frame,
          parts: [makeNonBoxWallPart(`h${i}`, i * 6)],
          decorationParts: [],
          colorOwners: [{ id: `h${i}` }],
          appearance,
          hiddenOwners: new Set()
        })
      );
      // Simulate worker completions landing across separate macrotasks + onLateUpdate ticks.
      await new Promise((r) => setTimeout(r, 0));
      proxy.flushOnLateUpdate();
    }

    // Zero GPU bucket rebuilds should have happened while the batch was open.
    expect(rebuildCount).toBe(0);

    BuildingGlobalProxy.endSceneBatch(scene);
    expect(rebuildCount).toBe(1);

    // Instance-level beginBatch/endBatch also coalesces multiple registrations into one rebuild.
    proxy.beginBatch();
    for (let i = 5; i < 8; i++) {
      const frame = scene.createRootEntity(`House_${i}`);
      const root = frame.createChild(`Distance_${i}`);
      handles.push(
        proxy.register({
          root,
          frame,
          parts: [makeNonBoxWallPart(`h${i}`, i * 6)],
          decorationParts: [],
          colorOwners: [{ id: `h${i}` }],
          appearance,
          hiddenOwners: new Set()
        })
      );
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(rebuildCount).toBe(1);
    proxy.endBatch();
    expect(rebuildCount).toBe(2);

    for (const h of handles) h.destroy();
  });

  it("isolates live shared 64m bucket structMat macros during beginSceneBatch across flushOnLateUpdate/visitPickBatches and predicts staged plaster add/retire targets", () => {
    installShaderCompiler();
    const engine = createMockEngine();
    const scene = createMockScene(engine);
    activeScenes.push(scene);
    const appearance = masonryAppearance(engine);
    const plasterMacro = ShaderMacro.getByName("GLOBAL_PROXY_PLASTER");
    const hasPlasterMacro = (mat: Material) =>
      Boolean((mat.shaderData as unknown as { _macroCollection: { isEnable(m: ShaderMacro): boolean } })._macroCollection.isEnable(plasterMacro));

    const proxy = BuildingGlobalProxy.forScene(scene);

    // 1. Publish visible non-plaster Building A at (0, 0): active bucket.structMat has NO GLOBAL_PROXY_PLASTER.
    const frameA = scene.createRootEntity("HouseA");
    frameA.transform.setPosition(0, 0, 0);
    const rootA = frameA.createChild("DistanceA");
    const handleA = proxy.register({
      root: rootA,
      frame: frameA,
      parts: [makeNonBoxWallPart("a")],
      decorationParts: [],
      colorOwners: [{ id: "a" }],
      appearance,
      hiddenOwners: new Set()
    });
    handleA.updateState(true, true, 1, false);
    proxy.flushIfDirty();

    const bucket = (proxy as any).buckets[0];
    expect(bucket).toBeDefined();
    expect(hasPlasterMacro(bucket.structMat)).toBe(false);

    // 2. Open scene batch and register plaster Building B at (10, 10) (same 64m spatial cell).
    BuildingGlobalProxy.beginSceneBatch(scene);
    const frameB = scene.createRootEntity("HouseB");
    frameB.transform.setPosition(10, 0, 10);
    const rootB = frameB.createChild("DistanceB");
    rootB.isActive = false;
    const handleB = proxy.register({
      root: rootB,
      frame: frameB,
      parts: [makeNonBoxWallPart("b"), makePlasterPart("b")],
      decorationParts: [],
      colorOwners: [{ id: "b" }],
      appearance,
      hiddenOwners: new Set()
    });

    // Neither flushOnLateUpdate, visitPickBatches, getWarmupExtraMaterials, nor createStagedWarmupTarget
    // may rebuild the live bucket or flip active bucket.structMat's GLOBAL_PROXY_PLASTER macro early!
    proxy.flushOnLateUpdate();
    const visitedBatches: unknown[] = [];
    proxy.visitPickBatches((b) => visitedBatches.push(b));
    expect(visitedBatches.length).toBeGreaterThan(0);
    proxy.getWarmupExtraMaterials();
    expect(bucket.dirty).toBe(true);
    expect(hasPlasterMacro(bucket.structMat)).toBe(false);

    const stagedAdd = proxy.createStagedWarmupTarget();
    expect(stagedAdd).toBeDefined();
    expect(stagedAdd!.root.isActive).toBe(false);
    expect(hasPlasterMacro(bucket.structMat)).toBe(false);

    const stagedAddRenderers = stagedAdd!.root.getComponentsIncludeChildren(MeshRenderer, []);
    expect(stagedAddRenderers.length).toBeGreaterThan(0);
    expect(stagedAddRenderers.some((r) => hasPlasterMacro(r.getMaterial()!))).toBe(true);
    const stagedAddMeshes = stagedAddRenderers.map((r) => r.mesh!);
    const stagedAddMaterials = [
      ...stagedAddRenderers.map((r) => r.getMaterial()!),
      ...[...stagedAdd!.extraMaterials.values()].flat()
    ];

    stagedAdd!.dispose();
    expect(stagedAdd!.root.destroyed).toBe(true);
    for (const m of stagedAddMeshes) expect(m.destroyed).toBe(true);
    for (const mat of stagedAddMaterials) expect(mat.destroyed).toBe(true);

    // Commit batch -> live bucket now enables GLOBAL_PROXY_PLASTER.
    rootB.isActive = true;
    handleB.updateState(true, true, 1, false);
    BuildingGlobalProxy.endSceneBatch(scene);
    expect(hasPlasterMacro(bucket.structMat)).toBe(true);

    // 3. Reverse edit: replace plaster Building B with non-plaster Building B2, passing retiringRoots = { rootB }.
    BuildingGlobalProxy.beginSceneBatch(scene);
    const rootB2 = frameB.createChild("DistanceB2");
    rootB2.isActive = false;
    const handleB2 = proxy.register({
      root: rootB2,
      frame: frameB,
      parts: [makeNonBoxWallPart("b2")],
      decorationParts: [],
      colorOwners: [{ id: "b2" }],
      appearance,
      hiddenOwners: new Set()
    });

    // Live bucket still renders Building B with plaster during warmup, while createStagedWarmupTarget(retiringRoots)
    // predicts the post-retire plaster-free macro state!
    expect(hasPlasterMacro(bucket.structMat)).toBe(true);
    const stagedRemovePlaster = proxy.createStagedWarmupTarget(new Set([rootB]));
    expect(stagedRemovePlaster).toBeDefined();
    const reverseRenderers = stagedRemovePlaster!.root.getComponentsIncludeChildren(MeshRenderer, []);
    expect(reverseRenderers.length).toBeGreaterThan(0);
    expect(reverseRenderers.every((r) => !hasPlasterMacro(r.getMaterial()!))).toBe(true);
    const reverseMeshes = reverseRenderers.map((r) => r.mesh!);
    const reverseMaterials = [
      ...reverseRenderers.map((r) => r.getMaterial()!),
      ...[...stagedRemovePlaster!.extraMaterials.values()].flat()
    ];

    stagedRemovePlaster!.dispose();
    expect(stagedRemovePlaster!.root.destroyed).toBe(true);
    for (const m of reverseMeshes) expect(m.destroyed).toBe(true);
    for (const mat of reverseMaterials) expect(mat.destroyed).toBe(true);

    handleB.destroy();
    rootB2.isActive = true;
    handleB2.updateState(true, true, 1, false);
    BuildingGlobalProxy.endSceneBatch(scene);
    expect(hasPlasterMacro(bucket.structMat)).toBe(false);

    handleA.destroy();
    handleB2.destroy();
  });
});
