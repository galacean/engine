import {
  Camera,
  Entity,
  BlendShape,
  SkinnedMeshRenderer,
  PrimitiveMesh,
  Texture2D,
  RenderTarget,
  BlendShapeFrame,
  UnlitMaterial
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { Vector3 } from "@galacean/engine-math";
import { describe, beforeAll, expect, it, vi } from "vitest";

describe("BlendShapeManager", () => {
  let engineWebGL2: WebGLEngine;
  let rootEntity1: Entity;

  beforeAll(async () => {
    engineWebGL2 = await WebGLEngine.create({
      canvas: document.createElement("canvas")
    });

    rootEntity1 = engineWebGL2.sceneManager.activeScene.createRootEntity("root");
    const cameraEntity = rootEntity1.createChild("camera");
    cameraEntity.addComponent(Camera);
    cameraEntity.transform.setPosition(0, 0, 10);
    cameraEntity.transform.rotate(new Vector3(0, 0, 0));

    engineWebGL2.run();
  });

  it("_updateShaderData", () => {
    const skinnedMREntity = rootEntity1.createChild("skinnedMR");
    const meshRendererWebgl2 = skinnedMREntity.addComponent(SkinnedMeshRenderer);
    meshRendererWebgl2.setMaterial(new UnlitMaterial(meshRendererWebgl2.engine));
    const blendShapeWeights0_5 = new BlendShape("BlendShape1");
    blendShapeWeights0_5.addFrame(
      new BlendShapeFrame(
        0.5,
        [
          new Vector3(1, 0, 0),
          new Vector3(0, 1, 0),
          new Vector3(0, 0, 1),
          new Vector3(1, 0, 1),
          new Vector3(0, 1, 0),
          new Vector3(1, 0, 1),
          new Vector3(1, 1, 0),
          new Vector3(0, 1, 0),
          new Vector3(0, 1, 1),
          new Vector3(1, 1, 0),
          new Vector3(0, 1, 0),
          new Vector3(0, 0, 1),
          new Vector3(1, 0, 1),
          new Vector3(0, 1, 0),
          new Vector3(0, 1, 1),
          new Vector3(1, 1, 0),
          new Vector3(0, 1, 0),
          new Vector3(0, 1, 1),
          new Vector3(1, 0, 0),
          new Vector3(1, 1, 0),
          new Vector3(1, 0, 1),
          new Vector3(1, 1, 0),
          new Vector3(0, 1, 0),
          new Vector3(0, 1, 1)
        ],
        [
          new Vector3(0, 0, 1),
          new Vector3(1, 0, 0),
          new Vector3(0, 0.7, 0),
          new Vector3(-0.7, 0, 0.7),
          new Vector3(0.7, 0, -0.7),
          new Vector3(-0.5, 0.5, 0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(1, 0, 0),
          new Vector3(0, 0.7, 0),
          new Vector3(-0.7, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(0, 0.7, -0.7),
          new Vector3(0, 0, 0.7),
          new Vector3(0.5, -0.5, -0.5),
          new Vector3(-0.5, 0.5, 0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5)
        ],
        [
          new Vector3(0, 0, 1),
          new Vector3(1, 0, 0),
          new Vector3(0, 0.7, 0),
          new Vector3(-0.7, 0, 0.7),
          new Vector3(0.7, 0, -0.7),
          new Vector3(-0.5, 0.5, 0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(1, 0, 0),
          new Vector3(0, 0.7, 0),
          new Vector3(-0.7, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(0, 0.7, -0.7),
          new Vector3(0, 0, 0.7),
          new Vector3(0.5, -0.5, -0.5),
          new Vector3(-0.5, 0.5, 0.5),
          new Vector3(0, 0, 0.7),
          new Vector3(0.7, 0, 0),
          new Vector3(-0.5, 0.5, -0.5)
        ]
      )
    );
    const blendShapeWeights0_7 = new BlendShape("BlendShape2");
    const frame = new BlendShapeFrame(
      0.7,
      [
        new Vector3(1, 0, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 0, 1),
        new Vector3(1, 0, 1),
        new Vector3(0, 1, 0),
        new Vector3(1, 0, 1),
        new Vector3(1, 1, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 1, 1),
        new Vector3(1, 1, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 0, 1),
        new Vector3(1, 0, 1),
        new Vector3(0, 1, 0),
        new Vector3(0, 1, 1),
        new Vector3(1, 1, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 1, 1),
        new Vector3(1, 0, 0),
        new Vector3(1, 1, 0),
        new Vector3(1, 0, 1),
        new Vector3(1, 1, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 1, 1)
      ],
      [
        new Vector3(0, 0, 1),
        new Vector3(1, 0, 0),
        new Vector3(0, 0.7, 0),
        new Vector3(-0.7, 0, 0.7),
        new Vector3(0.7, 0, -0.7),
        new Vector3(-0.5, 0.5, 0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(1, 0, 0),
        new Vector3(0, 0.7, 0),
        new Vector3(-0.7, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(0, 0.7, -0.7),
        new Vector3(0, 0, 0.7),
        new Vector3(0.5, -0.5, -0.5),
        new Vector3(-0.5, 0.5, 0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5)
      ],
      [
        new Vector3(0, 0, 1),
        new Vector3(1, 0, 0),
        new Vector3(0, 0.7, 0),
        new Vector3(-0.7, 0, 0.7),
        new Vector3(0.7, 0, -0.7),
        new Vector3(-0.5, 0.5, 0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(1, 0, 0),
        new Vector3(0, 0.7, 0),
        new Vector3(-0.7, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(0, 0.7, -0.7),
        new Vector3(0, 0, 0.7),
        new Vector3(0.5, -0.5, -0.5),
        new Vector3(-0.5, 0.5, 0.5),
        new Vector3(0, 0, 0.7),
        new Vector3(0.7, 0, 0),
        new Vector3(-0.5, 0.5, -0.5)
      ]
    );
    blendShapeWeights0_7.addFrame(frame);
    const modelMeshWebgl2 = PrimitiveMesh.createCuboid(engineWebGL2, 1, 1, 1, {
      keepMeshData: true,
      widthSegments: 1,
      heightSegments: 1,
      depthSegments: 1
    });
    modelMeshWebgl2.addBlendShape(blendShapeWeights0_5);
    modelMeshWebgl2.addBlendShape(blendShapeWeights0_7);
    modelMeshWebgl2.addBlendShape(blendShapeWeights0_7);
    modelMeshWebgl2.addBlendShape(blendShapeWeights0_5);
    modelMeshWebgl2.uploadData(false);
    meshRendererWebgl2.mesh = modelMeshWebgl2;

    engineWebGL2.update();

    // Test that shaderData contains the correct macros if useTextureMode.
    let macros = meshRendererWebgl2.shaderData.getMacros();
    expect(macros.find((macro) => macro.name === "RENDERER_HAS_BLENDSHAPE")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_COUNT")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_USE_TEXTURE")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_NORMAL")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_TANGENT")).to.be.not.undefined;

    const blendShapeWithoutNormalAndTangent = new BlendShape("BlendShape3");
    blendShapeWithoutNormalAndTangent.addFrame(0.7, [
      new Vector3(1, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 0, 1),
      new Vector3(1, 0, 1),
      new Vector3(0, 1, 0),
      new Vector3(1, 0, 1),
      new Vector3(1, 1, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 1),
      new Vector3(1, 1, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 0, 1),
      new Vector3(1, 0, 1),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 1),
      new Vector3(1, 1, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 1),
      new Vector3(1, 0, 0),
      new Vector3(1, 1, 0),
      new Vector3(1, 0, 1),
      new Vector3(1, 1, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 1)
    ]);
    modelMeshWebgl2.addBlendShape(blendShapeWithoutNormalAndTangent);
    modelMeshWebgl2.addBlendShape(new BlendShape("BlendShapeWithoutFrame"));
    engineWebGL2.update();

    // Test that shaderData contains the correct macros if BlendShapeFrame doesn't have normal and tangent.
    meshRendererWebgl2.shaderData.getMacros(macros);
    expect(macros.find((macro) => macro.name === "RENDERER_HAS_BLENDSHAPE")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_COUNT")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_USE_TEXTURE")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_NORMAL")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_TANGENT")).to.be.undefined;
  });

  it("renders signed packed weights and keeps active pairs local to each renderer", async () => {
    const canvas = document.createElement("canvas");
    const engine = await WebGLEngine.create({ canvas });
    try {
      const scene = engine.sceneManager.activeScene;
      scene.background.solidColor.set(0, 0, 0, 1);
      const root = scene.createRootEntity();
      const camera = root.createChild().addComponent(Camera);
      camera.entity.transform.setPosition(0, 0, 4);
      camera.isOrthographic = true;
      camera.orthographicSize = 2;
      const texture = new Texture2D(engine, 32, 32);
      camera.renderTarget = new RenderTarget(engine, 32, 32, texture);
      const mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1, { keepMeshData: true });
      const shape = new BlendShape("translate");
      shape.addFrame(1, Array(mesh.vertexCount).fill(new Vector3(1, 0, 0)));
      mesh.addBlendShape(shape);
      mesh.uploadData(false);
      const renderer = root.createChild().addComponent(SkinnedMeshRenderer);
      renderer.mesh = mesh;
      renderer.setMaterial(new UnlitMaterial(engine));
      const pixels = () => {
        engine.update();
        const buffer = new Uint8Array(32 * 32 * 4);
        texture.getPixelBuffer(buffer);
        return buffer;
      };
      const neutral = pixels();
      renderer.blendShapeWeights[0] = -0.5;
      const shifted = pixels();
      expect(shifted).not.toEqual(neutral);
      expect(mesh._blendShapeManager._uniformOccupiesCount).toBe(8);

      const doubleShift = new BlendShape("double shift");
      doubleShift.addFrame(1, Array(mesh.vertexCount).fill(new Vector3(2, 0, 0)));
      for (let i = 1; i < 8; i++) mesh.addBlendShape(shape);
      mesh.addBlendShape(doubleShift);
      mesh.uploadData(false);
      renderer.blendShapeWeights.fill(0);
      expect(pixels()).toEqual(neutral);
      const data = renderer.shaderData;
      expect(data.getInt("renderer_BlendShapeActiveCount")).toBe(0);
      const packed = data.getFloatArray("renderer_BlendShapeWeights");
      expect(packed.length).toBe(20);
      const link = vi.spyOn(canvas.getContext("webgl2")!, "linkProgram");
      renderer.blendShapeWeights[8] = -0.25;
      expect(pixels()).toEqual(shifted);
      expect(data.getInt("renderer_BlendShapeActiveCount")).toBe(1);
      expect(Array.from(packed.subarray(0, 2))).toEqual([8, -0.25]);
      renderer.blendShapeWeights.fill(0.0625);
      renderer.blendShapeWeights[8] = -0.5;
      expect(pixels()).toEqual(shifted);
      expect(data.getInt("renderer_BlendShapeActiveCount")).toBe(9);
      expect(data.getFloatArray("renderer_BlendShapeWeights")).toBe(packed);
      expect(link).not.toHaveBeenCalled();
      link.mockRestore();

      const second = root.createChild().addComponent(SkinnedMeshRenderer);
      second.mesh = mesh;
      second.setMaterial(renderer.getMaterial());
      second.blendShapeWeights[3] = 1;
      engine.update();
      expect(second.shaderData.getInt("renderer_BlendShapeActiveCount")).toBe(1);
      expect(Array.from(second.shaderData.getFloatArray("renderer_BlendShapeWeights").subarray(0, 2))).toEqual([3, 1]);
      expect(Array.from(packed.subarray(16, 18))).toEqual([8, -0.5]);

      mesh.addBlendShape(shape);
      mesh.addBlendShape(shape);
      mesh.uploadData(false);
      engine.update();
      expect(data.getFloatArray("renderer_BlendShapeWeights").length).toBe(24);
      mesh.clearBlendShapes();
      mesh.addBlendShape(shape);
      mesh.uploadData(false);
      engine.update();
      expect(data.getFloatArray("renderer_BlendShapeWeights")).toBe(renderer.blendShapeWeights);
      mesh.clearBlendShapes();
      mesh.uploadData(false);
      engine.update();
      expect(mesh._blendShapeManager._uniformOccupiesCount).toBe(0);
      expect(data.getMacros().filter((m) => m.name.includes("BLENDSHAPE"))).toHaveLength(0);
    } finally {
      engine.destroy();
    }
  });

  it("_addBlendShape and _clearBlendShapes", () => {
    const modelMesh = PrimitiveMesh.createPlane(engineWebGL2, 1, 1);
    modelMesh.addBlendShape(new BlendShape("BlendShape1"));
    modelMesh.addBlendShape(new BlendShape("BlendShape2"));
    expect(modelMesh.blendShapeCount).to.be.equal(2);
    expect(modelMesh.blendShapes.length).to.be.equal(2);

    modelMesh.clearBlendShapes();
    expect(modelMesh.blendShapeCount).to.be.equal(0);
    expect(modelMesh.blendShapes.length).to.be.equal(0);
    expect(modelMesh["_blendShapeManager"]["_vertexElementCount"]).to.be.equal(0);
    expect(modelMesh["_blendShapeManager"]["_useBlendNormal"]).to.be.equal(false);
    expect(modelMesh["_blendShapeManager"]["_useBlendTangent"]).to.be.equal(false);
    expect(modelMesh["_blendShapeManager"]["_subDataDirtyFlags"].length).to.be.equal(0);
  });

  it("_update", () => {
    const modelMesh = PrimitiveMesh.createPlane(engineWebGL2, 1, 1);
    const blendShape = new BlendShape("BlendShape1");
    modelMesh.addBlendShape(blendShape);
    blendShape.addFrame(0.7, [new Vector3(1, 0, 0)], [new Vector3(0, 0, 1)], [new Vector3(1, 1, 1)]);

    // Test that _update throw deltaPositions length not same with mesh vertexCount.
    expect(() => {
      modelMesh.uploadData(true);
    }).to.throw("BlendShape frame deltaPositions length must same with mesh vertexCount");

    const modelMesh2 = PrimitiveMesh.createPlane(engineWebGL2, 1, 1);
    blendShape.frames[0].deltaPositions = [
      new Vector3(1, 0, 0),
      new Vector3(0, 1, 1),
      new Vector3(-1, 0, 0),
      new Vector3(0, 0, 1)
    ];
    modelMesh2.addBlendShape(blendShape);
    modelMesh2.uploadData(true);

    const modelMesh3 = PrimitiveMesh.createCuboid(engineWebGL2, 1, 1, 1);
    modelMesh3.addBlendShape(blendShape);
    // Test that _update throw error if use released blendShape.
    expect(() => {
      modelMesh3.uploadData(false);
    }).to.throw();
  });
});
