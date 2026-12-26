import {
  AssetPromise,
  AssetType,
  Engine,
  GLTFResource,
  Material,
  MeshRenderer,
  PBRMaterial,
  ResourceManager,
  Scene,
  Sprite,
  SpriteRenderer,
  Texture2D,
  WebGLEngine,
  request
} from "@galacean/engine";
import { describe, expect, it, onTestFinished, vi } from "vitest";

function blobUrl(...parts: BlobPart[]) {
  const url = URL.createObjectURL(new Blob(parts));
  onTestFinished(() => URL.revokeObjectURL(url));
  return url;
}

function encodePixel(color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  return new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
}

async function loadModel(
  materialType?: "pbr" | "remapped",
  onNormalRequest?: (resume: () => void) => void,
  beforePixels?: Promise<unknown>
) {
  const engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  onTestFinished(() => {
    vi.restoreAllMocks();
    engine.destroy();
  });
  const manager = engine.resourceManager;
  const magenta = await encodePixel("#ff00ff");
  const green = await encodePixel("#00ff00");
  const padding = new Uint8Array(Math.ceil(magenta.size / 4) * 4 - magenta.size);
  const greenOffset = 4 + magenta.size + padding.length;
  const pixels = blobUrl(new Uint8Array(4), magenta, padding, green);
  const positions = blobUrl(new Float32Array(3));
  const glTF = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0, material: materialType ? 0 : undefined }] }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: 1, min: [0, 0, 0], max: [0, 0, 0] }],
    buffers: [
      { uri: positions, byteLength: 12 },
      { uri: pixels, byteLength: greenOffset + green.size }
    ],
    bufferViews: [
      { buffer: 0, byteLength: 12 },
      { buffer: 1, byteOffset: 4, byteLength: magenta.size },
      { buffer: 1, byteOffset: greenOffset, byteLength: green.size }
    ],
    images: [
      { bufferView: 1, mimeType: "image/png" },
      { bufferView: 2, mimeType: "image/png" }
    ],
    textures: [{ source: 0, name: "embedded" }, { source: 1 }],
    extensionsUsed: materialType === "remapped" ? ["GALACEAN_materials_remap"] : undefined,
    materials:
      materialType === "remapped"
        ? [{ extensions: { GALACEAN_materials_remap: { url: "surface.mat" } } }]
        : materialType === "pbr"
          ? [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }]
          : undefined
  };
  const material = {
    name: "surface",
    shader: "Unlit",
    macros: [{ name: "MATERIAL_HAS_BASETEXTURE" }],
    shaderData: {
      material_BaseTexture: { type: "Texture", value: { url: "model.gltf", key: "textures[0]" } },
      material_NormalTexture: onNormalRequest ? { type: "Texture", value: { url: "normal.png" } } : undefined
    }
  };
  const normal = blobUrl(green);
  manager.registerVirtualResources([
    { virtualPath: "model.gltf", path: blobUrl(JSON.stringify(glTF)), type: AssetType.GLTF },
    { virtualPath: "surface.mat", path: blobUrl(JSON.stringify(material)), type: AssetType.Material },
    { virtualPath: "normal.png", path: normal, type: AssetType.Texture }
  ]);

  // Geometry retries and restoration use the actual blobs.
  const geometry = Promise.withResolvers<ArrayBuffer>();
  let firstGeometry = true;
  vi.spyOn(manager, "_requestByRemoteUrl").mockImplementation((url, config) => {
    if (url === positions && firstGeometry) {
      firstGeometry = false;
      return AssetPromise.resolve(geometry.promise);
    }
    if (url === normal && onNormalRequest) {
      return new AssetPromise((resolve) => onNormalRequest(() => resolve(request(url, config))));
    }
    if (url === pixels && beforePixels) {
      return AssetPromise.resolve(beforePixels.then(() => request(url, config)));
    }
    return request(url, config);
  });
  const model = manager.load<GLTFResource>("model.gltf");
  const waitForTexture = () =>
    vi.waitUntil(() => manager.findResourcesByType(Texture2D).find((texture) => texture.name === "embedded"));
  return { manager, model, geometry, pixels, positions, waitForTexture };
}

async function restoreDevice(engine: Engine) {
  const lost = new Promise<void>((resolve) => engine.once("devicelost", resolve));
  engine.forceLoseDevice();
  await lost;
  // The browser must finish dispatching the loss event before it accepts a restore.
  await new Promise(requestAnimationFrame);
  const restored = new Promise<void>((resolve) => engine.once("devicerestored", resolve));
  engine.forceRestoreDevice();
  await restored;
}

function expectPixel(texture: Texture2D, expected = [255, 0, 255, 255]) {
  expect(texture.destroyed).toBe(false);
  const pixel = new Uint8Array(4);
  texture.getPixelBuffer(pixel);
  expect(Array.from(pixel)).toEqual(expected);
}

describe("glTF embedded texture ownership", () => {
  it.each(["early query", "late query", "sprite"])(
    "restores the texture after geometry fails (%s)",
    async (consumer) => {
      const { manager, model, geometry, pixels, positions, waitForTexture } = await loadModel();
      if (consumer === "late query") await waitForTexture();
      const texture = await manager.load<Texture2D>("model.gltf?q=textures[0]");
      expectPixel(texture);
      let renderer: SpriteRenderer | undefined;
      if (consumer === "sprite") {
        renderer = manager.engine.sceneManager.activeScene!.createRootEntity().addComponent(SpriteRenderer);
        renderer.sprite = new Sprite(manager.engine, texture);
      }
      geometry.reject(new Error(positions));
      await expect(model).rejects.toThrow(positions);
      expectPixel(texture);

      const open = vi.spyOn(XMLHttpRequest.prototype, "open");
      await restoreDevice(manager.engine);
      expectPixel(texture);
      expect(open.mock.calls.map(([, url]) => url)).toEqual([pixels]);

      if (renderer) renderer.sprite = null;
      manager.gc();
      expect(texture.destroyed).toBe(true);
      open.mockClear();
      await restoreDevice(manager.engine);
      expect(open).not.toHaveBeenCalled();
    }
  );

  it("fetches a shared image buffer once per device restoration", async () => {
    const { manager, model, geometry, pixels, positions } = await loadModel();
    const [magenta, green] = await manager.load<[Texture2D, Texture2D]>([
      "model.gltf?q=textures[0]",
      "model.gltf?q=textures[1]"
    ]);
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);

    const open = vi.spyOn(XMLHttpRequest.prototype, "open");
    for (let i = 0; i < 2; i++) {
      open.mockClear();
      await restoreDevice(manager.engine);
      expectPixel(magenta);
      expectPixel(green, [0, 255, 0, 255]);
      expect(open.mock.calls.map(([, url]) => url)).toEqual([pixels]);
    }
  });

  it.each(["succeeds", "fails"])("restores a sprite before the geometry request %s", async (outcome) => {
    const { manager, model, geometry, pixels, positions } = await loadModel();
    const texture = await manager.load<Texture2D>("model.gltf?q=textures[0]");
    const renderer = manager.engine.sceneManager.activeScene!.createRootEntity().addComponent(SpriteRenderer);
    renderer.sprite = new Sprite(manager.engine, texture);
    const open = vi.spyOn(XMLHttpRequest.prototype, "open");
    await restoreDevice(manager.engine);
    expectPixel(texture);
    expect(open.mock.calls.map(([, url]) => url)).toEqual([pixels]);

    if (outcome === "succeeds") {
      geometry.resolve(new ArrayBuffer(12));
      expect((await model).textures![0]).toBe(texture);
    } else {
      geometry.reject(new Error(positions));
      await expect(model).rejects.toThrow(positions);
    }
    expectPixel(texture);
    open.mockClear();
    await restoreDevice(manager.engine);
    expectPixel(texture);
    const expected = outcome === "succeeds" ? [positions, pixels] : [pixels];
    expect(open.mock.calls.map(([, url]) => url).sort()).toEqual(expected.sort());
  });

  it.each(["bound", "unbound"])("preserves a queried %s material and its embedded texture", async (state) => {
    const { manager, model, geometry, positions } = await loadModel("pbr");
    const material = await manager.load<PBRMaterial>("model.gltf?q=materials[0]");
    const renderer = manager.engine.sceneManager.activeScene!.createRootEntity().addComponent(MeshRenderer);
    if (state === "bound") renderer.setMaterial(material);
    const texture = await vi.waitUntil(() => material.baseTexture);
    expectPixel(texture);
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);
    expect(material.destroyed).toBe(false);
    expectPixel(texture);
    await restoreDevice(manager.engine);
    expect(material.baseTexture).toBe(texture);
    expectPixel(texture);

    renderer.setMaterial(null);
    manager.gc();
    expect(material.destroyed).toBe(true);
    expect(texture.destroyed).toBe(true);
  });

  it("finishes device restoration when a delivered texture is collected during its request", async () => {
    const { manager, model, geometry, positions } = await loadModel();
    const texture = await manager.load<Texture2D>("model.gltf?q=textures[0]");
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);

    const pending = Promise.withResolvers<XMLHttpRequest>();
    vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementationOnce(function (this: XMLHttpRequest) {
      pending.resolve(this);
    });
    const restored = restoreDevice(manager.engine);
    const xhr = await pending.promise;
    manager.gc();
    expect(texture.destroyed).toBe(true);
    xhr.send();
    await restored;
  });

  it("keeps a delivered texture readable when the model is canceled", async () => {
    const { manager, model } = await loadModel();
    const texture = await manager.load<Texture2D>("model.gltf?q=textures[0]");
    model.cancel();
    await expect(model).rejects.toBe("canceled");
    expectPixel(texture);
  });

  it.each(["single", "batch", "error callback"])("protects a late query from immediate GC (%s)", async (kind) => {
    const { manager, model, waitForTexture } = await loadModel();
    const texture = await waitForTexture();
    const url = "model.gltf?q=textures[0]";
    const query = kind === "batch" ? manager.load<Texture2D[]>([url]) : manager.load<Texture2D>(url);
    expect(texture.refCount).toBe(0);
    if (kind === "error callback") model.catch(() => manager.gc());
    model.cancel();
    if (kind !== "error callback") manager.gc();
    await expect(model).rejects.toBe("canceled");
    const result = await query;
    expect(Array.isArray(result) ? result[0] : result).toBe(texture);
    expectPixel(texture);
    manager.gc();
    expect(texture.destroyed).toBe(true);
  });

  it.each(["absent", "canceled"])("releases the parsed texture when the query is %s", async (state) => {
    const { manager, model, geometry, positions, waitForTexture } = await loadModel();
    if (state === "canceled") {
      const query = manager.load<Texture2D>("model.gltf?q=textures[0]");
      query.cancel();
      await expect(query).rejects.toBe("canceled");
    }
    const texture = await waitForTexture();
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);
    expect(texture.destroyed).toBe(true);
  });

  it.each(["early", "late", "deferred"])(
    "keeps a shared %s query live until both awaiting callers resume",
    async (timing) => {
      const { manager, model, waitForTexture } = await loadModel();
      if (timing === "late") await waitForTexture();
      if (timing === "deferred") model.catch(() => manager.gc());
      const url = "model.gltf?q=textures[0]";
      const preview = async () => {
        const texture = await manager.load<Texture2D>(url);
        model.cancel();
        if (timing !== "deferred") manager.gc();
        return texture;
      };
      const first = preview();
      if (timing === "deferred") await Promise.resolve();
      const second = await manager.load<Texture2D>(url);
      expectPixel(second);
      expect(await first).toBe(second);
      await expect(model).rejects.toBe("canceled");
      manager.gc();
      expect(second.destroyed).toBe(true);
    }
  );

  it.each(["single", "duplicate", "cached sibling"])(
    "keeps the last shared batch input live at handoff (%s)",
    async (kind) => {
      const pixels = Promise.withResolvers<void>();
      const { manager, model } = await loadModel(undefined, undefined, pixels.promise);
      if (kind === "cached sibling") await manager.load("normal.png");
      const url = "model.gltf?q=textures[0]";
      const paths = kind === "single" ? [url] : kind === "duplicate" ? [url, url] : ["normal.png", url];
      model.catch(() => manager.gc());
      const preview = async () => {
        const texture = await manager.load<Texture2D>(url);
        model.cancel();
        return texture;
      };
      const first = preview();
      pixels.resolve();
      const batch = await manager.load<Texture2D[]>(paths);
      const last = batch[batch.length - 1];
      expectPixel(last);
      expectPixel(batch[0], kind === "cached sibling" ? [0, 255, 0, 255] : undefined);
      expect(last).toBe(await first);
      await expect(model).rejects.toBe("canceled");
      manager.gc();
      for (const texture of batch) expect(texture.destroyed).toBe(true);
    }
  );

  async function expectSceneAfterRetry(manager: ResourceManager, cached: Material) {
    const retry = await manager.load<GLTFResource>("model.gltf");
    const scene = retry.instantiateSceneRoot();
    const material = scene.children[0].getComponent(MeshRenderer)!.getMaterial()!;
    expect(material).toBe(cached);
    expectPixel(material.shaderData.getTexture("material_BaseTexture") as Texture2D);
    scene.destroy();
  }

  it("keeps the remapped material usable in the scene instantiated after retry", async () => {
    const { manager, model, geometry, positions } = await loadModel("remapped");
    // Only the material requests the texture. The model itself waits for both the material and geometry.
    const cached = await vi.waitUntil(() => manager.getFromCache<Material>("surface.mat"));
    const texture = cached.shaderData.getTexture("material_BaseTexture") as Texture2D;
    expectPixel(texture);
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);
    expect(manager.getFromCache("model.gltf")).toBeNull();
    expect(manager.getFromCache("surface.mat")).toBe(cached);
    await expectSceneAfterRetry(manager, cached);
  });

  it("keeps a remapped material's first texture through GC while its second texture is loading", async () => {
    const pending = Promise.withResolvers<() => void>();
    const { manager, model, geometry, positions, waitForTexture } = await loadModel("remapped", pending.resolve);
    const loading = manager.load<Material>("surface.mat");
    const resume = await pending.promise;
    const embedded = await waitForTexture();
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);
    expect(manager.getFromCache("surface.mat")).toBeNull();
    manager.gc();

    resume();
    const material = await loading;
    const normal = material.shaderData.getTexture("material_NormalTexture") as Texture2D;
    expect(material.shaderData.getTexture("material_BaseTexture")).toBe(embedded);
    expectPixel(embedded);
    expectPixel(normal, [0, 255, 0, 255]);
    await expectSceneAfterRetry(manager, material);
    manager.gc();
    expect(material.destroyed).toBe(true);
    expect(embedded.destroyed).toBe(true);
    expect(normal.destroyed).toBe(true);
  });

  function loadTextureScene(manager: ResourceManager) {
    const scene = {
      version: "2.0",
      refs: [{ url: "model.gltf", key: "textures[0]" }, { url: "normal.png" }],
      scene: { rootEntities: [0], background: { mode: 0, color: [0, 0, 0, 1] } },
      entities: [{ name: "main", components: [0] }],
      components: [
        {
          type: "MeshRenderer",
          calls: [
            { target: ["shaderData"], method: "setTextureArray", args: ["renderer_maps", [{ $ref: 0 }, { $ref: 1 }]] }
          ]
        }
      ]
    };
    return manager.load<Scene>({ url: blobUrl(JSON.stringify(scene)), type: AssetType.Scene });
  }

  it.each(["batch", "scene", "material"])("protects the %s when a preview cancels a shared model", async (kind) => {
    const normal = Promise.withResolvers<() => void>();
    // Publish the embedded image after both consumers have subscribed and before the second image arrives.
    const { manager, model } = await loadModel(
      kind === "material" ? "remapped" : undefined,
      normal.resolve,
      normal.promise
    );
    const url = "model.gltf?q=textures[0]";
    const cleanup = model.catch(() => manager.gc());
    const preview = manager.load<Texture2D>(url).then((texture) => {
      model.cancel();
      expect(texture.refCount).toBe(0);
      return texture;
    });
    const loading =
      kind === "batch"
        ? manager.load<Texture2D[]>([url, "normal.png"])
        : kind === "scene"
          ? loadTextureScene(manager)
          : undefined;
    const resume = await normal.promise;
    const texture = await preview;
    await cleanup;
    resume();
    // For remapping, only the original model requested the material. Retry must reuse a valid cache entry.
    const result = loading ? await loading : await vi.waitUntil(() => manager.getFromCache<Material>("surface.mat"));
    if (result instanceof Material) {
      await expectSceneAfterRetry(manager, result);
    } else if (result instanceof Scene) {
      expect(result.rootEntities[0].getComponent(MeshRenderer)!.shaderData.getTextureArray("renderer_maps")![0]).toBe(
        texture
      );
      result.destroy();
    } else {
      expect(result[0]).toBe(texture);
    }
    expectPixel(texture);
    manager.gc();
    expect(texture.destroyed).toBe(true);
  });

  it.each(["batch", "scene"])("keeps a resolved texture through GC while the %s waits for another", async (kind) => {
    const pending = Promise.withResolvers<() => void>();
    const { manager, model, geometry, positions } = await loadModel(undefined, pending.resolve);
    const loading =
      kind === "batch"
        ? manager.load<Texture2D[]>(["model.gltf?q=textures[0]", "normal.png"])
        : loadTextureScene(manager);
    const resume = await pending.promise;
    await new Promise<void>((resolve) =>
      loading.onProgress((loaded) => {
        if (loaded === 1) resolve();
      })
    );
    geometry.reject(new Error(positions));
    await expect(model).rejects.toThrow(positions);
    manager.gc();

    resume();
    const result = await loading;
    const [embedded, normal] =
      result instanceof Scene
        ? (result.rootEntities[0]
            .getComponent(MeshRenderer)!
            .shaderData.getTextureArray("renderer_maps") as Texture2D[])
        : result;
    expectPixel(embedded);
    expectPixel(normal, [0, 255, 0, 255]);
    if (result instanceof Scene) result.destroy();
    manager.gc();
    expect(embedded.destroyed).toBe(true);
    expect(normal.destroyed).toBe(true);
  });

  it("restores a successful model and its remapped material's texture together", async () => {
    const { manager, model, geometry, pixels, positions } = await loadModel("remapped");
    geometry.resolve(new ArrayBuffer(12));
    const resource = await model;
    const texture = resource.textures![0];
    expect(resource.materials![0].shaderData.getTexture("material_BaseTexture")).toBe(texture);
    const open = vi.spyOn(XMLHttpRequest.prototype, "open");
    await restoreDevice(manager.engine);
    expect(open.mock.calls.map(([, url]) => url).sort()).toEqual([positions, pixels].sort());
    expectPixel(texture);
  });
});
