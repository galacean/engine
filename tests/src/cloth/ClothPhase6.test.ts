import {
  BoxColliderShape,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  CapsuleColliderShape,
  CharacterController,
  Entity,
  Matrix,
  MeshColliderShape,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  PBRMaterial,
  RenderFace,
  Skin,
  SkinnedMeshRenderer,
  StaticCollider,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import {
  Cloth,
  ClothBoxCollider,
  ClothFabricDescriptor,
  ClothRuntime,
  ClothSimulationSpace,
  ClothSphereCollider,
  ClothStepViews,
  ClothTopologyBuffers,
  IClothBackend,
  IClothFabric,
  IClothInstance
} from "@galacean/engine-cloth";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhysics } from "../utils/physics";

let engine: WebGLEngine;
let root: Entity;

beforeAll(async () => {
  await ClothRuntime.initialize();
  engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
});

beforeEach(() => {
  root = engine.sceneManager.activeScene!.createRootEntity();
});

afterEach(() => {
  root.destroy();
});

afterAll(() => {
  engine.destroy();
});

function stepScene(dt = 1 / 60, withPhysics = false): void {
  const scene = engine.sceneManager.activeScene!;
  scene._updateRendering(dt);
  if (withPhysics) scene.physics._update(dt);
}

function makeQuadGridMesh(
  nx: number,
  nz: number,
  width: number,
  depth: number,
  y0 = 0,
  noLongerAccessible = true
): ModelMesh {
  const m = new ModelMesh(engine);
  const positions: Vector3[] = [];
  const normals: Vector3[] = [];
  const indices: number[] = [];
  for (let iz = 0; iz <= nz; iz++) {
    for (let ix = 0; ix <= nx; ix++) {
      positions.push(new Vector3((ix / nx - 0.5) * width, y0, (iz / nz - 0.5) * depth));
      normals.push(new Vector3(0, 1, 0));
    }
  }
  const stride = nx + 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  m.setPositions(positions);
  m.setNormals(normals);
  m.setIndices(new Uint16Array(indices));
  m.addSubMesh(0, indices.length, MeshTopology.Triangles);
  m.uploadData(noLongerAccessible);
  return m;
}

function makeVerticalGridMesh(
  nx: number,
  ny: number,
  width: number,
  height: number,
  noLongerAccessible = true
): ModelMesh {
  const m = new ModelMesh(engine);
  const positions: Vector3[] = [];
  const normals: Vector3[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= ny; iy++) {
    for (let ix = 0; ix <= nx; ix++) {
      positions.push(new Vector3((ix / nx - 0.5) * width, (1 - iy / ny) * height, 0));
      normals.push(new Vector3(0, 0, 1));
    }
  }
  const stride = nx + 1;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  m.setPositions(positions);
  m.setNormals(normals);
  m.setIndices(new Uint16Array(indices));
  m.addSubMesh(0, indices.length, MeshTopology.Triangles);
  m.uploadData(noLongerAccessible);
  return m;
}

function createCloth(mesh: ModelMesh, parent: Entity = root): { entity: Entity; renderer: MeshRenderer; cloth: Cloth } {
  const entity = parent.createChild("cloth");
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = mesh;
  const mat = new PBRMaterial(engine);
  mat.renderFace = RenderFace.Double;
  renderer.setMaterial(mat);
  const cloth = entity.addComponent(Cloth);
  cloth.sleepWhenCulled = false;
  cloth.solverFrequency = 120;
  return { entity, renderer, cloth };
}

describe("Cloth Phase 6 & 1.0 Backend Contracts", () => {
  it("collides against PhysX CharacterController (unrotated shape offset + upDirection) and skips MeshColliderShape safely", () => {
    // 1. CharacterController with rotated entity, non-zero shape.position, and custom upDirection (+X):
    //    PhysXCharacterController keeps shape.position unrotated by entity rotation and aligns capsule to upDirection.
    const ctrlEntity = root.createChild("controller");
    ctrlEntity.transform.setPosition(0, 0, 0);
    ctrlEntity.transform.setRotation(0, 0, 90);
    ctrlEntity.transform.setScale(2, 1, 1);
    const ctrl = ctrlEntity.addComponent(CharacterController);
    ctrl.upDirection = new Vector3(1, 0, 0);
    const capShape = new CapsuleColliderShape();
    capShape.radius = 0.5;
    capShape.height = 2.0; // halfHeight = 1.0 along +X (upDirection), radius along Y/Z = 0.5 * max(2, 1) = 1.0
    capShape.position.set(1, 0, 0); // unrotated offset * abs(scale) -> center at (2, 0, 0), NOT (0, 2, 0)
    ctrl.addShape(capShape);

    const probe = new ModelMesh(engine);
    probe.setPositions([new Vector3(2.9, 0.2, 0), new Vector3(2.9, 0.2, 0.2), new Vector3(2.7, 0.2, 0)]);
    probe.setIndices(new Uint16Array([0, 1, 2]));
    probe.addSubMesh(0, 3);
    probe.uploadData(true);

    const { cloth } = createCloth(probe);
    cloth.gravity.set(0, 0, 0);
    cloth.collisionMargin = 0;
    cloth.colliders = [ctrl];
    stepScene(1 / 60);

    const out = new Vector3();
    cloth.readVertex(0, out);
    // Capsule spans x in [1, 3] with radius 1.0, so (2.9, 0.2, 0) is pushed outward in +Y to y ~= 1.0.
    expect(out.y).toBeGreaterThan(0.95);

    // 2. CharacterController with BoxColliderShape in Local simulation space at x = 1e5.
    const farX = 100_000;
    const farCtrlEntity = root.createChild("farController");
    farCtrlEntity.transform.setPosition(farX, 0, 0);
    farCtrlEntity.transform.setRotation(0, 45, 0);
    const farCtrl = farCtrlEntity.addComponent(CharacterController);
    const farBox = new BoxColliderShape();
    farBox.size.set(2, 1, 2);
    farBox.position.set(0.5, 0, 0);
    farCtrl.addShape(farBox);

    const farSheet = makeQuadGridMesh(1, 1, 0.4, 0.4, 0.7);
    const { entity: farEnt, cloth: farCloth } = createCloth(farSheet);
    farEnt.transform.setPosition(farX + 0.5, 0, 0);
    farCloth.simulationSpace = ClothSimulationSpace.Local;
    farCloth.gravity.set(0, -15, 0);
    farCloth.collisionMargin = 0.02;
    farCloth.colliders = [farCtrl];
    for (let i = 0; i < 20; i++) stepScene(1 / 60);
    farCloth.readVertex(0, out);
    expect(out.y).toBeGreaterThanOrEqual(0.5);

    // 3. StaticCollider containing a MeshColliderShape + sibling BoxColliderShape skips MeshColliderShape without throwing.
    const accessiblePlate = makeQuadGridMesh(2, 2, 4, 4, 0, false);
    const mixedEntity = root.createChild("mixedStatic");
    const staticCol = mixedEntity.addComponent(StaticCollider);
    const meshShape = new MeshColliderShape();
    meshShape.mesh = accessiblePlate;
    staticCol.addShape(meshShape);
    const boxShape = new BoxColliderShape();
    boxShape.size.set(4, 0.2, 4);
    boxShape.position.set(0, -0.1, 0);
    staticCol.addShape(boxShape);

    const drape = makeQuadGridMesh(2, 2, 1, 1, 0.25);
    const { cloth: c2 } = createCloth(drape);
    c2.colliders = [staticCol];
    c2.collisionMargin = 0.02;
    for (let i = 0; i < 25; i++) stepScene(1 / 60);
    const v2 = new Float32Array(c2.particleCount * 3);
    c2.readVertices(v2);
    for (let i = 0; i < v2.length; i += 3) {
      expect(v2[i + 1]).toBeGreaterThanOrEqual(0.01);
    }
  });

  it("supports custom IClothBackend via ClothRuntime.setBackend(), gpuVertexBuffer zero-upload hook, and LIFO teardown", async () => {
    const events: string[] = [];
    const gpuBuffers: Buffer[] = [];
    const createViews = (vertexCount: number, hasTangents: boolean): ClothStepViews => {
      const stride = hasTangents ? 10 : 6;
      const stateBuf = new ArrayBuffer(24 * 4);
      const pinsBuf = new ArrayBuffer(8 * 4 * 8);
      const colsBuf = new ArrayBuffer(8 * 22 * 4);
      const tgtsBuf = new ArrayBuffer(8 * 16 * 4);
      const vertices = new Float32Array(vertexCount * stride);
      const bounds = new Float32Array([-1, -2, -3, 4, 5, 6]);
      return {
        params: new Float32Array(49),
        stateF64: new Float64Array(stateBuf),
        stateF32: new Float32Array(stateBuf),
        stateU32: new Uint32Array(stateBuf),
        pins: new Float32Array(pinsBuf),
        pinsU32: new Uint32Array(pinsBuf),
        colliders: new Float32Array(colsBuf),
        collidersU32: new Uint32Array(colsBuf),
        targets: new Float32Array(tgtsBuf),
        targetsU32: new Uint32Array(tgtsBuf),
        vertices,
        bounds
      };
    };
    const createTopo = (desc: ClothFabricDescriptor): ClothTopologyBuffers => {
      const rmLen = desc.hasProxy ? desc.vertexCount * 4 : desc.vertexCount;
      const rmBuf = new ArrayBuffer(rmLen * 4);
      return {
        rest: new Float32Array(desc.particleCount * 3),
        renderMap: new Uint32Array(rmBuf),
        renderMapF32: new Float32Array(rmBuf),
        normalGroups: new Uint32Array(desc.vertexCount),
        triangles: new Uint32Array(desc.renderTriangleCount * 3),
        simTriangles: new Uint32Array(desc.hasProxy ? desc.simTriangleCount * 3 : 0),
        stretchEdges: new Uint32Array(desc.stretchEdgeCount * 2),
        bendEdges: new Uint32Array(desc.bendEdgeCount * 2),
        uv: new Float32Array(desc.hasTangents ? desc.vertexCount * 2 : 0),
        restTangents: new Float32Array(desc.hasTangents ? desc.vertexCount * 4 : 0),
        anchors: new Uint32Array(desc.particleCount),
        tetherLengths: new Float32Array(desc.particleCount)
      };
    };

    const customBackend: IClothBackend = {
      createFabric(desc: ClothFabricDescriptor): IClothFabric {
        const topo = createTopo(desc);
        return {
          acquireTopology: () => topo,
          cook: () => {
            events.push("fabric:cook");
          },
          destroy: () => {
            events.push("fabric:destroy");
          }
        };
      },
      createInstance(desc: ClothFabricDescriptor): IClothInstance {
        return this.createInstanceFromFabric(this.createFabric(desc), desc.particleCount);
      },
      createInstanceFromFabric(_fabric: IClothFabric, _pinCapacity: number): IClothInstance {
        const views = createViews(4, false);
        const gpuBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, 4 * 6 * 4, BufferUsage.Dynamic);
        gpuBuffers.push(gpuBuf);
        return {
          gpuVertexBuffer: gpuBuf,
          setFabric: () => {},
          acquireTopology: () => null,
          acquireViews: () => views,
          reserve: () => {},
          reset: () => {},
          step: () => {
            views.vertices.set([7, 8, 9, 0, 1, 0], 0);
            views.bounds.set([-2, -3, -4, 7, 8, 9]);
            return 1;
          },
          transport: () => {},
          applyImpulse: () => {},
          setParticle: () => true,
          destroy: () => {
            events.push("instance:destroy");
          }
        };
      },
      dispose: () => {
        events.push("backend:dispose");
      }
    };

    try {
      ClothRuntime.setBackend(customBackend);
      expect(ClothRuntime.backend).toBe(customBackend);

      const sheet = makeQuadGridMesh(1, 1, 1, 1, 0);
      const { renderer, cloth } = createCloth(sheet);
      stepScene(1 / 60);

      const gpuBuf = gpuBuffers[0]!;
      const uploadSpy = vi.spyOn(gpuBuf, "setData");
      const overridePrim = renderer["_overridePrimitive"]!;
      const boundBuf = overridePrim.vertexBufferBindings[overridePrim._vertexElementMap.POSITION.bindingIndex]!.buffer;
      expect(boundBuf).toBe(gpuBuf);

      stepScene(1 / 60);
      // Backend-owned gpuVertexBuffer must skip CPU setData upload.
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(renderer.bounds.max.x).toBe(7);
      expect(renderer.bounds.max.y).toBe(8);
      expect(renderer.bounds.max.z).toBe(9);
      const v0 = new Vector3();
      expect(cloth.readVertex(0, v0)).toBe(true);
      expect(v0).toEqual(new Vector3(7, 8, 9));

      // Disposing runtime tears down live instances BEFORE shared fabrics BEFORE backend.dispose(),
      // and must NOT destroy the backend-owned gpuVertexBuffer.
      ClothRuntime.dispose();
      expect(gpuBuf.destroyed).toBe(false);
      expect(events).toEqual(["fabric:cook", "instance:destroy", "fabric:destroy", "backend:dispose"]);
    } finally {
      for (const b of gpuBuffers) b.destroy();
      ClothRuntime.dispose();
      await ClothRuntime.initialize();
    }

    // Default WasmClothBackend guards against use-after-free on destroyed IClothFabric,
    // and adding soft pins on a 0-pin shared-fabric cloth grows pins in-place without recreating the session.
    const wasmBackend = ClothRuntime.backend!;
    const tmpFabric = wasmBackend.createFabric({
      particleCount: 3,
      vertexCount: 3,
      simTriangleCount: 1,
      renderTriangleCount: 1,
      stretchEdgeCount: 3,
      bendEdgeCount: 0,
      hasTangents: false,
      hasProxy: false
    });
    tmpFabric.destroy();
    expect(() => wasmBackend.createInstanceFromFabric(tmpFabric, 0)).toThrow(/invalidated/i);

    const softMesh = makeQuadGridMesh(1, 1, 1, 1, 0);
    const { renderer: softRenderer, cloth: softCloth } = createCloth(softMesh);
    softCloth.gravity.set(0, 0, 0);
    stepScene(1 / 60);
    const initialPrim = softRenderer["_overridePrimitive"];
    const anchor = root.createChild("softAnchor");
    softCloth.setPins([{ vertex: 0, weight: 0.5, target: anchor }]);
    expect(softRenderer["_overridePrimitive"]).toBe(initialPrim);
    anchor.transform.position.x = 2;
    stepScene(1 / 60);
    const vSoft = new Vector3();
    softCloth.readVertex(0, vSoft);
    expect(vSoft.x).toBeGreaterThan(0);
  });

  it("swept CCD catches fast BoxCollider pass-through", () => {
    const boxEntity = root.createChild("fastBox");
    const box = boxEntity.addComponent(ClothBoxCollider);
    box.size.set(2, 0.1, 2);

    const m = new ModelMesh(engine);
    m.setPositions([new Vector3(0, 0.3, 0), new Vector3(0.2, 0.3, 0), new Vector3(0, 0.3, 0.2)]);
    m.setIndices(new Uint16Array([0, 1, 2]));
    m.addSubMesh(0, 3);
    m.uploadData(true);

    const { cloth } = createCloth(m);
    cloth.gravity.set(0, 0, 0);
    cloth.continuousCollision = true;
    cloth.colliders = [box];
    stepScene(1 / 60);
    // Launch fast downward through thin obstacle (0.3 -> -0.5).
    cloth.addImpulse(new Vector3(0, -1.5, 0));
    for (let s = 0; s < 10; s++) stepScene(1 / 60);

    const p = new Float32Array(9);
    cloth.readVertices(p);
    expect(p[1]).toBeGreaterThanOrEqual(0.04);
  });

  it("decouples quad diagonal shearCompliance from structural stretchCompliance", () => {
    const run = (shearComp: number) => {
      const e = root.createChild("shearCase");
      const m = makeVerticalGridMesh(2, 2, 2, 2);
      const { cloth } = createCloth(m, e);
      cloth.stretchCompliance = 0;
      cloth.bendCompliance = 1;
      cloth.tetherStiffness = 0;
      cloth.shearCompliance = shearComp;
      cloth.gravity.set(30, -9.81, 0);
      cloth.setPins([{ vertex: 0 }, { vertex: 1 }, { vertex: 2 }]);
      for (let i = 0; i < 30; i++) stepScene(1 / 60);
      const verts = new Float32Array(m.vertexCount * 3);
      cloth.readVertices(verts);
      e.destroy();
      return verts[8 * 3]; // bottom-right corner X
    };
    const stiffX = run(0);
    const looseX = run(0.1);
    expect(looseX).toBeGreaterThan(stiffX + 0.05);
  });

  it("supports blendWeight on skinned meshes", () => {
    const m = new ModelMesh(engine);
    // Horizontal cantilevered triangle so vertices 1 and 2 swing down freely under gravity.
    m.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 1)]);
    m.setNormals([new Vector3(0, 1, 0), new Vector3(0, 1, 0), new Vector3(0, 1, 0)]);
    m.setBoneIndices([new Vector4(0, 0, 0, 0), new Vector4(0, 0, 0, 0), new Vector4(0, 0, 0, 0)]);
    m.setBoneWeights([new Vector4(1, 0, 0, 0), new Vector4(1, 0, 0, 0), new Vector4(1, 0, 0, 0)]);
    m.setIndices(new Uint16Array([0, 1, 2]));
    m.addSubMesh(0, 3);
    m.uploadData(true);

    const bone = root.createChild("bone");
    const skin = new Skin("skin");
    skin.skeleton = "bone";
    skin.joints = ["bone"];
    skin.bones = [bone];
    skin.rootBone = bone;
    const inv = new Matrix();
    inv.identity();
    skin.inverseBindMatrices = [inv];

    const charEnt = root.createChild("skinned");
    const sr = charEnt.addComponent(SkinnedMeshRenderer);
    sr.mesh = m;
    sr.skin = skin;
    const cloth = charEnt.addComponent(Cloth);
    cloth.renderer = sr;
    cloth.sleepWhenCulled = false;
    cloth.solverFrequency = 120;
    cloth.gravity.set(0, -20, 0);
    cloth.setSkinnedConstraints({ maxDistances: [0, 2, 2] });

    // Free fall under gravity first.
    for (let i = 0; i < 15; i++) stepScene(1 / 60);
    const fallen = new Vector3();
    cloth.readVertex(1, fallen);
    expect(fallen.y).toBeLessThan(-0.3);

    // blendWeight = 0.5 renders halfway between target (0) and simulated pose while preserving simulation state.
    cloth.blendWeight = 0.5;
    stepScene(1 / 60);
    const half = new Vector3();
    cloth.readVertex(1, half);
    expect(half.y).toBeLessThan(-0.15);
    expect(half.y).toBeGreaterThan(-0.7);

    // blendWeight = 0 snaps rendered output back to target (0).
    cloth.blendWeight = 0;
    stepScene(1 / 60);
    const locked = new Vector3();
    cloth.readVertex(1, locked);
    expect(locked.y).toBeCloseTo(0, 3);
  });

  it.each([false, true])("keeps weighted pins and impulses inside subMeshIndex (skinned=%s)", (skinned) => {
    const m = new ModelMesh(engine);
    // SubMesh 0 (rigid top triangle at y=2), SubMesh 1 (loose bottom triangle starting at y=0, z=1).
    m.setPositions([
      new Vector3(0, 2, 0),
      new Vector3(1, 2, 0),
      new Vector3(0, 2, 1),
      new Vector3(0, 0, 0),
      new Vector3(1, 0, 0),
      new Vector3(0, 0, 1)
    ]);
    m.setIndices(new Uint16Array([0, 1, 2, 3, 4, 5]));
    m.addSubMesh(0, 3);
    m.addSubMesh(3, 3);
    const entity = root.createChild();
    const bone = root.createChild();
    const renderer = skinned ? entity.addComponent(SkinnedMeshRenderer) : entity.addComponent(MeshRenderer);
    if (renderer instanceof SkinnedMeshRenderer) {
      m.setBoneIndices(new Array(6).fill(new Vector4()));
      m.setBoneWeights(new Array(6).fill(new Vector4(1, 0, 0, 0)));
      const skin = new Skin("skin");
      skin.bones = [bone];
      skin.inverseBindMatrices = [new Matrix()];
      renderer.skin = skin;
    }
    m.uploadData(true);

    renderer.mesh = m;
    const cloth = entity.addComponent(Cloth);
    cloth.subMeshIndex = 1;
    cloth.gravity.set(0, -10, 0);
    cloth.setPins([{ vertex: 1, weight: 0 }], Float32Array.of(0.1, 0.1, 0, 1, 1, 0));
    stepScene();
    bone.transform.position.y = 0.5;
    cloth.addImpulse(new Vector3(0, 0.001, 0));
    for (let i = 0; i < 20; i++) stepScene(1 / 60);

    const point = new Vector3();
    for (let i = 0; i < 3; i++) {
      expect(cloth.readVertex(i, point)).toBe(true);
      expect(point.y).toBeCloseTo(skinned ? 2.5 : 2, 5);
    }
    cloth.readVertex(5, point);
    expect(point.y).toBeLessThan(-0.3);
  });

  it("Three.js webgpu_compute_cloth & webgl_animation_cloth parity: sheen, wind, moving sphere, wireframe & runtime drag", () => {
    const sphereEnt = root.createChild("movingSphere");
    const sc = sphereEnt.addComponent(ClothSphereCollider);
    sc.radius = 0.45;
    sphereEnt.transform.setPosition(0, 0.2, 0.6);

    const grid = makeVerticalGridMesh(4, 4, 2, 2);
    const { renderer, cloth } = createCloth(grid);
    const pbr = renderer.getMaterial() as PBRMaterial;
    pbr.sheenColor.set(0.9, 0.8, 1.0, 1.0);
    pbr.sheenRoughness = 0.4;
    expect(pbr.renderFace).toBe(RenderFace.Double);

    // Wireframe constraint edges & particle count inspection.
    expect(cloth.particleCount).toBe(25);
    const edges = cloth.getConstraintEdges();
    expect(edges.length).toBeGreaterThan(20);

    // WebGPU turbulence wind + moving sphere.
    cloth.gravity.set(0, -5, 0);
    cloth.windVelocity.set(0, 0, -4);
    cloth.turbulence = 3.0;
    cloth.drag = 0.4;
    cloth.lift = 0.2;
    cloth.colliders = [sc];
    cloth.setPins([{ vertex: 0 }, { vertex: 4 }]);
    for (let i = 0; i < 15; i++) {
      sphereEnt.transform.setPosition(0, 0.2, 0.6 - i * 0.05);
      stepScene(1 / 60);
    }

    const verts = new Float32Array(grid.vertexCount * 3);
    expect(cloth.readVertices(verts)).toBe(grid.vertexCount);

    // WebGL runtime addForce + setVertexPosition + setPins mutation.
    const bottomIdx = 22;
    const before = new Vector3();
    cloth.readVertex(bottomIdx, before);
    expect(cloth.setVertexPosition(bottomIdx, new Vector3(1.5, 0.5, 0), true)).toBe(true);
    cloth.addForce(new Vector3(10, 0, 0));
    stepScene(1 / 60);
    // addForce cleared cleanly after step.
    expect(cloth.externalForce.length()).toBe(0);
    const after = new Vector3();
    cloth.readVertex(bottomIdx, after);
    expect(after.x).toBeGreaterThan(before.x + 0.08);

    cloth.setPins([{ vertex: 0 }, { vertex: 2 }, { vertex: 4 }]);
    stepScene(1 / 60);
    const midTop = new Vector3();
    cloth.readVertex(2, midTop);
    expect(midTop.y).toBeCloseTo(2, 2);
  });

  it("preserves addForce() across short sub-step frames and handles sheared setTotalMass()", () => {
    const parent = root.createChild("shearMassParent");
    parent.transform.setScale(2, 1, 1);
    const child = parent.createChild("shearMassChild");
    child.transform.setRotation(0, 0, 45);
    const r = child.addComponent(MeshRenderer);
    r.mesh = makeVerticalGridMesh(1, 1, 1, 1);
    const c = child.addComponent(Cloth);
    // Parent scale (2,1,1) * RotZ(45) maps unit 1x1 XY square to sheared parallelogram of exact area 2.0 (column lengths give sqrt(2.5)^2 = 2.5).
    c.setTotalMass(1);
    expect(c.surfaceDensity).toBeCloseTo(0.5, 4);

    // Non-stepping frame must preserve externalForce until the next solver substep consumes it.
    const free = makeQuadGridMesh(1, 1, 1, 1, 0);
    const { cloth: fc } = createCloth(free);
    fc.gravity.set(0, 0, 0);
    fc.solverFrequency = 40;
    stepScene(1 / 30);
    fc.addForce(new Vector3(10, 0, 0));
    stepScene(0.005); // 0.005 < 0.025 -> 0 substeps
    expect(fc.externalForce.x).toBeCloseTo(10, 5);
    stepScene(1 / 30);
    expect(fc.externalForce.length()).toBe(0);
    const out = new Vector3();
    fc.readVertex(0, out);
    expect(out.x).toBeGreaterThan(-0.49);
  });

  it("updates skinned tethers on live setSkinnedConstraints()", () => {
    const buildRig = (liveUpdate: boolean) => {
      const m = makeVerticalGridMesh(1, 3, 1, 3, false);
      const vCount = m.vertexCount;
      const bi: Vector4[] = [];
      const bw: Vector4[] = [];
      for (let i = 0; i < vCount; i++) {
        bi.push(new Vector4(0, 0, 0, 0));
        bw.push(new Vector4(1, 0, 0, 0));
      }
      m.setBoneIndices(bi);
      m.setBoneWeights(bw);
      m.uploadData(true);

      const ent = root.createChild(`rig_${liveUpdate}`);
      const r = ent.addComponent(SkinnedMeshRenderer);
      r.mesh = m;
      const bone = ent.createChild("bone");
      const skin = new Skin("rig");
      skin.bones = [bone];
      skin.inverseBindMatrices = [new Matrix()];
      r.skin = skin;
      const c = ent.addComponent(Cloth);
      c.sleepWhenCulled = false;
      c.gravity.set(0, 0, 0);
      c.stretchCompliance = 0.01;
      c.tetherStiffness = 1;
      c.tetherSlack = 0;
      const maxDistances = Array.from({ length: vCount }, () => Infinity);
      maxDistances[0] = 0;
      if (!liveUpdate) c.setSkinnedConstraints({ maxDistances });
      stepScene(1 / 60);
      if (liveUpdate) c.setSkinnedConstraints({ maxDistances });
      bone.transform.position.set(5, 0, 0);
      for (let i = 0; i < 5; i++) stepScene(1 / 60);
      const p = new Vector3();
      c.readVertex(6, p);
      ent.destroy();
      return p.x;
    };
    const before = buildRig(false);
    const after = buildRig(true);
    expect(after).toBeCloseTo(before, 4);
    expect(after).toBeGreaterThan(1.5);
  });
});
