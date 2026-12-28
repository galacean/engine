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
  RigidBody,
  Script,
  SphereCollider,
  VertexAttribute,
  VertexBufferBinding,
  VertexElement,
  VertexElementFormat
} from "@galacean/engine-core";
import { Ray, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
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
    collider.isConvex = convex;
    collider.mesh = mesh;
    return collider;
  }

  function addTriggerProbe(radius = 1.5): CollisionRecorder {
    const entity = root.createChild("probe");
    const sphere = entity.addComponent(SphereCollider);
    sphere.radius = radius;
    sphere.isTrigger = true;
    entity.addComponent(RigidBody).isKinematic = true;
    return entity.addComponent(CollisionRecorder);
  }

  function watchCooking(convex: boolean) {
    return vi.spyOn(backend._physX, convex ? "_pxCookConvex" : "_pxCookTriangle");
  }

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
    const body = root.addComponent(RigidBody);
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
    const body = root.addComponent(RigidBody);
    const mesh = addMesh();
    const ray = rayAt(0);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    mesh.entity.transform.scale.x = 0;
    body.isKinematic = true;
    expect(mesh.attachedBody).toBe(body);
    expect(physics.raycast(ray)).toBe(false);
    expect(mesh._owner).toBeNull();

    mesh.entity.transform.scale.x = 1;
    expect(physics.raycast(ray)).toBe(true);
    expect(mesh._owner).toBe(body);
  });

  it("keeps the same owner across convex edits without transferring or cooking on read", () => {
    const body = root.addComponent(RigidBody);
    const mesh = addMesh(true);
    expect(physics.raycast(rayAt(0))).toBe(true);
    const detach = vi.spyOn(body, "_removeShape");
    const cook = watchCooking(false);
    mesh.isConvex = false;
    expect(mesh.attachedBody).toBe(body);
    expect(mesh._owner).toBe(body);
    expect(detach).not.toHaveBeenCalled();
    expect(cook).not.toHaveBeenCalled();
    mesh.isConvex = true;
    expect(mesh.attachedBody).toBe(body);
    expect(physics.raycast(rayAt(0))).toBe(true);
    expect(detach).not.toHaveBeenCalled();
    expect(cook).not.toHaveBeenCalled();
  });

  it("checks mesh attachment on convexity changes, not resizing, and defers rejected cooks", () => {
    const collider = addMesh(true);
    const body = root.addComponent(RigidBody);
    const ray = rayAt(0);
    expect(physics.raycast(ray)).toBe(true);
    const check = vi.spyOn(body, "_canAttachShape");
    const cook = watchCooking(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    collider.entity.transform.scale.x = 2;
    expect(physics.raycast(rayAt(1.5))).toBe(true);
    expect(check).not.toHaveBeenCalled();
    collider.isConvex = false;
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
    const body = root.addComponent(RigidBody);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(false);
    const release = vi.spyOn(backend._physX, "_pxMeshRelease");

    collider.mesh = createCubeMesh(engine, 1, 4);
    expect(physics.raycast(rayAt(4))).toBe(false);
    expect(release).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/MeshCollider.*"mesh".*RigidBody.*"mesh colliders".*isKinematic.*MeshCollider\.isConvex/)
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
    const body = root.createChild().addComponent(RigidBody);
    const attach = vi.spyOn(body, "_addShape");
    const nativeAttach = vi.spyOn(backend._physX, "_pxActorAttach");
    const cook = watchCooking(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    body.entity.addChild(mesh.entity);
    expect(mesh.attachedBody).toBe(body);
    expect(mesh._owner).toBe(physics);
    expect(physics.raycast(ray)).toBe(false);
    expect(mesh._owner).toBeNull();
    expect(mesh.attachedBody).toBe(body);
    expect(attach).not.toHaveBeenCalled();
    expect(nativeAttach).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledOnce();

    body.isKinematic = true;
    expect(mesh.attachedBody).toBe(body);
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
    const body = parent.addComponent(RigidBody);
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
    const body = child.addComponent(RigidBody);
    body.isKinematic = true;
    const mesh = child.addComponent(MeshCollider);
    mesh.mesh = createCubeMesh(engine);
    mesh.isConvex = true;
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
        bodyEntity.addComponent(RigidBody).isKinematic = true;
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

  it("uses new position and index data while existing colliders retain their snapshots", () => {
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
  });

  // TODO(core): ModelMesh.setVertexElements does not invalidate cached vertex data (tracked in #3240).
  it.skip("recooks after vertex element layout changes", () => {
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
    collider.mesh = null;
    collider.mesh = mesh;
    expect(physics.raycast(rayAt(14.5), hit) && hit.collider === collider).toBe(true);
  });

  it("uses the selected position buffer even when the indices were committed later", () => {
    const makeBinding = (x: number) =>
      new VertexBufferBinding(
        new Buffer(
          engine,
          BufferBindFlag.VertexBuffer,
          new Float32Array([x - 1, 0, -1, x + 1, 0, -1, x, 0, 1]),
          BufferUsage.Static,
          true
        ),
        12
      );
    const mesh = new ModelMesh(engine);
    mesh.setVertexBufferBindings([makeBinding(0), makeBinding(4)]);
    const position = new VertexElement(VertexAttribute.Position, 0, VertexElementFormat.Vector3, 0);
    mesh.setVertexElements([position]);
    mesh.setIndices(new Uint16Array([0, 2, 1]));

    const first = addMesh(false, mesh);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
    position.bindingIndex = 1;
    const second = addMesh(false, mesh);
    expect(physics.raycast(rayAt(4), hit) && hit.collider === second).toBe(true);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
  });

  it("rejects an inaccessible source even while another collider uses its existing cook", () => {
    const cook = watchCooking(false);
    const first = addMesh();
    const mesh = first.mesh!;
    expect(physics.raycast(rayAt(0))).toBe(true);
    mesh.uploadData(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const second = addMesh(false, mesh);
    second.entity.transform.setPosition(5, 0, 0);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(5))).toBe(false);
    expect(physics.raycast(rayAt(0), hit) && hit.collider === first).toBe(true);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/"mesh".*uploadData/));
    expect(cook).toHaveBeenCalledOnce();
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

  it("supports a convex hull without indices on a dynamic RigidBody", () => {
    const collider = addMesh(true, createModelMesh(engine, [0, 1, 0, -1, 0, -1, 1, 0, -1, 0, 0, 1]));
    collider.entity.addComponent(RigidBody).useGravity = false;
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
    falling.addComponent(RigidBody);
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
    sphere.addComponent(RigidBody);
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

    collider.isConvex = false;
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
    probe.addComponent(RigidBody).isKinematic = true;
    const recorder = probe.addComponent(CollisionRecorder);
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    collider.isConvex = false;
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
    expect(recorder.onTriggerExit).not.toHaveBeenCalled();
    const stayCount = recorder.onTriggerStay.mock.calls.length;
    update();
    expect(recorder.onTriggerStay).toHaveBeenCalledTimes(stayCount + 1);
    collider.mesh = createCubeMesh(engine, 0.2);
    collider.isConvex = true;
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
    sphere.addComponent(RigidBody);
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
    const body = collider.entity.addComponent(RigidBody);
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

  it.each(["mesh", "cookingFlags", "isConvex", "clear and restore"])(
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
        entity.addComponent(RigidBody).useGravity = false;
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
          case "isConvex":
            collider.isConvex = true;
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
    collider.isConvex = true;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), new Vector3())).toBe(-1);
    expect(warnings).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    collider.isConvex = false;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), new Vector3())).toBe(-1);
    expect(errors).toHaveBeenCalledOnce();
    expect(warnings).not.toHaveBeenCalled();
    expect(physics.raycast(rayAt(0))).toBe(false);
    collider.mesh = createCubeMesh(engine);
    const hit = new HitResult();
    expect(physics.raycast(rayAt(0), hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  it("ignores cookingFlag edits when isConvex is true", () => {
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
      collider.isConvex = !convex;
      expect(collider.isConvex).toBe(!convex);
      expect(physics.raycast(rayAt(0))).toBe(false);
      collider.cookingFlags = MeshColliderCookingFlag.Cleaning;
      expect(collider.cookingFlags).toBe(MeshColliderCookingFlag.Cleaning);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(errors).toHaveBeenCalledTimes(collider.isConvex ? 1 : 2);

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
    collider.isConvex = false;
    expect(collider.isConvex).toBe(false);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("indices"));

    collider.isConvex = true;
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
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(cook).toHaveBeenCalledTimes(2);
      collider.mesh = null;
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
        collider.isConvex = convex;
        expect(collider.isConvex).toBe(convex);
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
    collider.isConvex = false;
    update(3);
    expect(recorder.onTriggerStay).toHaveBeenCalledOnce();
    expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
    collider.isConvex = true;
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
      if (kinematic) root.addComponent(RigidBody).isKinematic = true;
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
    if (kinematic) collider.entity.addComponent(RigidBody).isKinematic = true;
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

    collider.isConvex = true;
    expect(collider.getClosestPoint(new Vector3(5, 0, 0), out)).toBeCloseTo(4, 4);
    expect(out.x).toBeCloseTo(1, 4);
  });

  it.each(["Trigger", "Collision"] as const)("updates the %s pair after a trigger edit before sync", (kind) => {
    const collider = addMesh(true);
    const isTrigger = kind === "Trigger";
    collider.isTrigger = isTrigger;
    const body = root.createChild("body");
    body.addComponent(BoxCollider);
    body.addComponent(RigidBody).useGravity = false;
    const recorder = body.addComponent(CollisionRecorder);
    update();
    expect(recorder[`on${kind}Enter`]).toHaveBeenCalledOnce();

    collider.isConvex = false;
    collider.isTrigger = !isTrigger;
    collider.isConvex = true;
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

    collider.isConvex = true;
    expect(collider.isConvex).toBe(true);
    expect(collider.isTrigger).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(true);

    collider.isConvex = false;
    expect(collider.isConvex).toBe(false);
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
    const body = collider.entity.addComponent(RigidBody);
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(true);

    collider.entity.transform.setScale(0, 1, 1);
    expect(physics.raycast(new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0)), hit)).toBe(false);
    update(5);
    expect(Number.isFinite(collider.entity.transform.worldPosition.y)).toBe(true);
    expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

    // Change both cooking inputs while detached so recovery cannot reuse the old shape.
    body.isKinematic = true;
    collider.isConvex = false;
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
      collider.isConvex = convex;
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
      const otherBody = other.addComponent(RigidBody);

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
      expect(physics.raycast(rayAt(0))).toBe(false);
      collider.mesh = null;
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
      else entity.addComponent(RigidBody);
      expect(physics.raycast(rayAt(0))).toBe(false);
      expect(release).toHaveBeenCalledExactlyOnceWith(cook.mock.results[0].value);

      original.setPositions(original.getPositions()!.map((p) => new Vector3(p.x + 6, p.y, p.z)));
      collider.mesh = original;
      entity.transform.setScale(1, 1, 1);
      collider.isTrigger = false;
      entity.getComponent(RigidBody)?.destroy();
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
      other.addComponent(RigidBody);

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
    const body = bodyEntity.addComponent(RigidBody);
    body.isKinematic = true;
    const collider = bodyEntity.createChild("collider").addComponent(MeshCollider);
    collider.isConvex = true;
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
    if (recook) collider.isConvex = true;
    expect(physics.raycast(rayAt(5))).toBe(true);
    expect(physics.raycast(rayAt(0))).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);

    collider.mesh = createCubeMesh(engine);
    expect(physics.raycast(rayAt(0))).toBe(true);
  });
});
