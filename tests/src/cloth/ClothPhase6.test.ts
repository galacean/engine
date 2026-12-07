import {
  BoxColliderShape,
  DynamicCollider,
  Entity,
  Matrix,
  MeshColliderShape,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  PBRMaterial,
  Plane,
  RenderFace,
  Skin,
  SkinnedMeshRenderer,
  SphereColliderShape,
  StaticCollider,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import {
  Cloth,
  ClothBoxCollider,
  ClothConvexCollider,
  ClothHeightfieldCollider,
  ClothMeshCollider,
  ClothRuntime,
  ClothSphereCollider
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

describe("Cloth Phase 6 & Three.js Parity", () => {
  it("collides against ClothHeightfieldCollider slope and respects slab thickness", () => {
    const hfEntity = root.createChild("terrain");
    const hf = hfEntity.addComponent(ClothHeightfieldCollider);
    hf.thickness = 0.4;
    // Slope along X: x=-2 -> y=0, x=2 -> y=2 (x=0 -> y=1, x=1 -> y=1.5).
    hf.setHeights([0, 2, 0, 2], 2, 2, 4, 4, -2, -2);

    const mesh = new ModelMesh(engine);
    // Two disconnected triangles: Tri A above slope, Tri B strictly below slab (y = -1.5 < h - 0.4).
    mesh.setPositions([
      new Vector3(0, 1.3, 0),
      new Vector3(1, 1.7, 0),
      new Vector3(0, 1.3, 0.5),
      new Vector3(0, -1.5, 0),
      new Vector3(0.5, -1.5, 0),
      new Vector3(0, -1.5, 0.5)
    ]);
    mesh.setIndices(new Uint16Array([0, 1, 2, 3, 4, 5]));
    mesh.addSubMesh(0, 6);
    mesh.uploadData(true);

    const { cloth } = createCloth(mesh);
    cloth.gravity.set(0, -10, 0);
    cloth.colliders = [hf];
    cloth.collisionMargin = 0.04;
    for (let i = 0; i < 20; i++) stepScene(1 / 60);

    const out = new Float32Array(18);
    cloth.readVertices(out);
    // Vertex 0 (x~0) supported near sloped plane y>=1.0, Vertex 1 (x~1) near y>=1.5, Vertex 3 (out[10]) started below slab.
    expect(out[1]).toBeGreaterThan(0.9);
    expect(out[4]).toBeGreaterThan(1.3);
    expect(out[10]).toBeLessThan(-2.0);
  });

  it("collides against ClothMeshCollider and PhysX MeshColliderShape bridge", () => {
    // 1. ClothMeshCollider from GPU-released ModelMesh (readBufferBytes BVH fallback).
    const plate = makeQuadGridMesh(2, 2, 4, 4, 0, true);
    const mcEntity = root.createChild("meshCol");
    const mc = mcEntity.addComponent(ClothMeshCollider);
    mc.mesh = plate;
    mc.thickness = 0.08;

    const drape = makeQuadGridMesh(2, 2, 1, 1, 0.25);
    const { cloth: c1 } = createCloth(drape);
    c1.colliders = [mc];
    c1.collisionMargin = 0.02;
    for (let i = 0; i < 30; i++) stepScene(1 / 60);
    const v1 = new Float32Array(c1.particleCount * 3);
    c1.readVertices(v1);
    for (let i = 0; i < v1.length; i += 3) {
      expect(v1[i + 1]).toBeGreaterThanOrEqual(0.015);
    }

    // 2. StaticCollider with PhysX MeshColliderShape bridge (PhysX requires accessible mesh).
    const accessiblePlate = makeQuadGridMesh(2, 2, 4, 4, 0, false);
    const physxPlateEntity = root.createChild("physxMeshCol");
    const staticCol = physxPlateEntity.addComponent(StaticCollider);
    const shape = new MeshColliderShape();
    shape.mesh = accessiblePlate;
    staticCol.addShape(shape);

    const drape2 = makeQuadGridMesh(2, 2, 1, 1, 0.25);
    const { cloth: c2 } = createCloth(drape2);
    c2.colliders = [staticCol];
    c2.collisionMargin = 0.02;
    for (let i = 0; i < 30; i++) stepScene(1 / 60);
    const v2 = new Float32Array(c2.particleCount * 3);
    c2.readVertices(v2);
    for (let i = 0; i < v2.length; i += 3) {
      expect(v2[i + 1]).toBeGreaterThanOrEqual(0.015);
    }
  });

  it("reuses static ClothBlob handles with zero per-frame re-upload and frees on destroy", () => {
    const api = ClothRuntime._api;
    const blobCreate = vi.fn(api.cloth_blob_create);
    const blobDestroy = vi.fn(api.cloth_blob_destroy);
    const spy = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
      ...api,
      cloth_blob_create: blobCreate,
      cloth_blob_destroy: blobDestroy
    });
    try {
      const hfEntity = root.createChild("staticHf");
      const hf = hfEntity.addComponent(ClothHeightfieldCollider);
      hf.setHeights([0, 1, 0, 1], 2, 2, 2, 2, -1, -1);

      const mcEntity = root.createChild("staticMesh");
      const mc = mcEntity.addComponent(ClothMeshCollider);
      mc.setGeometry(new Float32Array([-1, 0, 1, 1, 0, 1, 0, 0, -1]), new Uint16Array([0, 1, 2]));

      const drape = makeQuadGridMesh(2, 2, 1, 1, 0.3);
      const { cloth } = createCloth(drape);
      cloth.colliders = [hf, mc];

      for (let i = 0; i < 5; i++) stepScene(1 / 60);
      expect(blobCreate).toHaveBeenCalledTimes(2);
      expect(blobDestroy).toHaveBeenCalledTimes(0);

      hfEntity.destroy();
      mcEntity.destroy();
      expect(blobDestroy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("swept CCD catches fast BoxCollider and ConvexCollider pass-through", () => {
    const boxEntity = root.createChild("fastBox");
    const box = boxEntity.addComponent(ClothBoxCollider);
    box.size.set(2, 0.1, 2);

    const convEntity = root.createChild("fastConvex");
    const conv = convEntity.addComponent(ClothConvexCollider);
    conv.setPlanes([
      new Plane(new Vector3(1, 0, 0), -1),
      new Plane(new Vector3(-1, 0, 0), -1),
      new Plane(new Vector3(0, 1, 0), -0.05),
      new Plane(new Vector3(0, -1, 0), -0.05),
      new Plane(new Vector3(0, 0, 1), -1),
      new Plane(new Vector3(0, 0, -1), -1)
    ]);
    conv.boundingRadius = 1.5;

    for (const col of [box, conv]) {
      const m = new ModelMesh(engine);
      m.setPositions([new Vector3(0, 0.3, 0), new Vector3(0.2, 0.3, 0), new Vector3(0, 0.3, 0.2)]);
      m.setIndices(new Uint16Array([0, 1, 2]));
      m.addSubMesh(0, 3);
      m.uploadData(true);

      const { cloth } = createCloth(m);
      cloth.gravity.set(0, 0, 0);
      cloth.continuousCollision = true;
      cloth.colliders = [col];
      stepScene(1 / 60);
      // Launch fast downward through thin obstacle (0.3 -> -0.5).
      cloth.addImpulse(new Vector3(0, -1.5, 0));
      for (let s = 0; s < 10; s++) stepScene(1 / 60);

      const p = new Float32Array(9);
      cloth.readVertices(p);
      expect(p[1]).toBeGreaterThanOrEqual(0.04);
    }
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

  it("supports blendWeight and animDriveStiffness on skinned meshes", () => {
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

    cloth.blendWeight = 1;
    cloth.animDriveStiffness = 50;
    for (let i = 0; i < 20; i++) stepScene(1 / 60);
    const driven = new Vector3();
    cloth.readVertex(1, driven);
    expect(driven.y).toBeGreaterThan(-0.15);

    // blendWeight = 0 snaps rendered output back to target (0).
    cloth.blendWeight = 0;
    stepScene(1 / 60);
    const locked = new Vector3();
    cloth.readVertex(1, locked);
    expect(locked.y).toBeCloseTo(0, 3);
  });

  it("clamps upward velocity with maxUpwardSpeed without limiting downward fall", () => {
    const m = makeQuadGridMesh(1, 1, 1, 1, 0);
    const { cloth } = createCloth(m);
    cloth.gravity.set(0, 0, 0);
    cloth.damping = 0;
    cloth.maxUpwardSpeed = 0.5;
    stepScene(1 / 60);
    cloth.addImpulse(new Vector3(0, 20, 0));
    stepScene(1 / 60);
    const up = new Vector3();
    cloth.readVertex(0, up);
    expect(up.y).toBeLessThanOrEqual(0.5 / 60 + 1e-4);

    // Clear inertia and launch downward: -Y must remain unclamped.
    cloth.clearInertia();
    cloth.addImpulse(new Vector3(0, -20, 0));
    stepScene(1 / 60);
    const down = new Vector3();
    cloth.readVertex(0, down);
    expect(down.y - up.y).toBeLessThan(-2.0 / 60);
  });

  it("supports selfCollisionFriction and setSelfCollisionMask", () => {
    const buildFolded = (friction: number, mask: boolean[] | null) => {
      const m = new ModelMesh(engine);
      // Two disconnected triangles (rest separation 2.0 >> 0.4 so non-adjacent & zero shared stretch edges).
      m.setPositions([
        new Vector3(0, 0, 0),
        new Vector3(0.6, 0, 0),
        new Vector3(0, 0, 0.6),
        new Vector3(0, 2, 0),
        new Vector3(0.6, 2, 0),
        new Vector3(0, 2, 0.6)
      ]);
      m.setIndices(new Uint16Array([0, 1, 2, 3, 4, 5]));
      m.addSubMesh(0, 6);
      m.uploadData(true);
      const { entity, cloth } = createCloth(m);
      cloth.gravity.set(0, 0, 0);
      cloth.damping = 0;
      cloth.selfCollisionDistance = 0.4;
      cloth.selfCollisionStiffness = 1.0;
      cloth.selfCollisionFriction = friction;
      cloth.setPins([{ vertex: 0 }, { vertex: 1 }, { vertex: 2 }]);
      stepScene(1 / 60);
      cloth.setVertexPosition(3, new Vector3(0.05, 0.1, 0), true);
      cloth.setVertexPosition(4, new Vector3(0.65, 0.1, 0), true);
      cloth.setVertexPosition(5, new Vector3(0.05, 0.1, 0.6), true);
      cloth.addImpulse(new Vector3(0.02, 0, 0));
      if (mask) cloth.setSelfCollisionMask(mask);
      for (let i = 0; i < 6; i++) stepScene(1 / 60);
      const out = new Vector3();
      cloth.readVertex(3, out);
      entity.destroy();
      return out;
    };

    const slideNoFric = buildFolded(0, null);
    const slideWithFric = buildFolded(1.5, null);
    expect(slideNoFric.y).toBeGreaterThan(0.3);
    expect(slideWithFric.x).toBeLessThan(slideNoFric.x - 0.01);

    const masked = buildFolded(0, [false, false, false, false, false, false]);
    expect(masked.y).toBeLessThan(0.2);
  });

  it("simulates only subMeshIndex while keeping other subMeshes intact", () => {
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
    m.uploadData(true);

    const { cloth } = createCloth(m);
    cloth.subMeshIndex = 1;
    cloth.gravity.set(0, -10, 0);
    cloth.setPins([{ vertex: 3 }, { vertex: 4 }]);
    for (let i = 0; i < 20; i++) stepScene(1 / 60);

    const rigid = new Vector3();
    const simFree = new Vector3();
    cloth.readVertex(0, rigid);
    cloth.readVertex(5, simFree);
    expect(rigid.y).toBeCloseTo(2, 5);
    expect(simFree.y).toBeLessThan(-0.3);
  });

  it("respects interCollisionFilter callback", () => {
    const ma = makeQuadGridMesh(1, 1, 1, 1, 0);
    const mb = makeQuadGridMesh(1, 1, 1, 1, 0.08);
    const { cloth: ca } = createCloth(ma);
    const { cloth: cb } = createCloth(mb);
    for (const c of [ca, cb]) {
      c.gravity.set(0, 0, 0);
      c.interCollisionGroup = 1;
      c.interCollisionDistance = 0.3;
      c.interCollisionStiffness = 1;
    }
    ca.interCollisionFilter = () => false;
    stepScene(1 / 60);
    const pBlocked = new Vector3();
    cb.readVertex(0, pBlocked);
    expect(pBlocked.y).toBeCloseTo(0.08, 4);

    ca.interCollisionFilter = () => true;
    stepScene(1 / 60);
    const pSep = new Vector3();
    cb.readVertex(0, pSep);
    expect(pSep.y).toBeGreaterThan(0.15);
  });

  it("Three.js physics_ammo_cloth parity: two-way dynamic collider + dynamic pin coupling + setTotalMass", () => {
    // 1. Two-way dynamic sphere collider pushed & torqued by falling heavy cloth.
    const boxEntity = root.createChild("dynBox");
    boxEntity.transform.setPosition(0.5, -0.5, 0);
    const dynBox = boxEntity.addComponent(DynamicCollider);
    dynBox.isKinematic = false;
    dynBox.mass = 2.0;
    dynBox.useGravity = false;
    const boxShape = new BoxColliderShape();
    boxShape.size.set(2, 0.5, 2);
    dynBox.addShape(boxShape);

    const sheet = makeQuadGridMesh(2, 2, 2, 2, -0.1);
    const { cloth } = createCloth(sheet);
    cloth.entity.transform.setPosition(1, 0, 0); // off-center from dynBox center (x=0.5) to create torque!
    cloth.setTotalMass(20.0);
    cloth.gravity.set(0, -15, 0);
    cloth.colliders = [dynBox];
    for (let i = 0; i < 24; i++) stepScene(1 / 60, true);
    expect(dynBox.linearVelocity.y).toBeLessThan(-0.05);
    expect(Math.abs(dynBox.angularVelocity.z)).toBeGreaterThan(0.01);

    // 2. Dynamic rigid pin pulling a hanging non-kinematic DynamicCollider downward.
    const weightEntity = root.createChild("hangingBody");
    weightEntity.transform.setPosition(0, 3, 0);
    const dynBody = weightEntity.addComponent(DynamicCollider);
    dynBody.isKinematic = false;
    dynBody.mass = 1.0;
    dynBody.useGravity = false;
    dynBody.addShape(new SphereColliderShape());

    const banner = makeVerticalGridMesh(2, 3, 1, 2);
    const { cloth: cPin } = createCloth(banner);
    cPin.setTotalMass(12.0);
    cPin.gravity.set(0, -15, 0);
    cPin.setPins([
      { vertex: 0, target: weightEntity },
      { vertex: 1, target: weightEntity },
      { vertex: 2, target: weightEntity }
    ]);
    for (let i = 0; i < 24; i++) stepScene(1 / 60, true);
    expect(dynBody.linearVelocity.y).toBeLessThan(-0.1);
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

  it("updates skinned tethers on live setSkinnedConstraints() and protects ClothMeshCollider.mesh from GC", () => {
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

    // ClothMeshCollider.mesh refcounts asset across GC, supports non-indexed ModelMesh, and bounds animated-scale BVH cache.
    const nonIdx = new ModelMesh(engine);
    nonIdx.setPositions([
      new Vector3(-2, 0, -2),
      new Vector3(-2, 0, 2),
      new Vector3(2, 0, -2),
      new Vector3(2, 0, -2),
      new Vector3(-2, 0, 2),
      new Vector3(2, 0, 2)
    ]);
    nonIdx.addSubMesh(0, 6, MeshTopology.Triangles);
    nonIdx.uploadData(true);

    const colEnt = root.createChild("meshCol");
    const mc = colEnt.addComponent(ClothMeshCollider);
    mc.mesh = nonIdx;
    mc.thickness = 0.2;
    engine.resourceManager.gc();
    expect(nonIdx.destroyed).toBe(false);
    const colClone = colEnt.clone();
    colClone.destroy();
    engine.resourceManager.gc();
    expect(nonIdx.destroyed).toBe(false);

    const { cloth: sheet } = createCloth(makeQuadGridMesh(1, 1, 1, 1, 0.5));
    sheet.colliders = [mc];
    stepScene(1 / 60);
    const p0 = new Vector3();
    sheet.readVertex(0, p0);
    expect(p0.y).toBeGreaterThanOrEqual(-0.02);

    const api = ClothRuntime._api;
    const blobDestroy = vi.fn(api.cloth_blob_destroy);
    const apiSpy = vi.spyOn(ClothRuntime, "_api", "get").mockReturnValue({
      ...api,
      cloth_blob_destroy: blobDestroy
    });
    const baseMem = api.memory.buffer.byteLength;
    try {
      for (let i = 1; i <= 20; i++) {
        colEnt.transform.setScale(1 + i * 0.01, 1, 1);
        stepScene(1 / 60);
      }
      expect(blobDestroy).toHaveBeenCalled();
      expect(api.memory.buffer.byteLength - baseMem).toBeLessThan(256 * 1024);
    } finally {
      apiSpy.mockRestore();
    }
  });
});
