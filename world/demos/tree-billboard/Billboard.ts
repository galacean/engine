import { makeCardMesh } from "./CardMesh";
import { BILLBOARD_ATLAS_AXIS, BILLBOARD_VERTICAL_VIEWS, BILLBOARD_VIEWS, billboardDirection } from "./BillboardViews";
import {
  Camera,
  Engine,
  Entity,
  Material,
  MeshRenderer,
  RenderTarget,
  Shader,
  Texture2D,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import {
  createTreeCapture,
  initializeTreeLighting,
  registerTreeLightingIncludes,
  setTreeColors,
  setTreeCaptureUsage
} from "./TreeCapture";
import { mipmappedTextureBytes } from "./TextureMemory";
import {
  captureTextureBytes,
  captureTextureInfo,
  captureTexturePixels,
  compressCaptureTexture
} from "./CaptureCompression";
import program from "./Billboard.glsl?raw";
import type { TreeColors } from "./TreeColors";

const columns = BILLBOARD_ATLAS_AXIS,
  rows = BILLBOARD_ATLAS_AXIS;

export function billboardTextureMemory(tile: number, color?: Texture2D, normalData?: Texture2D) {
  const width = tile * columns,
    height = tile * rows;
  const colorBytes = captureTextureBytes(width, height, color);
  const normalDataBytes = captureTextureBytes(width, height, normalData);
  const compression = captureTextureInfo(color);
  const surfaceCompression = captureTextureInfo(normalData);
  const leafBytes = mipmappedTextureBytes(width, height, 1);
  return {
    tile,
    width,
    height,
    colorFormat: compression ? `KTX2/UASTC → ${compression.gpuFormat}` : "RGBA8",
    compression,
    surfaceCompression,
    normalDataFormat: surfaceCompression ? `KTX2/UASTC → ${surfaceCompression.gpuFormat} (linear)` : "RGBA8",
    normalDataChannels: "RG normal; B canopy visibility; A capture depth",
    leafFormat: "R8",
    leafBytes,
    colorBytes,
    normalDataBytes,
    totalBytes: colorBytes + normalDataBytes + leafBytes
  };
}

export function createBillboardMaterial(engine: Engine, centerY: number, towardSun: Vector3, instanced = false) {
  registerTreeLightingIncludes();
  const name = "TreeLab/LitBillboard";
  const shader =
    Shader.find(name) ??
    Shader.create(`Shader "${name}" { SubShader "Default" {
    ${["Forward", "ShadowCaster"]
      .map(
        (stage) => `Pass "${stage}" {
      Tags { pipelineStage = "${stage}" }
      DepthState = { WriteEnabled = true; }
      RasterState = { CullMode = CullMode.Back; }
      RenderQueueType = AlphaTest;
      VertexShader = vert;
      FragmentShader = frag;
      ${stage === "ShadowCaster" ? "#define BILLBOARD_SHADOW" : ""}
      ${program}
    }`
      )
      .join("\n")}
  } }`);
  const material = new Material(engine, shader);
  initializeTreeLighting(material, centerY);
  material.shaderData.setVector3("material_Center", new Vector3(0, centerY, 0));
  material.shaderData.setVector3("material_Sun", towardSun);
  if (instanced) material.shaderData.enableMacro("BILLBOARD_FOREST");
  return material;
}

export type BillboardAtlas = ReturnType<typeof bakeTreeAtlas>;
export async function compressBillboardAtlas(atlas: BillboardAtlas) {
  const source = atlas.color;
  atlas.color = await compressCaptureTexture(source);
  if (source !== atlas.color) source.destroy();
  Object.assign(atlas, billboardTextureMemory(atlas.tile, atlas.color, atlas.normalData));
  return captureTextureInfo(atlas.color);
}

export async function compressBillboardSurface(atlas: BillboardAtlas) {
  const source = atlas.normalData;
  atlas.normalData = await compressCaptureTexture(source);
  if (source !== atlas.normalData) source.destroy();
  Object.assign(atlas, billboardTextureMemory(atlas.tile, atlas.color, atlas.normalData));
  return captureTextureInfo(atlas.normalData);
}

export function bindBillboardAtlas(material: Material, atlas: BillboardAtlas, side: number) {
  material.shaderData.setTexture("material_ColorAtlas", atlas.color);
  material.shaderData.setTexture("material_NormalDataAtlas", atlas.normalData);
  material.shaderData.setTexture("material_LeafAtlas", atlas.leaf);
  material.shaderData.setVector4("material_Atlas", new Vector4(columns, rows, atlas.tile, side));
}

/** Eight upright captures plus a top capture, selected by a single camera-facing card. */
export function bakeTreeAtlas(
  engine: Engine,
  owner: Entity,
  camera: Camera,
  side: number,
  centerY: number,
  resolution: number,
  material: Material,
  draw: () => void
) {
  const center = new Vector3(0, centerY, 0);
  function texture(srgb: boolean, format = TextureFormat.R8G8B8A8_UNorm) {
    const value = new Texture2D(engine, resolution * columns, resolution * rows, format, true, srgb);
    value.filterMode = TextureFilterMode.Trilinear;
    value.wrapModeU = value.wrapModeV = TextureWrapMode.Clamp;
    return value;
  }
  const color = texture(true),
    normalData = texture(false),
    leaf = texture(false, TextureFormat.R8_UNorm);
  const target = new RenderTarget(engine, color.width, color.height, [color, normalData, leaf], TextureFormat.Depth16);
  target.autoGenerateMipmaps = false;
  const scene = camera.entity.scene!;
  const background = scene.background.solidColor.clone();
  const lastPos = camera.entity.transform.position.clone();
  const lastRot = camera.entity.transform.rotationQuaternion.clone();
  const previousTarget = camera.renderTarget;
  const viewport = camera.viewport.clone();
  const ortho = camera.isOrthographic;
  const orthoSize = camera.orthographicSize;
  const restoreMaterials = createTreeCapture(owner, material)();
  camera.shaderData.setVector4("camera_CaptureCenterSize", new Vector4(0, centerY, 0, side));
  camera.shaderData.setFloat("camera_CaptureDisplay", 0);
  let succeeded = false;
  try {
    scene.background.solidColor.set(0, 0, 0, 0);
    camera.renderTarget = target;
    camera.isOrthographic = true;
    camera.orthographicSize = side / 2;
    camera.aspectRatio = 1;
    for (let i = 0; i < BILLBOARD_VIEWS; i++) {
      const direction = new Vector3(...billboardDirection(i));
      camera.viewport.set((i % columns) / columns, Math.floor(i / columns) / rows, 1 / columns, 1 / rows);
      camera.entity.transform.setPosition(
        direction.x * side * 2,
        centerY + direction.y * side * 2,
        direction.z * side * 2
      );
      camera.entity.transform.lookAt(
        center,
        i === BILLBOARD_VERTICAL_VIEWS ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)
      );
      camera.shaderData.setVector3("camera_CaptureDirection", direction);
      draw();
    }
    color.generateMipmaps();
    normalData.generateMipmaps();
    leaf.generateMipmaps();
    succeeded = true;
    return { color, normalData, leaf, ...billboardTextureMemory(resolution) };
  } finally {
    restoreMaterials();
    camera.renderTarget = previousTarget;
    camera.viewport.copyFrom(viewport);
    camera.resetAspectRatio();
    camera.orthographicSize = orthoSize;
    camera.isOrthographic = ortho;
    camera.entity.transform.position = lastPos;
    camera.entity.transform.rotationQuaternion = lastRot;
    scene.background.solidColor.copyFrom(background);
    target.destroy();
    if (!succeeded) {
      color.destroy();
      normalData.destroy();
      leaf.destroy();
    }
  }
}

export function createBillboard(
  engine: WebGLEngine,
  owner: Entity,
  camera: Camera,
  size: number,
  centerY: number,
  towardSun: Vector3
) {
  const side = size * 1.12;
  const entity = owner.createChild("Lit billboard");
  entity.transform.setPosition(0, centerY, 0);
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = makeCardMesh(engine, side);
  renderer.castShadows = renderer.receiveShadows = true;
  const material = createBillboardMaterial(engine, centerY, towardSun);
  renderer.setMaterial(material);
  entity.isActive = false;
  let atlas: BillboardAtlas | undefined;
  return {
    textureMemory(tile = atlas?.tile ?? 128) {
      return billboardTextureMemory(tile, atlas?.color, atlas?.normalData);
    },
    async compressColor() {
      if (!atlas) return;
      const result = await compressBillboardAtlas(atlas);
      bindBillboardAtlas(material, atlas, side);
      return result;
    },
    async compressSurface() {
      if (!atlas) return;
      const result = await compressBillboardSurface(atlas);
      bindBillboardAtlas(material, atlas, side);
      return result;
    },
    previewAtlas(canvas: HTMLCanvasElement) {
      if (!atlas) return;
      const pixels = captureTexturePixels(atlas.color);
      canvas.width = atlas.color.width;
      canvas.height = atlas.color.height;
      canvas
        .getContext("2d")!
        .putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), canvas.width, canvas.height), 0, 0);
    },
    show(visible: boolean) {
      entity.isActive = visible;
    },
    setColors(colors: TreeColors) {
      setTreeColors(material, colors);
    },
    setOptions(value: number, normals: boolean, depth: boolean) {
      material.shaderData.setFloat("material_Display", value);
      setTreeCaptureUsage(material, normals, depth);
    },
    bake(resolution: number, draw: () => void) {
      const next = bakeTreeAtlas(engine, owner, camera, side, centerY, resolution, material, draw);
      bindBillboardAtlas(material, next, side);
      atlas?.color.destroy();
      atlas?.normalData.destroy();
      atlas?.leaf.destroy();
      atlas = next;
    }
  };
}
