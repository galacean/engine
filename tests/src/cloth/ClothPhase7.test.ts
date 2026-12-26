import {
  Entity,
  Matrix,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  PBRMaterial,
  RenderFace,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import {
  Cloth,
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothRuntime,
  ClothSimulationSpace,
  ClothSphereCollider
} from "@galacean/engine-cloth";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

function firstVertex(cloth: Cloth): Vector3 {
  const point = new Vector3();
  expect(cloth.readVertex(0, point)).toBe(true);
  return point;
}

describe("Cloth Phase 7: Local Simulation Space & Constraint Iterations", () => {
  it("matches origin drape precision at x = 1e6 with parent-hierarchy pins and sharedFabric initial publish", () => {
    const sharedMesh = makeVerticalGridMesh(3, 4, 0.75, 1.0, true);

    const origParent = root.createChild("origParent");
    const { entity: origChild, cloth: origCloth } = createCloth(sharedMesh, origParent);
    origChild.transform.setPosition(0.1, 0, -0.2);
    const origPinTarget = origParent.createChild("origPinTarget");
    origPinTarget.transform.setPosition(0.1, 0, -0.2);
    origCloth.simulationSpace = ClothSimulationSpace.Local;
    origCloth.gravity.set(0, -9.81, 0);
    origCloth.damping = 0.05;
    origCloth.setPins([
      { vertex: 0, target: origPinTarget },
      { vertex: 3, target: origPinTarget }
    ]);

    const farCoord = 1_000_000;
    const farParent = root.createChild("farParent");
    farParent.transform.setPosition(farCoord, 0, farCoord);
    const { entity: farChild, cloth: farCloth } = createCloth(sharedMesh, farParent);
    farChild.transform.setPosition(0.1, 0, -0.2);
    const farPinTarget = farParent.createChild("farPinTarget");
    farPinTarget.transform.setPosition(0.1, 0, -0.2);
    farCloth.simulationSpace = ClothSimulationSpace.Local;
    farCloth.gravity.set(0, -9.81, 0);
    farCloth.damping = 0.05;
    farCloth.setPins([
      { vertex: 0, target: farPinTarget },
      { vertex: 3, target: farPinTarget }
    ]);

    // Sub-threshold initial dt (steps === 0): sharedFabric Local surface must publish world coordinates immediately.
    stepScene(1 / 1000);
    const initV = new Vector3();
    expect(farCloth.readVertex(0, initV)).toBe(true);
    expect(Math.abs(initV.x - (farCoord + 0.1 - 0.375))).toBeLessThan(0.2);
    expect(initV.y).toBeCloseTo(1.0, 4);
    expect(Math.abs(initV.z - (farCoord - 0.2))).toBeLessThan(0.2);

    // Drape for 30 frames under gravity.
    for (let i = 0; i < 30; i++) stepScene(1 / 60);

    const vFar = new Vector3();
    const vOrig = new Vector3();
    for (let i = 0; i < sharedMesh.vertexCount; i++) {
      expect(farCloth.readVertex(i, vFar)).toBe(true);
      expect(origCloth.readVertex(i, vOrig)).toBe(true);
      expect(Number.isFinite(vFar.x) && Number.isFinite(vFar.y) && Number.isFinite(vFar.z)).toBe(true);
      expect(Math.abs(vFar.y - vOrig.y)).toBeLessThan(1e-4);
    }

    // Bring farParent back to origin + teleport() to inspect simulated X/Y/Z precision without 1e6 f32 ULP masking.
    farParent.transform.setPosition(0, 0, 0);
    farCloth.teleport();
    for (let i = 0; i < sharedMesh.vertexCount; i++) {
      farCloth.readVertex(i, vFar);
      origCloth.readVertex(i, vOrig);
      expect(Math.abs(vFar.x - vOrig.x)).toBeLessThan(1e-4);
      expect(Math.abs(vFar.y - vOrig.y)).toBeLessThan(1e-4);
      expect(Math.abs(vFar.z - vOrig.z)).toBeLessThan(1e-4);
    }
  });

  it("supports Local inertia scales, centrifugal effect, clearInertia, and sub-threshold fractional dt continuity", () => {
    const tri = new ModelMesh(engine);
    tri.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
    tri.setIndices(new Uint16Array([0, 1, 2]));
    tri.addSubMesh(0, 3);
    tri.uploadData(true);

    // 1. Linear inertia = 1 stays put in world, inertia = 0 follows rigidly.
    const { entity: eFull, cloth: cFull } = createCloth(tri);
    const { entity: eNone, cloth: cNone } = createCloth(tri);
    for (const c of [cFull, cNone]) {
      c.simulationSpace = ClothSimulationSpace.Local;
      c.gravity.set(0, 0, 0);
      c.damping = 0;
    }
    cFull.inertiaScale = 1;
    cNone.inertiaScale = 0;
    stepScene(1 / 60);

    eFull.transform.setPosition(1.5, 0, 0);
    eNone.transform.setPosition(1.5, 0, 0);
    stepScene(1 / 60);
    const pFull = new Vector3();
    const pNone = new Vector3();
    cFull.readVertex(0, pFull);
    cNone.readVertex(0, pNone);
    expect(Math.abs(pFull.x)).toBeLessThan(1e-3);
    expect(pNone.x).toBeCloseTo(1.5, 3);

    // 2. Angular = 0, centrifugal > 0 flares pinned skirt outward around spin axis, and clearInertia removes momentum.
    const flare = new ModelMesh(engine);
    flare.setPositions([new Vector3(0, 0, 0), new Vector3(0.2, -1, 0), new Vector3(0, -1, 0.2)]);
    flare.setIndices(new Uint16Array([0, 1, 2]));
    flare.addSubMesh(0, 3);
    flare.uploadData(true);

    const { entity: eSpin, cloth: cSpin } = createCloth(flare);
    cSpin.simulationSpace = ClothSimulationSpace.Local;
    cSpin.gravity.set(0, -2, 0);
    cSpin.damping = 0;
    cSpin.angularInertia = 0;
    cSpin.centrifugalInertia = 2.0;
    cSpin.setPins([{ vertex: 0 }]);
    stepScene(1 / 60);
    for (let i = 1; i <= 6; i++) {
      eSpin.transform.setRotation(0, i * 25, 0);
      stepScene(1 / 60);
    }
    const pCent = new Vector3();
    cSpin.readVertex(1, pCent);
    expect(Math.hypot(pCent.x, pCent.z)).toBeGreaterThan(0.28);

    cSpin.clearInertia();
    cSpin.centrifugalInertia = 0;
    cSpin.gravity.set(0, 0, 0);
    const beforeClear = new Vector3();
    cSpin.readVertex(1, beforeClear);
    stepScene(1 / 60);
    const afterClear = new Vector3();
    cSpin.readVertex(1, afterClear);
    expect(Vector3.distance(beforeClear, afterClear)).toBeLessThan(0.02);

    // 3. Sub-threshold dt continuity: 300 Hz frames with solverFrequency = 120 must accumulate unconsumed frame motion.
    const { entity: eSub, cloth: cSub } = createCloth(tri);
    cSub.simulationSpace = ClothSimulationSpace.Local;
    cSub.gravity.set(0, 0, 0);
    cSub.damping = 0;
    cSub.inertiaScale = 1;
    stepScene(1 / 300); // created = true, steps = 0

    eSub.transform.setPosition(0.5, 0, 0);
    stepScene(1 / 300); // remainder = 2/300 < 1/120 -> steps = 0, consumed = 0
    eSub.transform.setPosition(1.0, 0, 0);
    stepScene(1 / 300); // steps = 1, consumed = 5/6
    const pSub1 = new Vector3();
    cSub.readVertex(0, pSub1);
    expect(Math.abs(pSub1.x)).toBeLessThan(1e-3);

    stepScene(1 / 120); // remaining fraction finishes cleanly without losing [0 -> 0.5] frame delta
    const pSub2 = new Vector3();
    cSub.readVertex(0, pSub2);
    expect(Math.abs(pSub2.x)).toBeLessThan(1e-3);
  });

  it("preserves the surface motion of a stationary two-endpoint capsule in a spinning reference", () => {
    const reference = root.createChild("reference");
    const capsule = root.createChild("capsule").addComponent(ClothCapsuleCollider);
    capsule.endEntity = root.createChild("end");
    capsule.endEntity.transform.setPosition(0, 2, 0);
    capsule.radius = 0.5;
    capsule.friction = 1;
    const sheet = makeQuadGridMesh(1, 1, 0.01, 0.01);
    const bind = (space: ClothSimulationSpace) => {
      const { entity, cloth } = createCloth(sheet);
      entity.transform.setPosition(0.5, 1, 0);
      cloth.simulationSpace = space;
      cloth.inertiaReference = reference;
      cloth.gravity.set(-100, 0, 0);
      cloth.colliders = [capsule];
      return cloth;
    };
    const world = bind(ClothSimulationSpace.World);
    const local = bind(ClothSimulationSpace.Local);
    const h = 1 / local.solverFrequency;
    stepScene(h);
    for (let i = 1; i <= 4; i++) {
      reference.transform.setRotation(0, i * 10, 0);
      stepScene(h);
    }
    expect(Vector3.distance(firstVertex(world), firstVertex(local))).toBeLessThan(1e-4);
  });

  it("adds a sphere in a moving reference frame without sweeping it through the cloth", () => {
    const reference = root.createChild("reference");
    const { entity, cloth } = createCloth(makeQuadGridMesh(1, 1, 0.01, 0.01));
    entity.transform.setPosition(0.49, 0, 0);
    cloth.simulationSpace = ClothSimulationSpace.Local;
    cloth.inertiaReference = reference;
    cloth.gravity.set(0, 0, 0);
    const h = 1 / cloth.solverFrequency;
    stepScene(h);

    const sphere = root.createChild("sphere").addComponent(ClothSphereCollider);
    sphere.entity.transform.setPosition(1, 0, 0);
    sphere.radius = 0.04;
    cloth.colliders = [sphere];
    reference.transform.setPosition(1, 0, 0);
    const before = firstVertex(cloth);
    stepScene(2 * h);
    expect(Vector3.distance(firstVertex(cloth), before)).toBeLessThan(1e-4);
  });

  it("keeps a stationary sphere clear of the cloth after a partially consumed reference rotation", () => {
    const reference = root.createChild("reference");
    const sphere = root.createChild("sphere").addComponent(ClothSphereCollider);
    sphere.entity.transform.setPosition(1, 0, 0);
    sphere.radius = 0.04;

    const { entity, cloth } = createCloth(makeQuadGridMesh(1, 1, 0.01, 0.01));
    entity.transform.setPosition(0.915, 0, 0);
    cloth.simulationSpace = ClothSimulationSpace.Local;
    cloth.inertiaReference = reference;
    cloth.gravity.set(0, 0, 0);
    cloth.collisionMargin = 0;
    cloth.colliders = [sphere];
    const h = 1 / cloth.solverFrequency;
    stepScene(h);

    reference.transform.setRotation(0, 0, 90);
    stepScene(1.5 * h); // One fixed step consumes the rotation up to 60 degrees.
    reference.transform.setRotation(0, 0, 60);
    const before = firstVertex(cloth);
    stepScene(h);
    expect(Vector3.distance(firstVertex(cloth), before)).toBeLessThan(1e-4);
  });

  it("carries shape and discards sprint velocity on Local teleport() to far rotated pose", () => {
    const banner = makeVerticalGridMesh(2, 4, 1.0, 1.5);
    const { entity, cloth } = createCloth(banner);
    cloth.simulationSpace = ClothSimulationSpace.Local;
    cloth.gravity.set(0, 0, 0);
    cloth.damping = 0;
    cloth.inertiaScale = 1;
    cloth.setPins([{ vertex: 0 }, { vertex: 2 }]);
    entity.transform.setPosition(100_000, 0, 0);
    stepScene(1 / 60);

    for (let i = 1; i <= 10; i++) {
      entity.transform.setPosition(100_000 + i * 0.25, 0, 0);
      stepScene(1 / 60);
    }

    const dstX = 200_000;
    const dstY = 50;
    const dstZ = -300_000;
    entity.transform.setPosition(dstX, dstY, dstZ);
    entity.transform.setRotation(0, 90, 0);
    cloth.teleport();

    // Immediately published at destination pose with zero additional simulation steps.
    const bottomImmediately = new Vector3();
    const bottomIdx = 4 * 3 + 1;
    cloth.readVertex(bottomIdx, bottomImmediately);
    expect(Math.abs(bottomImmediately.x - dstX)).toBeLessThan(3.0);
    expect(Math.abs(bottomImmediately.y - dstY)).toBeLessThan(0.5);
    expect(Math.abs(bottomImmediately.z - dstZ)).toBeLessThan(3.0);

    // Pre-teleport sprint velocity was cleared so stationary post-teleport step does not whip.
    stepScene(1 / 60);
    const bottomAfterStep = new Vector3();
    cloth.readVertex(bottomIdx, bottomAfterStep);
    expect(Math.abs(bottomAfterStep.x - bottomImmediately.x)).toBeLessThan(0.15);
    expect(Math.abs(bottomAfterStep.z - bottomImmediately.z)).toBeLessThan(0.15);
  });

  it("applies world gravity, ClothSphereCollider, windVelocity, and addForce in a rotated Local frame at x = 1e6", () => {
    const farX = 1_000_000;
    const grid = makeVerticalGridMesh(2, 2, 1.0, 1.0);
    const { entity, cloth } = createCloth(grid);
    entity.transform.setPosition(farX, 0, 0);
    entity.transform.setRotation(0, 90, 0);
    cloth.simulationSpace = ClothSimulationSpace.Local;
    cloth.gravity.set(0, -10, 0);
    cloth.damping = 0.05;
    cloth.stretchCompliance = 0.02;
    cloth.collisionMargin = 0.02;
    cloth.setPins([{ vertex: 0 }, { vertex: 2 }]);

    const sphereEnt = root.createChild("farSphere");
    sphereEnt.transform.setPosition(farX + 0.15, 0.35, 0);
    const sphere = sphereEnt.addComponent(ClothSphereCollider);
    sphere.radius = 0.4;
    cloth.colliders = [sphere];

    for (let i = 0; i < 20; i++) stepScene(1 / 60);

    const p = new Vector3();
    for (let i = 0; i < grid.vertexCount; i++) {
      cloth.readVertex(i, p);
      const dist = Math.hypot(p.x - (farX + 0.15), p.y - 0.35, p.z);
      expect(dist).toBeGreaterThanOrEqual(0.36);
    }
    cloth.readVertex(7, p);
    expect(p.x - farX).toBeLessThan(-0.15);

    // World windVelocity blowing along +X against YZ cloth plane.
    cloth.colliders = [];
    cloth.gravity.set(0, 0, 0);
    cloth.drag = 1.0;
    cloth.windVelocity.set(30, 0, 0);
    cloth.reset();
    for (let i = 0; i < 12; i++) stepScene(1 / 60);

    cloth.readVertex(7, p);
    expect(p.x - farX).toBeGreaterThan(0.2);

    // World addForce pushing along +Z.
    cloth.windVelocity.set(0, 0, 0);
    cloth.reset();
    stepScene(1 / 60);
    cloth.addForce(new Vector3(0, 0, 40));
    stepScene(1 / 60);
    cloth.readVertex(7, p);
    expect(p.z).toBeGreaterThan(0.01);
  });

  it("supports Local auto-sleep, wake on 1e-4 ref motion, setVertexPosition, and addImpulse", () => {
    // 1. Auto-sleep at 1e5 and wake on tiny 1e-4 reference displacement.
    const grid = makeQuadGridMesh(1, 1, 1, 1, 0);
    const { entity: sEnt, cloth: sCloth } = createCloth(grid);
    sEnt.transform.setPosition(100_000, 0, 100_000);
    sCloth.simulationSpace = ClothSimulationSpace.Local;
    sCloth.gravity.set(0, 0, 0);
    sCloth.sleepThreshold = 0.05;
    for (let i = 0; i < 35; i++) stepScene(1 / 60);
    expect(sCloth.isSleeping).toBe(true);

    sEnt.transform.setPosition(100_000 + 1e-4, 0, 100_000);
    stepScene(1 / 60);
    expect(sCloth.isSleeping).toBe(false);

    // 2. Rotated Local setVertexPosition + addImpulse in world space.
    const tri = new ModelMesh(engine);
    tri.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
    tri.setIndices(new Uint16Array([0, 1, 2]));
    tri.addSubMesh(0, 3);
    tri.uploadData(true);

    const { entity: rEnt, cloth: rCloth } = createCloth(tri);
    rEnt.transform.setPosition(1000, 0, 0);
    rEnt.transform.setRotation(0, 90, 0);
    rCloth.simulationSpace = ClothSimulationSpace.Local;
    rCloth.gravity.set(0, 0, 0);
    rCloth.damping = 0;
    rCloth.setPins([{ vertex: 0 }, { vertex: 2 }]);
    stepScene(1 / 60);

    // Target lies at exact rest edge lengths (1.0 from v0, sqrt(2) from v2) rotated into world +X.
    const targetPos = new Vector3(1001, 0, 0);
    expect(rCloth.setVertexPosition(1, targetPos, true)).toBe(true);
    stepScene(1 / 120);
    const afterSet = new Vector3();
    rCloth.readVertex(1, afterSet);
    expect(afterSet.x).toBeCloseTo(targetPos.x, 3);
    expect(afterSet.y).toBeCloseTo(targetPos.y, 3);
    expect(afterSet.z).toBeCloseTo(targetPos.z, 3);

    rCloth.addImpulse(new Vector3(0, 0, 20));
    stepScene(1 / 60);
    stepScene(1 / 60);
    const afterImp = new Vector3();
    rCloth.readVertex(1, afterImp);
    expect(afterImp.z).toBeGreaterThan(afterSet.z + 0.05);
  });

  it("tightens stretch with constraintIterations and preserves soft bend across multiple cloths", () => {
    const hangMesh = makeVerticalGridMesh(1, 6, 0.2, 1.2);
    const measureHangStretch = (iters: number): number => {
      const { entity, cloth } = createCloth(hangMesh);
      cloth.solverFrequency = 240;
      cloth.gravity.set(0, -40, 0);
      cloth.stretchCompliance = 0;
      cloth.bendCompliance = 0.002;
      cloth.tetherStiffness = 0;
      cloth.constraintIterations = iters;
      cloth.setPins([{ vertex: 0 }, { vertex: 1 }]);
      for (let i = 0; i < 12; i++) stepScene(1 / 60);
      const tip = new Vector3();
      cloth.readVertex(6 * 2, tip);
      entity.destroy();
      return Math.abs(-tip.y);
    };
    const err1 = measureHangStretch(1);
    const err4 = measureHangStretch(4);
    expect(err4).toBeLessThan(err1 * 0.65);

    // Soft bend keeps compliant droop when constraintIterations = 4.
    const measureBendDrop = (iters: number): number => {
      const strip = makeQuadGridMesh(2, 1, 0.8, 0.2, 0);
      const { entity, cloth } = createCloth(strip);
      cloth.solverFrequency = 240;
      cloth.gravity.set(0, -9.81, 0);
      cloth.stretchCompliance = 0;
      cloth.bendCompliance = 0.05;
      cloth.tetherStiffness = 0;
      cloth.constraintIterations = iters;
      cloth.setPins([{ vertex: 0 }, { vertex: 3 }]);
      for (let i = 0; i < 6; i++) stepScene(1 / 120);
      const tip = new Vector3();
      cloth.readVertex(2, tip);
      entity.destroy();
      return -tip.y;
    };
    const d1 = measureBendDrop(1);
    const d4 = measureBendDrop(4);
    expect(d4).toBeGreaterThan(0.01);
    expect(Math.abs(d1 - d4)).toBeLessThan(Math.max(d1, 0.01) * 0.35);

    // 4 identical proxy-mesh cloths with constraintIterations = 4 apply all 4 iterations consistently.
    const measureCrowdStretch = (iters: number, crowdSize: number): number => {
      const sphereEnt = root.createChild(`sphere_${iters}_${crowdSize}`);
      sphereEnt.transform.setPosition(0, -0.35, 0);
      const sphere = sphereEnt.addComponent(ClothSphereCollider);
      sphere.radius = 0.3;

      const sheet = makeQuadGridMesh(4, 4, 1.4, 1.4, 0.1, false);
      const cloths: Cloth[] = [];
      for (let i = 0; i < crowdSize; i++) {
        const { cloth } = createCloth(sheet);
        cloth.proxyMesh = sheet;
        cloth.solverFrequency = 120;
        cloth.gravity.set(0, -30, 0);
        cloth.stretchCompliance = 0;
        cloth.tetherStiffness = 0;
        cloth.constraintIterations = iters;
        cloth.colliders = [sphere];
        cloths.push(cloth);
      }
      for (let f = 0; f < 10; f++) stepScene(1 / 60);
      const p0 = new Vector3();
      const p1 = new Vector3();
      cloths[crowdSize - 1].readVertex(0, p0);
      cloths[crowdSize - 1].readVertex(2, p1);
      const midSag = p0.y - p1.y;
      for (const c of cloths) c.entity.destroy();
      sphereEnt.destroy();
      return midSag;
    };

    const single4 = measureCrowdStretch(4, 1);
    const crowd1 = measureCrowdStretch(1, 4);
    const crowd4 = measureCrowdStretch(4, 4);
    expect(crowd4).toBeCloseTo(single4, 4);
    expect(crowd4).not.toBeCloseTo(crowd1, 3);
  });

  it("preserves explicit sheared localMatrix in Local space", () => {
    const carrier = root.createChild("carrier");

    // Sheared localMatrix maps local (0, 1, 0) -> (0.5, 1, 0).
    const attached = carrier.createChild("attached");
    const m = new Matrix();
    m.elements.set([1, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    attached.transform.localMatrix = m;

    const pinMesh = makeVerticalGridMesh(1, 1, 0.2, 0.2);
    const pEnt = root.createChild("pinCloth");
    pEnt.addComponent(MeshRenderer).mesh = pinMesh;
    const pCloth = pEnt.addComponent(Cloth);
    pCloth.simulationSpace = ClothSimulationSpace.Local;
    pCloth.inertiaReference = carrier;
    pCloth.sleepWhenCulled = false;
    pCloth.gravity.set(0, 0, 0);
    pCloth.setPins([
      { vertex: 0, target: attached, localPosition: new Vector3(0, 1, 0) },
      { vertex: 1, target: attached, localPosition: new Vector3(1, 1, 0) },
      { vertex: 2, target: carrier, localPosition: new Vector3(0, 1, 0) },
      { vertex: 3, target: attached, localPosition: new Vector3(0, 2, 0) }
    ]);
    stepScene();
    const out = new Vector3();
    for (const dx of [0, 0.25]) {
      carrier.transform.position.x = dx;
      stepScene();
      for (const [i, x] of [0.5, 1.5, 0, 1].entries()) {
        expect(pCloth.readVertex(i, out)).toBe(true);
        expect(out.x).toBeCloseTo(x + dx, 4);
        expect(out.y).toBeCloseTo(i === 3 ? 2 : 1, 4);
      }
    }
  });

  it("catches advancing sphere and capsule CCD after natural skin contact and lets back-side cloth detach", () => {
    const radius = 0.03125;
    const run = (kind: "capsule" | "sphere", margin: number, startX: number, twoStage: boolean): number => {
      const m = new ModelMesh(engine);
      m.setPositions([new Vector3(startX, 0, 0), new Vector3(startX, 0.2, 0), new Vector3(startX, 0, 0.2)]);
      m.setIndices(new Uint16Array([0, 1, 2]));
      m.addSubMesh(0, 3, MeshTopology.Triangles);
      m.uploadData(true);
      const clothEnt = root.createChild(`ccd-${kind}-${margin}-${startX}`);
      clothEnt.addComponent(MeshRenderer).mesh = m;
      const cloth = clothEnt.addComponent(Cloth);
      cloth.sleepWhenCulled = false;
      cloth.gravity.set(0, 0, 0);
      cloth.damping = 0;
      cloth.collisionMargin = margin;
      cloth.solverFrequency = 60;
      cloth.continuousCollision = true;

      const colEnt = root.createChild(`col-${kind}`);
      const col =
        kind === "capsule" ? colEnt.addComponent(ClothCapsuleCollider) : colEnt.addComponent(ClothSphereCollider);
      if (col instanceof ClothCapsuleCollider) {
        col.radius = radius;
        col.height = 0.4;
      } else {
        col.radius = radius;
      }
      col.friction = 0;
      cloth.colliders = [col];

      stepScene(1 / 60);
      if (twoStage) {
        colEnt.transform.position.x = 0.002;
        stepScene(1 / 60);
      }
      colEnt.transform.position.x = 0.09375;
      stepScene(1 / 60);
      const out = new Vector3();
      expect(cloth.readVertex(0, out)).toBe(true);
      clothEnt.destroy();
      colEnt.destroy();
      m.destroy();
      return out.x;
    };

    expect(run("capsule", 0.01, radius + 0.01 + 0.001, true)).toBeGreaterThanOrEqual(0.09375 + radius + 0.01 - 1e-3);
    expect(run("sphere", 0, radius + 0.001, true)).toBeGreaterThanOrEqual(0.09375 + radius - 1e-3);
    expect(run("capsule", 0, radius, false)).toBeGreaterThanOrEqual(0.09375 + radius - 1e-3);
    expect(run("capsule", 0, -radius, false)).toBeCloseTo(-radius, 4);
    expect(run("sphere", 0, -radius, false)).toBeCloseTo(-radius, 4);
  });

  it("excludes inactive submesh triangles from wind and coarse capsule face contact", () => {
    const m = new ModelMesh(engine);
    m.setPositions([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]);
    m.setIndices(new Uint16Array([0, 1, 2, 0, 1, 3]));
    m.addSubMesh(0, 3, MeshTopology.Triangles);
    m.addSubMesh(3, 3, MeshTopology.Triangles);
    m.uploadData(true);
    const e = root.createChild("submesh-wind");
    e.addComponent(MeshRenderer).mesh = m;
    const cloth = e.addComponent(Cloth);
    cloth.subMeshIndex = 0;
    cloth.sleepWhenCulled = false;
    cloth.gravity.set(0, 0, 0);
    cloth.damping = 0;
    cloth.windVelocity.set(0, 5, 0);
    cloth.drag = 0.5;
    cloth.lift = 0.5;
    cloth.solverFrequency = 60;
    for (let i = 0; i < 8; i++) stepScene(1 / 60);
    const p0 = new Vector3();
    expect(cloth.readVertex(0, p0)).toBe(true);
    expect(Math.abs(p0.y)).toBeLessThan(1e-5);
    e.destroy();
    m.destroy();

    const m2 = new ModelMesh(engine);
    m2.setPositions([
      new Vector3(-0.4, 0, 0.02),
      new Vector3(-0.6, 0.12, 0.02),
      new Vector3(-0.6, -0.12, 0.02),
      new Vector3(0.4, 0.3, 0.02),
      new Vector3(0.4, -0.3, 0.02)
    ]);
    m2.setIndices(new Uint16Array([0, 1, 2, 0, 3, 4]));
    m2.addSubMesh(0, 3, MeshTopology.Triangles);
    m2.addSubMesh(3, 3, MeshTopology.Triangles);
    m2.uploadData(true);
    const e2 = root.createChild("submesh-coarse");
    e2.addComponent(MeshRenderer).mesh = m2;
    const cloth2 = e2.addComponent(Cloth);
    cloth2.subMeshIndex = 0;
    cloth2.sleepWhenCulled = false;
    cloth2.gravity.set(0, 0, 0);
    cloth2.damping = 0;
    cloth2.solverFrequency = 240;
    const capEnt = root.createChild("submesh-cap");
    const cap = capEnt.addComponent(ClothCapsuleCollider);
    cap.radius = 0.12;
    cap.height = 0.8;
    cloth2.colliders = [cap];
    stepScene(1 / 240);
    const out2 = new Vector3();
    expect(cloth2.readVertex(0, out2)).toBe(true);
    expect(Vector3.distance(out2, new Vector3(-0.4, 0, 0.02))).toBeLessThan(1e-5);
    e2.destroy();
    capEnt.destroy();
    m2.destroy();
  });

  it("catches an advancing 20 mm box front face on a sub-threshold cloth at an offset origin", () => {
    const m = new ModelMesh(engine);
    m.setPositions([new Vector3(0.123, 0, 0), new Vector3(0.123, 0.2, 0), new Vector3(0.123, 0, 0.2)]);
    m.setIndices(new Uint16Array([0, 1, 2]));
    m.addSubMesh(0, 3, MeshTopology.Triangles);
    m.uploadData(true);

    const { entity: clothEnt, cloth } = createCloth(m);
    cloth.gravity.set(0, 0, 0);
    cloth.damping = 0;
    cloth.continuousCollision = true;
    cloth.collisionMargin = 0;
    cloth.solverFrequency = 240;

    const boxEnt = root.createChild("offset-box");
    boxEnt.transform.setPosition(0.1, 0, 0);
    const box = boxEnt.addComponent(ClothBoxCollider);
    box.size.set(0.02, 1, 1);
    box.friction = 0;
    cloth.colliders = [box];

    stepScene(1 / 60);
    boxEnt.transform.position.x = 0.102;
    stepScene(1 / 60);
    boxEnt.transform.position.x = 0.157;
    stepScene(1 / 60);

    expect(firstVertex(cloth).x).toBeGreaterThanOrEqual(0.167 - 1e-3);
    clothEnt.destroy();
    boxEnt.destroy();
    m.destroy();
  });

  it("keeps world-space gravity aligned when a Local simulation frame rotates continuously", () => {
    const m = new ModelMesh(engine);
    m.setPositions([new Vector3(0, 0, 0), new Vector3(0.2, 0, 0), new Vector3(0, 0.2, 0)]);
    m.setIndices(new Uint16Array([0, 1, 2]));
    m.addSubMesh(0, 3, MeshTopology.Triangles);
    m.uploadData(true);

    const { entity, cloth } = createCloth(m);
    cloth.simulationSpace = ClothSimulationSpace.Local;
    cloth.gravity.set(0, -9.81, 0);
    cloth.damping = 0;
    cloth.solverFrequency = 240;

    for (let i = 1; i <= 60; i++) {
      entity.transform.setRotation(0, 0, i * 1.5);
      stepScene(1 / 60);
    }

    const p0 = firstVertex(cloth);
    expect(Math.abs(p0.x)).toBeLessThan(5e-4);
    expect(p0.y).toBeLessThan(-4.5);
    entity.destroy();
    m.destroy();
  });

  it.each([0, 1])(
    "preserves world pose when clearInertia() is called after moving or rotating a Local reference (inertiaScale=%s)",
    (scale) => {
      const run = (rotate: boolean) => {
        const m = new ModelMesh(engine);
        m.setPositions([new Vector3(1, 0, 0), new Vector3(1.2, 0, 0), new Vector3(1, 0.2, 0)]);
        m.setIndices(new Uint16Array([0, 1, 2]));
        m.addSubMesh(0, 3, MeshTopology.Triangles);
        m.uploadData(true);

        const ref = root.createChild("local-clear-ref");
        const { entity, cloth } = createCloth(m);
        cloth.simulationSpace = ClothSimulationSpace.Local;
        cloth.inertiaReference = ref;
        cloth.inertiaScale = scale;
        cloth.gravity.set(0, 0, 0);
        cloth.damping = 0;
        cloth.drag = cloth.lift = 0;
        cloth.solverFrequency = 240;

        stepScene(1 / 60);
        if (rotate) ref.transform.setRotation(0, 0, 30);
        else ref.transform.setPosition(0.2, 0, 0);
        cloth.clearInertia();

        expect(Vector3.distance(firstVertex(cloth), new Vector3(1, 0, 0))).toBeLessThan(1e-3);
        stepScene(1 / 60);
        expect(Vector3.distance(firstVertex(cloth), new Vector3(1, 0, 0))).toBeLessThan(1e-3);
        stepScene(1 / 60);
        expect(Vector3.distance(firstVertex(cloth), new Vector3(1, 0, 0))).toBeLessThan(1e-3);

        entity.destroy();
        ref.destroy();
        m.destroy();
      };
      run(false);
      run(true);
    }
  );
});
