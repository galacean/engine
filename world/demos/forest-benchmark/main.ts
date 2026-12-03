import {
  Camera,
  DirectLight,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  Script,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { TerrainWindRuntime } from "@galacean/engine-terrain/terrain/project/TerrainWindRuntime";

import { TERRAIN_DEFAULT_SHADOW_CASCADE_TUNING } from "@galacean/engine-world-planning/integrations/terrain/lighting/TerrainLightingRuntime";
import { initializeAssetAssemblySurfaceMaterialState } from "@galacean/engine-world-planning/integrations/vegetation/TreeAssemblyGrasslandsLighting";
import "@galacean/engine-world-planning/runtime/script-registry";
import { ATLAS_TILE, OCTAHEDRAL_TILE, createForest, modeLabels, type ForestMode } from "./Forest";
import { BILLBOARD_VIEWS } from "../tree-billboard/BillboardViews";
import { OCTAHEDRAL_AXIS, octahedralGridSize, octahedralLayout } from "../tree-billboard/OctahedralViews";
import { captureFormatControl } from "../tree-billboard/CaptureFormats";
import { parseForestSeed, FOREST_SIZE } from "./ForestLayout";
import { benchmarkRoute, measureForestOrbits } from "./OrbitBenchmark";
import { forestTextureMemory } from "./TextureMemory";

const mode = document.querySelector<HTMLSelectElement>("#mode")!;
const meshLod = document.querySelector<HTMLSelectElement>("#mesh-lod")!;
const selectedMode = (): ForestMode => (mode.value === "mesh" ? meshLod.value : mode.value) as ForestMode;
const heading = document.querySelector<HTMLInputElement>("#heading")!;
const sunHeading = document.querySelector<HTMLInputElement>("#sun-heading")!;
const canvas = document.querySelector<HTMLCanvasElement>("#forest")!;
const form = document.querySelector<HTMLFieldSetElement>("#controls")!;
const grid = document.querySelector<HTMLSelectElement>("#octahedral-grid")!;
const count = document.querySelector<HTMLSelectElement>("#count")!;
const cascades = document.querySelector<HTMLSelectElement>("#cascades")!;
const windControl = document.querySelector<HTMLInputElement>("#wind")!;
const distance = document.querySelector<HTMLInputElement>("#distance")!;
const cameraHeight = document.querySelector<HTMLInputElement>("#camera-height")!;
const status = document.querySelector<HTMLElement>("#status")!;
const results = document.querySelector<HTMLElement>("#results")!;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

class ForestUpdate extends Script {
  updateForest!: () => void;
  override onLateUpdate() {
    this.updateForest();
  }
}

async function start() {
  document.querySelector("#benchmark-description")!.textContent =
    `${benchmarkRoute.laps} full 360° orbits per representation at ${benchmarkRoute.radiiMetres.join(", ")} m from the forest centre. ` +
    `Each lap samples ${benchmarkRoute.framesPerLap} frames with still foliage, a 5 m eye height and the selected shadows.`;
  const params = new URLSearchParams(location.search);
  grid.value = String(octahedralGridSize(Number(params.get("octahedralGrid") ?? OCTAHEDRAL_AXIS)));
  const seedInput = document.querySelector<HTMLInputElement>("#seed")!;
  const seedForm = document.querySelector<HTMLFormElement>("#seed-form")!;
  seedForm.onsubmit = (event) => {
    event.preventDefault();
    try {
      const next = parseForestSeed(seedInput.value);
      const url = new URL(location.href);
      url.searchParams.set("seed", String(next));
      url.searchParams.set("cascades", cascades.value);
      url.searchParams.set("trees", count.value);
      url.searchParams.set("mode", selectedMode());
      url.searchParams.set("octahedralGrid", grid.value);
      location.assign(url.href);
    } catch (error) {
      status.textContent = message(error);
    }
  };
  const seed = parseForestSeed(params.get("seed"));
  seedInput.value = String(seed);
  for (const [input, key] of [
    [count, "trees"],
    [cascades, "cascades"]
  ] as const) {
    if (Array.from(input.options).some((option) => option.value === params.get(key))) input.value = params.get(key)!;
  }
  const initialMode = params.get("mode");
  if (["auto", "detail", "low"].includes(initialMode ?? "")) {
    mode.value = "mesh";
    meshLod.value = initialMode!;
  } else if (initialMode && Array.from(mode.options).some((option) => option.value === initialMode)) {
    mode.value = initialMode;
  }
  const captureFormat = captureFormatControl();
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  engine.canvas.setAutoResolution(1 / window.devicePixelRatio);
  const gl = canvas.getContext("webgl2");
  if (!gl) throw new Error("The forest benchmark needs WebGL 2.");
  const scene = engine.sceneManager.activeScene!;
  const root = scene.createRootEntity("Forest lab");
  const camera = root.createChild("Camera").addComponent(Camera);
  camera.fieldOfView = 52;
  camera.farClipPlane = 500;
  scene.background.solidColor.set(0.71, 0.84, 0.9, 1);
  scene.ambientLight.diffuseSolidColor.set(0.73, 0.81, 0.85, 1);
  scene.ambientLight.diffuseIntensity = 0.65;
  initializeAssetAssemblySurfaceMaterialState(scene);
  const sunEntity = root.createChild("Sun");
  sunEntity.transform.setRotation(-49, -30, 0);
  const sun = sunEntity.addComponent(DirectLight);
  sun.shadowType = ShadowType.SoftLow;
  sun.shadowStrength = 1;
  scene.sun = sun;
  scene.shadowDistance = 450;
  scene.shadowTwoCascadeSplits = 1 / (1 + TERRAIN_DEFAULT_SHADOW_CASCADE_TUNING.distribution);
  scene.shadowResolution = ShadowResolution.Medium;
  scene.shadowFadeBorder = 0.2;
  const ground = root.createChild("Clearing").addComponent(MeshRenderer);
  ground.mesh = PrimitiveMesh.createPlane(engine, 1200, 1200);
  const earth = new PBRMaterial(engine);
  earth.baseColor.set(0.26, 0.36, 0.2, 1);
  earth.roughness = 1;
  ground.setMaterial(earth);
  ground.castShadows = false;
  ground.receiveShadows = true;
  const wind = root.createChild("Wind").addComponent(TerrainWindRuntime);
  wind.entity.transform.setRotation(0, 52, 0);
  wind.initialize({ speedMps: 5, seed });
  const windBridge = wind.attachSceneBridge({ x: 0, y: 1, z: 0 });
  // The clearing has uniform exposure. Use the production wind field and tree response passes.
  wind.setGpuExposureProvider({
    getRevision: () => 0,
    render: () => windBridge.localFieldExposureTexture,
    getPreviousTexture: () => windBridge.previousLocalFieldExposureTexture
  });
  wind.setGpuRenderCamera(camera);
  ground.enabled = false;
  scene.castShadows = false;
  wind.setRenderingActive(false);
  engine.update();
  const forest = await createForest(
    root,
    camera,
    seed,
    captureFormat === "reference" && !!gl.getExtension("EXT_color_buffer_float"),
    gl,
    Number(grid.value),
    captureFormat === "ktx2" || captureFormat === "ktx2-all",
    captureFormat === "ktx2-all"
  );
  ground.enabled = true;
  root.addComponent(ForestUpdate).updateForest = () => forest.update();
  const target = new Vector3(forest.layout.center.x, 7, forest.layout.center.z);
  function pose(radius: number, degrees: number, eyeHeight = 5) {
    const azimuth = (degrees * Math.PI) / 180;
    camera.entity.transform.setPosition(
      target.x + radius * Math.sin(azimuth),
      eyeHeight,
      target.z + radius * Math.cos(azimuth)
    );
    camera.entity.transform.lookAt(target);
  }
  function setShadows() {
    scene.castShadows = cascades.value !== "0";
    scene.shadowCascades = (Number(cascades.value) || 1) as ShadowCascadesMode;
  }
  function textureMemoryBreakdown() {
    const modes = Object.keys(modeLabels) as ForestMode[];
    const textures = modes.map((value) => forest.textures(value));
    const resident = engine.renderingStatistics.textureMemory;
    return modes.map((mode, i) => ({ mode, ...forestTextureMemory(textures[i], textures, resident) }));
  }
  function showTextureMemory() {
    const mib = (bytes: number) => (bytes / 1048576).toFixed(2);
    const rows = textureMemoryBreakdown();
    table(
      "#texture-memory-rows",
      rows.map((row) => [
        modeLabels[row.mode],
        mib(row.treeTextureBytes),
        mib(row.otherModeTextureBytes),
        mib(row.otherLabTextureBytes),
        mib(row.residentTextureBytes)
      ])
    );
    document.querySelectorAll<HTMLTableRowElement>("#texture-memory-rows tr").forEach((row, i) => {
      row.classList.toggle("selected-mode", rows[i].mode === selectedMode());
    });
  }
  function preview() {
    setShadows();
    sunEntity.transform.setRotation(-49, Number(sunHeading.value), 0);
    document.querySelector("#sun-degrees")!.textContent = sunHeading.value + "°";
    wind.setRenderingActive(windControl.checked);
    const current = selectedMode();
    forest.select(current, Number(count.value));
    document.querySelector<HTMLElement>("#mesh-lod-control")!.hidden = mode.value !== "mesh";
    const descriptions = {
      billboard: `One camera-facing card selecting from eight side captures and one top capture. Nine ${ATLAS_TILE} px captures per species, with live lighting, canopy shading and scene shadows.`,
      octahedral: `One card blending three of ${octahedralLayout(forest.gridSize).views} hemisphere views at ${OCTAHEDRAL_TILE} px. Live lighting, canopy shading and scene shadows; no rebake when the sun moves.`,
      mesh: "Existing production meshes and LOD thresholds, including branch and leaf variation."
    };
    const octahedralBytes = forest.atlasSources.reduce((sum, source) => sum + source.octahedral.totalBytes, 0);
    document.querySelector("#octahedral-info")!.textContent =
      `${forest.gridSize} × ${forest.gridSize} / half · upper hemisphere · ${octahedralLayout(forest.gridSize).views} views per species · ` +
      `${OCTAHEDRAL_TILE} px per view · ${(octahedralBytes / 1048576).toFixed(2)} MiB across ${forest.atlasSources.length} species.`;
    const source = forest.atlasSources[0];
    const textureInfo = current === "billboard" ? source.billboard : source.octahedral;
    document.querySelector("#capture-format-info")!.textContent =
      `Albedo: ${textureInfo.colorFormat}. Normals/depth: ${current === "billboard" ? source.billboard.normalDataFormat : source.octahedral.normalDepthFormat}. ` +
      "Changing formats rebuilds captures and keeps this view. Original octahedral data uses RGBA16F where supported.";
    const bytes = forest.textures(current).reduce((sum, texture) => sum + texture.bytes, 0);
    document.querySelector("#representation-note")!.textContent =
      descriptions[mode.value as keyof typeof descriptions] + ` ${(bytes / 1048576).toFixed(2)} MiB tree textures.`;
    pose(Number(distance.value), Number(heading.value), Number(cameraHeight.value));
    document.querySelector("#height-metres")!.textContent = cameraHeight.value + " m";
    document.querySelector("#metres")!.textContent = distance.value + " m";
    document.querySelector("#degrees")!.textContent = heading.value + "°";
    engine.update();
    showTextureMemory();
    engine.resume();
  }
  preview();
  form.disabled = false;
  const viewInfo = document.querySelector("#view-info")!;
  function showViewInfo() {
    viewInfo.textContent = `Seed ${seed} · ${canvas.width} × ${canvas.height}`;
  }
  let busy = false;
  const observer = new ResizeObserver(() => {
    if (!busy) {
      engine.update();
      showTextureMemory();
      showViewInfo();
    }
  });
  observer.observe(canvas);
  status.textContent = `Ready · ${forest.atlasSources.length} species share their bakes · layout ${forest.layout.fingerprint}`;
  canvas.dataset.state = "ready";
  form.oninput = (event) => {
    if (event.target === grid || busy) return;
    preview();
    showViewInfo();
  };
  const draw = () => engine.update();
  async function measure() {
    const width = canvas.width,
      height = canvas.height;
    let hidden = document.hidden;
    const visibility = () => {
      if (document.hidden) hidden = true;
    };
    document.addEventListener("visibilitychange", visibility);
    const debug = gl!.getExtension("WEBGL_debug_renderer_info");
    const settings = {
      seed,
      treeCount: FOREST_SIZE,
      speciesCounts: forest.layout.speciesCounts,
      modelCounts: forest.layout.modelCounts,
      appearanceCounts: forest.layout.appearanceCounts,
      layoutFingerprint: forest.layout.fingerprint,
      center: forest.layout.center,
      width,
      height,
      cameraEyeHeight: 5,
      targetHeight: target.y,
      fovDegrees: camera.fieldOfView,
      wind: false,
      shadowCascades: Number(cascades.value),
      sunHeadingDegrees: Number(sunHeading.value),
      shadowDistanceMetres: scene.shadowDistance,
      shadowCasters:
        "Lowest source mesh for all mesh LOD modes; camera-facing billboard or depth-corrected three-view octahedral impostor for captured modes.",
      captures: {
        format: captureFormat,
        billboard: {
          tilePx: ATLAS_TILE,
          viewsPerSpecies: BILLBOARD_VIEWS,
          cardsPerTree: 1,
          trianglesPerTreePerPass: 2,
          lighting: "Live shared foliage lighting with baked normals, canopy visibility and scene-shadow reception"
        },
        octahedral: {
          tilePx: OCTAHEDRAL_TILE,
          gridSize: forest.gridSize,
          viewsPerSpecies: octahedralLayout(forest.gridSize).views,
          blending: true,
          lighting: "Live shared foliage lighting with baked normals, canopy visibility and scene-shadow reception",
          depthCorrection: true
        },
        speciesCount: forest.atlasSources.length,
        sharing: "One representative shape per species, with per-instance size, yaw, bark and foliage colours."
      },
      atlasSources: forest.atlasSources,
      renderer: debug ? gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl!.getParameter(gl!.RENDERER),
      userAgent: navigator.userAgent
    };
    try {
      const result = await measureForestOrbits(
        {
          gl: gl!,
          cascades: settings.shadowCascades,
          shadows: (enabled) => {
            scene.castShadows = enabled;
          },
          select: (m) => forest.select(m, FOREST_SIZE),
          pose,
          draw,
          treeTextures: (m) => forest.textures(m),
          textureMemory: () => engine.renderingStatistics.textureMemory,
          visibleCount: forest.visibleCount,
          check() {
            if (hidden || canvas.width !== width || canvas.height !== height)
              throw new Error("Keep the benchmark visible and its canvas at the same size, then restart.");
            if (gl!.isContextLost()) throw new Error("WebGL context lost during the benchmark.");
          }
        },
        (s) => {
          status.textContent = s;
        }
      );
      return { settings, layout: forest.layout, ...result };
    } finally {
      document.removeEventListener("visibilitychange", visibility);
    }
  }
  let last: Awaited<ReturnType<typeof measure>> | undefined;
  grid.onchange = async () => {
    if (busy) return;
    busy = form.disabled = true;
    seedForm.querySelector("fieldset")!.disabled = true;
    canvas.dataset.state = "rebaking";
    status.textContent = `Rebaking ${octahedralLayout(Number(grid.value)).views} hemisphere views for each species…`;
    engine.pause();
    wind.setRenderingActive(false);
    ground.enabled = scene.castShadows = false;
    results.hidden = true;
    last = undefined;
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      await forest.rebakeOctahedral(Number(grid.value));
      const url = new URL(location.href);
      url.searchParams.set("octahedralGrid", grid.value);
      history.replaceState(null, "", url);
      status.textContent = `Ready · ${forest.atlasSources.length} species share their bakes · layout ${forest.layout.fingerprint}`;
      canvas.dataset.state = "ready";
    } catch (error) {
      status.textContent = message(error);
      canvas.dataset.state = "error";
      console.error(error);
    } finally {
      grid.value = String(forest.gridSize);
      ground.enabled = true;
      busy = form.disabled = false;
      seedForm.querySelector("fieldset")!.disabled = false;
      preview();
    }
  };
  const fixed = (n: number | null, digits = 1) => (n === null ? "—" : n.toFixed(digits));
  function table(id: string, rows: string[][]) {
    const body = document.querySelector(id)!;
    body.replaceChildren(
      ...rows.map((values) => {
        const row = document.createElement("tr");
        for (const value of values) row.insertCell().textContent = value;
        return row;
      })
    );
  }
  async function run() {
    if (busy) throw new Error("Benchmark already running.");
    busy = form.disabled = true;
    seedForm.querySelector("fieldset")!.disabled = true;
    canvas.dataset.state = "running";
    results.hidden = true;
    engine.pause();
    try {
      setShadows();
      wind.setRenderingActive(false);
      last = await measure();
      table(
        "#timings",
        last.rows.map((r) => [
          String(r.radius),
          modeLabels[r.mode],
          fixed(r.fps),
          fixed(r.onePercentLowFps),
          fixed(r.cpuDrawP50Ms, 2),
          fixed(r.gpuDrawP50Ms, 2),
          fixed(r.gpuDrawP95Ms, 2)
        ])
      );
      table(
        "#draws",
        last.rows.map((r) => [
          String(r.radius),
          modeLabels[r.mode],
          fixed(r.visibleTrees, 0),
          fixed(r.drawCalls, 1),
          Math.round(r.triangles).toLocaleString()
        ])
      );
      results.hidden = false;
      canvas.dataset.state = "complete";
      status.textContent = last.rows.every((r) => r.gpuSampleCount > 0)
        ? "Benchmark complete."
        : "Benchmark complete. GPU timing unavailable for some cases.";
      return last;
    } catch (error) {
      canvas.dataset.state = "error";
      status.textContent = message(error);
      throw error;
    } finally {
      form.disabled = busy = false;
      seedForm.querySelector("fieldset")!.disabled = false;
      preview();
    }
  }
  document.querySelector("#run")!.addEventListener("click", () => run().catch(console.error));
  document.querySelector("#export")!.addEventListener("click", () => {
    if (!last) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(last, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `forest-orbits-${seed}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  Object.assign(window, {
    forestOrbitLab: {
      run,
      layout: forest.layout,
      get atlasSources() {
        return forest.atlasSources;
      },
      get textureMemory() {
        return engine.renderingStatistics.textureMemory;
      },
      get textureMemoryByMode() {
        return textureMemoryBreakdown();
      }
    }
  });
}

start().catch((error) => {
  canvas.dataset.state = "error";
  status.textContent = message(error);
  console.error(error);
});
