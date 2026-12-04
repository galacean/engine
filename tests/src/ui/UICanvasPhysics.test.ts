import {
  BoxCollider,
  Camera,
  HitResult,
  Ray,
  Rigidbody,
  Scene,
  Script,
  Transform,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { CanvasRenderMode, UICanvas } from "@galacean/engine-ui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPhysics } from "../utils/physics";

describe("ScreenSpaceCamera physics writeback", () => {
  let engine: WebGLEngine;

  function createHudReader(camera: Camera, canvasBody: Rigidbody) {
    const hud = canvasBody.entity.createChild("HUD").addComponent(UICanvas);
    hud.camera = camera;
    hud.renderMode = CanvasRenderMode.ScreenSpaceCamera;
    return hud.entity.addComponent(
      class extends Script {
        worldX = NaN;
        viewport = new Vector3();

        override onUpdate(): void {
          const position = this.entity.transform.worldPosition;
          this.worldX = position.x;
          camera.worldToViewportPoint(position, this.viewport);
        }
      }
    );
  }

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(engine.sceneManager.activeScene.physics.fixedTimeStep);
  });

  afterAll(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });

  it.each(["camera", "canvas"])("centers the HUD in onUpdate when the %s Rigidbody registers first", (first) => {
    const scene = engine.sceneManager.activeScene;
    const firstBody = scene.createRootEntity().addComponent(Rigidbody);
    const secondBody = scene.createRootEntity().addComponent(Rigidbody);
    const [cameraBody, canvasBody] = first === "camera" ? [firstBody, secondBody] : [secondBody, firstBody];
    const triggerEntity = scene.createRootEntity();
    const eventEntity = scene.createRootEntity();
    try {
      cameraBody.useGravity = canvasBody.useGravity = false;
      const camera = cameraBody.entity.createChild("camera").addComponent(Camera);
      camera.isOrthographic = true;
      const reader = createHudReader(camera, canvasBody);

      engine.update();
      expect(reader.worldX).toBe(0);
      expect(reader.viewport.x).toBeCloseTo(0.5);

      triggerEntity.transform.position.x = 20;
      eventEntity.transform.position.x = 20;
      triggerEntity.addComponent(BoxCollider).isTrigger = true;
      eventEntity.addComponent(Rigidbody).isKinematic = true;
      eventEntity.addComponent(BoxCollider);
      const eventPositions: number[] = [];
      triggerEntity.addComponent(
        class extends Script {
          override onTriggerEnter(): void {
            eventPositions.push(reader.entity.transform.worldPosition.x);
          }
        }
      );

      const step = scene.physics.fixedTimeStep;
      cameraBody.linearVelocity.x = 2 / step;
      canvasBody.linearVelocity.x = 4 / step;
      engine.update();
      expect(cameraBody.entity.transform.worldPosition.x).toBeCloseTo(2);
      expect(canvasBody.entity.transform.worldPosition.x).toBeCloseTo(4);
      expect(eventPositions).toHaveLength(1);
      expect(eventPositions[0]).toBeCloseTo(2);
      expect(reader.worldX).toBeCloseTo(2);
      expect(reader.viewport.x).toBeCloseTo(0.5);

      cameraBody.linearVelocity.x = 0;
      engine.update();
      expect(reader.worldX).toBeCloseTo(6);

      camera.entity.transform.position.x = 1;
      expect(reader.entity.transform.worldPosition.x).toBeCloseTo(3);
    } finally {
      canvasBody.entity.destroy();
      cameraBody.entity.destroy();
      triggerEntity.destroy();
      eventEntity.destroy();
    }
  });

  it("centers the HUD when an unrelated setter moves a camera in another scene", () => {
    const scene = engine.sceneManager.activeScene;
    const cameraScene = new Scene(engine);
    engine.sceneManager.addScene(cameraScene);
    const writer = scene.createRootEntity();
    const canvasRoot = scene.createRootEntity();
    try {
      const camera = cameraScene.createRootEntity().addComponent(Camera);
      camera.isOrthographic = true;
      writer.addComponent(
        class extends Transform {
          override get worldPosition(): Vector3 {
            return super.worldPosition;
          }

          override set worldPosition(value: Vector3) {
            super.worldPosition = value;
            camera.entity.transform.position.x = value.x;
          }
        }
      );
      const driver = writer.addComponent(Rigidbody);
      const canvasBody = canvasRoot.addComponent(Rigidbody);
      driver.isKinematic = canvasBody.isKinematic = true;
      const reader = createHudReader(camera, canvasBody);

      driver.move(new Vector3(2, 0, 0));
      canvasBody.move(new Vector3(4, 0, 0));
      engine.update();
      expect(canvasRoot.transform.worldPosition.x).toBeCloseTo(4);
      expect(reader.worldX).toBeCloseTo(2);
      expect(reader.viewport.x).toBeCloseTo(0.5);
    } finally {
      canvasRoot.destroy();
      writer.destroy();
      cameraScene.destroy();
    }
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true]
  ])("keeps a camera-driven Canvas queryable after write-back (nested=%s, camera first=%s)", (nested, cameraFirst) => {
    const scene = engine.sceneManager.activeScene;
    const rootEntity = scene.createRootEntity();
    try {
      const cameraEntity = rootEntity.createChild();
      const canvasEntity = (nested ? cameraEntity : rootEntity).createChild();
      const canvas = canvasEntity.addComponent(UICanvas);
      canvas.camera = cameraEntity.addComponent(Camera);
      canvas.renderMode = CanvasRenderMode.ScreenSpaceCamera;
      const box = canvasEntity.addComponent(BoxCollider);
      let canvasBody: Rigidbody;
      if (!cameraFirst) canvasBody = canvasEntity.addComponent(Rigidbody);
      const cameraBody = cameraEntity.addComponent(Rigidbody);
      cameraBody.useGravity = false;
      if (cameraFirst) canvasBody = canvasEntity.addComponent(Rigidbody);
      canvasBody.isKinematic = true;

      const step = scene.physics.fixedTimeStep;
      engine.update();
      const z = canvasEntity.transform.worldPosition.z;
      const hit = new HitResult();
      const hitsCanvas = (x: number) =>
        scene.physics.raycast(new Ray(new Vector3(x, 0, z - 2), new Vector3(0, 0, 1)), 4, hit) && hit.collider === box;
      expect(hitsCanvas(0)).toBe(true);
      cameraBody.linearVelocity.x = 2 / step;
      engine.update();
      expect(canvasEntity.transform.worldPosition.x).toBeCloseTo(2);
      expect(hitsCanvas(2)).toBe(true);
      expect(hitsCanvas(0)).toBe(false);

      cameraBody.linearVelocity.x = 0;
      engine.update();
      expect(canvasEntity.transform.worldPosition.x).toBeCloseTo(2);
      expect(hitsCanvas(2)).toBe(true);

      // The camera authors the previous position while PhysX moves the Canvas to a different target.
      canvasBody.move(new Vector3(4, 0, z));
      engine.update();
      expect(canvasEntity.transform.worldPosition.x).toBeCloseTo(4);
      canvasBody.move(new Vector3(6, 0, z));
      cameraBody.linearVelocity.x = 2 / step;
      engine.update();
      expect(canvasEntity.transform.worldPosition.x).toBeCloseTo(4);
      expect(hitsCanvas(4)).toBe(true);
      expect(hitsCanvas(6)).toBe(false);
    } finally {
      rootEntity.destroy();
    }
  });
});
