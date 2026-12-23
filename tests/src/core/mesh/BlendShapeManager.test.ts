import {
  Camera,
  Entity,
  BlendShape,
  ModelMesh,
  SkinnedMeshRenderer,
  PrimitiveMesh,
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
    modelMeshWebgl2.uploadData(false);
    meshRendererWebgl2.blendShapeWeights[4] = 0.5;
    engineWebGL2.update();

    // Targets without normals or tangents must not disable channels used by other targets.
    const shaderData = meshRendererWebgl2.shaderData;
    const texture = shaderData.getTexture("renderer_BlendShapeTexture");
    expect(texture.refCount).toBe(1);
    expect(shaderData.getFloatArray("renderer_BlendShapeWeights")[4]).toBe(0.5);
    shaderData.getMacros(macros);
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_NORMAL")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_TANGENT")).to.be.not.undefined;

    modelMeshWebgl2.clearBlendShapes();
    modelMeshWebgl2.addBlendShape(blendShapeWithoutNormalAndTangent);
    modelMeshWebgl2.addBlendShape(new BlendShape("BlendShapeWithoutFrame"));
    modelMeshWebgl2.uploadData(false);
    engineWebGL2.update();
    expect(shaderData.getTexture("renderer_BlendShapeTexture")).toBeNull();
    expect(texture.refCount).toBe(0);

    // Test that shaderData contains the correct macros if BlendShapeFrame doesn't have normal and tangent.
    meshRendererWebgl2.shaderData.getMacros(macros);
    expect(macros.find((macro) => macro.name === "RENDERER_HAS_BLENDSHAPE")).to.be.not.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_COUNT")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_USE_TEXTURE")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_NORMAL")).to.be.undefined;
    expect(macros.find((macro) => macro.name === "RENDERER_BLENDSHAPE_HAS_TANGENT")).to.be.undefined;
  });

  it("resolves batched layout edits once on the next read or upload", () => {
    const mesh = new ModelMesh(engineWebGL2);
    const manager = mesh._blendShapeManager;
    const updateLayout = vi.spyOn(manager, "_updateVertexLayout");
    try {
      const deltas = [new Vector3(1, 2, 3)];
      mesh.setPositions(deltas);
      mesh.uploadData(false);
      for (let i = 0; i < 3; i++) {
        const shape = new BlendShape(String(i));
        shape.addFrame(1, deltas);
        mesh.addBlendShape(shape);
      }
      expect(updateLayout).not.toHaveBeenCalled();
      mesh.uploadData(false);
      expect(updateLayout).toHaveBeenCalledTimes(1);
      expect(mesh.vertexElements.map((element) => element.attribute)).toContain("POSITION_BS0");

      mesh.blendShapes[0].frames[0].deltaNormals = deltas;
      mesh.blendShapes[1].frames[0].deltaTangents = deltas;
      expect(updateLayout).toHaveBeenCalledTimes(1);
      expect(mesh.vertexElements.map((element) => element.attribute)).not.toContain("POSITION_BS0");
      expect(updateLayout).toHaveBeenCalledTimes(2);
      mesh.uploadData(false);
      expect(updateLayout).toHaveBeenCalledTimes(2);

      mesh.blendShapes[0].frames[0].deltaNormals = deltas;
      mesh.uploadData(false);
      expect(updateLayout).toHaveBeenCalledTimes(2);
      mesh.clearBlendShapes();
      mesh.uploadData(false);
      expect(updateLayout).toHaveBeenCalledTimes(3);
      expect(manager["_vertexElementCount"]).toBe(0);
    } finally {
      updateLayout.mockRestore();
      mesh.destroy();
    }
  });

  it.each(["buffer", "texture"])("zero-fills missing channels in the GPU %s on upload and reuse", (mode) => {
    const mesh = new ModelMesh(engineWebGL2);
    try {
      const positions = [new Vector3(1, 2, 3), new Vector3(4, 5, 6)];
      const normals = [new Vector3(7, 8, 9), new Vector3(10, 11, 12)];
      const tangents = [new Vector3(13, 14, 15), new Vector3(16, 17, 18)];
      mesh.setPositions(positions);
      const a = new BlendShape("A");
      const b = new BlendShape("B");
      const frame = a.addFrame(1, positions, normals);
      b.addFrame(1, positions, null, tangents);
      mesh.addBlendShape(a);
      mesh.addBlendShape(b);
      if (mode === "texture") {
        const c = new BlendShape("C");
        c.addFrame(1, positions);
        mesh.addBlendShape(c);
      }
      const manager = mesh._blendShapeManager;
      mesh.uploadData(false);
      expect(manager._useTextureMode()).toBe(mode === "texture");

      const readSecondVertex = (index: number) => {
        if (mode === "texture") {
          // Each layer stores three RGBA texels per vertex.
          const data = new Float32Array(12);
          manager._vertexTexture.getPixelBuffer(index, 3, 0, 3, 1, data);
          return Array.from(data).filter((_, i) => i % 4 !== 3);
        }
        const data = new Float32Array(9);
        manager._vertexBuffers[0].getData(data, (mesh.blendShapeCount + index) * data.byteLength);
        return Array.from(data);
      };
      expect(readSecondVertex(0)).toEqual([4, 5, 6, 10, 11, 12, 0, 0, 0]);
      expect(readSecondVertex(1)).toEqual([4, 5, 6, 0, 0, 0, 16, 17, 18]);
      if (mode === "texture") {
        expect(readSecondVertex(2)).toEqual([4, 5, 6, 0, 0, 0, 0, 0, 0]);
      }

      frame.deltaTangents = tangents;
      mesh.uploadData(false);
      expect(readSecondVertex(0)).toEqual([4, 5, 6, 10, 11, 12, 16, 17, 18]);
      a.clearFrames();
      a.addFrame(1, positions, normals);
      mesh.uploadData(true);
      expect(readSecondVertex(0)).toEqual([4, 5, 6, 10, 11, 12, 0, 0, 0]);
      expect(readSecondVertex(1)).toEqual([4, 5, 6, 0, 0, 0, 16, 17, 18]);

      // Restore the original mixed layout one channel at a time after releasing CPU data.
      for (const shape of mesh.blendShapes) {
        shape.frames[0].deltaPositions = positions;
      }
      a.frames[0].deltaNormals = normals;
      b.frames[0].deltaTangents = tangents;
      mesh.uploadData(false);
      expect(readSecondVertex(0)).toEqual([4, 5, 6, 10, 11, 12, 0, 0, 0]);
      expect(readSecondVertex(1)).toEqual([4, 5, 6, 0, 0, 0, 16, 17, 18]);

      b.clearFrames();
      mesh.uploadData(false);
      expect(manager._useTextureMode()).toBe(false);
      const attributes = mesh.vertexElements.map((element) => element.attribute);
      expect(attributes).toContain("NORMAL_BS0");
      expect(attributes).not.toContain("TANGENT_BS0");
    } finally {
      mesh.destroy();
    }
  });

  it("uploads the dirty texture layer range from the matching source offset", ({ onTestFinished }) => {
    const mesh = new ModelMesh(engineWebGL2);
    try {
      mesh.setPositions([new Vector3()]);
      for (let i = 0; i < 5; i++) {
        const shape = new BlendShape(String(i));
        shape.addFrame(1, [new Vector3(i, 0, 0)], [new Vector3()]);
        mesh.addBlendShape(shape);
      }
      mesh.uploadData(false);

      const texture = mesh._blendShapeManager._vertexTexture;
      const upload = vi.spyOn(texture, "setPixelBuffer");
      onTestFinished(() => upload.mockRestore());
      const pixel = new Float32Array(4);
      const readLayers = () =>
        mesh.blendShapes.map((_, i) => {
          texture.getPixelBuffer(i, 0, 0, 1, 1, pixel);
          return pixel[0];
        });

      mesh.blendShapes[2].frames[0].deltaPositions = [new Vector3(22, 0, 0)];
      mesh.uploadData(false);
      expect(readLayers()).toEqual([0, 1, 22, 3, 4]);

      mesh.blendShapes[1].frames[0].deltaPositions = [new Vector3(11, 0, 0)];
      mesh.blendShapes[3].frames[0].deltaPositions = [new Vector3(33, 0, 0)];
      mesh.uploadData(false);
      expect(readLayers()).toEqual([0, 11, 22, 33, 4]);
      expect(upload).toHaveBeenCalledTimes(2);
      expect(upload).toHaveBeenNthCalledWith(1, 2, expect.any(Float32Array), 0, 0, 0, texture.width, texture.height, 1);
      expect(upload).toHaveBeenNthCalledWith(2, 1, expect.any(Float32Array), 0, 0, 0, texture.width, texture.height, 3);
    } finally {
      mesh.destroy();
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
