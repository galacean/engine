import {
  Camera,
  DirectLight,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderTarget,
  ShadowCascadesMode,
  ShadowResolution,
  ShadowType,
  Texture2D,
  TextureFormat,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { initializeAssetAssemblySurfaceMaterialState } from "@galacean/engine-world-planning/integrations/vegetation/TreeAssemblyGrasslandsLighting";
import "@galacean/engine-world-planning/runtime/script-registry";
import { benchmark, makeTimer, percentile, type Mode, type Pose } from "./Benchmark";
import { createBillboard } from "./Billboard";
import { captureFormatControl } from "./CaptureFormats";
import { createOctahedral, type CaptureDisplay } from "./Octahedral";
import { BILLBOARD_VIEWS } from "./BillboardViews";
import { OCTAHEDRAL_AXIS, octahedralGridSize, octahedralLayout } from "./OctahedralViews";
import { loadTree, species } from "./Tree";
import { treeColorControls, type TreeColors } from "./TreeColors";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("tree");
const form = $<HTMLFieldSetElement>("controls");
const modeInput = $<HTMLSelectElement>("mode");
const tileInput = $<HTMLSelectElement>("tile");
const gridInput = $<HTMLSelectElement>("octahedral-grid");
const shadows = $<HTMLInputElement>("shadows");
const status = $("status");
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
type CaptureSet = "both" | "octahedral" | "billboard";

async function start() {
  const params = new URLSearchParams(location.search);
  gridInput.value = String(octahedralGridSize(Number(params.get("octahedralGrid") ?? OCTAHEDRAL_AXIS)));
  if (["128", "256", "512"].includes(params.get("tile") ?? "")) tileInput.value = params.get("tile")!;
  const captureFormat = captureFormatControl();
  const engine = await WebGLEngine.create({ canvas, shaderCompiler: new ShaderCompiler() });
  engine.canvas.setAutoResolution(1 / devicePixelRatio);
  const gl = canvas.getContext("webgl2");
  if (!gl) throw new Error("This benchmark requires WebGL 2.");
  const time = makeTimer(gl);
  const scene = engine.sceneManager.activeScene!;
  const owner = scene.createRootEntity("Single-tree billboard lab");
  const camera = owner.createChild("Camera").addComponent(Camera);
  camera.fieldOfView = 52;
  camera.farClipPlane = 500;
  scene.shadowDistance = camera.farClipPlane;
  scene.shadowCascades = ShadowCascadesMode.FourCascades;
  scene.shadowResolution = ShadowResolution.High;
  scene.background.solidColor.set(0.71, 0.84, 0.9, 1);
  scene.ambientLight.diffuseSolidColor.set(0.73, 0.81, 0.85, 1);
  scene.ambientLight.diffuseIntensity = 0.65;
  initializeAssetAssemblySurfaceMaterialState(scene);
  const sun = owner.createChild("Sun");
  sun.transform.setRotation(-49, -30, 0);
  const light = sun.addComponent(DirectLight);
  light.shadowType = ShadowType.SoftLow;
  light.shadowStrength = 0.75;
  scene.sun = light;
  const ground = owner.createChild("Ground").addComponent(MeshRenderer);
  ground.mesh = PrimitiveMesh.createPlane(engine, 2 * camera.farClipPlane, 2 * camera.farClipPlane);
  const earth = new PBRMaterial(engine);
  earth.baseColor.set(0.36, 0.42, 0.29, 1);
  earth.roughness = 1;
  ground.setMaterial(earth);
  ground.castShadows = false;
  ground.receiveShadows = true;
  function setPreviewEnvironment(visible: boolean) {
    ground.enabled = visible;
    const cast = visible && shadows.checked;
    scene.castShadows = cast;
  }
  const startLoad = performance.now();
  const tree = await loadTree(owner, camera);
  const sourceLoadMs = performance.now() - startLoad;
  const target = new Vector3(0, tree.height / 2, 0);
  const cards = createBillboard(engine, owner, camera, tree.size, target.y, light.reverseDirection);
  const floatCapture = captureFormat === "reference" && !!gl.getExtension("EXT_color_buffer_float");
  const octahedral = createOctahedral(engine, owner, camera, tree.size, target.y, light.reverseDirection, floatCapture);
  function applyColors(colors: TreeColors) {
    tree.setColors(colors);
    cards.setColors(colors);
    octahedral.setColors(colors);
  }
  const colorControls = treeColorControls(species, tree.defaultColors, (colors) => {
    applyColors(colors);
    refresh();
  });
  applyColors(colorControls.value);
  const displayInput = $<HTMLSelectElement>("display");
  const blending = $<HTMLInputElement>("blending");
  const useNormals = $<HTMLInputElement>("use-normals");
  const useDepth = $<HTMLInputElement>("use-depth");
  let capturing = false;
  let busy = false;
  let benchmarking = false;
  let current: Mode = "empty";
  function select(mode: Mode) {
    current = mode;
    tree.select(mode === "auto" || mode === "detail" || mode === "low" ? mode : undefined);
    cards.show(mode === "billboard");
    octahedral.show(mode === "octahedral");
  }
  function pose({ angle, distance, elevation }: Pose) {
    const az = (angle * Math.PI) / 180,
      el = (elevation * Math.PI) / 180;
    const radius = distance * Math.cos(el);
    camera.entity.transform.setPosition(
      Math.sin(az) * radius,
      target.y + distance * Math.sin(el),
      Math.cos(az) * radius
    );
    camera.entity.transform.lookAt(target);
    octahedral.update();
  }
  function draw() {
    tree.update();
    if (!capturing && displayInput.value !== "appearance" && ["auto", "detail", "low"].includes(current)) {
      octahedral.drawMeshDiagnostic(() => engine.update());
    } else {
      engine.update();
    }
  }
  function bake(tile: number, viewCpuMs?: number[], captures: CaptureSet = "both") {
    const previous = current;
    const hadGround = ground.enabled;
    capturing = true;
    try {
      setPreviewEnvironment(false);
      select("detail");
      tree.captureNeutral(true);
      if (captures !== "octahedral")
        cards.bake(
          tile,
          viewCpuMs
            ? () => {
                const start = performance.now();
                draw();
                viewCpuMs.push(performance.now() - start);
              }
            : draw
        );
      if (captures !== "billboard")
        octahedral.bake(
          tile,
          () => {
            const start = performance.now();
            draw();
            viewCpuMs?.push(performance.now() - start);
          },
          Number(gridInput.value)
        );
    } finally {
      tree.captureNeutral(false);
      capturing = false;
      setPreviewEnvironment(hadGround);
      select(previous);
    }
  }
  function show(mode: Mode, angle: number, distance: number, elevation = 0) {
    select(mode);
    pose({ angle, distance, elevation });
    draw();
    return tree.level();
  }
  async function finishBake(captures: CaptureSet = "both") {
    // The raw captures are already usable. Restore the requested view while the
    // worker encodes, then swap in each compressed texture when it is ready.
    if (!benchmarking) refresh();
    if (captureFormat !== "ktx2" && captureFormat !== "ktx2-all") return;
    const surface = captureFormat === "ktx2-all";
    const jobs = (captures === "both" ? 2 : 1) * (surface ? 2 : 1);
    let job = 0;
    function progress(label: string, { width, height }: { width: number; height: number }) {
      status.textContent = `Encoding ${label} ${width} × ${height} as KTX2/UASTC · atlas ${++job}/${jobs} (including mipmaps)…`;
    }
    let octahedralCompression, billboardCompression, octahedralSurface, billboardSurface;
    if (captures !== "billboard") {
      progress("octahedral albedo", octahedral.textureMemory());
      octahedralCompression = await octahedral.compressColor();
      if (surface) {
        progress("octahedral normal/depth", octahedral.textureMemory());
        octahedralSurface = await octahedral.compressSurface();
      }
    }
    if (captures !== "octahedral") {
      progress("billboard albedo", cards.textureMemory());
      billboardCompression = await cards.compressColor();
      if (surface) {
        progress("billboard normal/depth", cards.textureMemory());
        billboardSurface = await cards.compressSurface();
      }
    }
    return { octahedral: octahedralCompression, billboard: billboardCompression, octahedralSurface, billboardSurface };
  }
  function refresh() {
    const mode = modeInput.value as Mode;
    $("rebake").textContent =
      mode === "octahedral" ? "Rebake octahedral" : mode === "billboard" ? "Rebake billboard" : "Rebake both atlases";
    blending.disabled = mode !== "octahedral";
    useNormals.disabled = useDepth.disabled = mode !== "octahedral" && mode !== "billboard";
    cards.setOptions(
      { appearance: 0, normals: 1, depth: 2 }[displayInput.value as CaptureDisplay],
      useNormals.checked,
      useDepth.checked
    );
    octahedral.setOptions(displayInput.value as CaptureDisplay, blending.checked, useDepth.checked, useNormals.checked);
    $("capture-data-info").textContent = useNormals.disabled
      ? "Capture switches apply to Billboard and Octahedral impostor."
      : `${useNormals.checked ? "Baked surface normals" : "Flat card normals"} · ${useDepth.checked ? "Baked surface depth" : "Flat card depth"}. ` +
        (!useNormals.checked && !useDepth.checked
          ? "Normal/depth texture reads and baked canopy shading are off. "
          : "") +
        "Textures stay allocated for instant switching; memory usage is unchanged.";
    setPreviewEnvironment(displayInput.value === "appearance");
    const angle = Number($<HTMLInputElement>("angle").value);
    const distance = Number($<HTMLInputElement>("distance").value);
    const elevationInput = $<HTMLInputElement>("elevation");
    // Keep even the lowest user-selectable viewpoint above the shadow receiver.
    elevationInput.min = String(Math.max(-15, Math.ceil((Math.asin((0.25 - target.y) / distance) * 180) / Math.PI)));
    const elevation = Number(elevationInput.value);
    const level = show(mode, angle, distance, elevation);
    $("heading").textContent = angle + "°";
    $("metres").textContent = distance + " m";
    $("tilt").textContent = elevation + "°";
    $("view-info").textContent =
      mode === "octahedral"
        ? octahedral
            .views()
            .filter((v) => v[2] > 0.001)
            .map(([x, y, weight]) => `(${x}, ${y}) ${Math.round(weight * 100)}%`)
            .join(" · ")
        : mode === "billboard"
          ? "1 camera-facing card · 9 captured views · 2 triangles"
          : level === null
            ? "Mesh culled"
            : `Mesh LOD ${level}`;
  }
  // Initialize scene light data without drawing the tree or compiling its capture shader.
  setPreviewEnvironment(false);
  engine.update();
  function renderFrame() {
    // Capturing is synchronous and restores the scene before returning. Encoding
    // happens in a worker and must not pause the live view. Benchmarks own draws.
    if (!capturing && !benchmarking) draw();
    requestAnimationFrame(renderFrame);
  }
  requestAnimationFrame(renderFrame);
  const sourceFirstDraw = params.get("source") === "drawn" ? await time(() => show("detail", 0, 35)) : null;
  status.textContent = `Capturing ${octahedralLayout(Number(gridInput.value)).views} hemisphere views and nine billboard views…`;
  const initialTile = Number(tileInput.value);
  const viewCpuMs: number[] = [];
  const firstBake = {
    gridSize: Number(gridInput.value),
    tile: initialTile,
    ...(await time(() => bake(initialTile, viewCpuMs))),
    compression: await finishBake(),
    viewCpuMs
  };
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const metadata = {
    species,
    treeHeight: tree.height,
    treeSize: tree.size,
    thresholds: tree.thresholds,
    sourceLoadMs,
    sourceFirstDraw,
    firstBake,
    get octahedralGridSize() {
      return octahedral.textureMemory().gridSize;
    },
    get octahedralViews() {
      return octahedral.textureMemory().views;
    },
    projection: "hemioctahedral",
    captureFormat,
    get normalDepthFormat() {
      return octahedral.textureMemory().normalDepthFormat;
    },
    get atlasMemory() {
      return atlasMemory();
    },
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    userAgent: navigator.userAgent,
    get shadows() {
      return shadows.checked;
    },
    get useBakedNormals() {
      return useNormals.checked;
    },
    get useBakedDepth() {
      return useDepth.checked;
    },
    get colors() {
      return colorControls.value;
    },
    wind: false,
    fieldOfView: camera.fieldOfView
  };
  const contactSheet = $<HTMLDetailsElement>("captures");
  const atlasKind = $<HTMLSelectElement>("atlas-kind");
  function previewAtlas() {
    if (contactSheet.open && !busy) {
      const atlas = $<HTMLCanvasElement>("atlas");
      if (atlasKind.value === "billboard") cards.previewAtlas(atlas);
      else octahedral.previewAtlas(atlas, atlasKind.value as CaptureDisplay);
    }
  }
  contactSheet.ontoggle = previewAtlas;
  atlasKind.onchange = previewAtlas;
  let previousResult: Awaited<ReturnType<typeof run>> | undefined;
  async function run() {
    if (benchmarking) throw new Error("Benchmark already running.");
    const displayTile = Number(tileInput.value);
    const previousDisplay = displayInput.value;
    displayInput.value = "appearance";
    cards.setOptions(0, useNormals.checked, useDepth.checked);
    octahedral.setOptions("appearance", blending.checked, useDepth.checked, useNormals.checked);
    const color = new Texture2D(engine, canvas.width, canvas.height, TextureFormat.R8G8B8A8_UNorm, false, true);
    const direct = new RenderTarget(engine, canvas.width, canvas.height, color, TextureFormat.Depth16);
    direct.autoGenerateMipmaps = false;
    benchmarking = true;
    try {
      setPreviewEnvironment(false);
      const result = await benchmark(
        {
          gl: gl!,
          draw,
          select,
          pose,
          bake,
          finishBake,
          level: tree.level,
          target(target) {
            camera.renderTarget = target === "treePass" ? direct : null;
            setPreviewEnvironment(target === "screen");
          }
        },
        (s) => {
          status.textContent = s;
        },
        displayTile,
        Number(params.get("order")) === 1 ? 1 : Number(params.get("order")) === 2 ? 2 : 0
      );
      return {
        ...metadata,
        blendViews: blending.checked,
        depthCorrection: useDepth.checked,
        width: canvas.width,
        height: canvas.height,
        passes: {
          screen: { ground: true, shadowCascades: shadows.checked ? scene.shadowCascades : 0 },
          treePass: { ground: false, shadowCascades: 0 },
          capture: { ground: false, shadowCascades: 0 }
        },
        ...result
      };
    } finally {
      camera.renderTarget = null;
      direct.destroy();
      color.destroy();
      displayInput.value = previousDisplay;
      benchmarking = false;
      refresh();
    }
  }
  async function lock(work: () => Promise<void>, interactive = false) {
    if (busy) return;
    busy = true;
    form.disabled = !interactive;
    const captureControls = [
      tileInput,
      gridInput,
      $<HTMLSelectElement>("capture-format"),
      $<HTMLButtonElement>("rebake"),
      $<HTMLButtonElement>("run")
    ];
    for (const control of captureControls) control.disabled = true;
    try {
      await work();
    } catch (e) {
      status.textContent = errorText(e);
      console.error(e);
    } finally {
      form.disabled = busy = false;
      for (const control of captureControls) control.disabled = false;
      gridInput.value = String(octahedral.textureMemory().gridSize);
      previewAtlas();
      refresh();
    }
  }
  function displayBake(
    tile: number,
    timing: Awaited<ReturnType<typeof time>>,
    captures: CaptureSet = "both",
    elapsedMs?: number
  ) {
    const gpu = timing.gpuMs === null ? "GPU timer unavailable" : timing.gpuMs.toFixed(1) + " ms GPU";
    const views = [
      captures !== "billboard" ? `${octahedral.textureMemory().views} hemisphere` : "",
      captures !== "octahedral" ? `${BILLBOARD_VIEWS} billboard` : ""
    ]
      .filter(Boolean)
      .join(" + ");
    status.textContent = `${views} views at ${tile} px · ${timing.cpuMs.toFixed(1)} ms capture CPU · ${gpu}`;
    const memory = atlasMemory();
    const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(2);
    $("texture-memory").textContent =
      `Impostor textures: ${mib(memory.totalBytes)} MiB including mipmaps ` +
      `(${mib(memory.colorBytes)} color + ${mib(memory.normalDepthBytes)} normals/depth + ${mib(memory.leafBytes)} leaf weight). ` +
      `${memory.width} × ${memory.height} per atlas · ${memory.colorFormat} + ${memory.normalDepthFormat} + ${memory.leafFormat}. ` +
      `Billboard adds ${mib(memory.comparisonBytes)} MiB (${memory.comparisonColorFormat} + ${memory.comparisonNormalDataFormat} normals/depth + R8 leaf weight). ` +
      `Atlas total in this preview: ${mib(memory.previewTotalBytes)} MiB.`;
    const compression = [
      captures !== "billboard" ? memory.compression : undefined,
      captures !== "octahedral" ? memory.comparisonCompression : undefined,
      captures !== "billboard" ? memory.surfaceCompression : undefined,
      captures !== "octahedral" ? memory.comparisonSurfaceCompression : undefined
    ].filter((value) => value !== undefined);
    if (compression.length) {
      const sum = (key: "encodeMs" | "transcodeMs" | "totalMs") =>
        compression.reduce((total, info) => total + info[key], 0).toFixed(1);
      status.textContent += ` · KTX2: ${compression.length} ${compression.length === 1 ? "atlas" : "atlases"} · ${sum("encodeMs")} ms encode + ${sum("transcodeMs")} ms transcode · ${sum("totalMs")} ms compression total (including readback, worker startup/wait and upload)`;
    }
    if (elapsedMs !== undefined) status.textContent += ` · ${elapsedMs.toFixed(1)} ms rebake total`;
  }
  function atlasMemory() {
    const memory = octahedral.textureMemory();
    const comparison = cards.textureMemory();
    const comparisonBytes = comparison.totalBytes;
    return {
      ...memory,
      comparisonBytes,
      comparisonColorFormat: comparison.colorFormat,
      comparisonNormalDataFormat: comparison.normalDataFormat,
      comparisonCompression: comparison.compression,
      comparisonSurfaceCompression: comparison.surfaceCompression,
      previewTotalBytes: memory.totalBytes + comparisonBytes
    };
  }
  const rebake = (captures: CaptureSet) =>
    lock(async () => {
      const start = performance.now();
      const tile = Number(tileInput.value);
      const timing = await time(() => bake(tile, undefined, captures));
      await finishBake(captures);
      displayBake(tile, timing, captures, performance.now() - start);
      previousResult = undefined;
      $("results").hidden = true;
      const url = new URL(location.href);
      url.searchParams.set("octahedralGrid", gridInput.value);
      history.replaceState(null, "", url);
    }, true);
  $("rebake").onclick = () =>
    rebake(modeInput.value === "octahedral" ? "octahedral" : modeInput.value === "billboard" ? "billboard" : "both");
  tileInput.onchange = () => rebake("both");
  gridInput.onchange = () => rebake("octahedral");
  for (const id of [
    "angle",
    "distance",
    "elevation",
    "mode",
    "shadows",
    "display",
    "blending",
    "use-normals",
    "use-depth"
  ])
    $(id).oninput = refresh;
  const timingPass = $<HTMLSelectElement>("timing-pass");
  function showOrbitTimings() {
    if (!previousResult) return;
    const body = $<HTMLTableSectionElement>("orbits");
    body.replaceChildren();
    for (const distance of [35, 60, 120, 350]) {
      const row = body.insertRow();
      row.insertCell().textContent = distance + " m";
      for (const mode of ["auto", "billboard", "octahedral"]) {
        const samples = previousResult.batches.filter(
          (b) => b.target === timingPass.value && b.distance === distance && b.mode === mode && b.gpuMs !== null
        );
        const ms = percentile(samples.map((b) => b.gpuMs! / b.framesPerBatch));
        row.insertCell().textContent = ms?.toFixed(3) ?? "—";
      }
    }
  }
  timingPass.onchange = showOrbitTimings;
  $("run").onclick = () =>
    lock(async () => {
      const result = (previousResult = await run());
      const bakeBody = $<HTMLTableSectionElement>("bakes");
      bakeBody.replaceChildren();
      for (const tile of [128, 256, 512]) {
        const row = bakeBody.insertRow();
        const samples = result.captures.filter((c) => c.tile === tile);
        row.insertCell().textContent = tile + " px";
        row.insertCell().textContent = percentile(samples.map((c) => c.cpuMs))!.toFixed(2);
        row.insertCell().textContent =
          percentile(samples.flatMap((c) => (c.gpuMs === null ? [] : [c.gpuMs])))?.toFixed(2) ?? "—";
        row.insertCell().textContent = (
          (octahedral.memoryBytes(tile) + cards.textureMemory(tile).totalBytes) /
          (1024 * 1024)
        ).toFixed(2);
      }
      timingPass.options[0].text = result.shadows ? "Preview · shadows on" : "Preview · shadows off";
      showOrbitTimings();
      $("results").hidden = false;
      status.textContent = "Benchmark complete.";
    });
  $("export").onclick = () => {
    if (!previousResult) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(previousResult, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "single-tree-billboard.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  // The capture harness uses the same mode switches and camera passes as the interactive page.
  Object.assign(window, {
    treeBillboardLab: {
      metadata,
      show,
      run,
      bake,
      refresh,
      views: octahedral.views,
      snapshot(mode: Mode, angle: number, distance: number, elevation = 0) {
        show(mode, angle, distance, elevation);
        return canvas.toDataURL("image/png");
      }
    }
  });
  form.disabled = false;
  displayBake(initialTile, firstBake);
  refresh();
  canvas.dataset.state = "ready";
  new ResizeObserver(() => {
    if (!capturing && !benchmarking) refresh();
  }).observe(canvas);
}
start().catch((e) => {
  status.textContent = errorText(e);
  canvas.dataset.state = "error";
  console.error(e);
});
