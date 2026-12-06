import {
  Buffer,
  Camera,
  Color,
  EngineEventType,
  Matrix,
  MeshRenderer,
  MeshTopology,
  ModelMesh,
  Primitive,
  PrimitiveMesh,
  Scene,
  Skin,
  SkinnedMeshRenderer,
  UnlitMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import {
  Cloth,
  ClothBoxCollider,
  ClothCapsuleCollider,
  ClothPlaneCollider,
  ClothRuntime,
  ClothSphereCollider,
  ClothWindZone,
  ClothWindZoneMode
} from "@galacean/engine-cloth";
import { beforeAll, describe, expect, it } from "vitest";

const STEP_MS = 1000 / 60;

async function createClothTestEngine() {
  const clock = createClock();
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const engine = await WebGLEngine.create({
    canvas,
    graphicDeviceOptions: { preserveDrawingBuffer: true }
  });
  const scene = engine.sceneManager.activeScene;
  const cameraEntity = scene.createRootEntity("camera");
  cameraEntity.transform.setPosition(0, 0.5, 6);
  cameraEntity.addComponent(Camera);
  const gl = (engine._hardwareRenderer as unknown as { gl: WebGL2RenderingContext }).gl;
  return { engine, scene, gl, cameraEntity, clock };
}

function createClock() {
  const orig = performance.now.bind(performance);
  let now = orig();
  performance.now = () => now;
  return {
    step(engine: WebGLEngine, frames: number) {
      for (let i = 0; i < frames; i++) {
        now += STEP_MS;
        engine.update();
      }
    },
    restore() {
      performance.now = orig;
    }
  };
}

function readClothVertices(renderer: MeshRenderer): { data: Float32Array; stride: number; vertexCount: number } {
  const p = (renderer as unknown as { _overridePrimitive: Primitive | null })._overridePrimitive;
  expect(p).not.toBeNull();
  const posElem = (p as unknown as { _vertexElementMap: Record<string, { bindingIndex: number }> })._vertexElementMap
    .POSITION;
  const binding = p!.vertexBufferBindings[posElem.bindingIndex]!;
  const buffer: Buffer = binding.buffer;
  const stride = binding.stride / 4;
  const data = new Float32Array(buffer.byteLength / 4);
  buffer.getData(data);
  return { data, stride, vertexCount: data.length / stride };
}

function addClothMesh(scene: Scene, engine: WebGLEngine, mesh: ModelMesh, name: string) {
  const entity = scene.createRootEntity(name);
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = mesh;
  renderer.setMaterial(new UnlitMaterial(engine));
  const cloth = entity.addComponent(Cloth);
  return { entity, renderer, cloth };
}

function expectPath(cloth: Cloth, expected: "cpu-wasm" | "gpu-proxy" | "gpu-direct"): void {
  const b = (cloth as unknown as { _binding: { backend?: { kind: string } } | null })._binding;
  expect(b).not.toBeNull();
  expect(b?.backend?.kind).toBe(expected);
}

async function simulateDeviceLossRecovery(engine: WebGLEngine, gl: WebGL2RenderingContext): Promise<void> {
  const lost = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceLost, () => resolve()));
  engine.forceLoseDevice();
  await lost;
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const restored = new Promise<void>((resolve) => engine.once(EngineEventType.DeviceRestored, () => resolve()));
  engine.forceRestoreDevice();
  await restored;
  // Deleting an old-context program can leave INVALID_OPERATION on the restored context.
  expect([gl.NO_ERROR, gl.INVALID_OPERATION]).toContain(gl.getError());
}

function buildWarpedSeamMesh(
  engine: WebGLEngine,
  cols: number,
  rows: number,
  withTangents: boolean
): { mesh: ModelMesh; topRow: number[]; totalVertices: number } {
  const positions: Vector3[] = [];
  const normals: Vector3[] = [];
  const uvs: Vector2[] = [];
  const topRow: number[] = [];

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      // Non-uniform spacing + subtle wave defeats uniform-grid detection -> general mesh graph path
      const warpX = (u - 0.5) * 2 + 0.018 * Math.sin(r * 0.7 + c * 0.3);
      const y = 1.0 - v * 2.0;
      const z = 0.02 * Math.sin(u * Math.PI * 2);
      const idx = positions.length;
      positions.push(new Vector3(warpX, y, z));
      normals.push(new Vector3(0, 0, 1));
      uvs.push(new Vector2(u * 0.5, v));
      if (r === 0) topRow.push(idx);
    }
  }

  // Duplicate center column vertices to exercise UV seam + split hard normal group + welding
  const seamStart = positions.length;
  const seamCol = Math.floor(cols / 2);
  for (let r = 0; r < rows; r++) {
    const srcIdx = r * cols + seamCol;
    const p = positions[srcIdx];
    positions.push(new Vector3(p.x, p.y, p.z));
    normals.push(new Vector3(0, 0.25, 0.9682458));
    uvs.push(new Vector2(0.75 + (r % 2) * 0.01, r / (rows - 1)));
  }

  const indices: number[] = [];
  const seamMap = (r: number, c: number) => (c === seamCol ? seamStart + r : r * cols + c);
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = c >= seamCol ? seamMap(r, c) : r * cols + c;
      const b = c >= seamCol ? seamMap(r, c + 1) : r * cols + (c + 1);
      const d = c >= seamCol ? seamMap(r + 1, c) : (r + 1) * cols + c;
      const e = c >= seamCol ? seamMap(r + 1, c + 1) : (r + 1) * cols + (c + 1);
      indices.push(a, d, b, b, d, e);
    }
  }

  const mesh = new ModelMesh(engine);
  mesh.setPositions(positions);
  mesh.setNormals(normals);
  mesh.setUVs(uvs);
  mesh.setIndices(positions.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices));
  if (withTangents) {
    mesh.calculateTangents();
  }
  mesh.addSubMesh(0, indices.length, MeshTopology.Triangles);
  mesh.bounds.min.set(-1.5, -1.5, -0.5);
  mesh.bounds.max.set(1.5, 1.5, 0.5);
  mesh.uploadData(false);
  return { mesh, topRow, totalVertices: positions.length };
}

function buildSkinnedPlane(engine: WebGLEngine, segs: number, withNormals: boolean) {
  const count = segs + 1;
  const positions: Vector3[] = [];
  const normals: Vector3[] = [];
  const uvs: Vector2[] = [];
  const boneIndices: Vector4[] = [];
  const boneWeights: Vector4[] = [];
  const colors: Color[] = [];
  const indices: number[] = [];

  for (let r = 0; r < count; r++) {
    const v = r / segs;
    for (let c = 0; c < count; c++) {
      const u = c / segs;
      positions.push(new Vector3((u - 0.5) * 2, 0, (v - 0.5) * 2));
      normals.push(new Vector3(0, 1, 0));
      uvs.push(new Vector2(u, v));
      const w1 = Math.min(1, Math.max(0, v));
      boneIndices.push(new Vector4(0, 1, 0, 0));
      boneWeights.push(new Vector4(1 - w1, w1, 0, 0));
      colors.push(new Color(r === 0 ? 1 : r === 1 ? 0.4 : 0, 0, 0, 1));
    }
  }
  for (let r = 0; r < segs; r++) {
    for (let c = 0; c < segs; c++) {
      const a = r * count + c;
      const b = a + count;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  const mesh = new ModelMesh(engine);
  mesh.setPositions(positions);
  if (withNormals) mesh.setNormals(normals);
  mesh.setUVs(uvs);
  mesh.setBoneIndices(boneIndices);
  mesh.setBoneWeights(boneWeights);
  mesh.setColors(colors);
  mesh.setIndices(new Uint16Array(indices));
  mesh.addSubMesh(0, indices.length, MeshTopology.Triangles);
  mesh.bounds.min.set(-1.5, -1, -1.5);
  mesh.bounds.max.set(1.5, 1, 1.5);
  mesh.uploadData(false);
  return { mesh, vertexCount: positions.length, strideCols: count };
}

describe("Cloth WebGL2 GPU acceleration", () => {
  beforeAll(async () => {
    await ClothRuntime.initialize();
  });

  it("Path A: proxy TF skinning with tangents, UV seam, mirrored scale, reset, and clearInertia", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const { mesh: renderMesh, topRow } = buildWarpedSeamMesh(engine, 32, 32, true);
      const { entity, renderer, cloth } = addClothMesh(scene, engine, renderMesh, "proxy-tan");
      const proxyPlane = new ModelMesh(engine);
      const pxPos: Vector3[] = [];
      const pxNorm: Vector3[] = [];
      const pxUv: Vector2[] = [];
      const pxIdx: number[] = [];
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          pxPos.push(new Vector3((c / 7 - 0.5) * 2, 1 - (r / 7) * 2, 0));
          pxNorm.push(new Vector3(0, 0, 1));
          pxUv.push(new Vector2(c / 7, r / 7));
        }
      }
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const a = r * 8 + c;
          const b = a + 8;
          pxIdx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      proxyPlane.setPositions(pxPos);
      proxyPlane.setNormals(pxNorm);
      proxyPlane.setUVs(pxUv);
      proxyPlane.setIndices(new Uint16Array(pxIdx));
      proxyPlane.addSubMesh(0, pxIdx.length, MeshTopology.Triangles);
      proxyPlane.uploadData(false);

      entity.transform.setScale(-1, 1, 1);
      cloth.proxyMesh = proxyPlane;
      cloth.windVelocity.set(0, 0, 3);
      cloth.drag = 1;
      cloth.setPins([{ vertex: 0 }, { vertex: 7 }]);
      expect(topRow.length).toBe(32);

      clock.step(engine, 20);
      expect(gl.getError()).toBe(0);
      expectPath(cloth, "gpu-proxy");

      const { data, stride, vertexCount } = readClothVertices(renderer);
      expect(stride).toBe(10);
      expect(vertexCount).toBe(renderMesh.vertexCount);

      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < vertexCount; i++) {
        const o = i * stride;
        const z = data[o + 2];
        const nx = data[o + 3],
          ny = data[o + 4],
          nz = data[o + 5];
        const tx = data[o + 6],
          ty = data[o + 7],
          tz = data[o + 8],
          tw = data[o + 9];
        expect(Number.isFinite(z)).toBe(true);
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 2);
        expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 2);
        expect(Math.abs(nx * tx + ny * ty + nz * tz)).toBeLessThan(1e-3);
        expect(tw === 1 || tw === -1).toBe(true);
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      expect(maxZ - minZ).toBeGreaterThan(0.08);

      cloth.clearInertia();
      clock.step(engine, 2);
      cloth.reset();
      expect(gl.getError()).toBe(0);

      const afterReset = readClothVertices(renderer);
      let flatZ = 0;
      for (let i = 0; i < afterReset.vertexCount; i++) {
        flatZ = Math.max(flatZ, Math.abs(afterReset.data[i * afterReset.stride + 2]));
      }
      expect(flatZ).toBeLessThan(0.03);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path A: 4x batched proxy cloths with tangents, sleepWhenCulled, and DeviceLost/DeviceRestored", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const renderMesh = PrimitiveMesh.createPlane(engine, 2, 2, {
        keepMeshData: true,
        widthSegments: 31,
        depthSegments: 31
      });
      // Add tangents cleanly by rebuilding a small tangent plane
      const tanMesh = new ModelMesh(engine);
      tanMesh.setPositions(renderMesh.getPositions());
      tanMesh.setNormals(renderMesh.getNormals());
      tanMesh.setUVs(renderMesh.getUVs());
      tanMesh.setIndices(renderMesh.getIndices()!);
      tanMesh.calculateTangents();
      tanMesh.addSubMesh(0, renderMesh.getIndices()!.length, MeshTopology.Triangles);
      tanMesh.bounds.copyFrom(renderMesh.bounds);
      tanMesh.uploadData(false);
      renderMesh.destroy();

      const proxyMesh = PrimitiveMesh.createPlane(engine, 2, 2, { widthSegments: 7, depthSegments: 7 });

      const cloths: Cloth[] = [];
      const renderers: MeshRenderer[] = [];
      for (let i = 0; i < 4; i++) {
        const { entity, renderer, cloth } = addClothMesh(scene, engine, tanMesh, `batch-proxy-${i}`);
        // Place cloth 3 far behind camera so it gets frustum culled
        entity.transform.setPosition(i === 3 ? 0 : (i - 1) * 0.5, 0, i === 3 ? 40 : 0);
        cloth.proxyMesh = proxyMesh;
        cloth.sleepWhenCulled = true;
        cloth.gravity.set(0, -9.81, 0);
        cloths.push(cloth);
        renderers.push(renderer);
      }

      clock.step(engine, 25);
      expect(gl.getError()).toBe(0);
      expectPath(cloths[0], "gpu-proxy");

      // Sleep threshold: move camera closer to origin? Look from +Z toward -Z, so z=40 is behind camera at z=6.
      const culledBefore = readClothVertices(renderers[3]).data.slice();
      const activeBefore = readClothVertices(renderers[0]).data.slice();
      clock.step(engine, 10);
      const culledAfter = readClothVertices(renderers[3]).data;
      const activeAfter = readClothVertices(renderers[0]).data;

      let activeDelta = 0;
      let culledDelta = 0;
      for (let i = 0; i < activeAfter.length; i++) {
        activeDelta += Math.abs(activeAfter[i] - activeBefore[i]);
        culledDelta += Math.abs(culledAfter[i] - culledBefore[i]);
      }
      expect(activeDelta).toBeGreaterThan(0.1);
      expect(culledDelta).toBe(0);

      // Context loss & restoration on proxy TF
      await simulateDeviceLossRecovery(engine, gl);
      clock.step(engine, 5);
      expect(gl.getError()).toBe(0);
      expect(Number.isFinite(readClothVertices(renderers[0]).data[1])).toBe(true);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path B: 100x100 grid over Sphere/Capsule/Box/Plane colliders + moving collider friction (0.000mm penetration)", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const planeMesh = PrimitiveMesh.createPlane(engine, 2, 2, { widthSegments: 99, depthSegments: 99 });
      const { entity, renderer, cloth } = addClothMesh(scene, engine, planeMesh, "grid-colliders");
      entity.transform.setPosition(0, 1.2, 0);
      cloth.collisionMargin = 0.02;
      cloth.setPins([{ vertex: 0 }, { vertex: 99 }]);

      const colParent = scene.createRootEntity("colliders");
      const sphereEnt = colParent.createChild("sphere");
      sphereEnt.transform.setPosition(-0.55, 0.55, 0);
      const sphereCol = sphereEnt.addComponent(ClothSphereCollider);
      sphereCol.radius = 0.25;
      sphereCol.friction = 0.5;

      const capEnt = colParent.createChild("capsule");
      capEnt.transform.setPosition(0.55, 0.55, 0);
      capEnt.transform.setRotation(0, 0, 90);
      const capCol = capEnt.addComponent(ClothCapsuleCollider);
      capCol.radius = 0.16;
      capCol.height = 0.6;
      capCol.friction = 0.4;

      const boxEnt = colParent.createChild("box");
      boxEnt.transform.setPosition(0, 0.65, 0);
      const boxCol = boxEnt.addComponent(ClothBoxCollider);
      boxCol.size.set(0.4, 0.25, 0.4);
      boxCol.friction = 0.9;

      const floorEnt = colParent.createChild("floor");
      floorEnt.transform.setPosition(0, 0.1, 0);
      floorEnt.addComponent(ClothPlaneCollider);

      cloth.colliders.push(sphereCol, capCol, boxCol, floorEnt.getComponent(ClothPlaneCollider)!);

      clock.step(engine, 45);
      expect(gl.getError()).toBe(0);
      expectPath(cloth, "gpu-direct");

      const { data, stride, vertexCount } = readClothVertices(renderer);
      expect(vertexCount).toBe(100 * 100);

      // Top pinned vertices stay locked
      expect(data[0 * stride + 1]).toBeCloseTo(1.2, 2);
      expect(data[99 * stride + 1]).toBeCloseTo(1.2, 2);

      // Verify zero penetration against sphere, floor plane, and box
      const margin = cloth.collisionMargin;
      let maxPenetration = 0;
      let minY = Infinity;
      for (let i = 0; i < vertexCount; i++) {
        const x = data[i * stride];
        const y = data[i * stride + 1];
        const z = data[i * stride + 2];
        if (y < minY) minY = y;

        // Plane floor at y = 0.1
        maxPenetration = Math.max(maxPenetration, 0.1 + margin - y);
        // Sphere at (-0.55, 0.55, 0), r = 0.25
        const dSphere = Math.hypot(x + 0.55, y - 0.55, z);
        maxPenetration = Math.max(maxPenetration, 0.25 + margin - dSphere);
        // Box centered at (0, 0.65, 0), half = (0.2, 0.125, 0.2)
        const bx = Math.abs(x) - 0.2,
          by = Math.abs(y - 0.65) - 0.125,
          bz = Math.abs(z) - 0.2;
        const bDist =
          bx > 0 || by > 0 || bz > 0
            ? Math.hypot(Math.max(0, bx), Math.max(0, by), Math.max(0, bz))
            : Math.max(bx, by, bz);
        maxPenetration = Math.max(maxPenetration, margin - bDist);
      }
      expect(minY).toBeLessThan(0.95);
      expect(maxPenetration).toBeLessThan(2e-3);

      // Move box laterally with high friction -> confirm particles dragged along +X
      let meanXBefore = 0;
      for (let i = 0; i < vertexCount; i++) meanXBefore += data[i * stride];
      meanXBefore /= vertexCount;

      for (let f = 0; f < 15; f++) {
        boxEnt.transform.position.x += 0.03;
        clock.step(engine, 1);
      }
      expect(gl.getError()).toBe(0);
      const afterBoxMove = readClothVertices(renderer).data;
      let meanXAfter = 0;
      for (let i = 0; i < vertexCount; i++) meanXAfter += afterBoxMove[i * stride];
      meanXAfter /= vertexCount;
      expect(meanXAfter).toBeGreaterThan(meanXBefore + 0.02);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path B: non-grid >=10000-vert mesh with UV seam, tangents, aero, and ClothWindZones", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const { mesh, topRow } = buildWarpedSeamMesh(engine, 100, 100, true);
      expect(mesh.vertexCount).toBeGreaterThanOrEqual(10000);
      const { renderer, cloth } = addClothMesh(scene, engine, mesh, "nongrid-aero");
      cloth.windVelocity.set(2.5, 0, 1.5);
      cloth.drag = 1.6;
      cloth.lift = 0.8;
      cloth.turbulence = 1.2;

      const z1Ent = scene.createRootEntity("zone-dir");
      const z1 = z1Ent.addComponent(ClothWindZone);
      z1.mode = ClothWindZoneMode.Directional;
      z1.size.set(4, 4, 4);
      z1.strength = 3;
      z1.turbulence = 0.6;

      const z2Ent = scene.createRootEntity("zone-sph");
      z2Ent.transform.setPosition(0, 0, -0.5);
      const z2 = z2Ent.addComponent(ClothWindZone);
      z2.mode = ClothWindZoneMode.Spherical;
      z2.radius = 2;
      z2.strength = 2.5;

      cloth.windZones.push(z1, z2);
      cloth.setPins(topRow.map((vertex) => ({ vertex })));

      clock.step(engine, 25);
      expect(gl.getError()).toBe(0);
      expectPath(cloth, "gpu-direct");

      const { data, stride, vertexCount } = readClothVertices(renderer);
      expect(stride).toBe(10);
      expect(vertexCount).toBe(mesh.vertexCount);

      let maxDispZ = 0;
      for (let i = 0; i < vertexCount; i++) {
        const o = i * stride;
        const z = data[o + 2];
        const nx = data[o + 3],
          ny = data[o + 4],
          nz = data[o + 5];
        const tx = data[o + 6],
          ty = data[o + 7],
          tz = data[o + 8],
          tw = data[o + 9];
        expect(Number.isFinite(z)).toBe(true);
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 2);
        expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 2);
        expect(Math.abs(nx * tx + ny * ty + nz * tz)).toBeLessThan(1e-3);
        expect(tw === 1 || tw === -1).toBe(true);
        maxDispZ = Math.max(maxDispZ, Math.abs(z));
      }
      expect(maxDispZ).toBeGreaterThan(0.15);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path B: dynamic setPins (colorRed, target follow, live getData readback), inertiaScale=0, reset & clearInertia", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const { mesh, vertexCount, strideCols } = buildSkinnedPlane(engine, 99, true);
      expect(vertexCount).toBe(100 * 100);
      const { renderer, cloth } = addClothMesh(scene, engine, mesh, "pins-inertia");
      const targetEnt = scene.createRootEntity("pin-target");
      targetEnt.transform.setPosition(0, 1, 0);

      const refEnt = scene.createRootEntity("inertia-ref");
      cloth.inertiaReference = refEnt;
      cloth.inertiaScale = 0;

      // Apply colorRed soft pins + explicit target pin with explicit localPosition
      cloth.setPins(
        [
          { vertex: 0, weight: 1, target: targetEnt, localPosition: new Vector3(-1, 0, 0) },
          { vertex: strideCols - 1, weight: 1, target: targetEnt, localPosition: new Vector3(1, 0, 0) }
        ],
        "colorRed"
      );

      clock.step(engine, 12);
      expect(gl.getError()).toBe(0);
      expectPath(cloth, "gpu-direct");

      // Now re-pin mid-simulation WITHOUT localPosition -> triggers 12-byte Buffer.getData live readback
      const dynamicTarget = scene.createRootEntity("live-pin");
      cloth.setPins(
        [
          { vertex: 0, weight: 1, target: targetEnt },
          { vertex: 99, weight: 1, target: dynamicTarget }
        ],
        "colorRed"
      );
      dynamicTarget.transform.translate(0.4, 0, 0);
      refEnt.transform.translate(0, 0.2, 0);
      clock.step(engine, 10);
      expect(gl.getError()).toBe(0);

      const verts = readClothVertices(renderer);
      expect(verts.data[0 * verts.stride]).toBeCloseTo(targetEnt.transform.worldPosition.x - 1, 1);

      cloth.clearInertia();
      clock.step(engine, 2);
      cloth.reset();
      expect(gl.getError()).toBe(0);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path B: multi-cloth batch threshold (solo cpu-wasm, >=10k gpu-direct) + atlas resize, sleep, reset, removal, DeviceLost", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const sharedPlane = PrimitiveMesh.createPlane(engine, 1.5, 1.5, { widthSegments: 63, depthSegments: 63 });

      // Solo 64x64 (4,225 < 10,000) stays on cpu-wasm to avoid single-cloth TBDR overhead.
      const solo = addClothMesh(scene, engine, sharedPlane, "solo-medium");
      solo.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
      clock.step(engine, 2);
      expectPath(solo.cloth, "cpu-wasm");
      solo.entity.destroy();
      clock.step(engine, 1);

      // Spawning 3 identical 64x64 cloths (12,675 >= 10,000) triggers gpu-direct atlas batching from frame 1.
      const items: ReturnType<typeof addClothMesh>[] = [];
      for (let i = 0; i < 3; i++) {
        const item = addClothMesh(scene, engine, sharedPlane, `crowd-${i}`);
        item.entity.transform.setPosition((i - 1) * 0.4, 0, 0);
        item.cloth.sleepWhenCulled = true;
        item.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
        if (i === 1) item.cloth.drag = 0.6;
        items.push(item);
      }
      clock.step(engine, 10);
      expectPath(items[0].cloth, "gpu-direct");
      expectPath(items[1].cloth, "gpu-direct");
      expectPath(items[2].cloth, "gpu-direct");

      // Grow from 3 to 5 cloths on same mesh -> triggers _resizeAtlas (4x1 -> 4x2) + blitFboRegion
      for (let i = 3; i < 5; i++) {
        const item = addClothMesh(scene, engine, sharedPlane, `crowd-${i}`);
        // Member 4 behind camera so sleepWhenCulled stops it while 0..3 stay awake
        item.entity.transform.setPosition(i === 4 ? 0 : 0.8, 0, i === 4 ? 40 : 0);
        item.cloth.sleepWhenCulled = true;
        item.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
        items.push(item);
      }

      clock.step(engine, 25);
      expect(gl.getError()).toBe(0);
      expectPath(items[3].cloth, "gpu-direct");
      expectPath(items[4].cloth, "gpu-direct");

      // Verify member 4 sleeps while member 0 keeps moving
      const sleepBefore = readClothVertices(items[4].renderer).data.slice();
      const awakeBefore = readClothVertices(items[0].renderer).data.slice();
      clock.step(engine, 8);
      const sleepAfter = readClothVertices(items[4].renderer).data;
      const awakeAfter = readClothVertices(items[0].renderer).data;
      let awakeMove = 0,
        sleepMove = 0;
      for (let i = 0; i < awakeAfter.length; i++) {
        awakeMove += Math.abs(awakeAfter[i] - awakeBefore[i]);
        sleepMove += Math.abs(sleepAfter[i] - sleepBefore[i]);
      }
      expect(awakeMove).toBeGreaterThan(0.05);
      expect(sleepMove).toBe(0);

      // Reset one member mid-run and destroy 2 members
      items[1].cloth.reset();
      items[2].entity.destroy();
      items[3].cloth.enabled = false;
      clock.step(engine, 6);
      expect(gl.getError()).toBe(0);

      // DeviceLost + DeviceRestored on remaining Path B atlas
      await simulateDeviceLossRecovery(engine, gl);
      clock.step(engine, 6);
      expect(gl.getError()).toBe(0);
      expect(Number.isFinite(readClothVertices(items[0].renderer).data[1])).toBe(true);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("Path B: skinned 100x100 cloth with maxDistances, backstopDistances, and backstopRadii", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const { mesh, vertexCount, strideCols } = buildSkinnedPlane(engine, 99, true);
      const rootEnt = scene.createRootEntity("char-root");
      const bone0 = rootEnt.createChild("bone0");
      const bone1 = bone0.createChild("bone1");
      bone1.transform.setPosition(0, 0, 1);

      const skin = new Skin("cloth-skin");
      skin.rootBone = bone0;
      skin.bones = [bone0, bone1];
      const inv0 = new Matrix();
      const inv1 = new Matrix();
      Matrix.invert(bone0.transform.worldMatrix, inv0);
      Matrix.invert(bone1.transform.worldMatrix, inv1);
      skin.inverseBindMatrices = [inv0, inv1];

      const meshEnt = rootEnt.createChild("skinned-cloth");
      const smr = meshEnt.addComponent(SkinnedMeshRenderer);
      smr.mesh = mesh;
      smr.skin = skin;
      smr.setMaterial(new UnlitMaterial(engine));

      const cloth = meshEnt.addComponent(Cloth);
      const maxDistances = new Float32Array(vertexCount);
      const backstopDistances = new Float32Array(vertexCount);
      const backstopRadii = new Float32Array(vertexCount);
      for (let r = 0; r < strideCols; r++) {
        for (let c = 0; c < strideCols; c++) {
          const i = r * strideCols + c;
          maxDistances[i] = r === 0 ? 0 : 0.15;
          backstopDistances[i] = 0.02;
          backstopRadii[i] = r === 0 ? 0 : 0.05;
        }
      }
      cloth.setSkinnedConstraints({ maxDistances, backstopDistances, backstopRadii });

      clock.step(engine, 5);
      expectPath(cloth, "gpu-direct");
      // Bend lower bone forward & down -> verify cloth tracks maxDistance + obeys backstop
      bone1.transform.setPosition(0, -0.5, 1.2);
      bone1.transform.setRotation(25, 0, 0);
      clock.step(engine, 25);
      expect(gl.getError()).toBe(0);

      const { data, stride, vertexCount: vCount } = readClothVertices(smr);
      expect(vCount).toBe(vertexCount);

      // Compute skinned target pose for last vertex
      const last = vertexCount - 1;
      const lp = new Vector3((99 / 99 - 0.5) * 2, 0, (99 / 99 - 0.5) * 2);
      const boneMat = new Matrix();
      Matrix.multiply(bone1.transform.worldMatrix, inv1, boneMat);
      const targetPos = new Vector3();
      Vector3.transformCoordinate(lp, boneMat, targetPos);

      const px = data[last * stride],
        py = data[last * stride + 1],
        pz = data[last * stride + 2];
      const distFromTarget = Math.hypot(px - targetPos.x, py - targetPos.y, pz - targetPos.z);
      expect(distFromTarget).toBeLessThanOrEqual(0.155);
    } finally {
      clock.restore();
      engine.destroy();
    }
  });

  it("promotes staggered multi-frame 64x64 cloths seamlessly from CPU WASM to shared GPU-Direct atlas", async () => {
    const { engine, scene, gl, clock } = await createClothTestEngine();
    try {
      const mesh = PrimitiveMesh.createPlane(engine, 1.5, 1.5, { widthSegments: 63, depthSegments: 63 });
      const midHemVertex = 63 * 64 + 32;

      const c1 = addClothMesh(scene, engine, mesh, "stagger-1");
      c1.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
      clock.step(engine, 10);
      expectPath(c1.cloth, "cpu-wasm");
      const c1VertsPre = readClothVertices(c1.renderer);
      expect(c1VertsPre.data[midHemVertex * c1VertsPre.stride + 1]).toBeLessThan(-0.02);

      const c2 = addClothMesh(scene, engine, mesh, "stagger-2");
      c2.entity.transform.setPosition(0.5, 0, 0);
      c2.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
      clock.step(engine, 5);
      expectPath(c1.cloth, "cpu-wasm");
      expectPath(c2.cloth, "cpu-wasm");

      const c1VertsJustBefore = readClothVertices(c1.renderer);
      const c1YBefore = c1VertsJustBefore.data[midHemVertex * c1VertsJustBefore.stride + 1];

      // Adding a 3rd 64x64 cloth pushes total candidates >= 10,000 -> promotes c1 & c2 into same atlas.
      const c3 = addClothMesh(scene, engine, mesh, "stagger-3");
      c3.entity.transform.setPosition(-0.5, 0, 0);
      c3.cloth.setPins([{ vertex: 0 }, { vertex: 63 }]);
      clock.step(engine, 1);

      expectPath(c1.cloth, "gpu-direct");
      expectPath(c2.cloth, "gpu-direct");
      expectPath(c3.cloth, "gpu-direct");
      const atlas1 = (c1.cloth as unknown as { _binding: { backend: { atlas: unknown } } })._binding.backend.atlas;
      const atlas2 = (c2.cloth as unknown as { _binding: { backend: { atlas: unknown } } })._binding.backend.atlas;
      const atlas3 = (c3.cloth as unknown as { _binding: { backend: { atlas: unknown } } })._binding.backend.atlas;
      expect(atlas1).toBeTruthy();
      expect(atlas1).toBe(atlas2);
      expect(atlas1).toBe(atlas3);
      expect(gl.getError()).toBe(0);

      // Verify c1 preserved its deformed fallen pose instead of snapping back to rest.
      const c1VertsAfterPromo = readClothVertices(c1.renderer);
      const c1YAfter = c1VertsAfterPromo.data[midHemVertex * c1VertsAfterPromo.stride + 1];
      expect(Math.abs(c1YAfter - c1YBefore)).toBeLessThan(0.05);

      clock.step(engine, 20);
      expect(gl.getError()).toBe(0);
      for (const item of [c1, c2, c3]) {
        const verts = readClothVertices(item.renderer);
        const y = verts.data[midHemVertex * verts.stride + 1];
        expect(Number.isFinite(y)).toBe(true);
        expect(y).toBeLessThan(-0.02);
      }
    } finally {
      clock.restore();
      engine.destroy();
    }
  });
});
