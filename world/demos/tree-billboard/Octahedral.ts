import {
  type Camera,
  type Entity,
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
  type WebGLEngine
} from "@galacean/engine";
import { makeCardMesh } from "./CardMesh";
import {
  captureDirection,
  captureTile,
  isCaptureView,
  neighboringViews,
  octahedralGridSize,
  octahedralLayout,
  OCTAHEDRAL_AXIS,
  type ViewWeight
} from "./OctahedralViews";
import { mipmappedTextureBytes } from "./TextureMemory";
import {
  captureTextureBytes,
  captureTextureInfo,
  captureTexturePixels,
  compressCaptureTexture
} from "./CaptureCompression";
import program from "./Octahedral.glsl?raw";
import {
  createTreeCapture,
  initializeTreeLighting,
  registerTreeLightingIncludes,
  setTreeColors,
  setTreeCaptureUsage
} from "./TreeCapture";
import type { TreeColors } from "./TreeColors";

export type CaptureDisplay = "appearance" | "normals" | "depth";
const displayValue = { appearance: 0, normals: 1, depth: 2 };
function cardShader() {
  const name = "TreeLab/Octahedral";
  registerTreeLightingIncludes();
  return (
    Shader.find(name) ??
    Shader.create(`Shader "${name}" { SubShader "Default" {
    ${["Forward", "ShadowCaster"]
      .map(
        (stage) => `Pass "${stage}" {
      Tags { pipelineStage = "${stage}" }
      DepthState = { WriteEnabled = true; }
      RasterState = { CullMode = CullMode.Off; }
      RenderQueueType = AlphaTest;
      VertexShader = vert;
      FragmentShader = frag;
      ${stage === "ShadowCaster" ? "#define OCTAHEDRAL_SHADOW" : ""}
      ${program}
    }`
      )
      .join("\n")}
  } }`)
  );
}

export function createOctahedral(
  engine: WebGLEngine,
  owner: Entity,
  camera: Camera,
  size: number,
  centerY: number,
  towardSun: Vector3,
  floatCapture: boolean,
  instanced = false
) {
  const side = size * 1.12;
  const center = new Vector3(0, centerY, 0);
  const entity = owner.createChild("Three-view hemispherical impostor");
  entity.transform.setPosition(0, centerY, 0);
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = makeCardMesh(engine, side);
  renderer.castShadows = true;
  renderer.receiveShadows = true;
  const material = new Material(engine, cardShader());
  if (instanced) {
    renderer.shaderData.enableMacro("RENDERER_PROCEDURAL_TREE_GPU_VARIATION");
    material.shaderData.enableMacro("OCTAHEDRAL_FOREST");
  }
  renderer.setMaterial(material);
  entity.isActive = false;
  const data = material.shaderData;
  initializeTreeLighting(material, centerY);
  const useCaptureMaterials = createTreeCapture(owner, material);
  data.setVector3("material_Center", center);
  data.setVector3("material_Sun", towardSun);
  const atlasSettings = new Vector4(OCTAHEDRAL_AXIS, 128, side, 1);
  data.setVector4("material_Atlas", atlasSettings);
  camera.shaderData.setVector4("camera_CaptureCenterSize", new Vector4(0, centerY, 0, side));
  const facing = new Vector3();
  let color: Texture2D | undefined;
  let normalDepth: Texture2D | undefined;
  let leaf: Texture2D | undefined;
  let display: CaptureDisplay = "appearance";
  let blend = true;
  let views: readonly ViewWeight[] = [];

  function bindViews(prefix: string, direction: Vector3) {
    const frames = neighboringViews([direction.x, direction.y, direction.z], atlasSettings.x);
    const nearest = frames.reduce((a, b) => (a[2] >= b[2] ? a : b));
    return frames.map(([x, y, weight], i): ViewWeight => {
      const contribution = blend ? weight : x === nearest[0] && y === nearest[1] ? 1 : 0;
      data.setVector3(`${prefix}${i}`, new Vector3(x, y, contribution));
      return [x, y, contribution];
    });
  }

  function update() {
    Vector3.subtract(camera.entity.transform.worldPosition, center, facing);
    facing.normalize();
    data.setVector3("material_Facing", facing);
    data.setFloat("material_Display", displayValue[display]);
    views = bindViews("material_View", facing);
    bindViews("material_ShadowView", towardSun);
    camera.shaderData.setVector3("camera_CaptureDirection", facing);
    camera.shaderData.setFloat("camera_CaptureDisplay", displayValue[display]);
  }

  function texture(tile: number, axis: number, format: TextureFormat, srgb: boolean) {
    const { columns, rows } = octahedralLayout(axis);
    const result = new Texture2D(engine, tile * columns, tile * rows, format, true, srgb);
    result.filterMode = TextureFilterMode.Trilinear;
    result.wrapModeU = result.wrapModeV = TextureWrapMode.Clamp;
    return result;
  }

  function textureMemory(tile = atlasSettings.y) {
    const gridSize = atlasSettings.x;
    const { columns, rows, views } = octahedralLayout(gridSize);
    const width = tile * columns;
    const height = tile * rows;
    const colorBytes = captureTextureBytes(width, height, color);
    const compression = captureTextureInfo(color);
    const surfaceCompression = captureTextureInfo(normalDepth);
    const normalDepthBytes = captureTextureBytes(width, height, normalDepth, floatCapture ? 8 : 4);
    const leafBytes = mipmappedTextureBytes(width, height, 1);
    return {
      tile,
      gridSize,
      views,
      columns,
      rows,
      width,
      height,
      colorFormat: compression ? `KTX2/UASTC → ${compression.gpuFormat}` : "RGBA8",
      compression,
      surfaceCompression,
      normalDepthFormat: surfaceCompression
        ? `KTX2/UASTC → ${surfaceCompression.gpuFormat} (linear)`
        : floatCapture
          ? "RGBA16F"
          : "RGBA8",
      normalDepthChannels: "RG octahedral normal; B canopy visibility; A depth",
      leafFormat: "R8",
      leafBytes,
      colorBytes,
      normalDepthBytes,
      totalBytes: colorBytes + normalDepthBytes + leafBytes
    };
  }

  return {
    renderer,
    textures() {
      return [color, normalDepth, leaf].filter((texture): texture is Texture2D => !!texture);
    },
    views() {
      return views;
    },
    memoryBytes(tile: number) {
      return textureMemory(tile).totalBytes;
    },
    textureMemory,
    async compressColor() {
      if (!color) return;
      const source = color;
      color = await compressCaptureTexture(source);
      data.setTexture("material_ColorAtlas", color);
      if (source !== color) source.destroy();
      return captureTextureInfo(color);
    },
    async compressSurface() {
      if (!normalDepth) return;
      const source = normalDepth;
      normalDepth = await compressCaptureTexture(source);
      data.setTexture("material_NormalDepthAtlas", normalDepth);
      if (source !== normalDepth) source.destroy();
      return captureTextureInfo(normalDepth);
    },
    setSunDirection(direction: Vector3) {
      data.setVector3("material_Sun", direction);
    },
    setColors(colors: TreeColors) {
      setTreeColors(material, colors);
    },
    setOptions(nextDisplay: CaptureDisplay, blending: boolean, depthCorrection: boolean, normals = true) {
      display = nextDisplay;
      blend = blending;
      setTreeCaptureUsage(material, normals, depthCorrection);
      atlasSettings.w = depthCorrection ? 1 : 0;
      data.setVector4("material_Atlas", atlasSettings);
      update();
    },
    show(visible: boolean) {
      entity.isActive = visible;
      update();
    },
    update,
    drawMeshDiagnostic(draw: () => void) {
      const restoreMaterials = useCaptureMaterials();
      try {
        draw();
      } finally {
        restoreMaterials();
      }
    },
    bake(tile: number, draw: () => void, grid = atlasSettings.x) {
      const axis = octahedralGridSize(grid);
      const { columns, rows } = octahedralLayout(axis);
      const limit = engine._hardwareRenderer.capability.maxTextureSize;
      if (tile * axis > limit)
        throw new RangeError(`${tile * axis} px atlas exceeds this device's ${limit} px texture limit.`);
      const nextColor = texture(tile, axis, TextureFormat.R8G8B8A8_UNorm, true);
      const nextData = texture(
        tile,
        axis,
        floatCapture ? TextureFormat.R16G16B16A16_SFloat : TextureFormat.R8G8B8A8_UNorm,
        false
      );
      const nextLeaf = texture(tile, axis, TextureFormat.R8_UNorm, false);
      const target = new RenderTarget(
        engine,
        nextColor.width,
        nextColor.height,
        [nextColor, nextData, nextLeaf],
        TextureFormat.Depth24
      );
      target.autoGenerateMipmaps = false;
      const scene = camera.entity.scene!;
      const background = scene.background.solidColor.clone();
      const position = camera.entity.transform.position.clone();
      const rotation = camera.entity.transform.rotationQuaternion.clone();
      const previousTarget = camera.renderTarget;
      const viewport = camera.viewport.clone();
      const orthographic = camera.isOrthographic;
      const orthoSize = camera.orthographicSize;
      const restoreMaterials = useCaptureMaterials();
      let succeeded = false;
      try {
        scene.background.solidColor.set(0, 0, 0, 0);
        camera.renderTarget = target;
        camera.isOrthographic = true;
        camera.orthographicSize = side / 2;
        camera.aspectRatio = 1;
        camera.shaderData.setFloat("camera_CaptureDisplay", 0);
        for (let y = 0; y < axis; y++) {
          for (let x = 0; x < axis; x++) {
            if (!isCaptureView(x, y, axis)) continue;
            const direction = new Vector3(...captureDirection(x, y, axis));
            const [column, row] = captureTile(x, y, axis);
            camera.viewport.set(column / columns, row / rows, 1 / columns, 1 / rows);
            camera.entity.transform.setPosition(
              direction.x * side * 2,
              centerY + direction.y * side * 2,
              direction.z * side * 2
            );
            camera.entity.transform.lookAt(
              center,
              Math.abs(direction.y) > 0.999 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)
            );
            camera.shaderData.setVector3("camera_CaptureDirection", direction);
            draw();
          }
        }
        nextColor.generateMipmaps();
        nextData.generateMipmaps();
        nextLeaf.generateMipmaps();
        data.setTexture("material_ColorAtlas", nextColor);
        data.setTexture("material_NormalDepthAtlas", nextData);
        data.setTexture("material_LeafAtlas", nextLeaf);
        color?.destroy();
        normalDepth?.destroy();
        leaf?.destroy();
        color = nextColor;
        normalDepth = nextData;
        leaf = nextLeaf;
        atlasSettings.x = axis;
        atlasSettings.y = tile;
        data.setVector4("material_Atlas", atlasSettings);
        succeeded = true;
      } finally {
        restoreMaterials();
        camera.renderTarget = previousTarget;
        camera.viewport.copyFrom(viewport);
        camera.resetAspectRatio();
        camera.orthographicSize = orthoSize;
        camera.isOrthographic = orthographic;
        camera.entity.transform.position = position;
        camera.entity.transform.rotationQuaternion = rotation;
        scene.background.solidColor.copyFrom(background);
        target.destroy();
        if (!succeeded) {
          nextColor.destroy();
          nextData.destroy();
          nextLeaf.destroy();
        }
        update();
      }
    },
    previewAtlas(canvas: HTMLCanvasElement, mode: CaptureDisplay) {
      if (!color || !normalDepth) return;
      const pixels = captureTexturePixels(color);
      if (mode !== "appearance") {
        const values = floatCapture ? new Float32Array(pixels.length) : captureTexturePixels(normalDepth);
        if (floatCapture) normalDepth.getPixelBuffer(values);
        const scale = floatCapture ? 1 : 1 / 255;
        for (let i = 0; i < pixels.length; i += 4) {
          if (mode === "depth") {
            pixels.fill(Math.round(values[i + 3] * scale * 255), i, i + 3);
          } else {
            let x = values[i] * scale * 2 - 1,
              y = values[i + 1] * scale * 2 - 1;
            const z = 1 - Math.abs(x) - Math.abs(y),
              t = Math.max(-z, 0);
            x -= (x >= 0 ? 1 : -1) * t;
            y -= (y >= 0 ? 1 : -1) * t;
            const length = Math.hypot(x, y, z);
            [x, y, z].forEach((v, c) => {
              pixels[i + c] = Math.round(((v / length) * 0.5 + 0.5) * 255);
            });
          }
        }
      }
      canvas.width = color.width;
      canvas.height = color.height;
      canvas
        .getContext("2d")!
        .putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), color.width, color.height), 0, 0);
    }
  };
}
