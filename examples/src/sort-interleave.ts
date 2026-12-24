/**
 * @title Sort Interleave
 * @category Render Pipeline
 */
import {
  Camera,
  CameraClearFlags,
  Color,
  DirectLight,
  Entity,
  MeshRenderer,
  PrimitiveMesh,
  Sprite,
  SpriteRenderer,
  UnlitMaterial,
  Vector3,
  WebGLEngine
} from "@galacean/engine";

/**
 * 验证 3D 与 2D 能否靠同一套排序键互相穿插。
 *
 * 场景里放三块互相重叠的板：两块 3D 矩形（MeshRenderer）+ 一块 2D 精灵（SpriteRenderer），
 * 它们的位置几乎重合，谁盖住谁完全由 sortLayer 决定。
 * 运行时用 `__sortTest.apply("ab")` 换顺序，截两张图对比即可。
 */
WebGLEngine.create({ canvas: "canvas" }).then((engine) => {
  const scene = engine.sceneManager.activeScene;
  scene.background.solidColor = new Color(0.1, 0.1, 0.12, 1);
  const root = scene.createRootEntity("Root");

  const cameraEntity = root.createChild("Camera");
  const camera = cameraEntity.addComponent(Camera);
  camera.clearFlags = CameraClearFlags.SolidColor;
  cameraEntity.transform.setPosition(0, 0, 10);
  cameraEntity.transform.lookAt(new Vector3(0, 0, 0));

  const lightEntity = root.createChild("Light");
  const light = lightEntity.addComponent(DirectLight);
  light.color = new Color(1, 1, 1, 1);
  lightEntity.transform.setRotation(-45, -45, 0);

  // 三块板横排错开，重叠区域在中间，肉眼能看出谁压在上面
  const quad = PrimitiveMesh.createPlane(engine, 3, 3);

  const makeQuad = (name: string, color: Color, x: number): MeshRenderer => {
    const entity = root.createChild(name);
    entity.transform.setPosition(x, 0, 0);
    const renderer = entity.addComponent(MeshRenderer);
    renderer.mesh = quad;
    const material = new UnlitMaterial(engine);
    material.baseColor = color;
    // 半透明才会进透明队列；不透明走深度缓冲，sortLayer 不参与比较
    material.setIsTransparent(true);
    renderer.setMaterial(material);
    return renderer;
  };

  const quadA = makeQuad("QuadA", new Color(0.9, 0.45, 0.1, 1), -0.9);
  const quadB = makeQuad("QuadB", new Color(0.15, 0.45, 0.95, 1), 0.9);

  const spriteEntity = root.createChild("Sprite");
  spriteEntity.transform.setPosition(0, 0, 0);
  // 1x1 白图，尺寸由实体缩放决定
  spriteEntity.transform.setScale(2.6, 2.6, 1);
  const spriteRenderer = spriteEntity.addComponent(SpriteRenderer);
  const sprite = new Sprite(engine, engine._basicResources.whiteTexture2D);
  spriteRenderer.sprite = sprite;
  spriteRenderer.color = new Color(0.25, 0.85, 0.35, 1);

  /**
   * 三块板与 2D 精灵共用一条透明队列，只靠 sortLayer 决定顺序。
   * @param layout - "ab" = 3D 在两边、精灵在中间；"ba" = 精灵压在最上面
   */
  const apply = (layout: "ab" | "ba"): void => {
    if (layout === "ab") {
      quadA.sortLayer = 0;
      spriteRenderer.sortLayer = 10;
      quadB.sortLayer = 20;
      spriteRenderer.orderInLayer = 0;
    } else {
      quadA.sortLayer = 0;
      quadB.sortLayer = 10;
      spriteRenderer.sortLayer = 20;
      spriteRenderer.orderInLayer = 0;
    }
  };

  apply("ab");

  engine.run();

  (window as any).__sortTest = {
    engine,
    scene,
    camera,
    quadA,
    quadB,
    spriteRenderer,
    apply,
    /** 读回本帧透明队列的绘制顺序，用于确认排序真的生效（不依赖肉眼）。 */
    dumpOrder: (): string[] => {
      const queue = (camera as any)._renderPipeline?._cullingResults?.transparentQueue;
      return queue
        ? queue.batchedElements.map((e: any) => e.component.entity.name + "@L" + e.sortLayer)
        : [];
    }
  };
});
