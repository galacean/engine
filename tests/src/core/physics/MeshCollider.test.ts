import { createPhysics, expectRejectedValues } from "../../utils/physics";
import {
  BoxCollider,
  Buffer,
  BufferBindFlag,
  BufferUsage,
  Entity,
  HitResult,
  Layer,
  MeshCollider,
  MeshColliderCookingFlag,
  ModelMesh,
  PhysicsMaterial,
  PhysicsScene,
  Rigidbody,
  Script,
  SphereCollider,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine-core";
import { Ray, Vector3 } from "@galacean/engine-math";
import { AssetType, type PrefabResource, WebGLEngine } from "@galacean/engine";
import { PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class CollisionRecorder extends Script {
  onCollisionEnter = vi.fn();
  onCollisionStay = vi.fn();
  onCollisionExit = vi.fn();
  onTriggerEnter = vi.fn();
  onTriggerStay = vi.fn();
  onTriggerExit = vi.fn();
}

function createModelMesh(engine: WebGLEngine, positions: number[], indices?: number[]): ModelMesh {
  const mesh = new ModelMesh(engine);
  const vertices: Vector3[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    vertices.push(new Vector3(positions[i], positions[i + 1], positions[i + 2]));
  }
  mesh.setPositions(vertices);
  if (indices) mesh.setIndices(new Uint16Array(indices));
  mesh.uploadData(false);
  return mesh;
}

function createCubeMesh(engine: WebGLEngine, size = 1, offsetX = 0): ModelMesh {
  const vertices = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
  const indices = [
    0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5
  ];
  return createModelMesh(
    engine,
    vertices.map((value, index) => value * size + (index % 3 === 0 ? offsetX : 0)),
    indices
  );
}

describe.each([PhysXRuntimeMode.WebAssembly, PhysXRuntimeMode.WebAssemblySIMD])("MeshCollider (runtime %s)", (mode) => {
  let engine: WebGLEngine;
  let root: Entity;
  let physics: PhysicsScene;
  const backend = createPhysics(mode);

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: backend });
    physics = engine.sceneManager.activeScene.physics;
  });

  beforeEach(() => {
    root = engine.sceneManager.activeScene.createRootEntity("mesh colliders");
    physics.gravity.set(0, -9.81, 0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    root.destroy();
    engine.resourceManager.gc();
    expect(engine.resourceManager.findResourcesByType(PhysicsMaterial)).toHaveLength(0);
  });

  afterAll(() => engine.destroy());

  function update(count = 1): void {
    for (let i = 0; i < count; i++) physics._update(physics.fixedTimeStep);
  }

  function rayAt(x: number, y = 5): Ray {
    return new Ray(new Vector3(x, y, 0), new Vector3(0, -1, 0));
  }

  function addMesh(convex = false, mesh = createCubeMesh(engine)): MeshCollider {
    const collider = root.createChild("mesh").addComponent(MeshCollider);
    collider.convex = convex;
    collider.mesh = mesh;
    return collider;
  }

  function addTriggerProbe(radius = 1.5): CollisionRecorder {
    const entity = root.createChild("probe");
    const sphere = entity.addComponent(SphereCollider);
    sphere.radius = radius;
    sphere.isTrigger = true;
    entity.addComponent(Rigidbody).isKinematic = true;
    return entity.addComponent(CollisionRecorder);
  }

  function watchCooking(convex: boolean, physicsBackend = backend) {
    return vi.spyOn(physicsBackend._physX, convex ? "_pxCookConvex" : "_pxCookTriangle");
  }

  it.each([false, true])(
    "shares one cook across cloned shapes without re-reading mesh data and releases it after the last use (convex=%s)",
    (convex) => {
      const cook = watchCooking(convex);
      const release = vi.spyOn(backend._physX, "_pxMeshRelease");
      const collider = addMesh(convex);
      const mesh = collider.mesh!;
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.collider === collider).toBe(true);
      const cookedHandle = cook.mock.results[0].value;

      // Uploading new render attributes rewrites the vertex buffer without changing the positions.
      mesh.setNormals(Array(mesh.vertexCount).fill(new Vector3(0, 1, 0)));
      mesh.uploadData(false);
      const readPositions = vi.spyOn(mesh, "_readPhysicsPositions");
      const getIndices = vi.spyOn(mesh, "getIndices");
      const cloneEntity = collider.entity.clone();
      root.addChild(cloneEntity);
      cloneEntity.transform.setPosition(6, 0, 0);
      cloneEntity.transform.setScale(2, 1, 1);
      const clone = cloneEntity.getComponent(MeshCollider)!;
      expect(clone.mesh).toBe(mesh);
      expect(physics.raycast(rayAt(7.5), hit) && hit.collider === clone).toBe(true);
      expect(physics.raycast(rayAt(1.5))).toBe(false);
      expect(cook).toHaveBeenCalledOnce();
      expect(readPositions).not.toHaveBeenCalled();
      expect(getIndices).not.toHaveBeenCalled();

      cloneEntity.destroy();
      expect(release).not.toHaveBeenCalled();
      collider.entity.transform.setScale(2, 1, 1);
      expect(physics.raycast(rayAt(1.5), hit) && hit.collider === collider).toBe(true);
      expect(cook).toHaveBeenCalledOnce();
      const probe = root.createChild("contact after rescale");
      probe.transform.setPosition(1.5, 1.25, 0);
      probe.addComponent(SphereCollider).radius = 0.5;
      probe.addComponent(Rigidbody).useGravity = false;
      const recorder = probe.addComponent(CollisionRecorder);
      update();
      expect(recorder.onCollisionEnter).toHaveBeenCalledOnce();
      probe.destroy();

      collider.enabled = false;
      collider.mesh = null;
      expect(release).toHaveBeenCalledExactlyOnceWith(cookedHandle);
      expect(mesh.refCount).toBe(0);

      const rebound = addMesh(convex, mesh);
      expect(physics.raycast(rayAt(0), hit) && hit.collider === rebound).toBe(true);
      expect(cook).toHaveBeenCalledTimes(2);
      const reboundHandle = cook.mock.results[1].value;
      rebound.destroy();
      expect(release).toHaveBeenLastCalledWith(reboundHandle);
      expect(release).toHaveBeenCalledTimes(2);
    }
  );

  it("shares a cook across instances of a loaded prefab without re-reading positions", async () => {
    const meshUrl = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify({
            type: "cuboid",
            cuboidWidth: 2,
            cuboidHeight: 2,
            cuboidDepth: 2,
            cuboidOptions: { keepMeshData: true }
          })
        ],
        { type: "application/json" }
      )
    );
    const prefabUrl = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify({
            version: "2.0",
            refs: [{ url: "shared-cook.mesh" }],
            root: 0,
            entities: [{ name: "shared cook", components: [0] }],
            components: [{ type: "MeshCollider", props: { mesh: { $ref: 0 } } }]
          })
        ],
        { type: "application/json" }
      )
    );
    try {
      const resources = engine.resourceManager;
      resources.registerVirtualResources([
        { virtualPath: "shared-cook.mesh", path: meshUrl, type: AssetType.PrimitiveMesh }
      ]);
      const prefab = await resources.load<PrefabResource>({ url: prefabUrl, type: AssetType.Prefab });
      const cook = watchCooking(false);
      const a = prefab.instantiate();
      const b = prefab.instantiate();
      root.addChild(a);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.entity === a).toBe(true);
      const mesh = a.getComponent(MeshCollider)!.mesh!;
      const readPositions = vi.spyOn(mesh, "_readPhysicsPositions");
      const getIndices = vi.spyOn(mesh, "getIndices");

      root.addChild(b);
      b.transform.setPosition(6, 0, 0);
      b.transform.setScale(2, 1, 1);
      expect(physics.raycast(rayAt(7.5), hit) && hit.entity === b).toBe(true);
      expect(cook).toHaveBeenCalledOnce();
      expect(readPositions).not.toHaveBeenCalled();
      expect(getIndices).not.toHaveBeenCalled();
    } finally {
      URL.revokeObjectURL(prefabUrl);
      URL.revokeObjectURL(meshUrl);
    }
  });

  // TODO(core): Re-enable when the subtree is unregistered before onDisable (#3391 or #3396).
  it.skip("keeps a pending mesh queryable after an onDisable callback reparents it", () => {
    const group = root.createChild("group");
    const meshEntity = group.createChild("mesh");
    const ray = rayAt(0);
    const collider = meshEntity.addComponent(MeshCollider);
    collider.mesh = createCubeMesh(engine);
    group.createChild("driver").addComponent(
      class extends Script {
        override onDisable(): void {
          physics.raycast(ray);
          root.addChild(meshEntity);
        }
      }
    );

    group.isActive = false;
    const hit = new HitResult();
    expect(physics.raycast(ray, hit) && hit.collider === collider).toBe(true);
  });

  it("rejects unknown cooking flags", () => {
    const collider = root.createChild().addComponent(MeshCollider);
    expectRejectedValues(collider, "cookingFlags", [-1, 4, 1.5]);
  });

  it("reuses a triangle shape across motion changes without resyncing geometry", () => {
    const collider = addMesh();
    const body = root.addComponent(Rigidbody);
    body.isKinematic = true;
    const ray = rayAt(0);
    expect(physics.raycast(ray)).toBe(true);
    const shape = collider._nativeShape;
    const syncGeometry = vi.spyOn(collider as any, "_syncGeometry");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    body.isKinematic = false;
    expect(collider._owner).toBeNull();
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledOnce();
    body.isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    expect(collider._nativeShape).toBe(shape);
    expect(syncGeometry).not.toHaveBeenCalled();
  });

  it("retries a rejected mesh when its motion mode and scale become valid in separate syncs", () => {
    const body = root.addComponent(Rigidbody);
    const mesh = addMesh();
    const ray = rayAt(0);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    mesh.entity.transform.scale.x = 0;
    body.isKinematic = true;
    expect(mesh.attachedRigidbody).toBe(body);
    expect(physics.raycast(ray)).toBe(false);
    expect(mesh._owner).toBeNull();

    mesh.entity.transform.scale.x = 1;
    expect(physics.raycast(ray)).toBe(true);
    expect(mesh._owner).toBe(body);
  });

  it("keeps the same owner across convex edits without transferring or cooking on read", () => {
    const body = root.addComponent(Rigidbody);
    const mesh = addMesh(true);
    expect(physics.raycast(rayAt(0))).toBe(true);
    const detach = vi.spyOn(body, "_removeShape");
    const cook = watchCooking(false);
    mesh.convex = false;
    expect(mesh.attachedRigidbody).toBe(body);
    expect(mesh._owner).toBe(body);
    expect(detach).not.toHaveBeenCalled();
    expect(cook).not.toHaveBeenCalled();
    mesh.convex = true;
    expect(mesh.attachedRigidbody).toBe(body);
    expect(physics.raycast(rayAt(0))).toBe(true);
    expect(detach).not.toHaveBeenCalled();
    expect(cook).not.toHaveBeenCalled();
  });

  it("checks mesh attachment on convexity changes, not resizing, and defers rejected cooks", () => {
    const collider = addMesh(true);
    const body = root.addComponent(Rigidbody);
    const ray = rayAt(0);
    expect(physics.raycast(ray)).toBe(true);
    const check = vi.spyOn(body, "_canAttachShape");
    const cook = watchCooking(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    collider.entity.transform.scale.x = 2;
    expect(physics.raycast(rayAt(1.5))).toBe(true);
    expect(check).not.toHaveBeenCalled();
    collider.convex = false;
    expect(physics.raycast(ray)).toBe(false);
    collider.entity.transform.scale.x = 3;
    expect(physics.raycast(ray)).toBe(false);
    expect(check).toHaveBeenCalledOnce();
    expect(errors).toHaveBeenCalledOnce();
    expect(cook).not.toHaveBeenCalled();

    body.isKinematic = true;
    expect(physics.raycast(rayAt(2.5))).toBe(true);
    expect(cook).toHaveBeenCalledOnce();
  });

  it("releases a replaced triangle mesh while rejected and checks a later assignment", () => {
    const collider = addMesh();
    const ray = rayAt(0);
    const cook = watchCooking(false);
    expect(physics.raycast(ray)).toBe(true);
    const body = root.addComponent(Rigidbody);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(false);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");

    collider.mesh = createCubeMesh(engine, 1, 4);
    expect(physics.raycast(rayAt(4))).toBe(false);
    expect(release).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/MeshCollider.*"mesh".*Rigidbody.*"mesh colliders".*isKinematic.*convex/)
    );

    collider.mesh = null;
    expect(physics.raycast(ray)).toBe(false);
    collider.mesh = createCubeMesh(engine, 1, 6);
    expect(physics.raycast(rayAt(6))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    body.isKinematic = true;
    expect(physics.raycast(rayAt(6))).toBe(true);
  });

  it("lets the receiving body reject a cached triangle before any native attachment", () => {
    const mesh = addMesh();
    const ray = rayAt(0);
    expect(physics.raycast(ray)).toBe(true);
    const shape = mesh._nativeShape;
    const body = root.createChild().addComponent(Rigidbody);
    const attach = vi.spyOn(body, "_addShape");
    const nativeAttach = vi.spyOn(backend._physX, "_pxActorAttach");
    const cook = watchCooking(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    body.entity.addChild(mesh.entity);
    expect(mesh.attachedRigidbody).toBe(body);
    expect(mesh._owner).toBe(physics);
    expect(physics.raycast(ray)).toBe(false);
    expect(mesh._owner).toBeNull();
    expect(mesh.attachedRigidbody).toBe(body);
    expect(attach).not.toHaveBeenCalled();
    expect(nativeAttach).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledOnce();

    body.isKinematic = true;
    expect(mesh.attachedRigidbody).toBe(body);
    expect(mesh._owner).toBeNull();
    expect(physics.raycast(ray)).toBe(true);
    expect(mesh._nativeShape).toBe(shape);
    expect(mesh._owner).toBe(body);
    expect(nativeAttach).toHaveBeenCalledOnce();
    expect(cook).not.toHaveBeenCalled();
  });

  it("reuses cooked geometry when changing owners and only updates scale when it changes", () => {
    const cook = watchCooking(true);
    const mesh = addMesh(true);
    expect(physics.raycast(rayAt(0))).toBe(true);
    const shape = mesh["_nativeShape"]!;
    const setScale = vi.spyOn(shape as any, "setScale");
    const parent = root.createChild();
    const body = parent.addComponent(Rigidbody);
    parent.transform.position.x = 4;
    parent.addChild(mesh.entity);
    expect(physics.raycast(rayAt(4))).toBe(true);
    expect(mesh._owner).toBe(body);
    expect(setScale).not.toHaveBeenCalled();
    parent.transform.scale.x = 2;
    expect(physics.raycast(rayAt(5.5))).toBe(true);
    expect(setScale).toHaveBeenCalledOnce();
    expect(mesh["_nativeShape"]).toBe(shape);
    expect(cook).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "keeps cooked data across reactivation and recooks an edited mesh once (convex=%s)",
    (convex) => {
      const cook = watchCooking(convex);
      const collider = addMesh(convex);
      expect(physics.raycast(rayAt(0))).toBe(true);
      const setScale = vi.spyOn(collider["_nativeShape"] as any, "setScale");

      collider.enabled = false;
      collider.enabled = true;
      expect(physics.raycast(rayAt(0))).toBe(true);
      expect(cook).toHaveBeenCalledOnce();
      expect(setScale).not.toHaveBeenCalled();

      collider.mesh = createCubeMesh(engine, 1, 4);
      expect(physics.raycast(rayAt(4))).toBe(true);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(cook).toHaveBeenCalledTimes(2);

      collider.entity.transform.scale.x = 2;
      expect(physics.raycast(rayAt(8))).toBe(true);
      expect(setScale).toHaveBeenCalledOnce();
      expect(cook).toHaveBeenCalledTimes(2);
    }
  );

  it("keeps native geometry when rotation preserves inherited mesh scale", () => {
    root.transform.setScale(-2, 3, -2);
    const child = root.createChild("rotating body");
    const body = child.addComponent(Rigidbody);
    body.isKinematic = true;
    const mesh = child.addComponent(MeshCollider);
    mesh.mesh = createCubeMesh(engine);
    mesh.convex = true;
    mesh.center.x = 3;

    const point = new Vector3();
    const hit = new HitResult();
    const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
    const expectHit = () => {
      Vector3.transformCoordinate(mesh.center, child.transform.worldMatrix, point);
      ray.origin.set(point.x, 5, point.z);
      expect(physics.raycast(ray, hit) && hit.collider === mesh).toBe(true);
    };
    expectHit();
    const inertia = body.inertiaTensor.x;
    const shape = mesh["_nativeShape"]!;
    const geometryWrites = vi.spyOn(shape["_physX"], "_pxShapeSetConvexMesh");
    for (const angle of [11.1, 0]) {
      child.transform.setRotation(0, angle, 0);
      expectHit();
    }
    expect(body.inertiaTensor.x).toBe(inertia);
    expect(mesh["_nativeShape"]).toBe(shape);
    expect(geometryWrites).not.toHaveBeenCalled();
  });

  it.each(["static", "same entity", "compound"])(
    "keeps the local mesh center under an aligned mirror (%s)",
    (owner) => {
      root.transform.setScale(-2, 1, 1);
      const child = root.createChild("mirrored mesh");
      if (owner !== "static") {
        const bodyEntity = owner === "compound" ? root : child;
        bodyEntity.addComponent(Rigidbody).isKinematic = true;
      }
      const collider = child.addComponent(MeshCollider);
      collider.mesh = createCubeMesh(engine, 0.25);
      collider.center.x = 3;

      const center = new Vector3();
      const ray = new Ray(new Vector3(), new Vector3(0, 0, -1));
      const hit = new HitResult();
      for (const shift of [0, 1]) {
        child.transform.position.y = shift;
        Vector3.transformCoordinate(collider.center, child.transform.worldMatrix, center);
        ray.origin.set(center.x, center.y, 5);
        expect(physics.raycast(ray, hit) && hit.collider === collider).toBe(true);
        ray.origin.set(0, shift, 5);
        expect(physics.raycast(ray)).toBe(false);
      }
    }
  );

  it.each([false, true])("mirrors offset vertices on every axis without changing the source (convex=%s)", (convex) => {
    const cook = watchCooking(convex);
    const mesh = createCubeMesh(engine, 0.25, 2);
    const vertices = new Float32Array(mesh.getPositions()!.flatMap(({ x, y, z }) => [x, y + 2, z + 2]));
    const buffer = mesh.vertexBufferBindings[0]!.buffer;
    buffer.setData(vertices);
    const createMesh = vi.spyOn(backend, "createPhysicsMesh");
    const collider = addMesh(convex, mesh);
    collider.center.set(1, 1, 1);
    const hit = new HitResult();
    const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
    for (const x of [-2, 2]) {
      for (const y of [1, -1]) {
        for (const z of [1, -1]) {
          root.transform.setScale(x, y, z);
          ray.origin.set(3 * x, 8, 3 * z);
          expect(physics.raycast(ray, hit)).toBe(true);
          expect(hit.collider).toBe(collider);
          expect(hit.point.y).toBeCloseTo(3 * y + 0.25);
          expect(hit.normal.y).toBeCloseTo(1);
        }
      }
    }
    expect(cook).toHaveBeenCalledTimes(convex ? 2 : 1);
    expect(createMesh).toHaveBeenCalledTimes(convex ? 2 : 1);
    for (const [positions] of createMesh.mock.calls) {
      expect(positions.buffer).toBe(buffer.data!.buffer);
    }
    expect(mesh.getPositions()![0].x).toBe(1.75);
  });

  it.each([false, true])("shares cooked geometry across mirrored compound shapes (convex=%s)", (convex) => {
    const cook = watchCooking(convex);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");
    root.addComponent(Rigidbody).isKinematic = true;
    const mesh = createCubeMesh(engine, 1, 3);
    const a = addMesh(convex, mesh);
    const b = addMesh(convex, mesh);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(3))).toBe(true);
    expect(cook).toHaveBeenCalledOnce();

    a.entity.transform.scale.x = -1;
    expect(physics.raycast(rayAt(-3), hit) && hit.collider === a).toBe(true);
    expect(physics.raycast(rayAt(3), hit) && hit.collider === b).toBe(true);
    mesh.uploadData(true);
    b.entity.transform.scale.x = -1;
    expect(physics.raycast(rayAt(3))).toBe(false);
    a.destroy();
    expect(release).not.toHaveBeenCalled();
    expect(physics.raycast(rayAt(-3), hit) && hit.collider === b).toBe(true);
    b.entity.transform.scale.x = 1;
    expect(physics.raycast(rayAt(3), hit) && hit.collider === b).toBe(true);
    b.destroy();
    expect(cook).toHaveBeenCalledTimes(convex ? 2 : 1);
    expect(release).toHaveBeenCalledTimes(convex ? 2 : 1);
    for (const result of cook.mock.results) expect(release).toHaveBeenCalledWith(result.value);
  });

  it("does not retry failed hulls on each flip of an unchanged mesh", () => {
    const cook = watchCooking(true);
    const mesh = createModelMesh(engine, [0, 0, 0]);
    const collider = addMesh(true, mesh);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const sign of [1, -1, 1, -1]) {
      collider.entity.transform.scale.x = sign;
      expect(physics.raycast(rayAt(0))).toBe(false);
    }
    expect(cook).toHaveBeenCalledTimes(2);
    expect(errors).toHaveBeenCalledTimes(2);

    mesh.setPositions(createCubeMesh(engine, 1, 3).getPositions()!);
    collider.mesh = mesh;
    expect(physics.raycast(rayAt(-3))).toBe(true);
  });

  it("resolves the default material before allocating a cooked mesh", async () => {
    const other = createPhysics(mode);
    const fresh = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: other });
    try {
      const scene = fresh.sceneManager.activeScene;
      const collider = scene.createRootEntity().addComponent(MeshCollider);
      collider.convex = true;
      collider.mesh = createCubeMesh(fresh);
      const cook = watchCooking(true, other);
      vi.spyOn(other._physX, "_pxCreateMaterial").mockReturnValueOnce(0);
      expect(() => scene.physics.raycast(rayAt(0))).toThrow("Failed to create PhysX material.");
      expect(cook).not.toHaveBeenCalled();
    } finally {
      fresh.destroy();
    }
  });

  it("does not carry a failed convex cook over to a new mesh revision", () => {
    const mesh = new ModelMesh(engine);
    const collider = addMesh(true, mesh);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(rayAt(3))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    mesh.setPositions(createCubeMesh(engine, 1, 3).getPositions()!);
    collider.entity.transform.scale.x = -1;
    expect(physics.raycast(rayAt(-3))).toBe(true);
    collider.entity.transform.scale.x = 1;
    expect(physics.raycast(rayAt(3))).toBe(true);
  });

  it("keeps both hulls when edits cancel after the mesh is destroyed", () => {
    const mesh = createCubeMesh(engine, 1, 3);
    const collider = addMesh(true, mesh);
    expect(physics.raycast(rayAt(3))).toBe(true);
    collider.entity.transform.scale.x = -1;
    expect(physics.raycast(rayAt(-3))).toBe(true);

    mesh.destroy(true);
    collider.convex = false;
    collider.convex = true;
    collider.entity.transform.scale.x = 1;
    expect(physics.raycast(rayAt(3))).toBe(true);
  });

  it("updates the convex pose without resubmitting geometry for a two-axis flip", () => {
    const create = vi.spyOn(backend, "createMeshShape");
    const writes = vi.spyOn(backend._physX, "_pxShapeSetConvexMesh");
    const collider = addMesh(true, createCubeMesh(engine, 1, 3));
    const body = collider.entity.addComponent(Rigidbody);
    const closest = new Vector3();
    for (const sign of [1, -1, 1]) {
      collider.entity.transform.setScale(sign, sign, 1);
      expect(collider.getClosestPoint(new Vector3(), closest)).toBeCloseTo(2);
      expect(closest.x).toBeCloseTo(sign * 2);
      expect(body.centerOfMass.x).toBeCloseTo(sign * 3);
    }
    expect(writes).not.toHaveBeenCalled();

    collider.entity.transform.setScale(-1, 1, 1);
    expect(physics.raycast(rayAt(-3))).toBe(true);
    expect(writes).toHaveBeenCalledOnce();
    collider.entity.transform.setScale(2, -1, 1);
    expect(physics.raycast(rayAt(6))).toBe(true);
    expect(writes).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
  });

  it.each(["sync", "re-enable", "attach"])("retains the cooked hull when pending edits cancel before %s", (action) => {
    const create = vi.spyOn(backend, "createMeshShape");
    const mesh = createCubeMesh(engine, 1, 3);
    const collider = addMesh(true, mesh);
    expect(physics.raycast(rayAt(3))).toBe(true);
    mesh.uploadData(true);
    const writes = vi.spyOn(backend._physX, "_pxShapeSetConvexMesh");
    collider.entity.transform.scale.x = 1 + 1e-8; // Still 1 in Float32.
    collider.convex = false;
    collider.convex = true;
    if (action === "re-enable") {
      collider.enabled = false;
      collider.enabled = true;
    } else if (action === "attach") {
      collider.entity.addComponent(Rigidbody);
    }
    expect(physics.raycast(rayAt(3))).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
  });

  it.each(["edited", "released"])("keeps the original hull when a new mirror cannot use the %s source", (change) => {
    const mesh = createCubeMesh(engine, 1, 3);
    const collider = addMesh(true, mesh);
    expect(physics.raycast(rayAt(3))).toBe(true);
    if (change === "edited") {
      mesh.setPositions(mesh.getPositions()!.map((p) => new Vector3(p.x + 5, p.y, p.z)));
    } else {
      mesh.uploadData(true);
    }

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    collider.entity.transform.scale.x = -1;
    expect(physics.raycast(rayAt(3))).toBe(false);
    expect(physics.raycast(rayAt(-8))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();
    collider.entity.transform.scale.x = 1;
    expect(physics.raycast(rayAt(3))).toBe(true);
    if (change === "edited") {
      collider.mesh = mesh;
      collider.entity.transform.scale.x = -1;
      expect(physics.raycast(rayAt(-8))).toBe(true);
    }
  });

  it("uses new position and index data while existing colliders retain their snapshots", () => {
    const cook = watchCooking(false);
    const mesh = createModelMesh(engine, [-1, 0, -1, 1, 0, -1, 0, 0, 1, 3, 0, -1, 5, 0, -1, 4, 0, 1], [0, 2, 1]);
    const first = addMesh(false, mesh);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);

    const positions = mesh.getPositions()!;
    for (const point of positions) point.x += 2;
    mesh.setPositions(positions);
    const second = addMesh(false, mesh);
    second.entity.transform.setPosition(10, 0, 0);
    expect(physics.raycast(rayAt(12), hit) && hit.collider === second).toBe(true);
    expect(physics.raycast(rayAt(2))).toBe(false);

    const indices = mesh.getIndices()!;
    indices.set([3, 5, 4]);
    mesh.setIndices(indices);
    second.mesh = null;
    second.mesh = mesh;
    expect(physics.raycast(rayAt(16), hit) && hit.collider === second).toBe(true);
    expect(physics.raycast(rayAt(12))).toBe(false);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
    first.destroy();
    const third = addMesh(false, mesh);
    expect(physics.raycast(rayAt(6), hit) && hit.collider === third).toBe(true);
    expect(cook).toHaveBeenCalledTimes(3);
  });

  it("recooks after position buffer writes and buffer rebindings", () => {
    const cube = createCubeMesh(engine);
    const mesh = new ModelMesh(engine);
    mesh.setIndices(cube.getIndices()!);
    const positions = cube.getPositions()!;
    const vertexData = (first: number, second: number) =>
      new Float32Array(positions.flatMap(({ x, y, z }) => [x * first, y, z, x * second, y, z]));
    const vertexBuffer = (first: number, second: number) =>
      new Buffer(engine, BufferBindFlag.VertexBuffer, vertexData(first, second), BufferUsage.Static, true);
    const positionElement = (offset: number) =>
      new VertexElement(VertexAttribute.Position, offset, VertexElementFormat.Vector3, 0);

    const buffer = vertexBuffer(1, 1);
    mesh.setVertexElements([positionElement(0)]);
    mesh.setVertexBufferBinding(buffer, 24);
    const old = addMesh(false, mesh);
    const hit = new HitResult();
    const cook = watchCooking(false);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === old).toBe(true);
    expect(physics.raycast(rayAt(1.5))).toBe(false);

    buffer.setData(vertexData(2, 3));
    const updated = addMesh(false, mesh);
    updated.entity.transform.setPosition(12, 0, 0);
    expect(physics.raycast(rayAt(13.5), hit) && hit.collider === updated).toBe(true);
    expect(physics.raycast(rayAt(14.5))).toBe(false);

    mesh.setVertexBufferBinding(vertexBuffer(4, 1), 24);
    updated.mesh = null;
    updated.mesh = mesh;
    expect(physics.raycast(rayAt(15.5), hit) && hit.collider === updated).toBe(true);

    mesh.setVertexBufferBindings([new VertexBufferBinding(vertexBuffer(5, 1), 24)]);
    updated.mesh = null;
    updated.mesh = mesh;
    expect(physics.raycast(rayAt(16.5), hit) && hit.collider === updated).toBe(true);
    expect(physics.raycast(rayAt(1.5))).toBe(false);
    expect(cook).toHaveBeenCalledTimes(4);

    // Mutating a separate non-position vertex buffer slot must not trigger recooking.
    const extraBuffer = vertexBuffer(9, 9);
    mesh.setVertexBufferBinding(extraBuffer, 24, 1);
    extraBuffer.setData(vertexData(8, 8));
    const shared = addMesh(false, mesh);
    shared.entity.transform.setPosition(30, 0, 0);
    expect(physics.raycast(rayAt(34.5), hit) && hit.collider === shared).toBe(true);
    expect(cook).toHaveBeenCalledTimes(4);
  });

  it.each([false, true])("keeps position writes across buffer repacking (cook before repack=%s)", (cookFirst) => {
    const collider = addMesh();
    const mesh = collider.mesh!;
    const cook = watchCooking(false);
    expect(physics.raycast(rayAt(0))).toBe(true);

    const shifted = new Float32Array(mesh.getPositions()!.flatMap(({ x, y, z }) => [x + 4, y, z]));
    mesh.vertexBufferBindings[0]!.buffer.setData(shifted);
    if (cookFirst) {
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(4))).toBe(true);
    }
    mesh.setNormals(Array(mesh.vertexCount).fill(new Vector3(0, 1, 0)));
    mesh.uploadData(cookFirst);
    collider.mesh = mesh;
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(physics.raycast(rayAt(4))).toBe(true);
    expect(cook).toHaveBeenCalledTimes(2);
  });

  it("recooks after vertex element layout changes", () => {
    const cube = createCubeMesh(engine);
    const mesh = new ModelMesh(engine);
    mesh.setIndices(cube.getIndices()!);
    const positions = cube.getPositions()!;
    const vertexData = (first: number, second: number) =>
      new Float32Array(positions.flatMap(({ x, y, z }) => [x * first, y, z, x * second, y, z]));
    const buffer = new Buffer(engine, BufferBindFlag.VertexBuffer, vertexData(2, 3), BufferUsage.Static, true);
    const positionElement = (offset: number) =>
      new VertexElement(VertexAttribute.Position, offset, VertexElementFormat.Vector3, 0);

    mesh.setVertexElements([positionElement(0)]);
    mesh.setVertexBufferBinding(buffer, 24);
    const collider = addMesh(false, mesh);
    collider.entity.transform.setPosition(12, 0, 0);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(13.5), hit) && hit.collider === collider).toBe(true);
    expect(physics.raycast(rayAt(14.5))).toBe(false);

    mesh.setVertexElements([positionElement(12)]);
    collider.mesh = mesh;
    expect(physics.raycast(rayAt(14.5), hit) && hit.collider === collider).toBe(true);
  });

  it("separates convex and triangle cooks and shares equivalent triangle cooking flags", () => {
    const triangle = watchCooking(false);
    const convex = watchCooking(true);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");
    const mesh = createCubeMesh(engine);
    const hit = new HitResult();
    const expectHit = (collider: MeshCollider) => {
      expect(physics.raycast(rayAt(collider.entity.transform.position.x), hit) && hit.collider === collider).toBe(true);
    };

    const raw = addMesh(false, mesh);
    raw.cookingFlags = 0 as MeshColliderCookingFlag;
    expectHit(raw);
    expect(triangle).toHaveBeenCalledOnce();
    const rawHandle = triangle.mock.results[0].value;

    // Switching to an equivalent variant on the same shape preserves the live refcount.
    raw.cookingFlags = MeshColliderCookingFlag.VertexWelding;
    expectHit(raw);
    expect(triangle).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();

    const noCleaning = addMesh(false, mesh);
    noCleaning.cookingFlags = 0 as MeshColliderCookingFlag;
    noCleaning.entity.transform.setPosition(4, 0, 0);
    expectHit(noCleaning);
    expect(triangle).toHaveBeenCalledOnce();

    const cleaned = addMesh(false, mesh);
    cleaned.cookingFlags = MeshColliderCookingFlag.Cleaning;
    cleaned.entity.transform.setPosition(8, 0, 0);
    expectHit(cleaned);
    expect(triangle).toHaveBeenCalledTimes(2);

    const hull = addMesh(true, mesh);
    hull.entity.transform.setPosition(12, 0, 0);
    const secondHull = addMesh(true, mesh);
    secondHull.cookingFlags = MeshColliderCookingFlag.Cleaning;
    secondHull.entity.transform.setPosition(16, 0, 0);
    expectHit(hull);
    expectHit(secondHull);
    expect(convex).toHaveBeenCalledOnce();

    raw.destroy();
    expect(release).not.toHaveBeenCalledWith(rawHandle);
    noCleaning.destroy();
    expect(release).toHaveBeenCalledWith(rawHandle);
  });

  it("shares a convex cook across index edits until positions change", () => {
    const cook = watchCooking(true);
    const first = addMesh(true);
    const mesh = first.mesh!;
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);

    mesh.setIndices(new Uint16Array([0, 3, 2]));
    const readPositions = vi.spyOn(mesh, "_readPhysicsPositions");
    const second = addMesh(true, mesh);
    second.entity.transform.setPosition(4, 0, 0);
    expect(physics.raycast(rayAt(4), hit) && hit.collider === second).toBe(true);
    expect(cook).toHaveBeenCalledOnce();
    expect(readPositions).not.toHaveBeenCalled();
    readPositions.mockRestore();

    const positions = mesh.getPositions()!;
    for (const position of positions) position.x *= 2;
    mesh.setPositions(positions);
    const wider = addMesh(true, mesh);
    wider.entity.transform.setPosition(8, 0, 0);
    expect(physics.raycast(rayAt(9.5), hit) && hit.collider === wider).toBe(true);
    expect(physics.raycast(rayAt(1.5))).toBe(false);
    expect(cook).toHaveBeenCalledTimes(2);
  });

  it("uses the selected position buffer even when the indices were committed later and across layout switches", () => {
    const makeBinding = (x1: number, x2 = x1, extraVertex = false) =>
      new VertexBufferBinding(
        new Buffer(
          engine,
          BufferBindFlag.VertexBuffer,
          new Float32Array(
            extraVertex
              ? [x1 - 1, 0, -1, x2 - 1, 0, -1, x1 + 1, 0, -1, x2 + 1, 0, -1, x1, 0, 1, x2, 0, 1, x1, 1, 0, x2, 1, 0]
              : [x1 - 1, 0, -1, x2 - 1, 0, -1, x1 + 1, 0, -1, x2 + 1, 0, -1, x1, 0, 1, x2, 0, 1]
          ),
          BufferUsage.Static,
          true
        ),
        24
      );
    const mesh = new ModelMesh(engine);
    // Slot 0 has 4 vertices while slot 1 has 3 vertices to guard against stale cached vertexCount.
    mesh.setVertexBufferBindings([makeBinding(0, 8, true), makeBinding(4, 4, false)]);
    const position = new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0);
    mesh.setVertexElements([position]);
    mesh.setIndices(new Uint16Array([0, 2, 1]));

    const first = addMesh(false, mesh);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);

    position.bindingIndex = 1;
    mesh.setVertexElements([position]);
    const second = addMesh(false, mesh);
    expect(physics.raycast(rayAt(4), hit) && hit.collider === second).toBe(true);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);

    // Switch back to slot 0 (lower dataVersion) with offset 0, then offset 12, then back to 0 via setVertexElements.
    position.bindingIndex = 0;
    position.offset = 0;
    mesh.setVertexElements([position]);
    const third = addMesh(false, mesh);
    third.entity.transform.setPosition(20, 0, 0);
    expect(physics.raycast(rayAt(20), hit) && hit.collider === third).toBe(true);
    expect(physics.raycast(rayAt(24))).toBe(false);

    position.offset = 12;
    mesh.setVertexElements([position]);
    const fourth = addMesh(false, mesh);
    fourth.entity.transform.setPosition(40, 0, 0);
    expect(physics.raycast(rayAt(48), hit) && hit.collider === fourth).toBe(true);
    expect(physics.raycast(rayAt(40))).toBe(false);

    position.offset = 0;
    mesh.setVertexElements([position]);
    const fifth = addMesh(false, mesh);
    fifth.entity.transform.setPosition(60, 0, 0);
    expect(physics.raycast(rayAt(60), hit) && hit.collider === fifth).toBe(true);
    expect(physics.raycast(rayAt(68))).toBe(false);

    // Cooking before uploadData(false) preserves the cached cook across uploadData(false),
    // and detects direct writes to the uploaded internal vertex buffer.
    const lazyCook = watchCooking(false);
    const lazyMesh = new ModelMesh(engine);
    lazyMesh.setPositions([new Vector3(-1, 0, -1), new Vector3(1, 0, -1), new Vector3(0, 0, 1)]);
    lazyMesh.setIndices(new Uint16Array([0, 2, 1]));
    const lazyCollider = addMesh(false, lazyMesh);
    lazyCollider.entity.transform.setPosition(100, 0, 0);
    expect(physics.raycast(rayAt(100), hit) && hit.collider === lazyCollider).toBe(true);
    expect(lazyCook).toHaveBeenCalledTimes(1);
    lazyMesh.uploadData(false);
    const lazyCopy = addMesh(false, lazyMesh);
    lazyCopy.entity.transform.setPosition(120, 0, 0);
    expect(physics.raycast(rayAt(120), hit) && hit.collider === lazyCopy).toBe(true);
    expect(lazyCook).toHaveBeenCalledTimes(1);
    lazyMesh.vertexBufferBindings[0]!.buffer.setData(new Float32Array([9, 0, -1, 11, 0, -1, 10, 0, 1]));
    lazyCollider.mesh = lazyMesh;
    expect(physics.raycast(rayAt(110), hit) && hit.collider === lazyCollider).toBe(true);
    expect(physics.raycast(rayAt(100))).toBe(false);
    expect(lazyCook).toHaveBeenCalledTimes(2);

    // Moving a raw-VB Position element to an unbound slot invalidates the cached cook.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    position.bindingIndex = 2;
    mesh.setVertexElements([position]);
    const unbound = addMesh(false, mesh);
    unbound.entity.transform.setPosition(90, 0, 0);
    expect(physics.raycast(rayAt(90))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "reuses a live cook across uploadData(true) and enforces cache-transparency hard limits (convex=%s)",
    (convex) => {
      const cook = watchCooking(convex);
      const release = vi.spyOn(backend._physX, "_pxMeshRelease");
      const prototype = addMesh(convex);
      const mesh = prototype.mesh!;
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.collider === prototype).toBe(true);
      const cookedHandle = cook.mock.results[0].value;

      mesh.uploadData(true);
      expect(mesh.accessible).toBe(false);

      const readPositions = vi.spyOn(mesh, "_readPhysicsPositions");
      const getIndices = vi.spyOn(mesh, "getIndices");
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});

      // Both entity.clone() and direct assignment reuse the live cooked mesh without touching CPU data.
      const cloneEntity = prototype.entity.clone();
      root.addChild(cloneEntity);
      cloneEntity.transform.setPosition(6, 0, 0);
      const clone = cloneEntity.getComponent(MeshCollider)!;
      const peer = addMesh(convex, mesh);
      peer.entity.transform.setPosition(12, 0, 0);

      expect(physics.raycast(rayAt(6), hit) && hit.collider === clone).toBe(true);
      expect(physics.raycast(rayAt(12), hit) && hit.collider === peer).toBe(true);
      expect(cook).toHaveBeenCalledOnce();
      expect(readPositions).not.toHaveBeenCalled();
      expect(getIndices).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();

      // Destroying the prototype leaves clones alive and hittable.
      prototype.entity.destroy();
      expect(release).not.toHaveBeenCalled();
      expect(physics.raycast(rayAt(6), hit) && hit.collider === clone).toBe(true);

      // Hard limit 1: an uncached variant (opposite convex mode) cannot cook without CPU data.
      const opposite = addMesh(!convex, mesh);
      opposite.entity.transform.setPosition(18, 0, 0);
      expect(physics.raycast(rayAt(18))).toBe(false);
      expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/"mesh".*uploadData/));

      // Hard limit 2: releasing the last user evicts the native mesh immediately (0 leaks),
      // so a subsequent collider cannot conjure geometry from released CPU memory.
      cloneEntity.destroy();
      expect(release).not.toHaveBeenCalled();
      peer.destroy();
      expect(release).toHaveBeenCalledExactlyOnceWith(cookedHandle);

      const afterEviction = addMesh(convex, mesh);
      afterEviction.entity.transform.setPosition(24, 0, 0);
      expect(physics.raycast(rayAt(24))).toBe(false);
      expect(errors).toHaveBeenCalledTimes(2);
      expect(cook).toHaveBeenCalledOnce();
    }
  );

  it("prevents stale hits when geometry mutates before or after uploadData(true), and preserves pre-upload cooks", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const hit = new HitResult();

    // Pre-upload cook followed by uploadData(true) keeps the same revision for reuse.
    const preUpload = new ModelMesh(engine);
    preUpload.setPositions([new Vector3(-1, 0, -1), new Vector3(1, 0, -1), new Vector3(0, 0, 1)]);
    preUpload.setIndices(new Uint16Array([0, 2, 1]));
    const preFirst = addMesh(false, preUpload);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === preFirst).toBe(true);
    preUpload.uploadData(true);
    const preSecond = addMesh(false, preUpload);
    preSecond.entity.transform.setPosition(10, 0, 0);
    expect(physics.raycast(rayAt(10), hit) && hit.collider === preSecond).toBe(true);
    expect(errors).not.toHaveBeenCalled();

    // Mutate before uploadData(true) without cooking V2 -> must not reuse V1.
    const meshA = createModelMesh(engine, [-1, 0, -1, 1, 0, -1, 0, 0, 1], [0, 2, 1]);
    const a1 = addMesh(false, meshA);
    a1.entity.transform.setPosition(20, 0, 0);
    expect(physics.raycast(rayAt(20), hit) && hit.collider === a1).toBe(true);
    meshA.setPositions([new Vector3(3, 0, -1), new Vector3(5, 0, -1), new Vector3(4, 0, 1)]);
    meshA.uploadData(true);
    const a2 = addMesh(false, meshA);
    a2.entity.transform.setPosition(30, 0, 0);
    expect(physics.raycast(rayAt(30))).toBe(false);
    expect(physics.raycast(rayAt(34))).toBe(false);

    // Mutate after uploadData(true) via setPositions -> must not reuse V1.
    const meshB = createModelMesh(engine, [-1, 0, -1, 1, 0, -1, 0, 0, 1], [0, 2, 1]);
    const b1 = addMesh(false, meshB);
    b1.entity.transform.setPosition(40, 0, 0);
    expect(physics.raycast(rayAt(40), hit) && hit.collider === b1).toBe(true);
    meshB.uploadData(true);
    meshB.setPositions([new Vector3(3, 0, -1), new Vector3(5, 0, -1), new Vector3(4, 0, 1)]);
    const b2 = addMesh(false, meshB);
    b2.entity.transform.setPosition(50, 0, 0);
    expect(physics.raycast(rayAt(50))).toBe(false);

    // Mutate after uploadData(true) via setIndices -> triangle misses, convex still shares.
    const meshC = createModelMesh(
      engine,
      [-1, 0, -1, 1, 0, -1, 0, 0, 1, 0, 1, 0, 3, 0, -1, 5, 0, -1, 4, 0, 1],
      [0, 2, 1]
    );
    const c1 = addMesh(false, meshC);
    c1.entity.transform.setPosition(60, 0, 0);
    const c1Convex = addMesh(true, meshC);
    c1Convex.entity.transform.setPosition(65, 0, 0);
    expect(physics.raycast(rayAt(60), hit) && hit.collider === c1).toBe(true);
    expect(physics.raycast(rayAt(65), hit) && hit.collider === c1Convex).toBe(true);
    const convexCook = watchCooking(true);
    meshC.uploadData(true);
    meshC.setIndices(new Uint16Array([4, 6, 5]));
    const c2 = addMesh(false, meshC);
    c2.entity.transform.setPosition(70, 0, 0);
    const c2Convex = addMesh(true, meshC);
    c2Convex.entity.transform.setPosition(75, 0, 0);
    expect(physics.raycast(rayAt(70))).toBe(false);
    expect(physics.raycast(rayAt(75), hit) && hit.collider === c2Convex).toBe(true);
    expect(convexCook).not.toHaveBeenCalled();

    // Mutate external vertex buffer via buffer.setData after uploadData(true) -> must not reuse V1.
    const vb = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([-1, 0, -1, 0, 1, 0, 1, 0, -1, 0, 1, 0, 0, 0, 1, 0, 1, 0]),
      BufferUsage.Static,
      true
    );
    const meshD = new ModelMesh(engine);
    meshD.setVertexBufferBinding(vb, 24, 0);
    meshD.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    meshD.setIndices(new Uint16Array([0, 2, 1]));
    const d1 = addMesh(false, meshD);
    d1.entity.transform.setPosition(80, 0, 0);
    expect(physics.raycast(rayAt(80), hit) && hit.collider === d1).toBe(true);
    meshD.uploadData(true);
    vb.setData(new Float32Array([3, 0, -1, 0, 1, 0, 5, 0, -1, 0, 1, 0, 4, 0, 1, 0, 1, 0]));
    const d2 = addMesh(false, meshD);
    d2.entity.transform.setPosition(90, 0, 0);
    expect(physics.raycast(rayAt(90))).toBe(false);

    // Clear layout via setVertexElements([]) after uploadData(true) -> must not reuse V1.
    const meshE = createModelMesh(engine, [-1, 0, -1, 1, 0, -1, 0, 0, 1], [0, 2, 1]);
    const e1 = addMesh(false, meshE);
    e1.entity.transform.setPosition(100, 0, 0);
    expect(physics.raycast(rayAt(100), hit) && hit.collider === e1).toBe(true);
    meshE.uploadData(true);
    meshE.setVertexElements([]);
    const e2 = addMesh(false, meshE);
    e2.entity.transform.setPosition(110, 0, 0);
    expect(physics.raycast(rayAt(110))).toBe(false);

    expect(errors).toHaveBeenCalledTimes(5);
  });

  it("updates refcounts cleanly on cross-mesh setMesh hits and failures with shared siblings", () => {
    const cook = watchCooking(false);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const meshA = createCubeMesh(engine, 1);
    const meshB = createCubeMesh(engine, 2);
    const uncached = createCubeMesh(engine, 1);
    uncached.uploadData(true);

    const holderA = addMesh(false, meshA);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === holderA).toBe(true);
    const handleA = cook.mock.results[0].value;

    const switcher = addMesh(false, meshB);
    switcher.entity.transform.setPosition(10, 0, 0);
    expect(physics.raycast(rayAt(11.5), hit) && hit.collider === switcher).toBe(true);
    expect(cook).toHaveBeenCalledTimes(2);
    const handleB = cook.mock.results[1].value;

    // Switching meshB -> meshA via setMesh reuses meshA without reading positions and evicts meshB immediately.
    const readPosA = vi.spyOn(meshA, "_readPhysicsPositions");
    switcher.mesh = meshA;
    expect(physics.raycast(rayAt(10), hit) && hit.collider === switcher).toBe(true);
    expect(physics.raycast(rayAt(11.5))).toBe(false);
    expect(cook).toHaveBeenCalledTimes(2);
    expect(readPosA).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(handleB);
    expect(release).not.toHaveBeenCalledWith(handleA);

    // Failing cook on switcher tears down only switcher's reference, leaving holderA intact.
    switcher.mesh = uncached;
    expect(physics.raycast(rayAt(10))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalledWith(handleA);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === holderA).toBe(true);

    holderA.destroy();
    expect(release).toHaveBeenLastCalledWith(handleA);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("cooks raw vertex buffers directly without calling getPositions or retaining Vector3 caches", () => {
    const interleaved = new Float32Array([-1, 0, -1, 0, 1, 0, 1, 0, -1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
    const vb = new Buffer(engine, BufferBindFlag.VertexBuffer, interleaved, BufferUsage.Static, true);
    const mesh = new ModelMesh(engine);
    mesh.setVertexBufferBinding(vb, 24, 0);
    mesh.setVertexElements([
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0),
      new VertexElement(VertexAttribute.Normal, 12, VertexElementFormat.Vector3, 0)
    ]);
    mesh.setIndices(new Uint16Array([0, 2, 1]));
    mesh.uploadData(false);

    const getPositions = vi.spyOn(mesh, "getPositions");
    const tri = addMesh(false, mesh);
    const hull = addMesh(true, mesh);
    hull.entity.transform.setPosition(6, 0, 0);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === tri).toBe(true);
    expect(physics.raycast(rayAt(6), hit) && hit.collider === hull).toBe(true);
    expect(getPositions).not.toHaveBeenCalled();
    expect((mesh as any)._positions).toBeNull();

    // Normalized integer position buffers decode with the exact scale factor and zero Vector3 boxing.
    const normalized = new Int16Array([-32767, 0, -32767, 0, 32767, 0, -32767, 0, 0, 0, 32767, 0]);
    const normBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, normalized, BufferUsage.Static, true);
    const normMesh = new ModelMesh(engine);
    normMesh.setVertexBufferBinding(normBuf, 8, 0);
    normMesh.setVertexElements([
      new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.NormalizedShort4, 0)
    ]);
    normMesh.setIndices(new Uint16Array([0, 2, 1]));
    const normGetPositions = vi.spyOn(normMesh, "getPositions");
    const normCollider = addMesh(false, normMesh);
    normCollider.entity.transform.setPosition(12, 0, 0);
    expect(physics.raycast(rayAt(12), hit) && hit.collider === normCollider).toBe(true);
    expect(physics.raycast(rayAt(13.5))).toBe(false);
    expect(normGetPositions).not.toHaveBeenCalled();
    expect((normMesh as any)._positions).toBeNull();

    // Non-finite values in a raw Float32 vertex buffer are rejected cleanly.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const badBuf = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([-1, 0, -1, Number.NaN, 0, -1, 0, 0, 1]),
      BufferUsage.Static,
      true
    );
    const badMesh = new ModelMesh(engine);
    badMesh.setVertexBufferBinding(badBuf, 12, 0);
    badMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    badMesh.setIndices(new Uint16Array([0, 2, 1]));
    const badCollider = addMesh(false, badMesh);
    badCollider.entity.transform.setPosition(20, 0, 0);
    expect(physics.raycast(rayAt(20))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    // Padded vertex buffers (non-multiple byteLength/stride) read only complete vertices without heap overflow.
    const paddedBytes = new Uint8Array(148); // 3 * 48-byte stride + 4 trailing padding bytes
    const paddedView = new Float32Array(paddedBytes.buffer, 0, 36);
    paddedView.set([-1, 0, -1], 0);
    paddedView.set([1, 0, -1], 12);
    paddedView.set([0, 0, 1], 24);
    const paddedBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, paddedBytes, BufferUsage.Static, true);
    const paddedMesh = new ModelMesh(engine);
    paddedMesh.setVertexBufferBinding(paddedBuf, 48, 0);
    paddedMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    paddedMesh.setIndices(new Uint16Array([0, 2, 1]));
    const paddedCollider = addMesh(false, paddedMesh);
    paddedCollider.entity.transform.setPosition(30, 0, 0);
    expect(physics.raycast(rayAt(30), hit) && hit.collider === paddedCollider).toBe(true);

    // Unaligned byteLength buffers reject cleanly without throwing or leaking WASM allocations.
    const physX = backend._physX;
    const mallocSpy = vi.spyOn(physX, "_malloc");
    const freeSpy = vi.spyOn(physX, "_free");
    const unalignedBuf = new Buffer(engine, BufferBindFlag.VertexBuffer, new Uint8Array(10), BufferUsage.Static, true);
    const unalignedMesh = new ModelMesh(engine);
    unalignedMesh.setVertexBufferBinding(unalignedBuf, 10, 0);
    unalignedMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    unalignedMesh.setIndices(new Uint16Array([0, 0, 0]));
    const unalignedCollider = addMesh(false, unalignedMesh);
    unalignedCollider.entity.transform.setPosition(40, 0, 0);
    expect(physics.raycast(rayAt(40))).toBe(false);
    expect(freeSpy).toHaveBeenCalledTimes(mallocSpy.mock.calls.length);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("clears raw-buffer positions via setPositions(null) without stale hits on new colliders", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const vb = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([-1, 0, -1, 1, 0, -1, 0, 0, 1]),
      BufferUsage.Static,
      true
    );
    const mesh = new ModelMesh(engine);
    mesh.setVertexBufferBinding(vb, 12, 0);
    mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    mesh.setIndices(new Uint16Array([0, 2, 1]));
    mesh.uploadData(false);

    const first = addMesh(false, mesh);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
    expect((mesh as any)._positions).toBeNull();

    // Clearing without any prior getPositions() must remove POSITION and advance revision before and after uploadData(false).
    mesh.setPositions(null);
    expect(mesh.vertexCount).toBe(0);
    expect(mesh.getPositions()).toBeNull();
    const beforeUpload = addMesh(false, mesh);
    beforeUpload.entity.transform.setPosition(10, 0, 0);
    expect(physics.raycast(rayAt(10))).toBe(false);

    mesh.uploadData(false);
    expect(mesh.vertexCount).toBe(0);
    const afterUpload = addMesh(false, mesh);
    afterUpload.entity.transform.setPosition(20, 0, 0);
    expect(physics.raycast(rayAt(20))).toBe(false);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);

    // Same raw-VB clear after uploadData(true) must also invalidate live cook reuse.
    const releasedVb = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([-1, 0, -1, 1, 0, -1, 0, 0, 1]),
      BufferUsage.Static,
      true
    );
    const releasedMesh = new ModelMesh(engine);
    releasedMesh.setVertexBufferBinding(releasedVb, 12, 0);
    releasedMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0)]);
    releasedMesh.setIndices(new Uint16Array([0, 2, 1]));
    const live = addMesh(false, releasedMesh);
    live.entity.transform.setPosition(30, 0, 0);
    expect(physics.raycast(rayAt(30), hit) && hit.collider === live).toBe(true);
    expect((releasedMesh as any)._positions).toBeNull();

    releasedMesh.uploadData(true);
    releasedMesh.setPositions(null);
    expect(releasedMesh.vertexCount).toBe(0);
    const afterRelease = addMesh(false, releasedMesh);
    afterRelease.entity.transform.setPosition(40, 0, 0);
    expect(physics.raycast(rayAt(40))).toBe(false);
    expect(physics.raycast(rayAt(30), hit) && hit.collider === live).toBe(true);
    expect(errors).toHaveBeenCalledTimes(3);
  });

  it("cooks 2D Vector2 POSITION vertex buffers consistently with or without prior getPositions", () => {
    const cook = watchCooking(false);
    const vb = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([-1, -1, 1, -1, 0, 1]),
      BufferUsage.Static,
      true
    );
    const mesh = new ModelMesh(engine);
    mesh.setVertexBufferBinding(vb, 8, 0);
    mesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector2, 0)]);
    mesh.setIndices(new Uint16Array([0, 1, 2]));
    mesh.uploadData(false);

    const first = addMesh(false, mesh);
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(0, 0, 5), new Vector3(0, 0, -1)), hit)).toBe(true);
    expect(hit.collider).toBe(first);
    expect(hit.point.z).toBeCloseTo(0);
    expect((mesh as any)._positions).toBeNull();

    const positions = mesh.getPositions()!;
    expect(positions).toHaveLength(3);
    expect(positions[0]).toMatchObject({ x: -1, y: -1, z: 0 });
    expect(positions[1]).toMatchObject({ x: 1, y: -1, z: 0 });
    expect(positions[2]).toMatchObject({ x: 0, y: 1, z: 0 });

    const second = addMesh(false, mesh);
    second.entity.transform.setPosition(6, 0, 0);
    expect(physics.raycast(new Ray(new Vector3(6, 0, 5), new Vector3(0, 0, -1)), hit)).toBe(true);
    expect(hit.collider).toBe(second);
    expect(hit.point.z).toBeCloseTo(0);
    expect(cook).toHaveBeenCalledOnce();

    first.destroy();
    second.destroy();
    const third = addMesh(false, mesh);
    third.entity.transform.setPosition(12, 0, 0);
    expect(physics.raycast(new Ray(new Vector3(12, 0, 5), new Vector3(0, 0, -1)), hit)).toBe(true);
    expect(hit.collider).toBe(third);
    expect(hit.point.z).toBeCloseTo(0);
    expect(cook).toHaveBeenCalledTimes(2);

    // Non-finite values in Vector2 POSITION are rejected cleanly.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const badVb = new Buffer(
      engine,
      BufferBindFlag.VertexBuffer,
      new Float32Array([Number.NaN, -1, 1, -1, 0, 1]),
      BufferUsage.Static,
      true
    );
    const badMesh = new ModelMesh(engine);
    badMesh.setVertexBufferBinding(badVb, 8, 0);
    badMesh.setVertexElements([new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector2, 0)]);
    badMesh.setIndices(new Uint16Array([0, 1, 2]));
    const bad = addMesh(false, badMesh);
    bad.entity.transform.setPosition(18, 0, 0);
    expect(physics.raycast(new Ray(new Vector3(18, 0, 5), new Vector3(0, 0, -1)))).toBe(false);
    expect(errors).toHaveBeenCalledOnce();
  });

  it("cooks independently in two PhysX instances and supports setScale and destroying IPhysicsMesh before shape.destroy()", async () => {
    const cook = watchCooking(true);
    const first = addMesh(true);
    expect(physics.raycast(rayAt(0))).toBe(true);
    const mesh = first.mesh!;
    const positions = mesh._readPhysicsPositions() as Float32Array;
    const other = createPhysics(mode);
    await other.initialize();
    const material = other.createPhysicsMaterial(PhysicsMaterial._defaultProperties);
    try {
      const otherCook = watchCooking(true, other);
      const otherRelease = vi.spyOn(other._physX, "_pxMeshRelease");
      const nativeMesh = other.createPhysicsMesh(positions, null, "convex", first.cookingFlags)!;
      expect(nativeMesh).not.toBeNull();
      const shape = other.createMeshShape(0, nativeMesh, material, new Vector3(1, 1, 1));
      try {
        const closest = new Vector3();
        expect(shape.pointDistance(new Vector3(3, 0, 0), closest)).toBeCloseTo(2);
        expect(closest.x).toBeCloseTo(1);
        expect(otherCook).toHaveBeenCalledOnce();
        expect(cook).toHaveBeenCalledOnce();

        shape.setScale(new Vector3(2, 2, 2));
        expect(shape.pointDistance(new Vector3(4, 0, 0), closest)).toBeCloseTo(2);
        expect(closest.x).toBeCloseTo(2);

        // Releasing IPhysicsMesh before destroying a referencing shape (matching convex flip ordering) remains clean.
        nativeMesh.destroy();
        expect(otherRelease).toHaveBeenCalledOnce();
      } finally {
        shape.destroy();
      }
    } finally {
      material.destroy();
      other.destroy();
    }
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
  });

  it("creates a triangle mesh lazily for raycasts", () => {
    const collider = addMesh(
      false,
      createModelMesh(engine, [-2, 0, -2, 2, 0, -2, -2, 0, 2, 2, 0, 2], [0, 2, 1, 1, 2, 3])
    );
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(hit.entity).toBe(collider.entity);
    expect(hit.distance).toBeCloseTo(5);
  });

  it("supports a convex hull without indices on a dynamic Rigidbody", () => {
    const collider = addMesh(true, createModelMesh(engine, [0, 1, 0, -1, 0, -1, 1, 0, -1, 0, 0, 1]));
    collider.entity.addComponent(Rigidbody).useGravity = false;
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(hit.point.y).toBeCloseTo(1);
  });

  it.each([false, true])("stops a falling object on mesh geometry (convex=%s)", (convex) => {
    const ground = root.createChild("ground").addComponent(BoxCollider);
    ground.size.set(20, 1, 20);
    ground.entity.transform.setPosition(0, -2, 0);
    let falling: Entity;
    if (convex) {
      const mesh = addMesh(true, createModelMesh(engine, [0, 0.5, 0, -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0, -0.5, 0.5]));
      falling = mesh.entity;
    } else {
      ground.destroy();
      addMesh(false, createModelMesh(engine, [-10, 0, -10, 10, 0, -10, -10, 0, 10, 10, 0, 10], [0, 2, 1, 1, 2, 3]));
      falling = root.createChild("sphere");
      falling.addComponent(SphereCollider).radius = 0.5;
    }
    falling.transform.setPosition(0, 3, 0);
    falling.addComponent(Rigidbody);
    const recorder = falling.addComponent(CollisionRecorder);
    update(120);
    expect(falling.transform.position.y).toBeLessThan(3);
    expect(falling.transform.position.y).toBeGreaterThan(convex ? -2 : 0.4);
    expect(recorder.onCollisionEnter).toHaveBeenCalled();
  });

  it("applies the mesh center, entity pose and material", () => {
    const collider = addMesh();
    collider.center.set(1, 2, 3);
    collider.entity.transform.setPosition(10, 0, 0);
    collider.entity.transform.setRotation(0, 90, 0);
    collider.entity.transform.setScale(2, 1, 1);
    const material = new PhysicsMaterial(engine);
    material.staticFriction = 0.5;
    material.dynamicFriction = 0.3;
    material.bounciness = 0.2;
    collider.material = material;
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(13, 5, -3.5), new Vector3(0, -1, 0)), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(hit.point.y).toBeCloseTo(3);
    expect(physics.raycast(new Ray(new Vector3(14.5, 5, -2), new Vector3(0, -1, 0)), hit)).toBe(false);
    expect(collider.material).toBe(material);
    expect(collider.material.dynamicFriction).toBe(0.3);
  });

  it("reports enter, stay and exit when a sphere falls through a convex mesh trigger", () => {
    const mesh = addMesh(true);
    mesh.isTrigger = true;
    const sphere = root.createChild("falling sphere");
    sphere.transform.setPosition(0, 5, 0);
    sphere.addComponent(SphereCollider).radius = 0.3;
    sphere.addComponent(Rigidbody);
    const recorder = sphere.addComponent(CollisionRecorder);
    update(90);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    expect(recorder.onTriggerStay).toHaveBeenCalled();
    expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
    expect(sphere.transform.position.y).toBeLessThan(-1);
  });

  it("applies the offset to a replacement shape in the same sync when switching convex", () => {
    const collider = addMesh(true);
    collider.center.x = 4;
    expect(physics.raycast(rayAt(4))).toBe(true);
    const previous = collider["_nativeShape"];
    const sync = vi.spyOn(collider, "_sync");

    collider.convex = false;
    expect(physics.raycast(rayAt(4))).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(collider["_nativeShape"]).not.toBe(previous);
    expect(sync).toHaveBeenCalledOnce();
  });

  it("keeps an overlapping trigger pair when switching convex rebuilds the shape, then exits once", () => {
    const collider = addMesh(true);
    const probe = root.createChild("trigger probe");
    probe.transform.setPosition(0, 1.5, 0);
    const sphere = probe.addComponent(SphereCollider);
    sphere.radius = 1;
    sphere.isTrigger = true;
    probe.addComponent(Rigidbody).isKinematic = true;
    const recorder = probe.addComponent(CollisionRecorder);
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    collider.convex = false;
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    expect(recorder.onTriggerExit).not.toHaveBeenCalled();
    const stayCount = recorder.onTriggerStay.mock.calls.length;
    update();
    expect(recorder.onTriggerStay).toHaveBeenCalledTimes(stayCount + 1);
    collider.mesh = createCubeMesh(engine, 0.2);
    collider.convex = true;
    update(2);
    expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
  });

  it.each([false, true])("preserves scaled center and geometry through mesh updates (convex=%s)", (convex) => {
    const cook = watchCooking(convex);
    const collider = addMesh(convex);
    collider.center.x = 1;
    const hit = new HitResult();
    expect(physics.raycast(rayAt(3), hit)).toBe(false);
    expect(cook).toHaveBeenCalledOnce();
    collider.entity.transform.setScale(2, 1, 1);
    expect(physics.raycast(rayAt(3), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(cook).toHaveBeenCalledOnce();
    expect(physics.raycast(rayAt(8), hit)).toBe(false);
    const geometryWrites = vi.spyOn(backend._physX, convex ? "_pxShapeSetConvexMesh" : "_pxShapeSetTriangleMesh");
    collider.entity.transform.setScale(3, 1, 1);
    collider.mesh = createCubeMesh(engine, 2);
    expect(physics.raycast(rayAt(8), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(cook).toHaveBeenCalledTimes(2);
    expect(geometryWrites).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("applies world scale to mesh components created after synchronization (late=%s)", (late) => {
    const entity = root.createChild("scaled ground");
    entity.transform.setScale(2, 1, 2);
    if (late) {
      entity.addComponent(BoxCollider).center.set(100, 0, 100);
      update();
    }
    const collider = entity.addComponent(MeshCollider);
    collider.mesh = createModelMesh(engine, [-2, 0, -2, 2, 0, -2, -2, 0, 2, 2, 0, 2], [0, 2, 1, 1, 2, 3]);
    const sphere = root.createChild("edge sphere");
    sphere.transform.setPosition(3, 2, 0);
    sphere.addComponent(SphereCollider).radius = 0.5;
    sphere.addComponent(Rigidbody);
    update(90);
    expect(sphere.transform.position.y).toBeCloseTo(0.5, 1);
  });

  it.each([
    { name: "Uint8Array", IndexArray: Uint8Array },
    { name: "Uint16Array", IndexArray: Uint16Array },
    { name: "Uint32Array", IndexArray: Uint32Array }
  ])("updates indexed triangle meshes with $name indices", ({ IndexArray }) => {
    const collider = addMesh();
    const hit = new HitResult();
    expect(physics.raycast(rayAt(1.5), hit)).toBe(false);
    const previous = collider.mesh;
    const replacement = createCubeMesh(engine, 2);
    replacement.setIndices(new IndexArray(replacement.getIndices()));
    collider.mesh = replacement;
    expect(collider.mesh).toBe(replacement);
    expect(previous.refCount).toBe(0);
    expect(replacement.refCount).toBe(1);
    if (IndexArray === Uint8Array) {
      expect(physics.raycast(rayAt(1.5), hit) && hit.collider === collider).toBe(true);
      return;
    }

    const physX = backend._physX;
    const malloc = physX._malloc;
    let allocations = 0;
    const previousBuffer = physX.HEAPF32.buffer;
    const allocate = vi.spyOn(physX, "_malloc").mockImplementation((bytes: number) => {
      if (++allocations === 2) {
        // Grow the WASM heap between the vertex upload and index upload.
        physX._free(malloc(previousBuffer.byteLength));
      }
      return malloc(bytes);
    });
    try {
      expect(physics.raycast(rayAt(1.5), hit) && hit.collider === collider).toBe(true);
      expect(physX.HEAPF32.buffer).not.toBe(previousBuffer);
      expect(previousBuffer.byteLength).toBe(0);
    } finally {
      allocate.mockRestore();
    }
  });

  it("finds closest points on a scaled convex mesh and updates them after replacement", () => {
    const collider = addMesh(true);
    collider.center.x = 1;
    collider.entity.transform.setScale(2, 1, 1);
    const closest = new Vector3();
    expect(collider.getClosestPoint(new Vector3(6, 0, 0), closest)).toBeCloseTo(2);
    expect(closest.x).toBeCloseTo(4);
    expect(closest.y).toBeCloseTo(0);
    expect(closest.z).toBeCloseTo(0);
    expect(collider.getClosestPoint(new Vector3(2, 0, 0), closest)).toBe(0);
    expect(closest.x).toBeCloseTo(2);
    collider.mesh = createCubeMesh(engine, 2);
    expect(collider.getClosestPoint(new Vector3(6, 0, 0), closest)).toBeCloseTo(0);
    expect(closest.x).toBeCloseTo(6);
  });

  it("updates automatic mass properties after replacing convex mesh geometry", () => {
    const collider = addMesh(true);
    const body = collider.entity.addComponent(Rigidbody);
    body.useGravity = false;
    physics.raycast(rayAt(0));
    const inertia = body.inertiaTensor.clone();
    expect(body.centerOfMass.x).toBeCloseTo(0);
    collider.mesh = createCubeMesh(engine, 2, 3);
    physics.raycast(rayAt(3));
    expect(body.centerOfMass.x).toBeCloseTo(3);
    expect(body.inertiaTensor.x).toBeCloseTo(inertia.x * 4);
    expect(body.inertiaTensor.y).toBeCloseTo(inertia.y * 4);
    expect(body.inertiaTensor.z).toBeCloseTo(inertia.z * 4);
  });

  it.each(["mesh", "cookingFlags", "convex", "clear and restore"])(
    "preserves collision filtering after changing %s",
    (property) => {
      const collider = addMesh();
      collider.collisionLayer = Layer.Layer5;
      physics.setColliderLayerCollision(Layer.Layer5, Layer.Layer6, false);
      function detectsCollision(): boolean {
        const entity = root.createChild("filtered probe");
        entity.transform.setPosition(0, 1.25, 0);
        const sphere = entity.addComponent(SphereCollider);
        sphere.collisionLayer = Layer.Layer6;
        entity.addComponent(Rigidbody).useGravity = false;
        const recorder = entity.addComponent(CollisionRecorder);
        update();
        const collided = recorder.onCollisionEnter.mock.calls.length > 0;
        entity.destroy();
        return collided;
      }
      try {
        expect(detectsCollision()).toBe(false);
        switch (property) {
          case "mesh":
            collider.mesh = createCubeMesh(engine, 1.1);
            break;
          case "cookingFlags":
            collider.cookingFlags = MeshColliderCookingFlag.Cleaning;
            break;
          case "convex":
            collider.convex = true;
            break;
          case "clear and restore": {
            const mesh = collider.mesh;
            collider.mesh = null;
            collider.mesh = mesh;
            break;
          }
        }
        expect(collider.collisionLayer).toBe(Layer.Layer5);
        expect(detectsCollision()).toBe(false);
        collider.collisionLayer = Layer.Layer0;
        expect(detectsCollision()).toBe(true);
      } finally {
        physics.setColliderLayerCollision(Layer.Layer5, Layer.Layer6, true);
      }
    }
  );

  it.each([false, true])(
    "excludes invalid mesh data on sync while retaining declared mesh and recovers when replaced (live=%s)",
    (live) => {
      const collider = addMesh();
      const previous = collider.mesh;
      if (live) expect(physics.raycast(rayAt(0))).toBe(true);
      const inaccessible = createCubeMesh(engine, 2);
      inaccessible.uploadData(true);
      const noIndices = createModelMesh(engine, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const empty = new ModelMesh(engine);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      for (const mesh of [inaccessible, noIndices, empty]) {
        collider.mesh = mesh;
        expect(collider.mesh).toBe(mesh);
        expect(mesh.refCount).toBe(1);
        expect(physics.raycast(rayAt(0))).toBe(false);
      }
      expect(errors).toHaveBeenCalledTimes(3);

      collider.mesh = previous;
      expect(collider.mesh).toBe(previous);
      expect(previous.refCount).toBe(1);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
      expect(hit.point.y).toBeCloseTo(1);
    }
  );

  it("leaves an empty collider queryable only after a valid mesh is assigned", () => {
    const collider = root.addComponent(MeshCollider);
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    collider.convex = true;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), new Vector3())).toBe(-1);
    expect(warnings).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    collider.convex = false;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), new Vector3())).toBe(-1);
    expect(errors).toHaveBeenCalledOnce();
    expect(warnings).not.toHaveBeenCalled();
    expect(physics.raycast(rayAt(0))).toBe(false);
    collider.mesh = createCubeMesh(engine);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  it("ignores cookingFlag edits when convex is true", () => {
    const collider = addMesh(true);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === collider).toBe(true);
    collider.mesh!.uploadData(true);

    const flags = collider.cookingFlags ^ MeshColliderCookingFlag.Cleaning;
    collider.cookingFlags = flags;
    collider.entity.transform.setScale(2, 1, 1);
    expect(collider.cookingFlags).toBe(flags);
    expect(physics.raycast(rayAt(1.5), hit) && hit.collider === collider).toBe(true);
  });

  it.each([false, true])(
    "retries a failed cook when effective flags change and recovers with an accessible mesh (convex=%s)",
    (convex) => {
      const collider = addMesh(convex);
      expect(physics.raycast(rayAt(0))).toBe(true);
      collider.mesh.uploadData(true);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      collider.convex = !convex;
      expect(collider.convex).toBe(!convex);
      expect(physics.raycast(rayAt(0))).toBe(false);
      collider.cookingFlags = MeshColliderCookingFlag.Cleaning;
      expect(collider.cookingFlags).toBe(MeshColliderCookingFlag.Cleaning);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(errors).toHaveBeenCalledTimes(collider.convex ? 1 : 2);

      collider.mesh = createCubeMesh(engine);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
    }
  );

  it("excludes a non-convex mesh missing indices until switched back to convex", () => {
    const collider = addMesh(true, createModelMesh(engine, [0, 1, 0, -1, 0, -1, 1, 0, -1, 0, 0, 1]));
    expect(physics.raycast(rayAt(0))).toBe(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    collider.convex = false;
    expect(collider.convex).toBe(false);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("indices"));

    collider.convex = true;
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  it("keeps a failed cook latched across trigger changes until the mesh is refreshed", () => {
    const cook = watchCooking(false);
    const mesh = createCubeMesh(engine);
    const indices = mesh.getIndices()!;
    mesh.setIndices(new Uint16Array([0, 0, 0]));
    const collider = addMesh(false, mesh);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ray = rayAt(0);
    expect(physics.raycast(ray)).toBe(false);
    expect(cook).toHaveBeenCalledOnce();

    for (const repair of [false, true]) {
      if (repair) mesh.setIndices(indices);
      collider.isTrigger = true;
      expect(physics.raycast(ray)).toBe(false);
      collider.isTrigger = false;
      expect(physics.raycast(ray)).toBe(false);
      expect(cook).toHaveBeenCalledOnce();
    }

    collider.mesh = null;
    collider.mesh = mesh;
    expect(physics.raycast(ray)).toBe(true);
    expect(cook).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "excludes geometry when native mesh cooking fails, then recovers when replaced (convex=%s)",
    (convex) => {
      const collider = addMesh(convex);
      const previous = collider.mesh;
      const recorder = addTriggerProbe();
      recorder.entity.getComponent(SphereCollider).collisionLayer = Layer.Layer1;
      update();
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      const invalid = createModelMesh(engine, [0, 0, 0], [0, 0, 0]);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      collider.mesh = invalid;
      expect(collider.mesh).toBe(invalid);
      expect(previous.refCount).toBe(0);
      expect(invalid.refCount).toBe(1);
      update(2);
      expect(errors).toHaveBeenCalled();
      expect(recorder.onTriggerStay).not.toHaveBeenCalled();
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();
      expect(physics.raycast(rayAt(0), Number.MAX_VALUE, Layer.Layer0)).toBe(false);
      const replacement = createCubeMesh(engine, 1.1);
      collider.mesh = replacement;
      expect(collider.mesh).toBe(replacement);
      expect(invalid.refCount).toBe(0);
      expect(replacement.refCount).toBe(1);
      const recoveredHit = new HitResult();
      expect(physics.raycast(rayAt(0), Number.MAX_VALUE, Layer.Layer0, recoveredHit)).toBe(true);
      expect(recoveredHit.collider).toBe(collider);
      update();
      expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(2);
    }
  );

  it.each([false, true])(
    "releases the previous mesh when recooking fails and recovers after the data is fixed (convex=%s)",
    (convex) => {
      const cook = watchCooking(convex);
      const collider = addMesh(convex);
      const mesh = collider.mesh;
      const positions = mesh.getPositions().map((point) => point.clone());
      const indices = mesh.getIndices();
      expect(physics.raycast(rayAt(0))).toBe(true);
      const release = vi.spyOn(backend._physX, "_pxMeshRelease");
      mesh.setPositions([new Vector3()]);
      mesh.setIndices(new Uint16Array([0, 0, 0]));
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      collider.mesh = null;
      collider.mesh = mesh;
      expect(collider.mesh).toBe(mesh);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(release).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);
      expect(errors).toHaveBeenCalled();
      mesh.setPositions(positions);
      mesh.setIndices(indices);
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(0))).toBe(true);
      expect(cook).toHaveBeenCalledTimes(3);
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(0))).toBe(true);
      expect(cook).toHaveBeenCalledTimes(3);
    }
  );

  it.each([false, true])(
    "maintains trigger continuity across repeated convex replacements (meshFirst=%s)",
    (meshFirst) => {
      let collider: MeshCollider;
      let recorder: CollisionRecorder;
      if (meshFirst) {
        collider = addMesh();
        recorder = addTriggerProbe();
      } else {
        recorder = addTriggerProbe();
        collider = addMesh();
      }
      update();
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      for (const convex of [true, false, true, false]) {
        const previousStays = recorder.onTriggerStay.mock.calls.length;
        collider.convex = convex;
        expect(collider.convex).toBe(convex);
        update(2);
        expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
        expect(recorder.onTriggerExit).not.toHaveBeenCalled();
        expect(recorder.onTriggerStay).toHaveBeenCalledTimes(previousStays + 2);
      }
      recorder.entity.transform.setPosition(10, 0, 0);
      update(3);
      expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerStay).toHaveBeenCalledTimes(8);
    }
  );

  it("ends an overlap when a convex hull becomes a hollow non-overlapping triangle mesh", () => {
    const collider = addMesh(
      true,
      createModelMesh(
        engine,
        [-3, -1, -1, -2.5, -1, -1, -3, 1, -1, -3, -1, 1, 3, -1, -1, 2.5, -1, -1, 3, 1, -1, 3, -1, 1],
        [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]
      )
    );
    const recorder = addTriggerProbe(0.5);
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    expect(recorder.onTriggerStay).toHaveBeenCalledOnce();
    collider.convex = false;
    update(3);
    expect(recorder.onTriggerStay).toHaveBeenCalledOnce();
    expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
    collider.convex = true;
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(2);
    expect(recorder.onTriggerStay).toHaveBeenCalledTimes(2);
    recorder.entity.transform.setPosition(10, 0, 0);
    update(3);
    expect(recorder.onTriggerExit).toHaveBeenCalledTimes(2);
    expect(recorder.onTriggerStay).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "preserves trigger continuity when mesh data or cooking flags change (convex=%s)",
    (convex) => {
      const collider = addMesh(convex);
      const recorder = addTriggerProbe();
      update();
      collider.mesh = createCubeMesh(engine, 1.1);
      update(2);
      const cook = watchCooking(convex);
      collider.cookingFlags = MeshColliderCookingFlag.Cleaning;
      update(2);
      expect(cook).toHaveBeenCalledTimes(convex ? 0 : 1);
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();
      expect(recorder.onTriggerStay).toHaveBeenCalledTimes(4);
    }
  );

  it("removes query geometry and releases the mesh on null, then accepts replacement geometry", () => {
    const collider = addMesh();
    const original = collider.mesh;
    expect(physics.raycast(rayAt(0))).toBe(true);
    collider.mesh = null;
    expect(collider.mesh).toBeNull();
    expect(original.refCount).toBe(0);
    expect(physics.raycast(rayAt(0))).toBe(false);
    collider.mesh = createCubeMesh(engine, 2);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(1.5), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  // TODO(core): Core runs onDisable before unregistering the shape, so destruction frees a still-attached shape.
  it.skip.each([false, true])(
    "unregisters a mesh collider destroyed by an earlier onDisable (kinematic=%s)",
    (kinematic) => {
      if (kinematic) root.addComponent(Rigidbody).isKinematic = true;
      const entity = root.createChild();
      entity.addComponent(
        class extends Script {
          override onDisable(): void {
            collider.destroy();
          }
        }
      );
      const collider = entity.addComponent(MeshCollider);
      const mesh = createCubeMesh(engine);
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(0))).toBe(true);

      entity.isActive = false;
      expect(entity.getComponent(MeshCollider)).toBeNull();
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(mesh.refCount).toBe(0);
    }
  );

  it.each(["disable-then-null", "null-then-disable"] as const)(
    "releases native mesh immediately when disabled and cleared (%s)",
    (order) => {
      const cook = watchCooking(false);
      const collider = addMesh();
      const original = collider.mesh!;
      expect(physics.raycast(rayAt(0))).toBe(true);
      const releaseSpy = vi.spyOn(backend._physX, "_pxMeshRelease");

      if (order === "disable-then-null") {
        collider.enabled = false;
        collider.mesh = null;
      } else {
        collider.mesh = null;
        collider.enabled = false;
      }

      expect(original.refCount).toBe(0);
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);
      expect(collider["_nativeShape"]).toBeNull();

      collider.enabled = true;
      collider.mesh = createCubeMesh(engine, 2);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(1.5), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
    }
  );

  it.each(["disable-then-replace", "replace-then-disable"] as const)(
    "releases native mesh immediately when disabled and replaced (%s)",
    (order) => {
      const cook = watchCooking(false);
      const collider = addMesh();
      const original = collider.mesh!;
      const replacement = createCubeMesh(engine, 2);
      expect(physics.raycast(rayAt(0))).toBe(true);
      const releaseSpy = vi.spyOn(backend._physX, "_pxMeshRelease");

      if (order === "disable-then-replace") {
        collider.enabled = false;
        collider.mesh = replacement;
      } else {
        collider.mesh = replacement;
        collider.enabled = false;
      }

      expect(original.refCount).toBe(0);
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);
      expect(collider["_nativeShape"]).toBeNull();
      engine.resourceManager.gc();
      expect(original.destroyed).toBe(true);

      collider.enabled = true;
      const hit = new HitResult();
      expect(physics.raycast(rayAt(1.5), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
    }
  );

  it("stores cooking flags before assigning geometry", () => {
    const collider = root.addComponent(MeshCollider);
    collider.cookingFlags = MeshColliderCookingFlag.Cleaning;
    collider.mesh = createCubeMesh(engine);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    expect(collider.cookingFlags).toBe(MeshColliderCookingFlag.Cleaning);
  });

  it.each([false, true])("clones independent mesh components and retains shared meshes (kinematic=%s)", (kinematic) => {
    const collider = addMesh();
    if (kinematic) collider.entity.addComponent(Rigidbody).isKinematic = true;
    const sourceMesh = collider.mesh;
    expect(physics.raycast(rayAt(0))).toBe(true);
    const clone = collider.entity.clone();
    root.addChild(clone);
    clone.transform.setPosition(5, 0, 0);
    const copy = clone.getComponent(MeshCollider);
    expect(copy).not.toBe(collider);
    expect(copy.mesh).toBe(sourceMesh);
    expect(sourceMesh.refCount).toBe(2);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(5), hit)).toBe(true);
    expect(hit.collider).toBe(copy);
    expect(hit.entity).toBe(clone);
    const replacement = createCubeMesh(engine, 2);
    copy.mesh = replacement;
    expect(sourceMesh.refCount).toBe(1);
    expect(replacement.refCount).toBe(1);
    clone.destroy();
    expect(replacement.refCount).toBe(0);
    expect(sourceMesh.refCount).toBe(1);
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
    collider.destroy();
    expect(sourceMesh.refCount).toBe(0);
  });

  it("rejects getClosestPoint on non-convex mesh colliders without mutating output", () => {
    const collider = addMesh(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = new Vector3(1, 2, 3);
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), out)).toBe(-1);
    expect(errors).toHaveBeenCalledOnce();
    expect(out.x).toBe(1);
    expect(out.y).toBe(2);
    expect(out.z).toBe(3);

    collider.convex = true;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), out)).toBeCloseTo(4, 4);
    expect(out.x).toBeCloseTo(1, 4);
  });

  it.each(["Trigger", "Collision"] as const)("updates the %s pair after a trigger edit before sync", (kind) => {
    const collider = addMesh(true);
    const isTrigger = kind === "Trigger";
    collider.isTrigger = isTrigger;
    const body = root.createChild("body");
    body.addComponent(BoxCollider);
    body.addComponent(Rigidbody).useGravity = false;
    const recorder = body.addComponent(CollisionRecorder);
    update();
    expect(recorder[`on${kind}Enter`]).toHaveBeenCalledOnce();

    collider.convex = false;
    collider.isTrigger = !isTrigger;
    collider.convex = true;
    update();
    const nextKind = isTrigger ? "Collision" : "Trigger";
    expect(recorder[`on${nextKind}Enter`]).toHaveBeenCalledOnce();
    expect(recorder[`on${kind}Exit`]).toHaveBeenCalledOnce();
  });

  it("retains trigger/convex intent and excludes non-convex trigger on sync until resolved", () => {
    const collider = addMesh(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    collider.isTrigger = true;
    expect(collider.isTrigger).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);

    collider.convex = true;
    expect(collider.convex).toBe(true);
    expect(collider.isTrigger).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(true);

    collider.convex = false;
    expect(collider.convex).toBe(false);
    expect(collider.isTrigger).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);

    collider.isTrigger = false;
    expect(collider.isTrigger).toBe(false);
    expect(physics.raycast(rayAt(0))).toBe(true);

    // Clearing mesh = null after a trigger rejection resets the rejection latch for the next assignment.
    collider.isTrigger = true;
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(3);
    collider.mesh = null;
    expect(physics.raycast(rayAt(0))).toBe(false);
    collider.mesh = createCubeMesh(engine, 1);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(4);
  });

  it("defers a changed mesh at zero scale until the scale alone recovers", () => {
    const cook = watchCooking(false);
    const collider = addMesh();
    expect(physics.raycast(rayAt(0))).toBe(true);
    collider.entity.transform.scale.x = 0;
    collider.mesh = createCubeMesh(engine, 1, 4);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(cook).toHaveBeenCalledOnce();
    collider.entity.transform.scale.x = 1;
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(physics.raycast(rayAt(4))).toBe(true);
    expect(cook).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("becomes queryable after starting at uniform zero scale (convex=%s)", (convex) => {
    const collider = addMesh(convex);
    const transform = collider.entity.transform;
    const ray = rayAt(0);
    const hit = new HitResult();

    transform.setScale(0, 0, 0);
    expect(physics.raycast(ray, hit)).toBe(false);
    expect(physics.overlapSphereAll(new Vector3(), 0.5)).toEqual([]);

    transform.setScale(1, 1, 1);
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  it("detaches cleanly on zero world scale without NaN inertia and recovers when scale becomes positive", () => {
    const collider = addMesh(true);
    collider.entity.transform.setPosition(0, 5, 0);
    const body = collider.entity.addComponent(Rigidbody);
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(true);

    collider.entity.transform.setScale(0, 1, 1);
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(false);
    update(5);
    expect(Number.isFinite(collider.entity.transform.worldPosition.y)).toBe(true);
    expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

    // Change both cooking inputs while detached so recovery cannot reuse the old shape.
    body.isKinematic = true;
    collider.convex = false;
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(false);

    collider.entity.transform.setPosition(0, 5, 0);
    collider.entity.transform.setScale(1, 1, 1);
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(true);
    expect(hit.collider).toBe(collider);

    // Float32 overflow scale detaches cleanly and recovers when scale returns to normal
    collider.entity.transform.setScale(1e40, 1, 1);
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(false);
    collider.entity.transform.setScale(1, 1, 1);
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(true);
  });

  it.each([false, true])(
    "accepts PhysX minimum mesh scale 1e-6 and detaches out-of-range scales (convex=%s)",
    (convex) => {
      const mesh = createCubeMesh(engine, 2e6);
      const entity = root.createChild("min-scale-mesh");
      const collider = entity.addComponent(MeshCollider);
      collider.convex = convex;
      collider.mesh = mesh;

      // Use the exact minimum to catch a Float32 round-off rejection.
      entity.transform.setScale(1e-6, 1e-6, 1e-6);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit)).toBe(true);
      expect(hit.collider).toBe(collider);

      // Below PX_MESH_SCALE_MIN (1e-6) or above PX_MESH_SCALE_MAX (1e6) detaches cleanly
      entity.transform.setScale(1e-7, 1e-6, 1e-6);
      expect(physics.raycast(rayAt(0), hit)).toBe(false);
      entity.transform.setScale(1e7, 1, 1);
      expect(physics.raycast(rayAt(0), hit)).toBe(false);

      entity.transform.setScale(1e-6, 1e-6, 1e-6);
      expect(physics.raycast(rayAt(0), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
    }
  );

  it.each([false, true])(
    "excludes a mesh with an unreadable POSITION buffer without throwing out of sync and recovers (convex=%s)",
    (convex) => {
      const other = root.createChild("independent-dynamic");
      other.transform.setPosition(10, 5, 0);
      const otherBox = other.addComponent(BoxCollider);
      const otherBody = other.addComponent(Rigidbody);

      const collider = addMesh(convex);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.collider === collider).toBe(true);
      expect(physics.raycast(rayAt(10, 10), hit) && hit.collider === otherBox).toBe(true);

      const mesh = createCubeMesh(engine);
      const shifted = new Float32Array(mesh.getPositions()!.flatMap(({ x, y, z }) => [x + 4, y, z]));
      const setPositionBuffer = (readable: boolean) =>
        mesh.setVertexBufferBinding(
          new Buffer(engine, BufferBindFlag.VertexBuffer, shifted, BufferUsage.Static, readable),
          12
        );
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});

      setPositionBuffer(false);
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(10, 10), hit)).toBe(true);
      expect(hit.collider).toBe(otherBox);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(collider.mesh).toBe(mesh);
      expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("position data"));
      expect(() => mesh.getPositions()).toThrow("Not allowed to access data while vertex buffer readable is false.");

      const initialY = other.transform.position.y;
      update(2);
      expect(other.transform.position.y).toBeLessThan(initialY);
      expect(otherBody.linearVelocity.y).toBeLessThan(0);

      errors.mockClear();
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(errors).not.toHaveBeenCalled();

      setPositionBuffer(true);
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(4), hit) && hit.collider === collider).toBe(true);

      // Pending setPositions() stays readable even while the underlying POSITION buffer is unreadable.
      setPositionBuffer(false);
      const overridePositions = createCubeMesh(engine)
        .getPositions()!
        .map(({ x, y, z }) => new Vector3(x - 4, y, z));
      mesh.setPositions(overridePositions);
      collider.mesh = null;
      collider.mesh = mesh;
      expect(physics.raycast(rayAt(-4), hit) && hit.collider === collider).toBe(true);
    }
  );

  it.each(["mesh", "box"] as const)("applies small world-scale changes (1e-6 -> 1.5e-6) accurately (%s)", (kind) => {
    const entity = root.createChild(`small-scale-${kind}`);
    entity.transform.setScale(1e-6, 1e-6, 1e-6);
    const collider = kind === "mesh" ? entity.addComponent(MeshCollider) : entity.addComponent(BoxCollider);
    if (collider instanceof MeshCollider) {
      collider.mesh = createModelMesh(
        engine,
        [-2e6, 0, -2e6, 2e6, 0, -2e6, -2e6, 0, 2e6, 2e6, 0, 2e6],
        [0, 2, 1, 1, 2, 3]
      );
    } else {
      collider.size.set(4e6, 2e6, 4e6);
    }

    const queryAt = (x: number): boolean => {
      const hit = new HitResult();
      return physics.raycast(new Ray(new Vector3(x, 8, 0.1), new Vector3(0, -1, 0)), hit) && hit.collider === collider;
    };

    const innerHits: boolean[] = [];
    const outerHits: boolean[] = [];
    for (const scale of [1e-6, 1.5e-6, 2.2e-6]) {
      entity.transform.setScale(scale, 1e-6, 1e-6);
      update();
      innerHits.push(queryAt(1));
      outerHits.push(queryAt(2.5));
    }
    expect(innerHits).toEqual([true, true, true]);
    expect(outerHits).toEqual([false, true, true]);
  });

  it.each(["zero scale", "triangle trigger", "dynamic body"])(
    "releases a replaced mesh when its replacement is excluded by %s and reads new vertices on rebind",
    (reason) => {
      const cook = watchCooking(false);
      const collider = addMesh();
      const original = collider.mesh!;
      const entity = collider.entity;
      expect(physics.raycast(rayAt(0))).toBe(true);
      const release = vi.spyOn(backend._physX, "_pxMeshRelease");

      collider.mesh = createCubeMesh(engine);
      if (reason === "zero scale") entity.transform.setScale(0, 1, 1);
      else if (reason === "triangle trigger") collider.isTrigger = true;
      else entity.addComponent(Rigidbody);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(release).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);

      original.setPositions(original.getPositions()!.map((p) => new Vector3(p.x + 6, p.y, p.z)));
      collider.mesh = original;
      entity.transform.setScale(1, 1, 1);
      collider.isTrigger = false;
      entity.getComponent(Rigidbody)?.destroy();
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(physics.raycast(rayAt(6))).toBe(true);
    }
  );

  it.each([false, true])(
    "recooks when mesh is explicitly cleared and reassigned after mutating positions (convex=%s)",
    (convex) => {
      const mesh = createCubeMesh(engine, 1);
      const collider = addMesh(convex, mesh);
      expect(physics.raycast(rayAt(0))).toBe(true);
      expect(physics.raycast(rayAt(2.5))).toBe(false);

      const expanded = mesh.getPositions()!.map((p) => new Vector3(p.x * 3, p.y, p.z));
      mesh.setPositions(expanded);
      collider.mesh = null;
      collider.mesh = mesh;

      const hit = new HitResult();
      expect(physics.raycast(rayAt(2.5), hit) && hit.collider === collider).toBe(true);
    }
  );

  it.each(["sparse", "nonfinite"] as const)(
    "excludes meshes with invalid position entries without throwing out of sync (%s)",
    (mode) => {
      const other = root.createChild("independent");
      other.transform.setPosition(10, 5, 0);
      const otherBox = other.addComponent(BoxCollider);
      other.addComponent(Rigidbody);

      const collider = addMesh(true);
      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.collider === collider).toBe(true);
      expect(physics.raycast(rayAt(10, 10), hit) && hit.collider === otherBox).toBe(true);

      const badMesh = createCubeMesh(engine, 1);
      const badPositions = badMesh.getPositions()!.map((p) => p.clone());
      if (mode === "sparse") delete badPositions[1];
      else badPositions[1].x = Number.NaN;
      badMesh.setPositions(badPositions);

      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      collider.mesh = badMesh;
      expect(() => physics.raycast(rayAt(10, 10), hit)).not.toThrow();
      expect(hit.collider).toBe(otherBox);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(errors).toHaveBeenCalled();

      const beforeY = other.transform.position.y;
      expect(() => update(2)).not.toThrow();
      expect(other.transform.position.y).toBeLessThan(beforeY);

      collider.mesh = createCubeMesh(engine, 1);
      expect(physics.raycast(rayAt(0), hit) && hit.collider === collider).toBe(true);
    }
  );

  it("avoids redundant native geometry writes and mass rebuilds while rotating a uniform compound mesh", () => {
    const bodyEntity = root.createChild("rotate-scale");
    bodyEntity.transform.setScale(2, 2, 2);
    const body = bodyEntity.addComponent(Rigidbody);
    body.isKinematic = true;
    const collider = bodyEntity.createChild("collider").addComponent(MeshCollider);
    collider.convex = true;
    collider.mesh = createCubeMesh(engine, 1);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0, 8), hit) && hit.collider === collider).toBe(true);
    const inertia = body.inertiaTensor.x;
    const shape = collider["_nativeShape"]!;
    const geometryWrites = vi.spyOn(shape["_physX"], "_pxShapeSetConvexMesh");
    const massSpy = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
    for (let i = 1; i <= 90; i++) {
      bodyEntity.transform.setRotation(0, i * 3.7, 0);
      expect(physics.raycast(rayAt(0, 8), hit) && hit.collider === collider).toBe(true);
    }
    expect(body.inertiaTensor.x).toBe(inertia);
    expect(collider["_nativeShape"]).toBe(shape);
    expect(geometryWrites).not.toHaveBeenCalled();
    expect(massSpy).not.toHaveBeenCalled();
    bodyEntity.transform.setScale(4, 4, 4);
    expect(body.inertiaTensor.x).toBeGreaterThan(inertia);
    expect(massSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects a destroyed mesh on assignment", () => {
    const collider = root.createChild("destroyed-mesh").addComponent(MeshCollider);
    const destroyedMesh = createCubeMesh(engine, 1);
    destroyedMesh.destroy();
    expect(() => (collider.mesh = destroyedMesh)).toThrow(/has been destroyed/);
    expect(collider.mesh).toBeNull();
  });

  it.each([false, true])("excludes a destroyed mesh without interrupting other queries (recook=%s)", (recook) => {
    const mesh = createCubeMesh(engine);
    const collider = addMesh(false, mesh);
    const other = root.createChild("other");
    other.transform.setPosition(5, 0, 0);
    other.addComponent(BoxCollider);
    if (recook) expect(physics.raycast(rayAt(0))).toBe(true);

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(mesh.destroy(true)).toBe(true);
    expect(() => (collider.mesh = mesh)).toThrow(/has been destroyed/);
    if (recook) collider.convex = true;
    expect(physics.raycast(rayAt(5))).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);

    collider.mesh = createCubeMesh(engine);
    expect(physics.raycast(rayAt(0))).toBe(true);
  });

  it.each([false, true])(
    "refreshes an edited mesh on direct reassignment while preserving snapshots on siblings and after uploadData(true) (convex=%s)",
    (convex) => {
      const mesh = createCubeMesh(engine, 1);
      const snapshot = addMesh(convex, mesh);
      const refreshed = addMesh(convex, mesh);
      refreshed.entity.transform.setPosition(10, 0, 0);

      const hit = new HitResult();
      expect(physics.raycast(rayAt(0), hit) && hit.collider === snapshot).toBe(true);
      expect(physics.raycast(rayAt(10), hit) && hit.collider === refreshed).toBe(true);
      expect(physics.raycast(rayAt(12.5))).toBe(false);

      const cook = watchCooking(convex);
      // Unchanged reassignment is a no-op.
      refreshed.mesh = mesh;
      expect(physics.raycast(rayAt(10), hit) && hit.collider === refreshed).toBe(true);
      expect(cook).not.toHaveBeenCalled();

      // Reassigning after editing positions refreshes directly without clearing to null first.
      mesh.setPositions(mesh.getPositions()!.map((p) => new Vector3(p.x * 3, p.y, p.z)));
      refreshed.mesh = mesh;
      expect(physics.raycast(rayAt(12.5), hit) && hit.collider === refreshed).toBe(true);
      expect(physics.raycast(rayAt(2.5))).toBe(false);
      expect(physics.raycast(rayAt(0), hit) && hit.collider === snapshot).toBe(true);
      expect(cook).toHaveBeenCalledTimes(1);

      // Reassigning after uploadData(true) preserves the live snapshot when unchanged, and detaches with an error when
      // edited to an uncached revision while inaccessible (matching clear-and-reassign).
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      if (convex) {
        mesh.setIndices(new Uint16Array([0, 1, 2]));
        refreshed.mesh = mesh;
        expect(physics.raycast(rayAt(12.5), hit) && hit.collider === refreshed).toBe(true);
        expect(cook).toHaveBeenCalledTimes(1);
      }
      mesh.uploadData(true);
      refreshed.mesh = mesh;
      expect(physics.raycast(rayAt(12.5), hit) && hit.collider === refreshed).toBe(true);
      expect(errors).not.toHaveBeenCalled();

      mesh.setPositions([new Vector3(-1, 0, -1), new Vector3(1, 0, -1), new Vector3(0, 0, 1)]);
      refreshed.mesh = mesh;
      expect(physics.raycast(rayAt(12.5))).toBe(false);
      expect(errors).toHaveBeenCalledOnce();
      expect(cook).toHaveBeenCalledTimes(1);

      // Recovering from CookFailed via direct reassignment after fixing the mesh.
      const recoverable = new ModelMesh(engine);
      const retryCollider = addMesh(convex, recoverable);
      retryCollider.entity.transform.setPosition(20, 0, 0);
      expect(physics.raycast(rayAt(20))).toBe(false);
      recoverable.setPositions(createCubeMesh(engine, 1).getPositions()!);
      if (!convex) recoverable.setIndices(createCubeMesh(engine, 1).getIndices()!);
      retryCollider.mesh = recoverable;
      expect(physics.raycast(rayAt(20), hit) && hit.collider === retryCollider).toBe(true);
    }
  );

  it.each([false, true])("rejects Float32 overflow positions before cooking (convex=%s)", (convex) => {
    const cook = watchCooking(convex);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const mesh = createCubeMesh(engine, 1);
    const positions = mesh.getPositions()!;
    positions[0] = new Vector3(1e39, 0, 0);
    mesh.setPositions(positions);

    addMesh(convex, mesh);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(cook).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(expect.stringMatching(/finite in Float32/i));
  });

  it("does not leak a cooked native mesh when PhysicsMaterial is destroyed before sync", () => {
    const cook = watchCooking(false);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");
    const material = new PhysicsMaterial(engine);
    const mesh = createCubeMesh(engine, 1);
    const collider = root.createChild("broken-material").addComponent(MeshCollider);
    collider.material = material;
    collider.mesh = mesh;

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    material.destroy(true);
    expect(physics.raycast(rayAt(0))).toBe(true);
    expect(errors).toHaveBeenCalledWith(expect.stringMatching(/default physics material/i));
    expect(cook).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();

    collider.material = new PhysicsMaterial(engine);
    collider.mesh = mesh;
    expect(physics.raycast(rayAt(0))).toBe(true);
    expect(cook).toHaveBeenCalledOnce();
    collider.destroy();
    expect(release).toHaveBeenCalledOnce();
  });
});
