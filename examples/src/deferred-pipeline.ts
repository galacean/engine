/**
 * @title Deferred Pipeline
 * @category Render Pipeline
 * @thumbnail https://mdn.alipayobjects.com/merchant_appfe/afts/img/A*L0SBTq6FnjAAAAAAAAAAAAAADiR2AQ/original
 */
import {
  AmbientLight,
  Animator,
  AssetType,
  BackgroundMode,
  ModularRenderPipeline,
  BlinnPhongMaterial,
  BloomEffect,
  Camera,
  CameraClearFlags,
  Color,
  DirectLight,
  Entity,
  Font,
  Layer,
  MeshRenderer,
  MSAASamples,
  PBRMaterial,
  PipelinePreset,
  PointLight,
  PostProcess,
  PrimitiveMesh,
  RenderPipelineAsset,
  Shader,
  ShadowType,
  SkinnedMeshRenderer,
  SpotLight,
  TextRenderer,
  TonemappingEffect,
  TonemappingMode,
  UnlitMaterial,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { GLTFResource } from "@galacean/engine-loader";
import { GUI } from "dat.gui";

WebGLEngine.create({ canvas: "canvas" }).then((engine) => {
  const scene = engine.sceneManager.activeScene;
  const root = scene.createRootEntity("Root");

  // The engine sizes its buffer from a ResizeObserver, which never fires while the tab is hidden,
  // so the canvas would stay at the 300x150 default. Driving it from clientWidth also keeps the
  // aspect ratio right when the demo is recorded headless.
  const htmlCanvas = document.getElementById("canvas") as HTMLCanvasElement;
  const fitCanvas = (): void => {
    const width = htmlCanvas.clientWidth;
    const height = htmlCanvas.clientHeight;
    if (width > 0 && height > 0) {
      engine.canvas.setResolution(Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio));
    }
  };
  fitCanvas();
  window.addEventListener("resize", fitCanvas);

  // Solid color background: uncovered pixels must keep the clear color, which is the
  // quickest way to see whether the lighting pass respects G-buffer coverage.
  scene.background.mode = BackgroundMode.SolidColor;
  scene.background.solidColor = new Color(0.06, 0.07, 0.09, 1.0);

  // Camera
  const cameraEntity = root.createChild("Camera");
  const camera = cameraEntity.addComponent(Camera);
  cameraEntity.transform.setPosition(0, 6, 18);
  cameraEntity.transform.lookAt(new Vector3(0, 2, 0));
  camera.farClipPlane = 200;
  // G-buffer MRT + MSAA costs a resolve per attachment and buys little on opaque-only content.
  camera.msaaSamples = MSAASamples.None;

  // Overlay camera: a top-down "minimap" in the top-right quadrant of the same canvas.
  // It clears depth only, so it composites onto the main camera's color buffer. Deferred
  // lighting must stay inside this camera's viewport instead of covering the whole screen.
  const miniEntity = root.createChild("MiniMapCamera");
  const miniCam = miniEntity.addComponent(Camera);
  miniEntity.transform.setPosition(0, 34, 0.02);
  miniEntity.transform.lookAt(new Vector3(0, 0, 0));
  miniCam.farClipPlane = 80;
  miniCam.msaaSamples = MSAASamples.None;
  miniCam.clearFlags = CameraClearFlags.Depth;
  miniCam.viewport = new Vector4(0.66, 0.66, 0.32, 0.32);

  // Lights: one directional light for the overall shape, one point light for falloff.
  const directEntity = root.createChild("DirectLight");
  const direct = directEntity.addComponent(DirectLight);
  direct.color = new Color(1, 0.97, 0.92, 1);
  directEntity.transform.rotate(-50, -30, 0);
  // Cascaded shadow map for the sun. Only direct light index 0 carries shadows, in both pipelines.
  direct.shadowType = ShadowType.SoftLow;
  // 单级联 40 米覆盖 40x40 的地面，够 demo 用；多级联留给后面做级联验证。
  scene.shadowDistance = 40;
  scene.shadowCascades = 1;

  const pointEntity = root.createChild("PointLight");
  const point = pointEntity.addComponent(PointLight);
  point.color = new Color(1.0, 0.55, 0.2, 1);
  point.distance = 22;
  // Layer0 only: Sphere0 lives on Layer1 and must not receive this light.
  point.cullingMask = Layer.Layer0;
  pointEntity.transform.setPosition(7, 4, 5);

  // Spot light aimed at the box from above: the deferred lighting pass has to evaluate the same
  // cone/penumbra test as the forward path, this is the A/B target for that.
  const spotEntity = root.createChild("SpotLight");
  const spot = spotEntity.addComponent(SpotLight);
  spot.color = new Color(0.35, 0.8, 1.0, 1);
  spot.distance = 30;
  spot.angle = Math.PI / 7;
  spot.penumbra = Math.PI / 12;
  spotEntity.transform.setPosition(-2, 10, 3);
  spotEntity.transform.lookAt(new Vector3(0, 0, 5));
  // Spot shadows: one depth map rendered from the cone, sampled by the deferred lighting pass.
  spot.shadowType = ShadowType.SoftLow;

  // A ring of small point lights, each with a short range: most tiles are reached by one or two of
  // them, which is what makes the per tile mask measurably cheaper than the full 13 light loop.
  const ringLights: PointLight[] = [];
  const ringLightCount = 10;
  for (let i = 0; i < ringLightCount; i++) {
    const angle = (i / ringLightCount) * Math.PI * 2;
    const ringEntity = root.createChild("RingLight" + i);
    const light = ringEntity.addComponent(PointLight);
    light.color = new Color(0.4 + 0.6 * Math.abs(Math.sin(angle)), 0.3, 0.6 + 0.4 * Math.abs(Math.cos(angle)), 1);
    light.distance = 3.2;
    ringEntity.transform.setPosition(Math.cos(angle) * 11, 0.9, Math.sin(angle) * 8 + 2);
    ringLights.push(light);
  }

  // 压力灯：验证掩码容量（128 盏）与索引列表在 32 盏之上仍然正确。
  // 铺成网格、每盏范围很小，图块里只会命中少数几盏，正是逐图块剔除该占便宜的场景。
  const extraLightEntities: Entity[] = [];
  const spawnExtraLights = (count: number): void => {
    while (extraLightEntities.length > count) {
      extraLightEntities.pop()!.destroy();
    }
    while (extraLightEntities.length < count) {
      const index = extraLightEntities.length;
      const cols = 8;
      const x = ((index % cols) - (cols - 1) / 2) * 3.2;
      const z = (Math.floor(index / cols) - 1.5) * 3.2;
      const entity = root.createChild("ExtraLight" + index);
      const light = entity.addComponent(PointLight);
      const hue = index / Math.max(1, count);
      light.color = new Color(0.3 + 0.5 * Math.abs(Math.sin(hue * 6.28)), 0.35, 0.9 - 0.5 * Math.abs(Math.cos(hue * 6.28)), 1);
      light.distance = 4.5;
      entity.transform.setPosition(x, 1.2, z + 2);
      extraLightEntities.push(entity);
    }
    // 灯数变化会改 SCENE_POINT_LIGHT_COUNT 宏，材质需要重编译，所以重建管线
    applyPipeline(currentPreset);
  };

  // Ground
  const groundEntity = root.createChild("Ground");
  const groundRenderer = groundEntity.addComponent(MeshRenderer);
  groundRenderer.mesh = PrimitiveMesh.createPlane(engine, 40, 40, 20, 20);
  const groundMaterial = new PBRMaterial(engine);
  groundMaterial.baseColor = new Color(0.6, 0.62, 0.66, 1);
  groundMaterial.metallic = 0;
  groundMaterial.roughness = 0.85;
  groundRenderer.setMaterial(groundMaterial);

  // Spheres: roughness / metallic sweep. If the octahedral normal or the half-float
  // world position were broken, these would shade wrong or look flat.
  // Sphere 0 sits on Layer1 while the point light only affects Layer0: in a deferred pipeline
  // that is a per-pixel test, because the lighting pass has no renderer of its own.
  const sphereMaterial = new PBRMaterial(engine);
  const sphereMesh = PrimitiveMesh.createSphere(engine, 1, 32);
  for (let i = 0; i < 5; i++) {
    const entity = root.createChild(`Sphere${i}`);
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = sphereMesh;
    const material = sphereMaterial.clone();
    material.baseColor = new Color(0.85, 0.35 + i * 0.1, 0.25, 1);
    material.metallic = i % 2 === 0 ? 0 : 1;
    material.roughness = 0.08 + i * 0.2;
    renderer.setMaterial(material);
    entity.transform.setPosition(-6 + i * 3, 1.5, 0);
    if (i === 0) {
      entity.layer = Layer.Layer1;
    }
  }

  // Opaque box in front of a transparent panel: the panel must be occluded by the box.
  // That is what the DepthOnly refill into the color target buys us.
  const boxEntity = root.createChild("Box");
  const boxRenderer = boxEntity.addComponent(MeshRenderer);
  boxRenderer.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 2);
  const boxMaterial = new PBRMaterial(engine);
  boxMaterial.baseColor = new Color(0.3, 0.5, 0.85, 1);
  boxMaterial.metallic = 0.2;
  boxMaterial.roughness = 0.4;
  boxRenderer.setMaterial(boxMaterial);
  boxEntity.transform.setPosition(0, 1, 6);

  const panelEntity = root.createChild("TransparentPanel");
  const panelRenderer = panelEntity.addComponent(MeshRenderer);
  panelRenderer.mesh = PrimitiveMesh.createPlane(engine, 8, 5);
  const panelMaterial = new PBRMaterial(engine);
  panelMaterial.baseColor = new Color(1.0, 0.2, 0.2, 0.35);
  panelMaterial.metallic = 0;
  panelMaterial.roughness = 0.3;
  panelMaterial.isTransparent = true;
  panelRenderer.setMaterial(panelMaterial);
  panelEntity.transform.setPosition(0, 2.5, -2);
  panelEntity.transform.rotate(0, 180, 0);

  // Unlit sphere: proves that non-PBR materials still reach the deferred G-buffer. Without
  // a GBuffer pass on UnlitMaterial this object would vanish when the pipeline is switched.
  const unlitEntity = root.createChild("UnlitSphere");
  const unlitRenderer = unlitEntity.addComponent(MeshRenderer);
  unlitRenderer.mesh = PrimitiveMesh.createSphere(engine, 1, 24);
  const unlitMaterial = new UnlitMaterial(engine);
  unlitMaterial.baseColor = new Color(0.2, 1.0, 0.4, 1);
  unlitRenderer.setMaterial(unlitMaterial);
  unlitEntity.transform.setPosition(1.5, 1.5, 4);

  // BlinnPhong sphere: same regression as the Unlit one. BlinnPhongMaterial only had
  // ShadowCaster/DepthOnly/Forward, so it used to disappear under the deferred pipeline.
  // Magenta base color so a full-frame scan can find it unambiguously.
  const blinnEntity = root.createChild("BlinnSphere");
  const blinnRenderer = blinnEntity.addComponent(MeshRenderer);
  blinnRenderer.mesh = PrimitiveMesh.createSphere(engine, 1, 24);
  const blinnMaterial = new BlinnPhongMaterial(engine);
  blinnMaterial.baseColor = new Color(1.0, 0.15, 0.9, 1);
  blinnMaterial.specularColor = new Color(1, 1, 1, 1);
  blinnMaterial.shininess = 40;
  blinnRenderer.setMaterial(blinnMaterial);
  blinnEntity.transform.setPosition(-1.6, 1.5, 4);

  // Material level escape hatch, the counterpart of URP's UniversalForwardOnly: with
  // `forwardOnly` the deferred pipeline skips this material in the G-buffer and draws it forward
  // after the lighting pass, so it keeps receiving scene lights without losing its own shading.

  // SDF text A/B: the same string twice, one plain atlas and one distance field atlas with an
  // outline. Scaled up, the plain glyphs show bilinear blur while the SDF ones keep a clean edge.
  const font = Font.createFromOS(engine, "Arial")!;
  const createLabel = (name: string, position: Vector3, sdf: boolean): TextRenderer => {
    const entity = root.createChild(name);
    const textRenderer = entity.addComponent(TextRenderer);
    textRenderer.font = font;
    textRenderer.fontSize = 64;
    textRenderer.text = "伤害 9999";
    textRenderer.color = new Color(1, 0.92, 0.3, 1);
    textRenderer.sdf = sdf;
    if (sdf) {
      textRenderer.sdfOutlineColor = new Color(0.05, 0.02, 0.2, 1);
      textRenderer.sdfOutlineWidth = 3;
    }
    // TextRenderer geometry is already normalized by Engine._pixelsPerUnit (100), so a 64 px
    // glyph is 0.64 world units tall and the entity needs no extra scale.
    entity.transform.setPosition(position.x, position.y, position.z);
    return textRenderer;
  };
  createLabel("TextPlain", new Vector3(0, 5.0, 4), false);
  createLabel("TextSDF", new Vector3(0, 3.4, 4), true);

  // Pipeline switch: the renderPipeline setter destroys the old pipeline, so a new instance is
  // required. Which frame flow it installs comes from the preset, not from a different class.
  let deferredPipeline: ModularRenderPipeline;
  let currentPreset = PipelinePreset.Deferred;
  // Quality preset reused by both pipelines: MSAA, HDR, shadow distance and cascade count.
  let currentAsset = RenderPipelineAsset.medium();
  // Forward+ first version: per 16x16 tile light mask built on the CPU, read by the lighting pass.
  const tileCullingState = { enabled: true };
  // 图块尺寸是步骤参数（PipelineStep.params.tileSize），不是管线字段：换管线后要重新写回去。
  let currentTileSize = 16;
  const applyTileSize = (size: number): void => {
    currentTileSize = size;
    const pipeline = deferredPipeline ?? (camera.renderPipeline as ModularRenderPipeline);
    const step =
      pipeline.getStep("ForwardPlusLightTiles") ?? pipeline.getStep("DeferredLighting");
    if (step && step.params) {
      step.params.tileSize = size;
    }
  };
  // 聚光灯阴影默认关闭：栅格化这条链路目前会让 WebGL 上下文丢失，修好之前保持关闭，
  // 勾选后可以复现问题。
  const spotShadowState = { enabled: false };
  // 内部渲染分辨率缩放：内部颜色目标、G-buffer、图块网格一起缩，最后放大回视口。
  const renderScaleState = { scale: 1 };
  // 面板刷新钩子：通过控制台调 applyPipeline 时也要让下拉框显示当前路径
  let syncGui: (() => void) | null = null;
  // 图块相关的三个控件只在前向+ 与延迟路径下有意义，切到纯前向时隐藏
  let updateTileControls: ((preset: PipelinePreset) => void) | null = null;
  const applyPipeline = (preset: PipelinePreset): void => {
    currentPreset = preset;
    const asset = currentAsset;
    const pipeline = new ModularRenderPipeline(camera, asset, preset);
    pipeline.tileCullingEnabled = tileCullingState.enabled;
    pipeline.spotShadowsEnabled = spotShadowState.enabled;
    // 管线实例会在切路径时重建，缩放系数要跟着带过去
    pipeline.renderScale = renderScaleState.scale;
    deferredPipeline = pipeline;
    camera.renderPipeline = pipeline;
    applyTileSize(currentTileSize);
    console.log("[pipeline] preset=" + preset + " steps=" + pipeline.steps.map((step) => step.name).join("|"));
    if (preset === PipelinePreset.Deferred) {
      // Device capability gate: false means every frame is drawn forward while the pipeline stays
      // installed, which is the graceful fallback instead of a black screen.
      console.log("[deferred-support]", pipeline.isSupported);
    }
    console.log(
      "[asset] msaa=" + asset.msaaSamples + " hdr=" + asset.enableHDR + " shadowDistance=" + scene.shadowDistance + " cascades=" + scene.shadowCascades
    );
    syncGui?.();
  };
  applyPipeline(PipelinePreset.Deferred);

  // Global post-process stack: a scene-level `PostProcess` component drives the pipeline's
  // PostProcess step, so bloom and tonemapping run on the deferred lighting result (and on
  // the forward result when the pipeline is switched) through the same code path.
  const postProcess = scene.createRootEntity("PostProcess").addComponent(PostProcess);
  const bloom = postProcess.addEffect(BloomEffect);
  bloom.threshold.value = 0.85;
  bloom.scatter.value = 0.68;
  bloom.intensity.value = 0.45;
  const tonemapping = postProcess.addEffect(TonemappingEffect);
  tonemapping.mode.value = TonemappingMode.ACES;
  camera.enablePostProcess = true;

  const state = { pipeline: "Deferred", shadows: scene.castShadows, pointLightDistance: point.distance };
  const presetByLabel: Record<string, PipelinePreset> = {
    Forward: PipelinePreset.Forward,
    "Forward+": PipelinePreset.ForwardPlus,
    Deferred: PipelinePreset.Deferred
  };
  const gui = new GUI({ width: 300 });
  gui
    .add(state, "pipeline", ["Deferred", "Forward+", "Forward"])
    .name("Rendering path")
    .onChange((label: string) => applyPipeline(presetByLabel[label]));
  const presetLabels: string[] = ["Forward", "Forward+", "Deferred"];
  syncGui = (): void => {
    state.pipeline = presetLabels[currentPreset];
    gui.updateDisplay();
    updateTileControls?.(currentPreset);
  };
  const qualityState = { preset: "medium" };
  gui
    .add(qualityState, "preset", ["low", "medium", "high"])
    .name("Quality preset")
    .onChange((value: "low" | "medium" | "high") => {
      currentAsset = RenderPipelineAsset[value]();
      applyPipeline(currentPreset);
      state.shadows = scene.castShadows;
    });
  gui
    .add(state, "shadows")
    .name("Sun shadows")
    .onChange((value: boolean) => {
      scene.castShadows = value;
    });
  // Cascade probe: the sun shadow atlas is split 1/2/4 ways and the lighting pass picks the
  // cascade by camera distance, so only a long shadow distance makes the split visible.
  const cascadeState = { cascades: "1", distance: scene.shadowDistance };
  gui
    .add(cascadeState, "cascades", ["1", "2", "4"])
    .name("Shadow cascades")
    .onChange((value: string) => {
      scene.shadowCascades = Number(value);
    });
  gui
    .add(cascadeState, "distance", 10, 120)
    .name("Shadow distance")
    .onChange((value: number) => {
      scene.shadowDistance = value;
    });
  // Post-process A/B: turning it off drops the camera back to the plain pipeline output,
  // which is the cheapest way to see what bloom + ACES actually change.
  const postProcessState = { enabled: true, bloom: bloom.intensity.value };
  gui
    .add(postProcessState, "enabled")
    .name("Post process")
    .onChange((value: boolean) => {
      camera.enablePostProcess = value;
    });
  gui
    .add(postProcessState, "bloom", 0, 1)
    .name("Bloom intensity")
    .onChange((value: number) => {
      bloom.intensity.value = value;
    });
  // The magenta BlinnPhong sphere is the escape-hatch probe: toggled on, the deferred pipeline
  // skips it in the G-buffer and repaints it forward after the lighting pass, so it stays lit and
  // correctly occluded by the box.
  const forwardOnlyState = { enabled: false };
  gui
    .add(forwardOnlyState, "enabled")
    .name("Blinn sphere: forward only")
    .onChange((value: boolean) => {
      blinnMaterial.forwardOnly = value;
      applyPipeline(currentPreset);
    });
  gui
    .add(state, "pointLightDistance", 4, 40, 0.5)
    .name("Point light distance")
    .onChange((value: number) => {
      point.distance = value;
    });
  // Partial viewport: the G-buffer must be allocated and cleared at half size and the MVP offset
  // must follow the viewport origin, otherwise the scene shows up stretched or shifted.
  const viewportState = { half: false };
  gui
    .add(viewportState, "half")
    .name("Half viewport")
    .onChange((value: boolean) => {
      camera.viewport = value ? new Vector4(0, 0, 0.5, 1) : new Vector4(0, 0, 1, 1);
    });
  // 内部渲染分辨率缩放：内部颜色目标、G-buffer、图块网格一起缩，
  // 最后放大回视口。1 以下看得到软化，1 以上是超采样。
  gui
    .add(renderScaleState, "scale", 0.5, 1.5, 0.05)
    .name("Render scale")
    .onChange((value: number) => {
      camera.renderPipeline.renderScale = value;
    });
  // 超过 32 盏时只有改了掩码容量和索引列表才不出错，这个滑杆就是那条上限的复现入口
  const extraLightState = { count: 0 };
  gui
    .add(extraLightState, "count", 0, 60, 1)
    .name("Extra point lights")
    .onChange((value: number) => {
      spawnExtraLights(value);
    });
  // With one point light and one spot light the mask rarely rejects anything, the toggle exists to
  // A/B the lighting pass and read the tile statistics from the console.
  const cullingController = gui
    .add(tileCullingState, "enabled")
    .name("Tile culling")
    .onChange((value: boolean) => {
      if (currentPreset !== PipelinePreset.Forward) {
        deferredPipeline.tileCullingEnabled = value;
      }
      setTimeout(() => {
        const stats = deferredPipeline?.tileCullingStats;
        console.log("[tile-culling]", value, stats);
      }, 800);
    });
  // 图块尺寸走步骤参数：改这里不改管线字段，Forward+ 与延迟两条路径都会跟着变。
  const tileSizeState = { size: String(currentTileSize) };
  const sizeController = gui
    .add(tileSizeState, "size", ["16", "32"])
    .name("Tile size")
    .onChange((value: string) => {
      applyTileSize(Number(value));
      setTimeout(() => console.log("[tile-size]", Number(value), deferredPipeline?.tileCullingStats), 800);
    });
  // 只读读数：图块数、每图块平均灯数、单图块最多灯数、索引列表回退位掩码的图块数。
  const tileReadout = { stats: "—" };
  const statsController = gui.add(tileReadout, "stats").name("Tile stats").listen();
  statsController.domElement.querySelector("input")?.setAttribute("readonly", "true");
  // 纯前向没有图块剔除，三项控件直接隐藏，避免面板出现「看着能调其实不生效」的项
  const tileControllers = [cullingController, sizeController, statsController];
  updateTileControls = (preset: PipelinePreset): void => {
    const visible = preset !== PipelinePreset.Forward;
    for (const controller of tileControllers) {
      // dat.gui 的行元素是私有字段 __li，没有跨版本的公开 DOM 句柄
      const row = (controller as unknown as { __li: HTMLElement }).__li;
      if (row) {
        row.style.display = visible ? "" : "none";
      }
    }
    if (!visible) {
      tileReadout.stats = "—";
      gui.updateDisplay();
    }
  };
  updateTileControls(currentPreset);
  setInterval(() => {
    const stats = deferredPipeline?.tileCullingStats;
    tileReadout.stats = stats
      ? `${stats.tiles}t·avg${stats.averageLightsPerTile.toFixed(1)}·max${stats.maxLightsPerTile}·ov${stats.overflowTiles}`
      : "—";
  }, 500);
  // Spot shadow A/B: with shadows on the box must occlude the spot light and cast a cone-shaped
  // shadow on the ground; with them off the cone floods through the box.
  const setSpotShadows = (value: boolean): void => {
    spotShadowState.enabled = value;
    spot.shadowType = value ? ShadowType.SoftLow : ShadowType.None;
    if (currentPreset !== PipelinePreset.Forward) {
      applyPipeline(currentPreset);
    }
  };
  gui
    .add(spotShadowState, "enabled")
    .name("Spot shadows")
    .onChange((value: boolean) => setSpotShadows(value));
  // Per-pixel culling test: with "Layer0 only" the point light must skip Sphere0 (Layer1)
  // while its neighbours stay lit. A per-draw-call culling would darken every sphere.
  const maskState = { layer0Only: true };
  gui
    .add(maskState, "layer0Only")
    .name("Point light: Layer0 only")
    .onChange((value: boolean) => {
      point.cullingMask = value ? Layer.Layer0 : Layer.Everything;
    });

  engine.run();

  // Specular IBL: the deferred lighting pass samples the same prefiltered probe as the forward
  // path, so metals must not lose their reflections when the pipeline is switched.
  engine.resourceManager
    .load<AmbientLight>({
      type: AssetType.AmbientLight,
      url: "https://mdn.alipayobjects.com/oasis_be/afts/file/A*kY8wSIrDC2gAAAAAgBAAAAgAekp5AQ/ambient.ambLight"
    })
    .then((env) => {
      // The raw probe is far too bright for this exposure, dim both lobes to keep the scene
      // readable instead of washing it out to white.
      env.diffuseIntensity = 0.25;
      env.specularIntensity = 0.35;
      scene.ambientLight = env;
    })
    .catch(() => {
      // Offline: keep the default solid-color ambient light, the scene still renders.
    });

  // Skinned probe: a real skinned glTF (skeleton animation) placed in the deferred scene.
  // The G-buffer pass must run the same skinning path as the forward pass, otherwise the
  // character keeps the bind pose or disappears into the depth test.
  engine.resourceManager
    .load<GLTFResource>({
      type: AssetType.GLTF,
      url: "https://gw.alipayobjects.com/os/bmw-prod/f40ef8dd-4c94-41d4-8fac-c1d2301b6e47.glb"
    })
    .then((res) => {
      const gltfRoot = res.instantiateSceneRoot();
      root.addChild(gltfRoot);
      // The asset is authored at an arbitrary unit scale: normalize it to ~2m tall so it
      // sits next to the spheres instead of filling or missing the frame.
      const skinned = gltfRoot.getComponentsIncludeChildren(SkinnedMeshRenderer, [])[0];
      const bounds = skinned.bounds;
      const height = bounds.max.y - bounds.min.y || 1;
      const scale = 2.5 / height;
      gltfRoot.transform.setScale(scale, scale, scale);
      gltfRoot.transform.setPosition(-1.6, -bounds.min.y * scale, 8);
      const animator = gltfRoot.getComponent(Animator);
      if (animator && res.animations.length > 0) {
        animator.play(res.animations[0].name);
      }
    })
    .catch(() => {
      // Offline: the demo still renders, the skin probe is just absent.
    });

  // Debug handle: `__demo.applyPipeline(0)` switches the flow without touching the GUI.
  // 0 = Forward, 1 = Forward+, 2 = Deferred, matching PipelinePreset.
  (window as any).__demo = {
    engine,
    scene,
    camera,
    direct,
    point,
    applyPipeline,
    setSpotShadows,
    spotShadowState,
    spawnExtraLights,
    extraLightEntities,
    materials: { ground: groundMaterial, sphere: sphereMaterial, box: boxMaterial, panel: panelMaterial, blinn: blinnMaterial }
  };
});

