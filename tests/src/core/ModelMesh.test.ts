import {
  BlendShape,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Engine,
  IndexFormat,
  ModelMesh,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine-core";
import { Color, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { describe, beforeAll, expect, it, vi } from "vitest";

describe("ModelMesh Test", async function () {
  let engine: Engine;
  let modelMesh: ModelMesh;
  let positions: Vector3[];
  let positionsX: Vector3[];
  let colors: Color[];
  let normals: Vector3[];
  let uvs: Vector2[];
  let tangents: Vector4[];
  let weights: Vector4[];
  let joints: Vector4[];
  let indices: Uint8Array;
  let indices16: Uint16Array;
  let indices32: Uint32Array;
  let deltaPositions: Vector3[];
  let deltaNormals: Vector3[];
  let deltaTangents: Vector3[];

  let falsyColors: Color[];
  let falsyNormals: Vector3[];
  let falsyUV: Vector2[];
  let falsyTangents: Vector4[];
  let falsyWeights: Vector4[];
  let falsyJoints: Vector4[];
  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    modelMesh = new ModelMesh(engine);
    positions = [new Vector3(0, 0, 0), new Vector3(0, 1, 0), new Vector3(1, 1, 0)];
    positionsX = [new Vector3(0, 0, 0), new Vector3(0, 1, 0), new Vector3(1, 1, 0), new Vector3()];
    colors = [new Color(), new Color(), new Color()];
    normals = [new Vector3(), new Vector3(), new Vector3()];
    uvs = [new Vector2(), new Vector2(), new Vector2()];
    tangents = [new Vector4(), new Vector4(), new Vector4()];
    weights = [new Vector4(), new Vector4(), new Vector4()];
    joints = [new Vector4(), new Vector4(), new Vector4()];
    indices = new Uint8Array([0, 1, 2]);
    indices16 = new Uint16Array([0, 1, 2]);
    indices32 = new Uint32Array([0, 1, 2]);
    deltaPositions = [new Vector3(1, 1, 1), new Vector3(2, 2, 2), new Vector3(3, 3, 3)];
    deltaNormals = [new Vector3(1, 1, 1), new Vector3(2, 2, 2), new Vector3(3, 3, 3)];
    deltaTangents = [new Vector3(1, 1, 1), new Vector3(2, 2, 2), new Vector3(3, 3, 3)];

    falsyColors = [new Color()];
    falsyNormals = [new Vector3()];
    falsyUV = [new Vector2()];
    falsyTangents = [new Vector4()];
    falsyWeights = [new Vector4()];
    falsyJoints = [new Vector4()];
  });

  it("init", () => {
    expect(modelMesh.accessible).true;
  });

  it("set position data", () => {
    modelMesh.setPositions(positionsX);
    expect(modelMesh.vertexCount).eq(4);
    modelMesh.setPositions(positions);
    expect(modelMesh.vertexCount).eq(3);
  });

  it("set indices data", () => {
    modelMesh.setIndices(indices);
    // @ts-ignore
    expect(modelMesh._indicesFormat).to.equal(IndexFormat.UInt8);
    modelMesh.setIndices(indices16);
    // @ts-ignore
    expect(modelMesh._indicesFormat).to.equal(IndexFormat.UInt16);
    modelMesh.setIndices(indices32);
    // @ts-ignore
    expect(modelMesh._indicesFormat).to.equal(IndexFormat.UInt32);
  });

  it("set blendShape data", () => {
    const blendShape = new BlendShape("BlendShape");
    blendShape.addFrame(1.0, deltaPositions, deltaNormals, deltaTangents);
    modelMesh.addBlendShape(blendShape);

    const frame0 = modelMesh.blendShapes[0].frames[0];
    expect(frame0.weight).eq(1.0);
    expect(frame0.deltaPositions.length).eq(3);
    expect(frame0.deltaNormals.length).eq(3);
    expect(frame0.deltaTangents.length).eq(3);
  });

  it("set data correct", () => {
    modelMesh.setIndices(indices);
    modelMesh.setColors(colors);
    modelMesh.setNormals(normals);
    modelMesh.setTangents(tangents);
    modelMesh.setBoneWeights(weights);
    modelMesh.setBoneIndices(joints);
    modelMesh.setUVs(uvs);
    modelMesh.setUVs(uvs, 1);
    modelMesh.setUVs(uvs, 2);
    modelMesh.setUVs(uvs, 3);
    modelMesh.setUVs(uvs, 4);
    modelMesh.setUVs(uvs, 5);
    modelMesh.setUVs(uvs, 6);
    modelMesh.setUVs(uvs, 7);

    expect(modelMesh.getIndices()).eq(indices);
    expect(modelMesh.getColors()).eq(colors);
    expect(modelMesh.getNormals()).eq(normals);
    expect(modelMesh.getTangents()).eq(tangents);
    expect(modelMesh.getBoneWeights()).eq(weights);
    expect(modelMesh.getBoneIndices()).eq(joints);
    expect(modelMesh.getUVs()).eq(uvs);
    expect(modelMesh.getUVs(1)).eq(uvs);
    expect(modelMesh.getUVs(2)).eq(uvs);
    expect(modelMesh.getUVs(3)).eq(uvs);
    expect(modelMesh.getUVs(4)).eq(uvs);
    expect(modelMesh.getUVs(5)).eq(uvs);
    expect(modelMesh.getUVs(6)).eq(uvs);
    expect(modelMesh.getUVs(7)).eq(uvs);

    const frame0 = modelMesh.blendShapes[0].frames[0];
    expect(frame0.deltaPositions).eq(deltaPositions);
    expect(frame0.deltaNormals).eq(deltaNormals);
    expect(frame0.deltaTangents).eq(deltaTangents);
  });

  it("set data not same size", () => {
    expect(() => {
      modelMesh.setColors(falsyColors);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setNormals(falsyNormals);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setTangents(falsyTangents);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setBoneWeights(falsyWeights);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setBoneIndices(falsyJoints);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
    expect(() => {
      modelMesh.setUVs(falsyUV);
    }).throw("The array provided needs to be the same size as vertex count.");
  });

  it("upload data with no longer used", () => {
    modelMesh.uploadData(false);

    expect(modelMesh.getIndices()).eq(indices);
    expect(modelMesh.getColors()).eq(colors);
    expect(modelMesh.getNormals()).eq(normals);
    expect(modelMesh.getTangents()).eq(tangents);
    expect(modelMesh.getBoneWeights()).eq(weights);
    expect(modelMesh.getBoneIndices()).eq(joints);
    expect(modelMesh.getUVs()).eq(uvs);
    expect(modelMesh.getUVs(1)).eq(uvs);
    expect(modelMesh.getUVs(2)).eq(uvs);
    expect(modelMesh.getUVs(3)).eq(uvs);
    expect(modelMesh.getUVs(4)).eq(uvs);
    expect(modelMesh.getUVs(5)).eq(uvs);
    expect(modelMesh.getUVs(6)).eq(uvs);
    expect(modelMesh.getUVs(7)).eq(uvs);

    const frame0 = modelMesh.blendShapes[0].frames[0];
    expect(frame0.deltaPositions).eq(deltaPositions);
    expect(frame0.deltaNormals).eq(deltaNormals);
    expect(frame0.deltaTangents).eq(deltaTangents);

    modelMesh.setPositions(positionsX);
    modelMesh.clearBlendShapes();
    expect(modelMesh.blendShapes.length).eq(0);

    expect(modelMesh.vertexCount).eq(4);
    modelMesh.uploadData(false);
    modelMesh.setIndices(null);
    //@ts-ignore
    expect(modelMesh._indices).null;
    modelMesh.uploadData(false);
    const moreIndices = new Uint8Array([1, 2, 3]);
    modelMesh.setIndices(moreIndices);
    modelMesh.uploadData(false);

    modelMesh.setIndices(null);
    modelMesh.setPositions(positions);
  });
  it("upload data with no longer used", () => {
    modelMesh.uploadData(true);
    expect(() => {
      modelMesh.getPositions();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getColors();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getNormals();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getTangents();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getBoneWeights();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getBoneIndices();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
    expect(() => {
      modelMesh.getUVs();
    }).throw("Not allowed to access data while vertex buffer readable is false.");
  });

  it("Read the advanced vertex data of the model set by buffer", () => {
    const modelMesh = new ModelMesh(engine);
    const arrayBuffer = new ArrayBuffer(40 * 2 + 20); // test offset 20
    const arrayBufferView = new Uint8Array(arrayBuffer, 20);

    const float32Array = new Float32Array(arrayBuffer, 20);
    (float32Array[0] = 1), (float32Array[1] = 2), (float32Array[2] = 3);
    (float32Array[3] = 1), (float32Array[4] = 1), (float32Array[5] = 1);
    (float32Array[6] = 0.5), (float32Array[7] = 0.5);

    (float32Array[10] = -1), (float32Array[11] = -2), (float32Array[12] = -3);
    (float32Array[13] = 0), (float32Array[14] = -1), (float32Array[15] = 0);
    (float32Array[16] = -0.5), (float32Array[17] = -0.5);

    const uint8Array = new Uint8Array(arrayBuffer, 20);
    (uint8Array[32] = 1), (uint8Array[33] = 2), (uint8Array[34] = 3), (uint8Array[35] = 4);
    (uint8Array[36] = 11), (uint8Array[37] = 12), (uint8Array[38] = 13), (uint8Array[39] = 14);

    (uint8Array[72] = 9), (uint8Array[73] = 10), (uint8Array[74] = 11), (uint8Array[75] = 12);
    (uint8Array[76] = 29), (uint8Array[77] = 55), (uint8Array[78] = 77), (uint8Array[79] = 88);

    const vertexBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, arrayBufferView, BufferUsage.Static, true);
    modelMesh.setVertexBufferBinding(vertexBuffer, 40, 0);
    // Test Vector3、Vector2、UByte4、NormalizedUByte4 format
    modelMesh.setVertexElements([
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.UV, 24, VertexElementFormat.Vector2, 0),
      new VertexElement(VertexAttribute.BoneIndex, 32, VertexElementFormat.UByte4, 0),
      new VertexElement(VertexAttribute.BoneWeight, 36, VertexElementFormat.NormalizedUByte4, 0)
    ]);

    const positions = modelMesh.getPositions();
    const normals = modelMesh.getNormals();
    const uvs = modelMesh.getUVs();
    const boneIndices = modelMesh.getBoneIndices();
    const boneWeights = modelMesh.getBoneWeights();

    const rightPositions = [new Vector3(1, 2, 3), new Vector3(-1, -2, -3)];
    const rightNormals = [new Vector3(1, 1, 1), new Vector3(0, -1, 0)];
    const rightUVS = [new Vector2(0.5, 0.5), new Vector2(-0.5, -0.5)];
    const rightBoneIndices = [new Vector4(1, 2, 3, 4), new Vector4(9, 10, 11, 12)];
    const rightBoneWeights = [
      new Vector4(11 / 255, 12 / 255, 13 / 255, 14 / 255),
      new Vector4(29 / 255, 55 / 255, 77 / 255, 88 / 255)
    ];

    // Test advanced vertex data
    expect(positions).deep.eq(rightPositions);
    expect(normals).deep.eq(rightNormals);
    expect(uvs).deep.eq(rightUVS);
    expect(boneIndices).deep.eq(rightBoneIndices);
    expect(boneWeights).deep.eq(rightBoneWeights);

    // Test use advanced interface to delete
    modelMesh.setPositions(null);
    const positions0 = modelMesh.getPositions();
    expect(positions0).eq(null);
    const vertexElements = modelMesh.vertexElements;
    expect(vertexElements.length).eq(4);

    // Test set positions with advanced interface again
    modelMesh.setPositions(rightPositions);
    const positions1 = modelMesh.getPositions();
    expect(positions1).eq(rightPositions);

    const vertexElements1 = modelMesh.vertexElements;
    expect(vertexElements1.length).eq(5);

    // Test set advanced vertex data, then set vertex buffer data
    const normals2 = [new Vector3(1, 0, 0), new Vector3(-1, -1, -1)];
    modelMesh.setNormals(normals2);
    modelMesh.vertexBufferBindings[0].buffer.setData(float32Array);
    const curNormals = modelMesh.getNormals();
    expect(curNormals).deep.eq(rightNormals);

    // Test if use cache data when get again
    const curNormals2 = modelMesh.getNormals();
    expect(curNormals).eq(curNormals2);

    // Test vertex buffer binding
    modelMesh.uploadData(true);
    const vertexBufferBindings = modelMesh.vertexBufferBindings;

    // Test vertex buffer binding count
    expect(vertexBufferBindings.length).eq(2);

    // Test if first vertex buffer binding is custom vertex buffer
    expect(vertexBufferBindings[0].buffer).eq(vertexBuffer);

    // Test reset vertex elements if internal buffer is destroyed
    modelMesh.setVertexElements([
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.UV, 24, VertexElementFormat.Vector2, 0),
      new VertexElement(VertexAttribute.BoneIndex, 32, VertexElementFormat.UByte4, 0),
      new VertexElement(VertexAttribute.BoneWeight, 36, VertexElementFormat.NormalizedUByte4, 0)
    ]);
    expect(vertexBufferBindings.length).eq(1);
  });

  it("uploads pending positions after the position layout is redeclared", () => {
    const mesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3]),
      BufferUsage.Static,
      true
    );
    try {
      const position = new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0);
      mesh.setVertexBufferBinding(buffer, 12);
      mesh.setVertexElements([position]);
      mesh.setPositions([new Vector3(4, 5, 6)]);
      mesh.setVertexElements([position]);
      mesh.uploadData(false);
      expect(new Float32Array(buffer.data!.buffer)).toEqual(new Float32Array([4, 5, 6]));
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it("reuses a listener when vertex buffers are rebound", () => {
    const mesh = new ModelMesh(engine);
    const first = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 0, 0]),
      BufferUsage.Static,
      true
    );
    const second = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([2, 0, 0]),
      BufferUsage.Static,
      true
    );
    const addFirst = vi.spyOn(first._dataUpdateManager, "addListener");
    const removeFirst = vi.spyOn(first._dataUpdateManager, "removeListener");
    const addSecond = vi.spyOn(second._dataUpdateManager, "addListener");
    const removeSecond = vi.spyOn(second._dataUpdateManager, "removeListener");
    try {
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 3)]);
      mesh.setVertexBufferBinding(first, 12, 3);
      const listener = addFirst.mock.calls[0][0];
      mesh.setVertexBufferBinding(first, 12, 3);
      mesh.setVertexBufferBindings([new VertexBufferBinding(second, 12)], 3);
      mesh.setVertexBufferBinding(first, 12, 3);
      expect(addFirst.mock.calls).toEqual([[listener], [listener], [listener]]);
      expect(addSecond.mock.calls).toEqual([[listener]]);
      expect(removeFirst.mock.calls).toEqual([[listener], [listener]]);
      expect(removeSecond.mock.calls).toEqual([[listener]]);

      mesh.setPositions([new Vector3(9, 0, 0)]);
      second.setData(new Float32Array([4, 0, 0]));
      expect(mesh.getPositions()![0].x).toBe(9);
      first.setData(new Float32Array([5, 0, 0]));
      expect(mesh.getPositions()![0].x).toBe(5);

      mesh.destroy();
      expect(removeFirst.mock.calls).toEqual([[listener], [listener], [listener]]);
    } finally {
      mesh.destroy();
      first.destroy();
      second.destroy();
      addFirst.mockRestore();
      removeFirst.mockRestore();
      addSecond.mockRestore();
      removeSecond.mockRestore();
    }
  });

  it("removes only the destroyed mesh's listeners from a shared vertex buffer", () => {
    const first = new ModelMesh(engine);
    const second = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 0, 0]),
      BufferUsage.Static,
      true
    );
    const addListener = vi.spyOn(buffer._dataUpdateManager, "addListener");
    const removeListener = vi.spyOn(buffer._dataUpdateManager, "removeListener");
    try {
      first.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 0, VertexElementFormat.Vector3, 3)
      ]);
      second.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      first.setVertexBufferBinding(buffer, 12, 0);
      first.setVertexBufferBinding(buffer, 12, 3);
      second.setVertexBufferBinding(buffer, 12, 0);
      const listeners = addListener.mock.calls.map(([listener]) => listener);
      expect(new Set(listeners).size).toBe(3);

      buffer.setData(new Float32Array([2, 0, 0]));
      expect(first.getPositions()![0].x).toBe(2);
      expect(first.getNormals()![0].x).toBe(2);
      expect(second.getPositions()![0].x).toBe(2);

      first.destroy();
      expect(removeListener.mock.calls).toEqual([[listeners[0]], [listeners[1]]]);
      buffer.setData(new Float32Array([3, 0, 0]));
      expect(second.getPositions()![0].x).toBe(3);
      second.destroy();
      expect(removeListener.mock.calls).toEqual([[listeners[0]], [listeners[1]], [listeners[2]]]);
    } finally {
      first.destroy();
      second.destroy();
      buffer.destroy();
      addListener.mockRestore();
      removeListener.mockRestore();
    }
  });

  it("Test non-contiguous custom vertex buffer", () => {
    const vertexCount = 4;
    const halfWidth = 0.5;
    const halfHeight = 0.5;
    const halfDepth = 0.5;
    const rightPositions = new Array<Vector3>(4);
    const rightNormals = new Array<Vector3>(4);
    const rightUVs = new Array<Vector2>(4);

    // 顶点
    const pos = new Float32Array(3 * vertexCount);
    // 法线
    const nor = new Float32Array(3 * vertexCount);
    // UV
    const uv = new Float32Array(2 * vertexCount);

    (pos[0] = -halfWidth), (pos[1] = halfHeight), (pos[2] = halfDepth);
    (pos[3] = halfWidth), (pos[4] = halfHeight), (pos[5] = halfDepth);
    (pos[6] = halfWidth), (pos[7] = -halfHeight), (pos[8] = halfDepth);
    (pos[9] = -halfWidth), (pos[10] = -halfHeight), (pos[11] = halfDepth);
    rightPositions[0] = new Vector3(-halfWidth, halfHeight, halfDepth);
    rightPositions[1] = new Vector3(halfWidth, halfHeight, halfDepth);
    rightPositions[2] = new Vector3(halfWidth, -halfHeight, halfDepth);
    rightPositions[3] = new Vector3(-halfWidth, -halfHeight, halfDepth);

    (nor[0] = 0), (nor[1] = 0), (nor[2] = 1);
    (nor[3] = 0), (nor[4] = 0), (nor[5] = 1);
    (nor[6] = 0), (nor[7] = 0), (nor[8] = 1);
    (nor[9] = 0), (nor[10] = 0), (nor[11] = 1);
    rightNormals[0] = new Vector3(0, 0, 1);
    rightNormals[1] = new Vector3(0, 0, 1);
    rightNormals[2] = new Vector3(0, 0, 1);
    rightNormals[3] = new Vector3(0, 0, 1);

    (uv[0] = 0), (uv[1] = 0);
    (uv[2] = 1), (uv[3] = 0);
    (uv[4] = 1), (uv[5] = 1);
    (uv[6] = 0), (uv[7] = 1);
    rightUVs[0] = new Vector2(0, 0);
    rightUVs[1] = new Vector2(1, 0);
    rightUVs[2] = new Vector2(1, 1);
    rightUVs[3] = new Vector2(0, 1);
    const posBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, pos, BufferUsage.Static, true);
    const norBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, nor, BufferUsage.Static, true);
    const uvBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, uv, BufferUsage.Static, true);
    const mesh = new ModelMesh(engine);
    const vertexElements = [
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.Normal, 0, VertexElementFormat.Vector3, 2),
      new VertexElement(VertexAttribute.UV, 0, VertexElementFormat.Vector2, 3)
    ];

    mesh.setPositions(rightPositions);
    mesh.setPositions(null);
    mesh.setVertexElements(vertexElements);
    mesh.setVertexBufferBinding(posBuffer, 12, 0);
    mesh.setVertexBufferBinding(norBuffer, 12, 2);
    mesh.setVertexBufferBinding(uvBuffer, 8, 3);
    mesh.setIndices(indices);
    mesh.uploadData(false);
    mesh.addSubMesh(0, indices.length);

    const positions = mesh.getPositions();
    const normals = mesh.getNormals();
    const uvs = mesh.getUVs();

    expect(positions).deep.eq(rightPositions);
    expect(normals).deep.eq(rightNormals);
    expect(uvs).deep.eq(rightUVs);
  });

  it("Test vertexElement two-way setting", () => {
    const vertexCount = 4;
    const halfWidth = 0.5;
    const halfHeight = 0.5;
    const halfDepth = 0.5;
    const rightPositions = new Array<Vector3>(4);
    const rightNormals = new Array<Vector3>(4);
    const rightUVs = new Array<Vector2>(4);

    // 顶点
    const pos = new Float32Array(3 * vertexCount);
    // 法线
    const nor = new Float32Array(3 * vertexCount);
    // UV
    const uv = new Float32Array(2 * vertexCount);

    (pos[0] = -halfWidth), (pos[1] = halfHeight), (pos[2] = halfDepth);
    (pos[3] = halfWidth), (pos[4] = halfHeight), (pos[5] = halfDepth);
    (pos[6] = halfWidth), (pos[7] = -halfHeight), (pos[8] = halfDepth);
    (pos[9] = -halfWidth), (pos[10] = -halfHeight), (pos[11] = halfDepth);
    rightPositions[0] = new Vector3(-halfWidth, halfHeight, halfDepth);
    rightPositions[1] = new Vector3(halfWidth, halfHeight, halfDepth);
    rightPositions[2] = new Vector3(halfWidth, -halfHeight, halfDepth);
    rightPositions[3] = new Vector3(-halfWidth, -halfHeight, halfDepth);

    (nor[0] = 0), (nor[1] = 0), (nor[2] = 1);
    (nor[3] = 0), (nor[4] = 0), (nor[5] = 1);
    (nor[6] = 0), (nor[7] = 0), (nor[8] = 1);
    (nor[9] = 0), (nor[10] = 0), (nor[11] = 1);
    rightNormals[0] = new Vector3(0, 0, 1);
    rightNormals[1] = new Vector3(0, 0, 1);
    rightNormals[2] = new Vector3(0, 0, 1);
    rightNormals[3] = new Vector3(0, 0, 1);

    (uv[0] = 0), (uv[1] = 0);
    (uv[2] = 1), (uv[3] = 0);
    (uv[4] = 1), (uv[5] = 1);
    (uv[6] = 0), (uv[7] = 1);
    rightUVs[0] = new Vector2(0, 0);
    rightUVs[1] = new Vector2(1, 0);
    rightUVs[2] = new Vector2(1, 1);
    rightUVs[3] = new Vector2(0, 1);
    const posBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, pos, BufferUsage.Static, true);
    const norBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, nor, BufferUsage.Static, true);
    const uvBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, uv, BufferUsage.Static, true);
    const mesh = new ModelMesh(engine);
    const vertexElements = [
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.Normal, 0, VertexElementFormat.Vector3, 2),
      new VertexElement(VertexAttribute.UV, 0, VertexElementFormat.Vector2, 3)
    ];

    mesh.setPositions(rightPositions);
    expect(mesh.vertexElements.length).deep.eq(1);

    mesh.setPositions(null);
    expect(mesh.vertexElements.length).deep.eq(0);

    mesh.setPositions(rightPositions);
    expect(mesh.vertexElements.length).deep.eq(1);

    // Set vertexElements and clear before vertexElements
    mesh.setVertexElements(vertexElements);
    expect(mesh.vertexElements.length).deep.eq(3);

    // Set advanced normal data to null and remove normal vertexElement
    mesh.setNormals(null);
    expect(mesh.vertexElements.length).deep.eq(2);

    // Test normal data is null, then revert with advanced normal data
    const normalsTest = mesh.getNormals();
    expect(normalsTest).eq(null);
    mesh.setNormals(rightNormals);

    mesh.setVertexBufferBinding(posBuffer, 12, 0);
    mesh.setVertexBufferBinding(norBuffer, 12, 2);
    mesh.setVertexBufferBinding(uvBuffer, 8, 3);
    mesh.setIndices(indices);
    mesh.uploadData(false);
    mesh.addSubMesh(0, indices.length);

    const positions = mesh.getPositions();
    const normals = mesh.getNormals();
    const uvs = mesh.getUVs();

    expect(positions).deep.eq(rightPositions);
    expect(normals).deep.eq(rightNormals);
    expect(uvs).deep.eq(rightUVs);

    // Test set vertexElements after set positions
    mesh.setVertexElements(vertexElements);
    mesh.setPositions(rightPositions);
    expect(mesh.vertexElements.length).deep.eq(3);

    const positions1 = mesh.getPositions();
    const normals1 = mesh.getNormals();
    const uvs1 = mesh.getUVs();

    expect(positions1).deep.eq(rightPositions);
    expect(normals1).deep.eq(rightNormals);
    expect(uvs1).deep.eq(rightUVs);
  });

  it("Test blend shape buffer offset", () => {
    const mesh = new ModelMesh(engine);
    const deltaPositions = [new Vector3(0.0, 0.0, 0.0)];
    const blendShape = new BlendShape("BlendShapeTest");
    blendShape.addFrame(1.0, deltaPositions);
    mesh.addBlendShape(blendShape);
    const vertexElements = [
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.UV, 0, VertexElementFormat.Vector3, 1)
    ];
    // 顶点
    const pos = new Float32Array(3);
    // UV
    const uv = new Float32Array(2);
    (pos[0] = -1), (pos[1] = 1), (pos[2] = 1);
    (uv[0] = 0), (uv[1] = 0);
    const posBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, pos, BufferUsage.Static, true);
    const uvBuffer = new Buffer(engine, BufferBindFlag.VertexBuffer, uv, BufferUsage.Static, true);
    mesh.setVertexElements(vertexElements);
    mesh.setVertexBufferBinding(posBuffer, 12, 0);
    mesh.setVertexBufferBinding(uvBuffer, 8, 1);
    mesh.uploadData(false);
    expect(mesh.vertexBufferBindings.length).eq(3);
  });

  it("does not advance vertex data version when buffer readback throws", () => {
    const mesh = new ModelMesh(engine);
    const makeVertexBuffer = (x: number, readable: boolean): Buffer =>
      new Buffer(engine, BufferBindFlag.VertexBuffer, new Float32Array([x, 0, 0]), BufferUsage.Static, readable);

    const initial = makeVertexBuffer(1, true);
    const unreadable = makeVertexBuffer(3, false);
    const recovered = makeVertexBuffer(3, true);
    try {
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      mesh.setVertexBufferBinding(initial, 12, 0);
      expect(mesh.getPositions()![0].x).toBe(1);

      mesh.setVertexBufferBinding(unreadable, 12, 0);
      expect(() => mesh.getPositions()).toThrow();
      expect(() => mesh.getPositions()).toThrow();

      mesh.setVertexBufferBinding(recovered, 12, 0);
      expect(mesh.getPositions()![0].x).toBe(3);
    } finally {
      mesh.destroy();
      initial.destroy();
      unreadable.destroy();
      recovered.destroy();
    }
  });

  it("reads positions from the new byte offset after a layout change", () => {
    const mesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 4, 5, 6]),
      BufferUsage.Static,
      true
    );
    try {
      mesh.setVertexBufferBinding(buffer, 24, 0);
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      expect(mesh.getPositions()![0]).toMatchObject({ x: 1, y: 2, z: 3 });

      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 12, VertexElementFormat.Vector3, 0)]);
      expect(mesh.getPositions()![0]).toMatchObject({ x: 4, y: 5, z: 6 });
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it("reads non-position attributes from new byte offsets after a layout change", () => {
    const mesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 4, 5, 6, 0.1, 0.2, 0.3, 0.4]),
      BufferUsage.Static,
      true
    );
    try {
      mesh.setVertexBufferBinding(buffer, 40, 0);
      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.UV, 24, VertexElementFormat.Vector2, 0)
      ]);
      expect(mesh.getNormals()![0]).toMatchObject({ x: 1, y: 2, z: 3 });
      expect(mesh.getUVs()![0].x).toBeCloseTo(0.1);
      expect(mesh.getUVs()![0].y).toBeCloseTo(0.2);

      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.UV, 32, VertexElementFormat.Vector2, 0)
      ]);
      expect(mesh.getNormals()![0]).toMatchObject({ x: 4, y: 5, z: 6 });
      expect(mesh.getUVs()![0].x).toBeCloseTo(0.3);
      expect(mesh.getUVs()![0].y).toBeCloseTo(0.4);
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it("preserves pending normal writes and clears superseded pending writes across setVertexElements", () => {
    const mesh = new ModelMesh(engine);
    const readable = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 0, 0, 1]),
      BufferUsage.Static,
      true
    );
    const unreadable = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([9, 9, 9]),
      BufferUsage.Static,
      false
    );
    try {
      mesh.setVertexBufferBinding(readable, 24, 0);
      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0)
      ]);
      expect(mesh.getNormals()![0]).toMatchObject({ x: 0, y: 0, z: 1 });

      mesh.setNormals([new Vector3(0, 1, 0)]);
      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0)
      ]);
      mesh.uploadData(false);
      expect(new Float32Array(readable.data!.buffer).slice(3, 6)).toEqual(new Float32Array([0, 1, 0]));

      mesh.setPositions([new Vector3(4, 5, 6)]);
      mesh.setVertexBufferBinding(unreadable, 12, 1);
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 1)]);
      expect(() => mesh.uploadData(false)).not.toThrow();
    } finally {
      mesh.destroy();
      readable.destroy();
      unreadable.destroy();
    }
  });

  it("reads attributes cleanly after removing and re-adding or appending vertex elements", () => {
    const mesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 0, 1, 0]),
      BufferUsage.Static,
      true
    );
    try {
      mesh.setVertexBufferBinding(buffer, 24, 0);
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0)
      ]);
      expect(mesh.getNormals()![0]).toMatchObject({ x: 0, y: 1, z: 0 });

      mesh.setVertexElements([]);
      mesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
        new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0)
      ]);
      expect(mesh.getPositions()![0]).toMatchObject({ x: 1, y: 2, z: 3 });
      expect(mesh.getNormals()![0]).toMatchObject({ x: 0, y: 1, z: 0 });
      expect(() => mesh.uploadData(false)).not.toThrow();
    } finally {
      mesh.destroy();
      buffer.destroy();
    }
  });

  it("returns null on unbound slots and resets internal vertex element state after setVertexElements", () => {
    const mesh = new ModelMesh(engine);
    const dynamicMesh = new ModelMesh(engine);
    const releasedMesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3]),
      BufferUsage.Static,
      true
    );
    try {
      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      expect(mesh.getPositions()).toBeNull();

      mesh.setVertexBufferBinding(buffer, 12, 0);
      expect(mesh.getPositions()![0]).toMatchObject({ x: 1, y: 2, z: 3 });

      mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 1)]);
      expect(mesh.getPositions()).toBeNull();

      dynamicMesh.setPositions([new Vector3(7, 8, 9)]);
      dynamicMesh.uploadData(false);
      dynamicMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      expect(dynamicMesh.getPositions()).toBeNull();

      dynamicMesh.setVertexBufferBinding(buffer, 12, 0);
      dynamicMesh.setNormals([new Vector3(0, 1, 0)]);
      dynamicMesh.uploadData(false);
      expect(new Float32Array(buffer.data!.buffer)).toEqual(new Float32Array([1, 2, 3]));
      expect(dynamicMesh.getPositions()![0]).toMatchObject({ x: 1, y: 2, z: 3 });
      expect(dynamicMesh.getNormals()![0]).toMatchObject({ x: 0, y: 1, z: 0 });

      releasedMesh.setPositions([new Vector3(7, 8, 9)]);
      releasedMesh.uploadData(true);
      releasedMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      expect(releasedMesh.getPositions()).toBeNull();
    } finally {
      mesh.destroy();
      dynamicMesh.destroy();
      releasedMesh.destroy();
      buffer.destroy();
    }
  });

  it("uploads cleanly when positions are cleared back to null before uploadData", () => {
    const mesh = new ModelMesh(engine);
    try {
      mesh.setPositions([new Vector3(1, 2, 3)]);
      mesh.setPositions(null);
      expect(() => mesh.uploadData(false)).not.toThrow();
    } finally {
      mesh.destroy();
    }
  });

  it("tracks geometry revisions across setters, buffer writes, layout changes, and uploadData(true)", () => {
    const mesh = new ModelMesh(engine);
    const bufferMesh = new ModelMesh(engine);
    const buffer = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 4, 5, 6]),
      BufferUsage.Static,
      true
    );
    try {
      const initial = mesh._getGeometryVersion(false);
      mesh.setPositions([new Vector3(1, 0, 0)]);
      const afterPositions = mesh._getGeometryVersion(false);
      expect(afterPositions).toBeGreaterThan(initial);

      mesh.setIndices(new Uint16Array([0, 0, 0]));
      expect(mesh._getGeometryVersion(false)).toBe(afterPositions);
      const afterIndices = mesh._getGeometryVersion(true);
      expect(afterIndices).toBeGreaterThan(afterPositions);

      // Releasing CPU data preserves geometry revision while still blocking direct CPU readback.
      mesh.uploadData(true);
      expect(mesh._getGeometryVersion(false)).toBe(afterPositions);
      expect(mesh._getGeometryVersion(true)).toBe(afterIndices);
      expect(() => mesh.getPositions()).toThrow();
      expect(() => mesh.getIndices()).toThrow();

      // Buffer-backed mesh advances revision eagerly without calling getPositions(), across buffer writes and setVertexElements layout updates.
      bufferMesh.setVertexBufferBinding(buffer, 24, 0);
      const posEl = new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0);
      bufferMesh.setVertexElements([posEl]);
      const bufRev1 = bufferMesh._getGeometryVersion(false);
      expect(bufferMesh._getGeometryVersion(false)).toBe(bufRev1);

      buffer.setData(new Float32Array([7, 8, 9, 4, 5, 6]));
      const bufRev2 = bufferMesh._getGeometryVersion(false);
      expect(bufRev2).toBeGreaterThan(bufRev1);

      posEl.offset = 12;
      bufferMesh.setVertexElements([posEl]);
      const bufRev3 = bufferMesh._getGeometryVersion(false);
      expect(bufRev3).toBeGreaterThan(bufRev2);
      expect(bufferMesh.getPositions()![0]).toMatchObject({ x: 4, y: 5, z: 6 });

      posEl.bindingIndex = 2;
      bufferMesh.setVertexElements([posEl]);
      const bufRev4 = bufferMesh._getGeometryVersion(false);
      expect(bufRev4).toBeGreaterThan(bufRev3);
      expect(bufferMesh.getPositions()).toBeNull();

      posEl.bindingIndex = 0;
      bufferMesh.setVertexElements([posEl]);
      const bufRev5 = bufferMesh._getGeometryVersion(false);
      expect(bufRev5).toBeGreaterThan(bufRev4);
      bufferMesh.uploadData(true);
      expect(bufferMesh._getGeometryVersion(false)).toBe(bufRev5);
      buffer.setData(new Float32Array([1, 1, 1, 9, 9, 9]));
      expect(bufferMesh._getGeometryVersion(false)).toBeGreaterThan(bufRev5);

      // Internal Position element created by uploadData preserves revision across uploadData(false) and uploadData(true).
      const internalMesh = new ModelMesh(engine);
      try {
        internalMesh.setPositions([new Vector3(1, 0, 0), new Vector3(2, 0, 0)]);
        const revBeforeUpload = internalMesh._getGeometryVersion(false);
        internalMesh.uploadData(false);
        expect(internalMesh._getGeometryVersion(false)).toBe(revBeforeUpload);
        internalMesh.uploadData(true);
        expect(internalMesh._getGeometryVersion(false)).toBe(revBeforeUpload);
      } finally {
        internalMesh.destroy();
      }

      // Clearing raw-VB positions via setPositions(null) without prior getPositions() removes POSITION and advances revision.
      const clearVb = new Buffer(
        engine,
        BufferBindFlag.VertexBuffer,
        new Float32Array([1, 2, 3]),
        BufferUsage.Static,
        true
      );
      const clearMesh = new ModelMesh(engine);
      try {
        clearMesh.setVertexBufferBinding(clearVb, 12, 0);
        clearMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
        const revBeforeClear = clearMesh._getGeometryVersion(false);
        clearMesh.setPositions(null);
        expect(clearMesh.vertexCount).toBe(0);
        expect(clearMesh._readPhysicsPositions()).toBeNull();
        expect(clearMesh._getGeometryVersion(false)).toBeGreaterThan(revBeforeClear);
        clearMesh.uploadData(false);
        expect(clearMesh.getVertexElement(VertexAttribute.Position)).toBeUndefined();
      } finally {
        clearMesh.destroy();
        clearVb.destroy();
      }
    } finally {
      mesh.destroy();
      bufferMesh.destroy();
      buffer.destroy();
    }
  });

  it("reads physics positions directly from CPU arrays or vertex buffers without caching Vector3[]", () => {
    const cpuMesh = new ModelMesh(engine);
    const vbMesh = new ModelMesh(engine);
    const tightBuf = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3, 4, 5, 6]),
      BufferUsage.Static,
      true
    );
    const normBuf = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Int16Array([32767, -32767, 0, 0]),
      BufferUsage.Static,
      true
    );
    const paddedRaw = new Uint8Array(112); // 2 * 48-byte stride + 16 trailing bytes
    new Float32Array(paddedRaw.buffer).set([1, 2, 3], 0);
    new Float32Array(paddedRaw.buffer).set([4, 5, 6], 12);
    const paddedBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, paddedRaw, BufferUsage.Static, true);
    const unalignedBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, new Uint8Array(10), BufferUsage.Static, true);
    const unreadableBuf = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([1, 2, 3]),
      BufferUsage.Static,
      false
    );
    try {
      cpuMesh.setPositions([new Vector3(1, 2, 3), new Vector3(4, 5, 6)]);
      expect(Array.from(cpuMesh._readPhysicsPositions() as Float32Array)).toEqual([1, 2, 3, 4, 5, 6]);

      cpuMesh.setPositions([new Vector3(1, Number.POSITIVE_INFINITY, 3)]);
      expect(cpuMesh._readPhysicsPositions()).toBe(false);
      cpuMesh.setPositions([new Vector3(1e40, 0, 0)]);
      expect(cpuMesh._readPhysicsPositions()).toBe(false);

      // Tightly packed Float32x3 returns a zero-copy view over buffer.data without allocating Vector3[].
      vbMesh.setVertexBufferBinding(tightBuf, 12, 0);
      vbMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      const tightView = vbMesh._readPhysicsPositions() as Float32Array;
      expect(tightView.buffer).toBe(tightBuf.data!.buffer);
      expect(Array.from(tightView)).toEqual([1, 2, 3, 4, 5, 6]);
      expect((vbMesh as any)._positions).toBeNull();

      vbMesh.setVertexBufferBinding(normBuf, 8, 0);
      vbMesh.setVertexElements([
        new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.NormalizedShort4, 0)
      ]);
      const normOut = vbMesh._readPhysicsPositions() as Float32Array;
      expect(normOut.length).toBe(3);
      expect(normOut[0]).toBeCloseTo(1);
      expect(normOut[1]).toBeCloseTo(-1);
      expect(normOut[2]).toBeCloseTo(0);
      expect((vbMesh as any)._positions).toBeNull();

      // Padded buffer floors vertex count and avoids reading past complete vertices.
      vbMesh.setVertexBufferBinding(paddedBuf, 48, 0);
      vbMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
      expect(Array.from(vbMesh._readPhysicsPositions() as Float32Array)).toEqual([1, 2, 3, 4, 5, 6]);

      // Zero stride returns null; unaligned byteLength returns false without throwing; unreadable returns undefined.
      vbMesh.setVertexBufferBinding(paddedBuf, 0, 0);
      expect(vbMesh._readPhysicsPositions()).toBeNull();
      vbMesh.setVertexBufferBinding(unalignedBuf, 10, 0);
      expect(vbMesh._readPhysicsPositions()).toBe(false);
      vbMesh.setVertexBufferBinding(unreadableBuf, 12, 0);
      expect(vbMesh._readPhysicsPositions()).toBeUndefined();

      // Lower-dimensional POSITION formats zero-fill missing components identically in _readPhysicsPositions and getPositions.
      const vec2Buf = new Buffer(
        engine,
        BufferBindFlag.VertexBuffer,
        new Float32Array([-1, -1, 1, -1, 0, 1]),
        BufferUsage.Static,
        true
      );
      const vec2StridedBuf = new Buffer(
        engine,
        BufferBindFlag.VertexBuffer,
        new Float32Array([-1, -1, 99, 1, -1, 99, 0, 1, 99]),
        BufferUsage.Static,
        true
      );
      const floatBuf = new Buffer(
        engine,
        BufferBindFlag.VertexBuffer,
        new Float32Array([2, 5]),
        BufferUsage.Static,
        true
      );
      const vec2Mesh = new ModelMesh(engine);
      const vec2StridedMesh = new ModelMesh(engine);
      const floatMesh = new ModelMesh(engine);
      try {
        vec2Mesh.setVertexBufferBinding(vec2Buf, 8, 0);
        vec2Mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector2, 0)]);
        expect(Array.from(vec2Mesh._readPhysicsPositions() as Float32Array)).toEqual([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
        expect(vec2Mesh.getPositions()!.map((p) => [p.x, p.y, p.z])).toEqual([
          [-1, -1, 0],
          [1, -1, 0],
          [0, 1, 0]
        ]);

        // Vector2 packed into a 12-byte stride must not bypass fast path and read the trailing attribute as Z.
        vec2StridedMesh.setVertexBufferBinding(vec2StridedBuf, 12, 0);
        vec2StridedMesh.setVertexElements([
          new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector2, 0)
        ]);
        expect(Array.from(vec2StridedMesh._readPhysicsPositions() as Float32Array)).toEqual([
          -1, -1, 0, 1, -1, 0, 0, 1, 0
        ]);

        vec2Buf.setData(new Float32Array([-1, Number.NaN, 1, -1, 0, 1]));
        expect(vec2Mesh._readPhysicsPositions()).toBe(false);

        floatMesh.setVertexBufferBinding(floatBuf, 4, 0);
        floatMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Float, 0)]);
        expect(Array.from(floatMesh._readPhysicsPositions() as Float32Array)).toEqual([2, 0, 0, 5, 0, 0]);
        expect(floatMesh.getPositions()!.map((p) => [p.x, p.y, p.z])).toEqual([
          [2, 0, 0],
          [5, 0, 0]
        ]);
      } finally {
        vec2Mesh.destroy();
        vec2StridedMesh.destroy();
        floatMesh.destroy();
        vec2Buf.destroy();
        vec2StridedBuf.destroy();
        floatBuf.destroy();
      }
    } finally {
      cpuMesh.destroy();
      vbMesh.destroy();
      tightBuf.destroy();
      normBuf.destroy();
      paddedBuf.destroy();
      unalignedBuf.destroy();
      unreadableBuf.destroy();
    }
  });
});
