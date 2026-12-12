import {
  AssetType,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Camera,
  Color,
  GLTFLoader,
  GLTFResource,
  MeshRenderer,
  ModelMesh,
  PrimitiveMesh,
  UnlitMaterial,
  Vector3,
  VertexBufferBinding,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, describe, expect, it, vi } from "vitest";

const meshoptGlbUrl = new URL("./fixtures/meshopt-triangle.glb", import.meta.url).href;

async function loseAndRestoreDevice(engine: WebGLEngine): Promise<void> {
  const lost = new Promise<void>((resolve) => engine.once("devicelost", resolve));
  engine.forceLoseDevice();
  await lost;

  // WEBGL_lose_context makes restoration available on a later browser task.
  await new Promise((resolve) => setTimeout(resolve, 100));

  const restored = new Promise<void>((resolve) => engine.once("devicerestored", resolve));
  engine.forceRestoreDevice();
  await restored;
}

function readCenterPixel(canvas: HTMLCanvasElement): Uint8Array {
  const gl = canvas.getContext("webgl2")!;
  const pixel = new Uint8Array(4);
  gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return pixel;
}

describe("Context restore and ModelMesh internal buffer regressions", () => {
  let engine: WebGLEngine | null = null;

  afterEach(() => {
    vi.restoreAllMocks();
    engine?.destroy();
    engine = null;
  });

  it("restores EXT_meshopt_compression glTF meshes after WebGL context restore", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({
      canvas,
      glTFLoader: { meshOpt: { workerCount: 2 } },
      graphicDeviceOptions: { preserveDrawingBuffer: true }
    });

    const scene = engine.sceneManager.activeScene!;
    scene.background.solidColor = new Color(0, 0, 0, 1);

    const root = scene.createRootEntity("root");
    const cameraEntity = root.createChild("camera");
    const camera = cameraEntity.addComponent(Camera);
    camera.enableHDR = false;
    cameraEntity.transform.setPosition(0, 0, 3);
    cameraEntity.transform.lookAt(new Vector3(0, 0, 0));

    const gltf = await engine.resourceManager.load<GLTFResource>({
      url: meshoptGlbUrl,
      type: AssetType.GLTF
    });
    root.addChild(gltf.instantiateSceneRoot());

    camera.render();
    const before = readCenterPixel(canvas);
    // Sanity check: the Meshopt triangle is visible at canvas center before context loss
    expect(before[0] + before[1] + before[2]).toBeGreaterThan(0);

    const postMessage = Worker.prototype.postMessage;
    const dispatch = vi.spyOn(Worker.prototype, "postMessage");
    await loseAndRestoreDevice(engine);
    // The position and index views are independent and can use different workers
    expect(new Set(dispatch.mock.contexts).size).toBe(2);

    camera.render();
    const afterFirstRestore = readCenterPixel(canvas);
    expect(Array.from(afterFirstRestore)).toEqual(Array.from(before));

    // Release both before the next restore and while its first decode is in flight
    GLTFLoader.release();
    dispatch.mockImplementationOnce(function (this: Worker, ...args) {
      postMessage.call(this, ...args);
      GLTFLoader.release();
    });
    await loseAndRestoreDevice(engine);

    camera.render();
    const afterSecondRestore = readCenterPixel(canvas);
    expect(Array.from(afterSecondRestore)).toEqual(Array.from(before));
  });

  it.each([false, true])("restores programs and VAOs (render while lost: %s)", async (renderWhileLost) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({
      canvas,
      graphicDeviceOptions: { preserveDrawingBuffer: true }
    });

    const scene = engine.sceneManager.activeScene!;
    const cameraEntity = scene.createRootEntity("camera");
    const camera = cameraEntity.addComponent(Camera);
    cameraEntity.transform.setPosition(0, 0, 3);

    const cubeEntity = scene.createRootEntity("cube");
    const renderer = cubeEntity.addComponent(MeshRenderer);
    renderer.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1);
    renderer.setMaterial(new UnlitMaterial(engine));

    // Populate the program and VAO caches on the initial context
    camera.render();

    const gl = canvas.getContext("webgl2")!;
    const before = readCenterPixel(canvas);
    expect(before[0]).toBeGreaterThan(0);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    const deleteProgram = vi.spyOn(gl, "deleteProgram");
    if (renderWhileLost) {
      engine.once("devicelost", () => camera.render());
    }
    await loseAndRestoreDevice(engine);

    expect(deleteProgram).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    camera.render();
    expect(readCenterPixel(canvas)).toEqual(before);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    // Only programs and VAOs from the restored context may be deleted
    engine.destroy();
    expect(deleteProgram).toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it.each(["original", "same buffer", "same binding"])("updates stride at constant byte length (%s)", async (mode) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const mesh = new ModelMesh(engine);
    try {
      // 4 vertices x 24 bytes and 8 vertices x 12 bytes both need 96 bytes
      mesh.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(1, 1, 0)]);
      mesh.setNormals([new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1)]);
      mesh.uploadData(false);
      const binding = mesh.vertexBufferBindings[0]!;
      expect(binding.stride).toBe(24);
      if (mode === "same buffer") mesh.setVertexBufferBinding(binding.buffer, 12, 0);
      if (mode === "same binding") mesh.setVertexBufferBindings([binding]);

      const positions = [
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0),
        new Vector3(0, 1, 0),
        new Vector3(1, 1, 0),
        new Vector3(2, 0, 0),
        new Vector3(3, 0, 0),
        new Vector3(2, 1, 0),
        new Vector3(3, 1, 0)
      ];
      mesh.setPositions(positions);
      mesh.setNormals(null);
      mesh.uploadData(false);
      expect(mesh.vertexBufferBindings).toHaveLength(1);
      const updated = mesh.vertexBufferBindings[0]!;
      expect(updated.stride).toBe(12);
      const data = new Float32Array(positions.length * 3);
      updated.buffer.getData(data);
      expect(Array.from(data)).toEqual(positions.flatMap(({ x, y, z }) => [x, y, z]));
    } finally {
      mesh.destroy();
    }
  });

  it("keeps unchanged positions when the same binding is reapplied before removing normals", async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setNormals([new Vector3(0, 1, 0)]);
      mesh.uploadData(false);

      mesh.setVertexBufferBinding(mesh.vertexBufferBindings[0]!);
      mesh.setNormals(null);
      mesh.uploadData(false);
      const data = new Float32Array(3);
      mesh.vertexBufferBindings[0]!.buffer.getData(data);
      expect(Array.from(data)).toEqual([1, 2, 3]);
    } finally {
      mesh.destroy();
    }
  });

  it("does not bind an internal vertex buffer to index -1 after a custom buffer replaces its slot", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    engine = await WebGLEngine.create({ canvas });

    const mesh = new ModelMesh(engine);
    const customBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, 36, BufferUsage.Static, true);
    try {
      mesh.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
      mesh.uploadData(false);

      const original = mesh.vertexBufferBindings[0]!.buffer;
      mesh.setVertexBufferBinding(customBuffer, 12, 0);
      expect(original.destroyed).toBe(true);
      mesh.setPositions([new Vector3(0.25, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
      mesh.uploadData(false);

      expect(customBuffer.destroyed).toBe(false);
      expect(mesh.vertexBufferBindings[0]?.buffer).toBe(customBuffer);
      expect(mesh.vertexBufferBindings.length).toBe(1);
      expect("-1" in mesh.vertexBufferBindings).toBe(false);

      const bindings: VertexBufferBinding[] = [];
      bindings[2] = new VertexBufferBinding(customBuffer, 12);
      mesh.setVertexBufferBindings(bindings);
      expect(mesh.vertexBufferBindings[2]?.buffer).toBe(customBuffer);
      expect(customBuffer.destroyed).toBe(false);
    } finally {
      mesh.destroy();
      customBuffer.destroy();
    }
  });
});
