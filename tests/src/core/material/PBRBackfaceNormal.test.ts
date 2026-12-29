import {
  AntiAliasing,
  Camera,
  DirectLight,
  Engine,
  Entity,
  MeshRenderer,
  ModelMesh,
  PBRMaterial,
  RenderFace,
  RenderTarget,
  Texture2D,
  TextureCube,
  TextureCubeFace,
  TextureFilterMode,
  TextureFormat,
  TextureWrapMode,
  Vector2,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const RT_SIZE = 32;
const CENTER = RT_SIZE / 2;

type MeshLayout = "normalAndTangent" | "normalOnly" | "noNormal";

function createQuadMesh(engine: Engine, layout: MeshLayout): ModelMesh {
  const mesh = new ModelMesh(engine);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  mesh.setPositions([new Vector3(-1, 1, 0), new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(1, 1, 0)]);
  if (layout !== "noNormal") {
    mesh.setNormals([new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1)]);
  }
  mesh.setUVs([new Vector2(0, 0), new Vector2(0, 1), new Vector2(1, 1), new Vector2(1, 0)]);
  mesh.setIndices(indices);
  if (layout === "normalAndTangent") {
    mesh.calculateTangents();
  }
  mesh.uploadData(true);
  mesh.addSubMesh(0, indices.length);
  return mesh;
}

function createNormalTexture(engine: Engine, nx: number, ny: number, nz: number): Texture2D {
  const len = Math.hypot(nx, ny, nz);
  const r = Math.round(((nx / len) * 0.5 + 0.5) * 255);
  const g = Math.round(((ny / len) * 0.5 + 0.5) * 255);
  const b = Math.round(((nz / len) * 0.5 + 0.5) * 255);
  const tex = new Texture2D(engine, 2, 2, TextureFormat.R8G8B8A8_UNorm, false, false);
  tex.filterMode = TextureFilterMode.Point;
  tex.wrapModeU = tex.wrapModeV = TextureWrapMode.Clamp;
  tex.setPixelBuffer(new Uint8Array([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]));
  return tex;
}

describe("FragmentPBR backface normal and derivative TBN", () => {
  let engine: WebGLEngine;
  let camera: Camera;
  let lightEntity: Entity;
  let quadEntity: Entity;
  let renderer: MeshRenderer;
  let colorTex2D: Texture2D;
  let rt2D: RenderTarget;
  let colorTexCube: TextureCube;
  let rtCube: RenderTarget;
  let meshes: Record<MeshLayout, ModelMesh>;
  let pbr: PBRMaterial;
  let normalMap: Texture2D | null = null;

  function renderCenterRed(projectionSign: 1 | -1, isFrontFacing: boolean): number {
    quadEntity.transform.setRotation(0, isFrontFacing ? 0 : 180, 0);
    const pixel = new Uint8Array(4);
    engine.sceneManager.activeScene!._updateRendering(0);
    if (projectionSign === 1) {
      camera.renderTarget = rtCube;
      camera.render(TextureCubeFace.PositiveZ);
      expect(camera.shaderData.getVector4("camera_ProjectionParams")!.x).toBe(1);
      colorTexCube.getPixelBuffer(TextureCubeFace.PositiveZ, CENTER, CENTER, 1, 1, pixel);
    } else {
      camera.renderTarget = rt2D;
      camera.render();
      expect(camera.shaderData.getVector4("camera_ProjectionParams")!.x).toBe(-1);
      colorTex2D.getPixelBuffer(CENTER, CENTER, 1, 1, pixel);
    }
    return pixel[0];
  }

  beforeEach(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = RT_SIZE;
    engine = await WebGLEngine.create({ canvas });
    const scene = engine.sceneManager.activeScene!;
    scene.background.solidColor.set(0, 0, 0, 1);
    scene.ambientLight.diffuseIntensity = scene.ambientLight.specularIntensity = 0;

    const cameraEntity = scene.createRootEntity("camera");
    cameraEntity.transform.setPosition(0, 0, 2);
    camera = cameraEntity.addComponent(Camera);
    camera.isOrthographic = true;
    camera.orthographicSize = 1;
    camera.nearClipPlane = 0.1;
    camera.farClipPlane = 10;
    camera.enableHDR = camera.enablePostProcess = false;
    camera.antiAliasing = AntiAliasing.None;

    lightEntity = scene.createRootEntity("light");
    lightEntity.addComponent(DirectLight).color.set(1, 1, 1, 1);

    colorTex2D = new Texture2D(engine, RT_SIZE, RT_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    rt2D = new RenderTarget(engine, RT_SIZE, RT_SIZE, colorTex2D, TextureFormat.Depth24);
    colorTexCube = new TextureCube(engine, RT_SIZE, TextureFormat.R8G8B8A8_UNorm, false, false);
    rtCube = new RenderTarget(engine, RT_SIZE, RT_SIZE, colorTexCube, TextureFormat.Depth24);

    quadEntity = scene.createRootEntity("quad");
    renderer = quadEntity.addComponent(MeshRenderer);
    pbr = new PBRMaterial(engine);
    pbr.renderFace = RenderFace.Double;
    pbr.baseColor.set(1, 1, 1, 1);
    pbr.metallic = pbr.specularIntensity = 0;
    pbr.roughness = 1;
    renderer.setMaterial(pbr);

    meshes = {
      normalAndTangent: createQuadMesh(engine, "normalAndTangent"),
      normalOnly: createQuadMesh(engine, "normalOnly"),
      noNormal: createQuadMesh(engine, "noNormal")
    };
  });

  afterEach(() => {
    normalMap?.destroy();
    normalMap = null;
    pbr.destroy();
    rt2D.destroy(true);
    rtCube.destroy(true);
    meshes.normalAndTangent.destroy();
    meshes.normalOnly.destroy();
    meshes.noNormal.destroy();
    engine.destroy();
  });

  it("keeps backface geometric normal camera-facing when RENDERER_HAS_NORMAL is absent", () => {
    lightEntity.transform.setPosition(0, 0, 1);
    lightEntity.transform.lookAt(new Vector3(0, 0, 0));

    for (const projectionSign of [1, -1] as const) {
      renderer.mesh = meshes.normalOnly;
      const refBack = renderCenterRed(projectionSign, false);
      renderer.mesh = meshes.noNormal;
      const noNormalFront = renderCenterRed(projectionSign, true);
      const noNormalBack = renderCenterRed(projectionSign, false);

      expect(refBack).toBeGreaterThan(200);
      expect(Math.abs(noNormalFront - refBack)).toBeLessThanOrEqual(2);
      expect(Math.abs(noNormalBack - refBack)).toBeLessThanOrEqual(2);
    }
  });

  it("avoids double-flipping backface derivative TBN normal maps across all 4 quadrants", () => {
    normalMap = createNormalTexture(engine, 0.6, 0.4, Math.sqrt(1 - 0.6 * 0.6 - 0.4 * 0.4));
    pbr.normalTexture = normalMap;

    for (const [lx, ly, lz] of [
      [1, 1, 0.2],
      [-1, -1, 0.2]
    ] as const) {
      lightEntity.transform.setPosition(lx, ly, lz);
      lightEntity.transform.lookAt(new Vector3(0, 0, 0));

      for (const projectionSign of [1, -1] as const) {
        for (const isFrontFacing of [true, false]) {
          renderer.mesh = meshes.normalAndTangent;
          const ref = renderCenterRed(projectionSign, isFrontFacing);
          renderer.mesh = meshes.normalOnly;
          const derivWithNormal = renderCenterRed(projectionSign, isFrontFacing);
          renderer.mesh = meshes.noNormal;
          const derivNoNormal = renderCenterRed(projectionSign, isFrontFacing);

          if (!isFrontFacing) {
            if (lx > 0) {
              expect(ref).toBeGreaterThan(150);
            } else {
              expect(ref).toBe(0);
            }
          }
          expect(Math.abs(derivWithNormal - ref)).toBeLessThanOrEqual(2);
          expect(Math.abs(derivNoNormal - ref)).toBeLessThanOrEqual(2);
        }
      }
    }
  });
});
