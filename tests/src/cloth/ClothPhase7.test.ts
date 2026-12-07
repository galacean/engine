import {
  BoxColliderShape,
  DynamicCollider,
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
  ClothRuntime,
  ClothSimulationSpace,
  ClothSphereCollider,
  ClothWindZone,
  ClothWindZoneMode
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

  it("applies world gravity, ClothSphereCollider, ClothWindZone, and addForce in a rotated Local frame at x = 1e6", () => {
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

    // World ClothWindZone blowing along +X against YZ cloth plane.
    cloth.colliders = [];
    cloth.gravity.set(0, 0, 0);
    cloth.drag = 1.0;
    cloth.reset();
    const zoneEnt = root.createChild("farWind");
    zoneEnt.transform.setPosition(farX, 0.5, 0);
    zoneEnt.transform.setRotation(0, -90, 0);
    const zone = zoneEnt.addComponent(ClothWindZone);
    zone.mode = ClothWindZoneMode.Directional;
    zone.size.set(20, 20, 20);
    zone.strength = 30;
    cloth.windZones = [zone];
    for (let i = 0; i < 12; i++) stepScene(1 / 60);

    cloth.readVertex(7, p);
    expect(p.x - farX).toBeGreaterThan(0.2);

    // World addForce pushing along +Z.
    cloth.windZones = [];
    cloth.reset();
    stepScene(1 / 60);
    cloth.addForce(new Vector3(0, 0, 40));
    stepScene(1 / 60);
    cloth.readVertex(7, p);
    expect(p.z).toBeGreaterThan(0.01);
  });

  it("supports two-way DynamicCollider coupling in rotated Local space and respects rigidBodyCoupling = 0", () => {
    const runCoupling = (coupling: number) => {
      const boxEntity = root.createChild(`dynBox_${coupling}`);
      boxEntity.transform.setPosition(0.4, -0.5, 0);
      const dynBox = boxEntity.addComponent(DynamicCollider);
      dynBox.isKinematic = false;
      dynBox.mass = 2.0;
      dynBox.useGravity = false;
      const boxShape = new BoxColliderShape();
      boxShape.size.set(2, 0.5, 2);
      dynBox.addShape(boxShape);

      const sheet = makeQuadGridMesh(2, 2, 2, 2, -0.1);
      const { entity, cloth } = createCloth(sheet);
      entity.transform.setPosition(0.9, 0, 0);
      entity.transform.setRotation(0, 45, 0);
      cloth.simulationSpace = ClothSimulationSpace.Local;
      cloth.setTotalMass(20.0);
      cloth.gravity.set(0, -15, 0);
      cloth.rigidBodyCoupling = coupling;
      cloth.colliders = [dynBox];
      for (let i = 0; i < 24; i++) stepScene(1 / 60, true);

      const linVel = dynBox.linearVelocity.clone();
      const angVel = dynBox.angularVelocity.clone();
      boxEntity.destroy();
      entity.destroy();
      return { linVel, angVel };
    };

    const coupled = runCoupling(1);
    expect(coupled.linVel.y).toBeLessThan(-0.05);
    expect(coupled.angVel.length()).toBeGreaterThan(0.01);

    const uncoupled = runCoupling(0);
    expect(uncoupled.linVel.length()).toBe(0);
  });

  it("resolves Local-Local collision at x = 1e5 and mixed Local-World inter-collision", () => {
    // 1. Local-Local at (100_000, 0, 100_000).
    const m = makeQuadGridMesh(1, 1, 1, 1, 0);
    const { entity: ea, cloth: ca } = createCloth(m);
    const { entity: eb, cloth: cb } = createCloth(m);
    ea.transform.setPosition(100_000, 0, 100_000);
    eb.transform.setPosition(100_000, 0.08, 100_000);
    for (const c of [ca, cb]) {
      c.simulationSpace = ClothSimulationSpace.Local;
      c.gravity.set(0, 0, 0);
      c.interCollisionGroup = 1;
      c.interCollisionDistance = 0.3;
      c.interCollisionStiffness = 1;
    }
    stepScene(1 / 60);
    const pa = new Vector3();
    const pb = new Vector3();
    ca.readVertex(0, pa);
    cb.readVertex(0, pb);
    expect(pb.y).toBeGreaterThan(0.15);
    expect(pa.y).toBeLessThan(-0.02);

    // 2. Local-World near (100, 0, 0).
    const { entity: ela, cloth: cla } = createCloth(m);
    const { entity: ewb, cloth: cwb } = createCloth(m);
    ela.transform.setPosition(100, 0, 0);
    ewb.transform.setPosition(100, 0.08, 0);
    cla.simulationSpace = ClothSimulationSpace.Local;
    cwb.simulationSpace = ClothSimulationSpace.World;
    for (const c of [cla, cwb]) {
      c.gravity.set(0, 0, 0);
      c.interCollisionGroup = 2;
      c.interCollisionDistance = 0.3;
      c.interCollisionStiffness = 1;
    }
    stepScene(1 / 60);
    cla.readVertex(0, pa);
    cwb.readVertex(0, pb);
    expect(pb.y).toBeGreaterThan(0.15);
    expect(pa.y).toBeLessThan(-0.02);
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

  it("preserves explicit sheared localMatrix and clamps world +Y maxUpwardSpeed in rotated Local space", () => {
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
    pCloth.setPins([{ vertex: 0, weight: 1, target: attached, localPosition: new Vector3(0, 1, 0) }]);
    stepScene(1 / 60);
    const out = new Vector3();
    expect(pCloth.readVertex(0, out)).toBe(true);
    expect(out.x).toBeCloseTo(0.5, 4);
    expect(out.y).toBeCloseTo(1, 4);

    // Rotated Local reference frame (Z=90 deg) with upward gravity and maxUpwardSpeed=0 must block world +Y drift.
    const freeMesh = makeQuadGridMesh(1, 1, 0.5, 0.5, 0);
    const rotEnt = root.createChild("rotLocalUp");
    rotEnt.transform.setRotation(0, 0, 90);
    rotEnt.addComponent(MeshRenderer).mesh = freeMesh;
    const rotCloth = rotEnt.addComponent(Cloth);
    rotCloth.simulationSpace = ClothSimulationSpace.Local;
    rotCloth.sleepWhenCulled = false;
    rotCloth.gravity.set(0, 9.81, 0);
    rotCloth.damping = 0;
    rotCloth.maxUpwardSpeed = 0;
    for (let i = 0; i < 6; i++) stepScene(1 / 60);
    rotCloth.readVertex(0, out);
    expect(out.y).toBeLessThanOrEqual(0.01);
  });
});
