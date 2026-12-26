import {
  AssetPromise,
  AssetType,
  GLTFResource,
  Platform,
  SystemInfo,
  Texture2D,
  TextureCube,
  WebGLEngine
} from "@galacean/engine";
import "@galacean/engine-loader";
import { ImageDecoder } from "../../../packages/loader/src/ImageDecoder";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let engine: WebGLEngine;
let pngBytes: Uint8Array;
let jpegBytes: Uint8Array;
let webpBytes: Uint8Array;

async function encodeCanvas(type: string): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  canvas.getContext("2d")!.fillRect(0, 0, 1, 1);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), type));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Galacean binary texture: [MAGIC "GLCN"][totalLength u32][version u8][typeLen u16][type][nameLen u16][name]
 * padded to 4 bytes, then [url str][mipmap][filterMode][anisoLevel][wrapU][wrapV][format][size...][isSRGB]
 * [u32 size × n][image bytes × n].
 */
function encodeGalaceanTexture(type: "Texture2D" | "TextureCube", images: Uint8Array[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const typeBytes = encoder.encode(type);
  const nameBytes = encoder.encode("texture");
  const headerLength = (4 + 4 + 1 + 2 + typeBytes.length + 2 + nameBytes.length + 3) & ~3;
  // url(empty) + mipmap, filterMode, anisoLevel, wrapU, wrapV, format
  const sizeBytes = type === "Texture2D" ? 4 : 2; // width + height, or faceSize
  const imagesLength = images.reduce((sum, image) => sum + image.length, 0);
  const dataLength = 2 + 6 + sizeBytes + 1 + 4 * images.length + imagesLength;
  const buffer = new ArrayBuffer(headerLength + dataLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint32(0, 0x4e434c47, true);
  view.setUint32(4, buffer.byteLength, true);
  view.setUint8(8, 1);
  view.setUint16(9, typeBytes.length, true);
  bytes.set(typeBytes, 11);
  view.setUint16(11 + typeBytes.length, nameBytes.length, true);
  bytes.set(nameBytes, 13 + typeBytes.length);

  let p = headerLength;
  view.setUint16(p, 0, true);
  p += 2;
  bytes.set([0, 1, 1, 0, 0, 1], p); // no mipmap, bilinear, aniso 1, clamp, clamp, R8G8B8A8
  p += 6;
  view.setUint16(p, 1, true);
  if (type === "Texture2D") view.setUint16(p + 2, 1, true);
  p += sizeBytes;
  view.setUint8(p, 1);
  p += 1;
  for (const image of images) {
    view.setUint32(p, image.length, true);
    p += 4;
  }
  for (const image of images) {
    bytes.set(image, p);
    p += image.length;
  }
  return buffer;
}

function spyObjectUrlTypes(): string[] {
  const types: string[] = [];
  const createObjectURL = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
    types.push((object as Blob).type);
    return createObjectURL(object);
  });
  return types;
}

function mockRequest(buffer: ArrayBuffer) {
  return vi.spyOn(engine.resourceManager, "_requestByRemoteUrl").mockReturnValue(AssetPromise.resolve(buffer));
}

beforeAll(async () => {
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  pngBytes = await encodeCanvas("image/png");
  jpegBytes = await encodeCanvas("image/jpeg");
  webpBytes = await encodeCanvas("image/webp");
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  engine.destroy();
});

describe("ImageDecoder", () => {
  it("decodes supported image formats with the detected MIME type", async () => {
    const types = spyObjectUrlTypes();
    for (const data of [pngBytes, jpegBytes, webpBytes, pngBytes.buffer as ArrayBuffer]) {
      const image = await ImageDecoder._decode(data, "image-decoder/supported");
      expect(image.naturalWidth).toBe(1);
      expect(image.naturalHeight).toBe(1);
    }
    expect(types).toEqual(["image/png", "image/jpeg", "image/webp", "image/png"]);
  });

  it("rejects unknown or truncated image data without declaring a MIME type", async () => {
    const types = spyObjectUrlTypes();
    for (const data of [new Uint8Array([1, 2, 3, 4]), new Uint8Array([0x89, 0x50]), new Uint8Array(0)]) {
      await expect(ImageDecoder._decode(data, "image-decoder/invalid")).rejects.toThrow("failed to decode texture");
    }
    expect(types).toEqual(["", "", ""]);
  });

  it("decodes the view, not the start of its underlying buffer", async () => {
    const types = spyObjectUrlTypes();
    const backing = new Uint8Array(8 + pngBytes.length);
    backing.set(jpegBytes.subarray(0, 8), 0);
    backing.set(pngBytes, 8);
    const image = await ImageDecoder._decode(backing.subarray(8), "image-decoder/view");
    expect(image.naturalWidth).toBe(1);
    expect(image.naturalHeight).toBe(1);
    expect(types).toEqual(["image/png"]);
  });

  it("decodes a PNG texture through a typed blob", async () => {
    const types = spyObjectUrlTypes();
    mockRequest(pngBytes.slice().buffer);
    const texture = await engine.resourceManager.load<Texture2D>({
      url: "image-decoder/png.png",
      type: AssetType.Texture
    });
    expect(texture.width).toBe(1);
    expect(types).toEqual(["image/png"]);
  });

  it("decodes a JPEG texture through a typed blob", async () => {
    const types = spyObjectUrlTypes();
    mockRequest(jpegBytes.slice().buffer);
    await engine.resourceManager.load<Texture2D>({ url: "image-decoder/jpeg.jpg", type: AssetType.Texture });
    expect(types).toEqual(["image/jpeg"]);
  });

  it("decodes a Galacean binary Texture2D through a typed blob", async () => {
    const types = spyObjectUrlTypes();
    mockRequest(encodeGalaceanTexture("Texture2D", [pngBytes]));
    const texture = await engine.resourceManager.load<Texture2D>({
      url: "image-decoder/2d.tex",
      type: AssetType.Texture
    });
    expect(texture).toBeInstanceOf(Texture2D);
    expect(types).toEqual(["image/png"]);
  });

  it("decodes every face of a Galacean binary TextureCube through a typed blob", async () => {
    const types = spyObjectUrlTypes();
    mockRequest(encodeGalaceanTexture("TextureCube", [pngBytes, pngBytes, pngBytes, jpegBytes, jpegBytes, jpegBytes]));
    const texture = await engine.resourceManager.load<TextureCube>({
      url: "image-decoder/cube.tex",
      type: AssetType.Texture
    });
    expect(texture).toBeInstanceOf(TextureCube);
    expect(types.sort()).toEqual(["image/jpeg", "image/jpeg", "image/jpeg", "image/png", "image/png", "image/png"]);
  });

  it("rejects a Galacean binary Texture2D whose image cannot be decoded with a descriptive error", async () => {
    mockRequest(encodeGalaceanTexture("Texture2D", [new Uint8Array([1, 2, 3])]));
    await expect(
      engine.resourceManager.load<Texture2D>({ url: "image-decoder/broken.tex", type: AssetType.Texture })
    ).rejects.toThrow("failed to decode texture");
  });

  it("loads an embedded glTF image without requesting a URI-less meshopt fallback buffer", async () => {
    const pixels = new Uint8Array(4 + pngBytes.length);
    pixels.set(pngBytes, 4);
    const glTF = {
      asset: { version: "2.0" },
      extensionsUsed: ["EXT_meshopt_compression"],
      extensionsRequired: ["EXT_meshopt_compression"],
      buffers: [
        { byteLength: 32, extensions: { EXT_meshopt_compression: { fallback: true } } },
        { uri: "pixels.bin", byteLength: pixels.byteLength }
      ],
      bufferViews: [{ buffer: 1, byteOffset: 4, byteLength: pngBytes.length }],
      images: [{ bufferView: 0, mimeType: "image/png" }],
      textures: [{ source: 0 }, { source: 0 }]
    };
    const request = mockRequest(pixels.buffer).mockReturnValueOnce(
      AssetPromise.resolve(new TextEncoder().encode(JSON.stringify(glTF)).buffer)
    );
    const url = "image-decoder/embedded.gltf";
    const resource = await engine.resourceManager.load<GLTFResource>(url);
    try {
      expect(request.mock.calls.map(([path]) => path)).toEqual([url, "image-decoder/pixels.bin"]);
      expect(resource.textures?.map((texture) => texture.width)).toEqual([1, 1]);
    } finally {
      resource.destroy();
    }
  });

  it.each([
    ["base", 1],
    ["indices", 2],
    ["values", 3]
  ] as const)("rejects a missing sparse %s buffer alongside an embedded image", async (_, missing) => {
    const buffers = [pngBytes, new Float32Array(3), new Uint8Array([0]), new Float32Array([1, 2, 3])].map((bytes) => ({
      uri: URL.createObjectURL(new Blob([bytes])),
      byteLength: bytes.byteLength
    }));
    const glTF = {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
      buffers,
      bufferViews: buffers.map(({ byteLength }, buffer) => ({ buffer, byteLength })),
      images: [{ bufferView: 0, mimeType: "image/png" }],
      textures: [{ source: 0 }],
      accessors: [
        {
          type: "VEC3",
          componentType: 5126,
          count: 1,
          min: [1, 2, 3],
          max: [1, 2, 3],
          bufferView: 1,
          sparse: { count: 1, indices: { bufferView: 2, componentType: 5121 }, values: { bufferView: 3 } }
        }
      ]
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(glTF)]));
    const missingUrl = buffers[missing].uri;
    URL.revokeObjectURL(missingUrl);
    try {
      const manager = engine.resourceManager;
      const load = manager.load<GLTFResource>({ url, type: AssetType.GLTF }).then((resource) => resource.url);
      await expect(load).rejects.toThrow(missingUrl);
      expect(manager.getFromCache(url)).toBeNull();
    } finally {
      URL.revokeObjectURL(url);
      for (const { uri } of buffers) URL.revokeObjectURL(uri);
    }
  });

  function encodeGLBTexture(image: Uint8Array, mimeType = "image/png", holdMaterial = false): ArrayBuffer {
    const byteOffset = 4;
    const binLength = (byteOffset + image.byteLength + 3) & ~3;
    const json = new TextEncoder().encode(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ byteLength: binLength }],
        bufferViews: [{ buffer: 0, byteOffset, byteLength: image.byteLength }],
        images: [{ bufferView: 0, mimeType }],
        textures: [{ source: 0 }],
        extensionsUsed: holdMaterial ? ["GALACEAN_materials_remap"] : undefined,
        materials: holdMaterial ? [{ extensions: { GALACEAN_materials_remap: { url: "wait.mat" } } }] : undefined
      })
    );
    const jsonLength = (json.byteLength + 3) & ~3;
    const buffer = new ArrayBuffer(12 + 8 + jsonLength + 8 + binLength);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, buffer.byteLength, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    bytes.fill(0x20, 20, 20 + jsonLength);
    bytes.set(json, 20);
    const binOffset = 20 + jsonLength;
    view.setUint32(binOffset, binLength, true);
    view.setUint32(binOffset + 4, 0x004e4942, true);
    bytes.set(image, binOffset + 8 + byteOffset);
    return buffer;
  }

  it("restores a delivered texture from its BIN and view offsets after GLB cancellation", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    const manager = localEngine.resourceManager;
    const url = URL.createObjectURL(new Blob([encodeGLBTexture(pngBytes, "image/png", true)]));
    const hold = vi.spyOn(manager, "getResourceByRef").mockReturnValue(new AssetPromise(() => {}));
    try {
      const model = manager.load<GLTFResource>({ url, type: AssetType.GLTF });
      const texture = await manager.load<Texture2D>({ url: url + "?q=textures[0]", type: AssetType.GLTF });
      model.cancel();
      await expect(model).rejects.toBe("canceled");
      expect(texture.destroyed).toBe(false);
      const upload = vi.spyOn(texture, "setImageSource");
      await manager._restoreResourcesContent();
      expect(upload).toHaveBeenCalledOnce();
    } finally {
      hold.mockRestore();
      localEngine.destroy();
      URL.revokeObjectURL(url);
    }
  });

  it("loads and restores a GLB bufferView texture through ImageDecoder and propagates decode errors", async () => {
    const localEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    try {
      const glb = encodeGLBTexture(pngBytes);
      const dataUrl = `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...new Uint8Array(glb)))}`;
      const resource = await localEngine.resourceManager.load<GLTFResource>({ url: dataUrl, type: AssetType.GLTF });
      expect(resource.textures?.[0].width).toBe(1);
      expect(resource.textures?.[0].height).toBe(1);
      await localEngine.resourceManager._restoreResourcesContent();
      expect(resource.textures?.[0].width).toBe(1);

      const brokenGlb = encodeGLBTexture(new Uint8Array([1, 2, 3, 4]));
      const brokenUrl = `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...new Uint8Array(brokenGlb)))}`;
      await expect(
        localEngine.resourceManager.load<GLTFResource>({ url: brokenUrl, type: AssetType.GLTF })
      ).rejects.toThrow("failed to decode texture");
    } finally {
      localEngine.destroy();
    }
  });

  it("defers image completion by one animation frame only on iOS when requestAnimationFrame exists", async () => {
    const originalPlatform = SystemInfo.platform;
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
    SystemInfo.platform = Platform.IPhone;
    try {
      const image = await ImageDecoder._decode(pngBytes, "image-decoder/ios.png", "image/png");
      expect(image.naturalWidth).toBe(1);
      expect(rafSpy).toHaveBeenCalledOnce();
    } finally {
      SystemInfo.platform = originalPlatform;
    }
  });
});
