import {
  AssetType,
  BlendShape,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Camera,
  Color,
  GLTFExtensionMode,
  GLTFExtensionParser,
  GLTFLoader,
  GLTFParserContext,
  GLTFParserType,
  GLTFResource,
  MeshRenderer,
  ModelMesh,
  PrimitiveMesh,
  Texture2D,
  UnlitMaterial,
  Vector2,
  Vector3,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat,
  WebGLEngine,
  registerGLTFExtension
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

  it("restores morph deltas stored in separate glTF buffers", async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    // One point with position, normal and tangent, followed by the corresponding morph deltas.
    const values = [
      [0, 0, 0],
      [0, 0, 1],
      [1, 0, 0, 1],
      [1, 2, 3],
      [0, 1, -1],
      [-1, 0, 1]
    ];
    const buffers = values.map((value) => {
      const blob = new Blob([new Float32Array(value)]);
      return { uri: URL.createObjectURL(blob), byteLength: blob.size };
    });
    const attributes = { POSITION: 0, NORMAL: 1, TANGENT: 2 };
    const targets = [{ POSITION: 3, NORMAL: 4, TANGENT: 5 }, { POSITION: 3 }];
    const glTF = {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ mode: 0, attributes, targets }] }],
      buffers,
      bufferViews: buffers.map(({ byteLength }, buffer) => ({ buffer, byteLength })),
      accessors: values.map((value, bufferView) => ({
        bufferView,
        componentType: 5126,
        count: 1,
        type: value.length === 4 ? "VEC4" : "VEC3",
        min: value,
        max: value
      }))
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(glTF)]));
    try {
      const manager = engine.resourceManager;
      const resource = await manager.load<GLTFResource>({ url, type: AssetType.GLTF });
      await loseAndRestoreDevice(engine);
      const deltas = new Float32Array(18);
      resource.meshes![0][0]._blendShapeManager._vertexBuffers[0].getData(deltas);
      expect(Array.from(deltas)).toEqual([...values[3], ...values[4], ...values[5], ...values[3], 0, 0, 0, 0, 0, 0]);

      URL.revokeObjectURL(buffers[5].uri);
      await expect(manager._restoreResourcesContent()).rejects.toThrow(buffers[5].uri);
    } finally {
      URL.revokeObjectURL(url);
      for (const { uri } of buffers) URL.revokeObjectURL(uri);
    }
  });

  it("restores the uncompressed subview selected by a custom buffer view parser", async () => {
    @registerGLTFExtension("TEST_use_fallback", GLTFExtensionMode.CreateAndParse)
    class FallbackParser extends GLTFExtensionParser {
      override createAndParse(
        context: GLTFParserContext,
        view: { buffer: number; byteOffset: number; byteLength: number }
      ) {
        return context
          .get<ArrayBuffer>(GLTFParserType.Buffer, view.buffer)
          .then((data) => new Uint8Array(data, view.byteOffset, view.byteLength));
      }
    }

    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const gltf = await engine.resourceManager.load<GLTFResource>({
      url: new URL("./fixtures/meshopt-fallback.gltf", import.meta.url).href,
      type: AssetType.GLTF
    });
    const buffer = gltf.meshes![0][0].vertexBufferBindings[0]!.buffer;
    const positions = new Int16Array(12);
    buffer.getData(positions);
    // The second triangle in the same buffer has the opposite winding
    expect(positions[0]).toBe(32767);

    const dispatch = vi.spyOn(Worker.prototype, "postMessage");
    await loseAndRestoreDevice(engine);
    expect(dispatch).not.toHaveBeenCalled();
    const restored = new Int16Array(12);
    buffer.getData(restored);
    expect(restored).toEqual(positions);
  });

  it.each(["single", "batch"])("uses a custom position binding before the first upload (%s)", async (mode) => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    const data = new Float32Array([1, 2, 3, 4, 5, 6]);
    const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, data, BufferUsage.Static, mode === "batch");
    try {
      mesh.setPositions([new Vector3()]);
      const slot = mesh.getVertexElement(VertexAttribute.Position)!.bindingIndex;
      if (mode === "single") {
        mesh.setVertexBufferBinding(buffer, 12, slot);
      } else {
        mesh.setVertexBufferBindings([new VertexBufferBinding(buffer, 12)], slot);
        expect(mesh.getPositions()).toEqual([new Vector3(1, 2, 3), new Vector3(4, 5, 6)]);
      }
      mesh.setUVs([new Vector2(0, 1), new Vector2(1, 0)]);
      mesh.uploadData(false);

      expect(mesh.vertexCount).toBe(2);
      expect(mesh.vertexBufferBindings[slot]!.buffer).toBe(buffer);
      const uvs = new Float32Array(4);
      mesh.vertexBufferBindings[mesh.getVertexElement(VertexAttribute.UV)!.bindingIndex]!.buffer.getData(uvs);
      expect(Array.from(uvs)).toEqual([0, 1, 1, 0]);
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it.each(["single", "batch"])(
    "rereads attributes when rebinding the same buffer with a new stride (%s)",
    async (mode) => {
      engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      const mesh = new ModelMesh(engine);
      try {
        const positions = [0, 1, 2, 3].map((x) => new Vector3(x, 0, 0));
        mesh.setPositions(positions);
        mesh.setNormals(positions.map(() => new Vector3(0, 0, 1)));
        mesh.uploadData(false);
        const buffer = mesh.vertexBufferBindings[0]!.buffer;

        if (mode === "single") mesh.setVertexBufferBinding(buffer, 48);
        else mesh.setVertexBufferBindings([new VertexBufferBinding(buffer, 48)]);

        if (mode === "single") {
          expect(mesh.getPositions()).toEqual([positions[0], positions[2]]);
        } else {
          mesh.setNormals([new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
        }
        mesh.uploadData(false);
        expect(mesh.vertexBufferBindings[0]!.stride).toBe(48);
        expect(buffer.destroyed).toBe(false);
        expect(mesh.vertexCount).toBe(2);
        expect(mesh.getPositions()).toEqual([positions[0], positions[2]]);
        expect(mesh.getNormals()).toHaveLength(2);
      } finally {
        mesh.destroy();
      }
    }
  );

  it.each([false, true])("keeps UVs when removing normals (write after query: %s)", async (lateWrite) => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3), new Vector3(4, 5, 6)]);
      mesh.setNormals([new Vector3(0, 0, 1), new Vector3(0, 0, 1)]);
      const uvs = [new Vector2(0, 1), new Vector2(1, 0)];
      mesh.setUVs(uvs);
      mesh.uploadData(false);

      mesh.setNormals(null);
      if (lateWrite) {
        expect(mesh.vertexElements).toHaveLength(2);
        expect(mesh.getVertexElement(VertexAttribute.Normal)).toBeNull();
        mesh.vertexBufferBindings[0]!.buffer.setData(new Float32Array([7, 8, 9]));
        expect(mesh.getUVs()).toEqual(uvs);
      }

      mesh.uploadData(false);
      expect(mesh.getVertexElement(VertexAttribute.Normal)).toBeNull();
      expect(mesh.getVertexElement(VertexAttribute.UV)!.offset).toBe(12);
      const data = new Float32Array(10);
      mesh.vertexBufferBindings[0]!.buffer.getData(data);
      expect(Array.from(data)).toEqual([...(lateWrite ? [7, 8, 9] : [1, 2, 3]), 0, 1, 4, 5, 6, 1, 0]);
    } finally {
      mesh.destroy();
    }
  });

  it("draws the uploaded vertex layout while querying edits to UV channels", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    engine = await WebGLEngine.create({ canvas, graphicDeviceOptions: { preserveDrawingBuffer: true } });
    const scene = engine.sceneManager.activeScene!;
    const camera = scene.createRootEntity("camera").addComponent(Camera);
    camera.entity.transform.setPosition(0, 0, 3);
    const renderer = scene.createRootEntity("triangle").addComponent(MeshRenderer);
    const material = new UnlitMaterial(engine);
    const texture = new Texture2D(engine, 2, 1, undefined, false);
    texture.setPixelBuffer(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]));
    material.baseTexture = texture;
    renderer.setMaterial(material);

    // Add UV0 after UV1 so that removing UV1 moves the red sample without changing the stride
    const mesh = new ModelMesh(engine);
    const positions = [new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(0, 1, 0)];
    const green = positions.map(() => new Vector2(0.75, 0.5));
    mesh.setPositions(positions);
    mesh.setUVs(green, 1);
    const elements = mesh.vertexElements;
    mesh.uploadData(false);
    mesh.setUVs(positions.map(() => new Vector2(0.25, 0.5)));
    mesh.uploadData(false);
    expect(elements).toHaveLength(3);
    mesh.addSubMesh(0, 3);
    renderer.mesh = mesh;

    mesh.setUVs(null, 1);
    mesh.setUVs(green, 2);
    expect(mesh.getVertexElement(VertexAttribute.UV)!.offset).toBe(20);
    camera.render();
    const before = readCenterPixel(canvas);
    expect(before[0]).toBeGreaterThan(before[1]);

    mesh.uploadData(false);
    expect(mesh.getVertexElement(VertexAttribute.UV)!.offset).toBe(12);
    camera.render();
    expect(readCenterPixel(canvas)).toEqual(before);

    // Re-adding UV0 after UV2 changes its position in the next layout
    mesh.setUVs(null);
    expect(mesh.vertexElements).toBe(elements);
    expect(elements).toHaveLength(2);
    mesh.setUVs(green);
    expect(mesh.getVertexElement(VertexAttribute.UV)?.attribute).toBe(VertexAttribute.UV);
    const gl = canvas.getContext("webgl2")!;
    camera.render();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(readCenterPixel(canvas)).toEqual(before);

    mesh.uploadData(false);
    expect(mesh.getVertexElement(VertexAttribute.UV)?.offset).toBe(20);
    camera.render();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    const after = readCenterPixel(canvas);
    expect(after[1]).toBeGreaterThan(after[0]);
  });

  it.each([false, true])("keeps the base buffer when only blend shapes change (released: %s)", async (release) => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.uploadData(release);
      const buffer = mesh.vertexBufferBindings[0]!.buffer;
      const setData = vi.spyOn(buffer, "setData");

      const shape = new BlendShape("test");
      shape.addFrame(1, [new Vector3(0, 1, 0)]);
      mesh.addBlendShape(shape);
      const elements = mesh.vertexElements;
      expect(elements).toHaveLength(2);
      const shapeElement = elements[1];
      expect(mesh.vertexElements[1]).toBe(shapeElement);
      mesh.uploadData(release);
      expect(mesh.vertexElements).toBe(elements);
      mesh.clearBlendShapes();
      expect(mesh.vertexElements).toHaveLength(1);
      mesh.uploadData(release);
      expect(elements).toHaveLength(1);
      expect(mesh.vertexElements).toBe(elements);

      expect(mesh.vertexBufferBindings[0]!.buffer).toBe(buffer);
      expect(setData).not.toHaveBeenCalled();
    } finally {
      mesh.destroy();
    }
  });

  it.each(["single", "batch"])(
    "rebinds a reused blend shape buffer after a custom binding takes its slot (%s)",
    async (mode) => {
      engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      const mesh = new ModelMesh(engine);
      const custom = new Buffer(engine, BufferBindFlag.VertexBuffer, new Float32Array([7, 8, 9]));
      try {
        mesh.setPositions([new Vector3()]);
        const first = new BlendShape("first");
        first.addFrame(1, [new Vector3(1, 2, 3)]);
        mesh.addBlendShape(first);
        mesh.uploadData(false);
        const slot = mesh.vertexElements[1].bindingIndex;
        const original = mesh.vertexBufferBindings[slot]!.buffer;

        mesh.clearBlendShapes();
        if (mode === "single") mesh.setVertexBufferBinding(custom, 12, slot);
        else mesh.setVertexBufferBindings([new VertexBufferBinding(custom, 12)], slot);
        const second = new BlendShape("second");
        second.addFrame(1, [new Vector3(4, 5, 6)]);
        mesh.addBlendShape(second);
        mesh.uploadData(false);

        const binding = mesh.vertexBufferBindings[mesh.vertexElements[1].bindingIndex];
        expect(binding?.buffer).toBe(original);
        expect(binding?.stride).toBe(12);
        expect(mesh.vertexBufferBindings[slot]!.buffer).toBe(custom);
        const data = new Float32Array(3);
        original.getData(data);
        expect(Array.from(data)).toEqual([4, 5, 6]);
        custom.getData(data);
        expect(Array.from(data)).toEqual([7, 8, 9]);
      } finally {
        mesh.destroy();
        custom.destroy();
      }
    }
  );

  it.each(["mesh", "buffer", "blend shape", "late write"])("repacks UVs in the same buffer (%s)", async (mode) => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setUVs([new Vector2(1, 2)], 0);
      mesh.setUVs([new Vector2(3, 4)], 1);
      if (mode === "blend shape") {
        const shape = new BlendShape("test");
        shape.addFrame(1, [new Vector3(0, 1, 0)]);
        mesh.addBlendShape(shape);
      }
      mesh.uploadData(false);
      const buffer = mesh.vertexBufferBindings[0]!.buffer;
      if (mode === "buffer") buffer.setData(new Float32Array([7, 8]), 20);

      mesh.setUVs(null, 0);
      mesh.setUVs([new Vector2(5, 6)], 2);
      if (mode === "late write") {
        const uv = mesh.getVertexElement(VertexAttribute.UV1)!;
        expect(uv.offset).toBe(20);
        buffer.setData(new Float32Array([7, 8]), uv.offset);
        expect(mesh.getUVs(2)).toEqual([new Vector2(5, 6)]);
      }
      mesh.uploadData(false);

      expect(mesh.vertexBufferBindings[0]!.buffer).toBe(buffer);
      expect(mesh.getVertexElement(VertexAttribute.UV1)!.offset).toBe(12);
      expect(mesh.getVertexElement(VertexAttribute.UV2)!.offset).toBe(20);
      if (mode === "blend shape") {
        expect(mesh.vertexElements[3]).toMatchObject({ bindingIndex: 1, offset: 0 });
      }
      const data = new Float32Array(7);
      buffer.getData(data);
      const uv1 = mode === "buffer" || mode === "late write" ? [7, 8] : [3, 4];
      expect(Array.from(data)).toEqual([1, 2, 3, ...uv1, 5, 6]);
    } finally {
      mesh.destroy();
    }
  });

  it("keeps the latest buffer write when normals are removed and re-added before upload", async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setNormals([new Vector3(0, 0, 1)]);
      mesh.uploadData(false);

      mesh.setNormals(null);
      expect(mesh.vertexElements.map((element) => element.attribute)).toEqual([VertexAttribute.Position]);
      mesh.setNormals([new Vector3(0, 1, 0)]);
      const latest = new Float32Array([4, 5, 6, 1, 0, 0]);
      mesh.vertexBufferBindings[0]!.buffer.setData(latest);
      mesh.uploadData(false);

      const data = new Float32Array(latest.length);
      mesh.vertexBufferBindings[0]!.buffer.getData(data);
      expect(data).toEqual(latest);
    } finally {
      mesh.destroy();
    }
  });

  it.each([false, true])("uses the last position write when removing normals (buffer last: %s)", async (bufferLast) => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setNormals([new Vector3(0, 0, 1)]);
      mesh.uploadData(false);
      const buffer = mesh.vertexBufferBindings[0]!.buffer;
      const positions = [new Vector3(4, 5, 6)];
      if (bufferLast) mesh.setPositions(positions);
      buffer.setData(new Float32Array([7, 8, 9]));
      if (!bufferLast) mesh.setPositions(positions);

      mesh.setNormals(null);
      mesh.uploadData(false);
      const data = new Float32Array(3);
      mesh.vertexBufferBindings[0]!.buffer.getData(data);
      expect(Array.from(data)).toEqual(bufferLast ? [7, 8, 9] : [4, 5, 6]);
    } finally {
      mesh.destroy();
    }
  });

  it("preserves the external layout after a custom buffer takes the internal slot", async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    const data = new Float32Array([1, 2, 3, 0, 0, 1, 4, 5]);
    const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, data, BufferUsage.Static, true);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setNormals([new Vector3(0, 0, 1)]);
      mesh.setUVs([new Vector2(4, 5)]);
      mesh.uploadData(false);

      mesh.setVertexBufferBinding(buffer, 32);
      mesh.setNormals(null);
      mesh.setUVs([new Vector2(6, 7)], 1);
      mesh.uploadData(false);

      expect(mesh.getVertexElement(VertexAttribute.UV)).toMatchObject({ bindingIndex: 0, offset: 24 });
      expect(mesh.getUVs()).toEqual([new Vector2(4, 5)]);
      expect(mesh.getVertexElement(VertexAttribute.UV1)).toMatchObject({ bindingIndex: 1, offset: 0 });
      expect(mesh.vertexBufferBindings[1]!.stride).toBe(8);
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it.each([
    { normalSlot: 1, uvSlot: 2, readFirst: false },
    { normalSlot: 1, uvSlot: 2, readFirst: true },
    { normalSlot: 2, uvSlot: 1, readFirst: true }
  ])(
    "reserves normal slot $normalSlot for a late binding (read first: $readFirst)",
    async ({ normalSlot, uvSlot, readFirst }) => {
      engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      const mesh = new ModelMesh(engine);
      const positions = new Buffer(engine, BufferBindFlag.VertexBuffer, new Float32Array([1, 2, 3]));
      const data = new Float32Array([0.25, 0.75, 0, 0, 1]);
      const normals = new Buffer(engine, BufferBindFlag.VertexBuffer, data, BufferUsage.Static, true);
      try {
        const position = new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0);
        const normal = new VertexElement(VertexAttribute.Normal, 8, VertexElementFormat.Vector3, normalSlot);
        mesh.setVertexElements([position, normal]);
        mesh.setVertexBufferBinding(positions, 12);
        const shape = new BlendShape("test");
        shape.addFrame(1, [new Vector3(0, 1, 0)]);
        if (readFirst) {
          mesh.addBlendShape(shape);
          expect(mesh.vertexElements[2].bindingIndex).toBe(uvSlot);
          mesh.clearBlendShapes();
          expect(mesh.vertexElements).toHaveLength(2);
        }
        mesh.setUVs([new Vector2(0.5, 1)]);
        mesh.addBlendShape(shape);

        const slot = readFirst ? mesh.getVertexElement(VertexAttribute.Normal)!.bindingIndex : normalSlot;
        const expected = [0, normalSlot, uvSlot, 3];
        if (readFirst) expect(mesh.vertexElements.map((element) => element.bindingIndex)).toEqual(expected);
        mesh.setVertexBufferBinding(normals, 20, slot);
        mesh.uploadData(false);

        expect(normal.offset).toBe(8);
        expect(mesh.getNormals()).toEqual([new Vector3(0, 0, 1)]);
        expect(mesh.vertexElements.map((element) => element.bindingIndex)).toEqual(expected);
        const uv = new Float32Array(2);
        mesh.vertexBufferBindings[uvSlot]!.buffer.getData(uv);
        expect(Array.from(uv)).toEqual([0.5, 1]);
      } finally {
        mesh.destroy();
        positions.destroy();
        normals.destroy();
      }
    }
  );

  it("repacks from the active stride even when no attributes were read after rebinding", async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const mesh = new ModelMesh(engine);
    try {
      const positions = [0, 1, 2, 3].map((x) => new Vector3(x, 0, 0));
      mesh.setPositions(positions);
      mesh.setNormals(positions.map(() => new Vector3(0, 0, 1)));
      mesh.uploadData(false);
      mesh.setVertexBufferBinding(mesh.vertexBufferBindings[0]!.buffer, 48);
      mesh.setNormals(null);
      mesh.uploadData(false);

      const data = new Float32Array(6);
      mesh.vertexBufferBindings[0]!.buffer.getData(data);
      expect(Array.from(data)).toEqual([0, 0, 0, 2, 0, 0]);
      expect(mesh.getPositions()).toEqual([positions[0], positions[2]]);
    } finally {
      mesh.destroy();
    }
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
      if (mode === "same binding") mesh.setVertexBufferBindings([binding]);
      expect(mesh.vertexCount).toBe(positions.length);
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
      expect(mesh.vertexBufferBindings).not.toHaveProperty("-1");

      const bindings: VertexBufferBinding[] = [];
      bindings[2] = new VertexBufferBinding(customBuffer, 12);
      mesh.setVertexBufferBindings(bindings);
      expect(mesh.vertexCount).toBe(0);
      expect(mesh.vertexBufferBindings[2]?.buffer).toBe(customBuffer);
      expect(customBuffer.destroyed).toBe(false);
    } finally {
      mesh.destroy();
      customBuffer.destroy();
    }
  });
});
