import { createPhysics, expectRejectedValues } from "../../utils/physics";
import {
  BoxCollider,
  CapsuleCollider,
  CapsuleColliderDirection,
  Collider,
  Entity,
  HitResult,
  Layer,
  MeshCollider,
  PhysicsMaterial,
  PhysicsScene,
  PlaneCollider,
  PrimitiveMesh,
  RigidBody,
  Scene,
  Script,
  SphereCollider
} from "@galacean/engine-core";
import { ColliderDirtyFlags } from "@galacean/engine-core/src/physics/enums/ColliderDirtyFlags";
import { ShapeModifyFlags } from "@galacean/engine-core/src/physics/interface/IShapeOwner";
import { Matrix, Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { HorizontalAlignmentMode, UITransform } from "@galacean/engine-ui";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class CollisionRecorder extends Script {
  onCollisionEnter = vi.fn();
  onCollisionStay = vi.fn();
  onCollisionExit = vi.fn();
  onTriggerEnter = vi.fn();
  onTriggerStay = vi.fn();
  onTriggerExit = vi.fn();
}

describe("Collider", () => {
  let engine: WebGLEngine;
  let root: Entity;
  let physics: PhysicsScene;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
    physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
  });

  beforeEach(() => {
    root = engine.sceneManager.activeScene.createRootEntity("colliders");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    physics.gravity.set(0, 0, 0);
    root.destroy();
    engine.resourceManager.gc();
    expect(engine.resourceManager.findResourcesByType(PhysicsMaterial)).toHaveLength(0);
  });

  afterAll(() => engine.destroy());

  function update(count = 1): void {
    for (let i = 0; i < count; i++) {
      physics._update(physics.fixedTimeStep);
    }
  }

  function expectPoint(actual: Vector3, x: number, y: number, z: number): void {
    expect(actual.x).toBeCloseTo(x, 4);
    expect(actual.y).toBeCloseTo(y, 4);
    expect(actual.z).toBeCloseTo(z, 4);
  }

  it("queues a child shape before world listeners query the new position", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const child = root.createChild();
    const hit = (x: number) => physics.raycast(new Ray(new Vector3(x, 0, 5), new Vector3(0, 0, -1)));
    const hits: boolean[] = [];
    child._updateFlagManager.addListener(() => hits.push(hit(0), hit(5)));
    child.addComponent(BoxCollider);
    expect(hit(0)).toBe(true);
    void child.transform.worldMatrix;
    child.transform.position.x = 5;
    expect(hits).toEqual([false, true]);
  });

  it.each(["position", "worldPosition", "localMatrix", "worldMatrix"] as const)(
    "tracks consecutive %s edits on the compound path without a render pass",
    (property) => {
      root.addComponent(RigidBody).isKinematic = true;
      const bracket = root.createChild();
      const child = bracket.createChild();
      child.addComponent(BoxCollider);
      const hit = (x: number) => physics.raycast(new Ray(new Vector3(x, 0, 5), new Vector3(0, 0, -1)));
      expect(hit(0)).toBe(true);
      let previous = 0;
      for (const transform of [bracket.transform, child.transform]) {
        for (const x of [2, 4]) {
          if (property === "position" || property === "worldPosition") {
            transform[property].x = x;
          } else {
            const matrix = new Matrix();
            Matrix.translation(new Vector3(x, 0, 0), matrix);
            transform[property] = matrix;
          }
          const local = property === "position" || property === "localMatrix";
          const expected = local && transform === child.transform ? 4 + x : x;
          expect(hit(expected)).toBe(true);
          expect(hit(previous)).toBe(false);
          previous = expected;
        }
      }
    }
  );

  it("raycasts the new position after a nested Transform write in a listener", () => {
    const source = root.createChild();
    const target = root.createChild();
    target.addComponent(BoxCollider);
    const hit = (x: number) => physics.raycast(new Ray(new Vector3(x, 0, 5), new Vector3(0, 0, -1)));
    expect(hit(0)).toBe(true);
    void source.transform.worldMatrix;
    const hits: boolean[] = [];
    source._updateFlagManager.addListener(() => {
      if (hits.length) return;
      target.transform.position.x = 5;
      hits.push(hit(0), hit(5));
    });
    source.transform.position.x = 1;
    expect(hits).toEqual([false, true]);
  });

  it.each([false, true])(
    "keeps a nested RigidBody independent of its moving parent (parent added last=%s)",
    (parentLast) => {
      const parent = root.createChild("moving parent");
      parent.addComponent(BoxCollider);
      const parentBody = parentLast ? undefined : parent.addComponent(RigidBody);
      const child = parent.createChild("independent child");
      child.transform.setPosition(10, 0, 0);
      child.addComponent(BoxCollider);
      const childBody = child.addComponent(RigidBody);
      childBody.useGravity = false;
      const movingBody = parentBody ?? parent.addComponent(RigidBody);
      movingBody.useGravity = false;
      movingBody.linearVelocity.set(6, 0, 0);

      update();
      expect(parent.transform.worldPosition.x).toBeCloseTo(0.1, 4);
      expect(child.transform.worldPosition.x).toBeCloseTo(10, 4);
      update();
      expect(parent.transform.worldPosition.x).toBeCloseTo(0.2, 4);
      expect(child.transform.worldPosition.x).toBeCloseTo(10, 4);
    }
  );

  it.each([false, true])(
    "writes nested poses after reparenting through an intermediate entity (intermediate body disabled=%s)",
    (disabledBoundary) => {
      const child = root.createChild("independent child");
      child.transform.setPosition(10, 0, 0);
      child.addComponent(BoxCollider);
      child.addComponent(RigidBody).useGravity = false;
      const parent = root.createChild("rotating parent");
      parent.addComponent(BoxCollider);
      const parentBody = parent.addComponent(RigidBody);
      parentBody.useGravity = false;
      parentBody.angularVelocity.set(0, Math.PI / 2, 0);
      const middle = parent.createChild("intermediate");
      if (disabledBoundary) middle.addComponent(RigidBody).enabled = false;
      middle.addChild(child);

      update(2);
      expect(Math.abs(parent.transform.worldRotationQuaternion.y)).toBeGreaterThan(0);
      expectPoint(child.transform.worldPosition, 10, 0, 0);
      expectPoint(child.transform.worldRotation, 0, 0, 0);
    }
  );

  it("keeps independent poses and registration after reordering three nested bodies", () => {
    const parent = root.createChild("parent");
    parent.addComponent(BoxCollider);
    const middle = parent.createChild("middle");
    middle.transform.setPosition(5, 0, 0);
    middle.addComponent(BoxCollider);
    const child = middle.createChild("child");
    child.transform.setPosition(5, 0, 0);
    const childCollider = child.addComponent(BoxCollider);
    child.addComponent(RigidBody).useGravity = false;
    const middleBody = middle.addComponent(RigidBody);
    middleBody.useGravity = false;
    middleBody.linearVelocity.set(12, 0, 0);
    const parentBody = parent.addComponent(RigidBody);
    parentBody.useGravity = false;
    parentBody.linearVelocity.set(6, 0, 0);

    update(2);
    expectPoint(parent.transform.worldPosition, 0.2, 0, 0);
    expectPoint(middle.transform.worldPosition, 5.4, 0, 0);
    expectPoint(child.transform.worldPosition, 10, 0, 0);
    middleBody.enabled = false;
    update();
    expectPoint(parent.transform.worldPosition, 0.3, 0, 0);
    expectPoint(child.transform.worldPosition, 10, 0, 0);
    expect(physics.overlapSphereAll(new Vector3(10, 0, 0), 0.1)).toEqual([childCollider]);
  });

  // TODO(core): Core still activates a queued collider destroyed by an earlier onEnable.
  it.skip("keeps a collider destroyed by an earlier onEnable out of queries", () => {
    const child = new Entity(engine);
    child.addComponent(
      class extends Script {
        override onEnable(): void {
          box.destroy();
        }
      }
    );
    const box = child.addComponent(BoxCollider);
    root.addChild(child);

    expect(child.getComponent(BoxCollider)).toBeNull();
    expect(physics.raycast(new Ray(new Vector3(0, 0, 4), new Vector3(0, 0, -1)), new HitResult())).toBe(false);
  });

  it.for([
    [true, false],
    [false, false],
    [true, true]
  ])("queries during removal (script first=%s, edited=%s)", ([scriptFirst, editCenter], ctx) => {
    // TODO(core): A script added first can query a collider after its parent changed but before scene removal.
    if (scriptFirst) ctx.skip();
    root.addComponent(RigidBody).isKinematic = true;
    const ray = new Ray(new Vector3(0, 0, 4), new Vector3(0, 0, -1));
    let hitDuringDisable: unknown;
    class QueryOnDisable extends Script {
      override onDisable(): void {
        try {
          hitDuringDisable = physics.raycast(ray);
        } catch (error) {
          hitDuringDisable = error;
        }
      }
    }
    const components = scriptFirst ? [QueryOnDisable, BoxCollider] : [BoxCollider, QueryOnDisable];
    const child = new Entity(engine, "child", ...components);
    root.addChild(child);
    try {
      expect(physics.raycast(ray)).toBe(true);
      child.transform.position.z = 1;
      if (editCenter) child.getComponent(BoxCollider)!.center.x = 4;
      root.removeChild(child);
      expect(hitDuringDisable).toBe(scriptFirst);
      expect(child.scene).toBeNull();
      expect(physics.raycast(ray)).toBe(false);
    } finally {
      child.destroy();
    }
  });

  it("returns null outside a scene without registering or attaching, then attaches on scene entry", () => {
    const parent = new Entity(engine);
    try {
      const box = parent.createChild().addComponent(BoxCollider);
      const register = vi.spyOn(box.entity, "_registerModifyListener");
      expect(box.attachedBody).toBeNull();

      const body = parent.addComponent(RigidBody);
      expect(box.attachedBody).toBeNull();
      expect(register).not.toHaveBeenCalled();
      expect(box._owner).toBeNull();
      expect(body["_ownedColliders"]).toHaveLength(0);

      root.addChild(parent);
      expect(box.attachedBody).toBe(body);
      expect(box._owner).toBeNull();
    } finally {
      parent.destroy();
    }
  });

  it("returns null while disabled or inactive and updates immediately when re-enabled or reparented", () => {
    const bodyA = root.createChild("A").addComponent(RigidBody);
    bodyA.isKinematic = true;
    const bodyB = root.createChild("B").addComponent(RigidBody);
    bodyB.isKinematic = true;
    const child = bodyA.entity.createChild("C");
    const box = child.addComponent(BoxCollider);

    expect(box.attachedBody).toBe(bodyA);

    box.enabled = false;
    expect(box.attachedBody).toBeNull();

    bodyB.entity.addChild(child);
    expect(box.attachedBody).toBeNull();

    box.enabled = true;
    expect(box.attachedBody).toBe(bodyB);

    child.isActive = false;
    expect(box.attachedBody).toBeNull();

    child.isActive = true;
    expect(box.attachedBody).toBe(bodyB);
  });

  it.each([true, false])("tracks attachedBody across scene entry and exit (script first=%s)", (scriptFirst) => {
    const source = root.addComponent(RigidBody);
    const destination = root.createChild("inactive parent");
    destination.isActive = false;
    const target = destination.addComponent(RigidBody);
    let observed: RigidBody | null | undefined;
    class ReadOwner extends Script {
      override onEnable(): void {
        observed = this.entity.getComponent(BoxCollider)!.attachedBody;
      }

      override onDisable(): void {
        observed = this.entity.getComponent(BoxCollider)?.attachedBody ?? null;
      }
    }
    const components = scriptFirst ? [ReadOwner, BoxCollider] : [BoxCollider, ReadOwner];
    const child = new Entity(engine, "child", ...components);
    root.addChild(child);
    const box = child.getComponent(BoxCollider)!;
    expect(observed).toBe(scriptFirst ? null : source);
    expect(box.attachedBody).toBe(source);
    expect(box.getClosestPoint(new Vector3(), new Vector3())).toBe(0);
    destination.addChild(child);
    expect(observed).toBe(scriptFirst ? source : null);
    expect(box.attachedBody).toBeNull();
    expect(box._owner).toBeNull();
    destination.isActive = true;
    expect(box.attachedBody).toBe(target);
  });

  it("allows a raycast during reactivation before the parent change reaches the collider", () => {
    const source = root.createChild("source");
    source.addComponent(RigidBody);
    const target = root.createChild("target");
    const body = target.addComponent(RigidBody);
    target.transform.position.x = 10;
    const ray = new Ray(new Vector3(10, 3, 0), new Vector3(0, -1, 0));

    const query = vi.fn(() => physics.raycast(ray));
    class MoveOnDisable extends Script {
      override onDisable(): void {
        if (this.entity.parent === source) target.addChild(this.entity);
      }

      override onEnable(): void {
        if (this.entity.parent === target) query();
      }
    }

    const child = new Entity(engine, "child", MoveOnDisable, BoxCollider);
    source.addChild(child);
    source.isActive = false;

    // Only require a hit once reparenting has finished.
    expect(query).toHaveBeenCalledOnce();
    const box = child.getComponent(BoxCollider)!;
    expect(box.attachedBody).toBe(body);
    const hit = new HitResult();
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.collider).toBe(box);
  });

  // TODO(core): Re-enable when the subtree is unregistered before onDisable (#3391 or #3396).
  // The raycast during onDisable should then skip _sync entirely.
  it.skip.each([false, true])("skips inactive pose reads and resyncs after onDisable reparenting (body=%s)", (body) => {
    if (body) root.addComponent(RigidBody).isKinematic = true;
    const source = root.createChild();
    const target = root.createChild();
    target.transform.position.x = 10;
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    class MoveOnDisable extends Script {
      override onDisable(): void {
        if (this.entity.parent !== source) return;
        physics.raycast(ray);
        target.addChild(this.entity);
      }
    }

    const child = new Entity(engine, "child", MoveOnDisable, BoxCollider);
    source.addChild(child);
    const box = child.getComponent(BoxCollider)!;
    expect(physics.raycast(ray)).toBe(true);
    const sync = vi.spyOn(box, "_sync");
    const matrix = vi.spyOn(child.transform, "worldMatrix", "get");
    child.transform.position.x = 2;
    child.transform.rotation.y = 30;
    child.transform.scale.x = 2;
    source.isActive = false;
    expect(sync).toHaveBeenCalledOnce();
    expect(matrix).not.toHaveBeenCalled();
    ray.origin.x = 12;
    expect(physics.raycast(ray)).toBe(true);
    child.transform.position.x = 4;
    ray.origin.x = 14;
    expect(physics.raycast(ray)).toBe(true);
    ray.origin.x = 12;
    expect(physics.raycast(ray)).toBe(false);
  });

  it("picks up a disabled RigidBody added while reparenting in onDisable", () => {
    const source = root.createChild("source");
    class MoveOnDisable extends Script {
      override onDisable(): void {
        if (this.entity.parent !== source) return;
        this.entity.addComponent(RigidBody).enabled = false;
        root.addChild(this.entity);
      }
    }

    // Run the script first so the collider still has its previous ownership path when reparented.
    const child = new Entity(engine, "child", MoveOnDisable, BoxCollider);
    source.addChild(child);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);

    source.isActive = false;
    const body = child.getComponent(RigidBody)!;
    expect(child.getComponent(BoxCollider)!.attachedBody?.instanceId).toBe(body.instanceId);
    expect(physics.raycast(ray)).toBe(false);
    body.enabled = true;
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each([
    [-1, 1, 1, 0],
    [-2, -2, -2, 45]
  ])("applies parent scale (%s, %s, %s) to a box rotated %s degrees", (sx, sy, sz, angle) => {
    root.addComponent(RigidBody).isKinematic = true;
    root.transform.setScale(sx, sy, sz);
    const pivot = root.createChild("rotated pivot");
    const box = pivot.createChild("box").addComponent(BoxCollider);
    box.size.set(4, 0.5, 1);
    pivot.transform.setRotation(0, 0, angle);

    const hit = new HitResult();
    const ray = new Ray(new Vector3(1.5 * Math.abs(sx), 0, 0), new Vector3(0, 0, -1));
    ray.origin.transformByQuat(pivot.transform.worldRotationQuaternion);
    ray.origin.z = 4;
    expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);
    expect(hit.point.z).toBeCloseTo(0.5 * Math.abs(sz));
    expect(box.getClosestPoint(new Vector3(), new Vector3())).toBe(0);
    ray.origin.set(0, 2, 4);
    expect(physics.raycast(ray)).toBe(false);
  });

  it("releases any static actor left in the scene after an earlier onEnable destroys its collider", () => {
    const scene = new Scene(engine);
    engine.sceneManager.addScene(scene);
    const child = new Entity(engine);
    child.addComponent(
      class extends Script {
        override onEnable(): void {
          box.destroy();
        }
      }
    );
    const box = child.addComponent(BoxCollider);
    try {
      scene.addRootEntity(child);
      scene.physics.raycast(new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0)));
      const destroy = box._staticActor && vi.spyOn(box._staticActor, "destroy");
      scene.destroy();
      if (destroy) expect(destroy).toHaveBeenCalledOnce();
      expect(box._staticActor).toBeUndefined();
      expect(box._owner).toBeNull();
      expect(box._ownerIndex).toBe(-1);
    } finally {
      scene.destroy();
      // Core can register this collider after its destroy hook has already run.
      box["_unRegisterListener"]();
      box["_destroyNative"]();
      delete engine._collidersById[box._id];
    }
  });

  it("reuses a static actor at the latest pose and releases it when destroyed while disabled", () => {
    const box = root.addComponent(BoxCollider);
    const create = vi.spyOn(engine._nativePhysics!, "createStaticActor");
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const destroy = vi.spyOn(box._staticActor!, "destroy");

    box.enabled = false;
    expect(physics.raycast(ray)).toBe(false);
    expect(destroy).not.toHaveBeenCalled();
    root.transform.position.x = 4;
    box.enabled = true;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = 4;
    expect(physics.raycast(ray)).toBe(true);
    expect(create).toHaveBeenCalledOnce();

    box.enabled = false;
    box.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("releases the cached static actor only when a transfer to a RigidBody is committed", () => {
    const box = root.addComponent(BoxCollider);
    const create = vi.spyOn(engine._nativePhysics!, "createStaticActor");
    expect(create).not.toHaveBeenCalled();
    update();
    const destroy = vi.spyOn(box._staticActor!, "destroy");

    box.enabled = false;
    const body = root.addComponent(RigidBody);
    box.enabled = true;
    expect(box.attachedBody).toBe(body);
    expect(destroy).not.toHaveBeenCalled();
    update();
    expect(destroy).toHaveBeenCalledOnce();
    expect(box._owner).toBe(body);

    body.enabled = false;
    expect(box._owner).toBe(body);
    body.destroy();
    expect(box._owner).toBeNull();
    expect(create).toHaveBeenCalledOnce();
    update();
    expect(box._owner).toBe(physics);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("keeps the shape and its local pose when adding and removing a RigidBody on the same entity", () => {
    const box = root.addComponent(BoxCollider);
    box.center.x = 3;
    const ray = new Ray(new Vector3(3, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const shape = box["_nativeShape"];
    const geometry = vi.spyOn(box as any, "_syncGeometry");
    const pose = vi.spyOn(box, "_syncShapePose");
    const writePose = vi.spyOn(shape!, "setLocalPose");
    const staticPose = vi.spyOn(engine._nativePhysics!, "createStaticActor");

    const body = root.addComponent(RigidBody);
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(body);
    expect(staticPose).not.toHaveBeenCalled();

    root.transform.position.x = 5;
    body.destroy();
    ray.origin.x = 8;
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(physics);
    expect(staticPose).toHaveBeenCalledTimes(1);
    expect(box["_nativeShape"]).toBe(shape);
    expect(geometry).not.toHaveBeenCalled();
    expect(pose).toHaveBeenCalledTimes(2);
    expect(writePose).not.toHaveBeenCalled();
  });

  it("updates the owner immediately and transfers the shape with pose and geometry at sync", () => {
    const box = root.createChild().addComponent(BoxCollider);
    const body = root.createChild().addComponent(RigidBody);
    update();
    const removeShape = vi.spyOn(physics, "_removeShape");
    const attach = vi.spyOn(body, "_addShape");
    const pose = vi.spyOn(box, "_syncShapePose");
    const geometry = vi.spyOn(box as any, "_syncGeometry");
    const shape = box._nativeShape;
    box.size.x = 4;
    box.center.y = 2;
    body.entity.addChild(box.entity);
    expect(box.attachedBody).toBe(body);
    expect(removeShape).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(box._owner).toBe(physics);
    expect(pose).not.toHaveBeenCalled();
    expect(geometry).not.toHaveBeenCalled();
    update();
    expect(removeShape).toHaveBeenCalledExactlyOnceWith(box, shape);
    expect(removeShape).toHaveBeenCalledBefore(attach);
    expect(attach).toHaveBeenCalledExactlyOnceWith(box, shape, null);
    expect(box._owner).toBe(body);
    expect(geometry).toHaveBeenCalledOnce();
    expect(pose).toHaveBeenCalledOnce();

    const staticPose = vi.spyOn(physics, "_syncStaticActorPose");
    root.addChild(box.entity);
    expect(box.attachedBody).toBeNull();
    expect(box._owner).toBe(body);
    expect(staticPose).not.toHaveBeenCalled();
    update();
    expect(body["_ownedColliders"]).toHaveLength(0);
    expect(box._owner).toBe(physics);
    expect(staticPose).toHaveBeenCalledOnce();
    box.enabled = false;
    expect(box._owner).toBeNull();
  });

  it("skips a round trip and transfers only to the final body at sync", () => {
    const a = root.createChild("A").addComponent(RigidBody);
    const b = root.createChild("B").addComponent(RigidBody);
    const box = a.entity.createChild().addComponent(BoxCollider);
    update();
    const api = physics._nativePhysicsScene["_physX"];
    const detach = vi.spyOn(api, "_pxActorDetach");
    const attach = vi.spyOn(api, "_pxActorAttach");

    b.entity.addChild(box.entity);
    expect(box.attachedBody).toBe(b);
    expect(box._owner).toBe(a);
    a.entity.addChild(box.entity);
    expect(box.attachedBody).toBe(a);
    update();
    expect(detach).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();

    const c = root.createChild("C").addComponent(RigidBody);
    b.entity.addChild(box.entity);
    c.entity.addChild(box.entity);
    expect(box.attachedBody).toBe(c);
    expect(box._owner).toBe(a);
    update();
    expect(detach).toHaveBeenCalledOnce();
    expect(attach).toHaveBeenCalledOnce();
    expect(box._owner).toBe(c);
    expect(b["_ownedColliders"]).toHaveLength(0);
  });

  it("cancels a pending transfer on disable and attaches to the latest owner on re-enable", () => {
    const a = root.createChild("A").addComponent(RigidBody);
    const b = root.createChild("B").addComponent(RigidBody);
    const box = a.entity.createChild().addComponent(BoxCollider);
    update();
    const detach = vi.spyOn(a, "_removeShape");
    const attach = vi.spyOn(b, "_addShape");

    b.entity.addChild(box.entity);
    expect(box.attachedBody).toBe(b);
    box.enabled = false;
    expect(box.attachedBody).toBeNull();
    expect(box._owner).toBeNull();
    update();
    expect(detach).toHaveBeenCalledOnce();
    expect(attach).not.toHaveBeenCalled();

    box.enabled = true;
    expect(box.attachedBody).toBe(b);
    expect(box._owner).toBeNull();
    update();
    expect(box._owner).toBe(b);
    expect(attach).toHaveBeenCalledOnce();
  });

  it("survives destruction of the old actor between reparenting and sync", () => {
    const a = root.createChild("A").addComponent(RigidBody);
    const b = root.createChild("B").addComponent(RigidBody);
    b.entity.transform.position.x = 5;
    const box = a.entity.createChild().addComponent(BoxCollider);
    update();
    const shape = box._nativeShape;
    b.entity.addChild(box.entity);
    a.destroy();
    expect(box.attachedBody).toBe(b);
    expect(box._owner).toBeNull();
    expect(box._ownerIndex).toBe(-1);
    expect(physics.raycast(new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0)))).toBe(true);
    expect(box._nativeShape).toBe(shape);
    expect(box._owner).toBe(b);
  });

  it("detaches only from the container holding the shape", () => {
    const box = root.addComponent(BoxCollider);
    update();
    const shape = box._nativeShape;
    const detachStatic = vi.spyOn(physics, "_removeShape");
    const body = root.addComponent(RigidBody);
    const detachBody = vi.spyOn(body, "_removeShape");
    update();
    expect(detachStatic).toHaveBeenCalledExactlyOnceWith(box, shape);
    expect(detachBody).not.toHaveBeenCalled();

    box.enabled = false;
    expect(detachBody).toHaveBeenCalledExactlyOnceWith(box, shape);
    expect(body["_ownedColliders"]).toHaveLength(0);
    expect(detachStatic).toHaveBeenCalledOnce();
    expect(box._owner).toBeNull();
  });

  it.each([false, true])("clears only the shape owner while a cached shape is invalid (body=%s)", (dynamic) => {
    const owner = dynamic ? root.addComponent(RigidBody) : physics;
    const child = root.createChild("child");
    const box = child.addComponent(BoxCollider);
    const closest = new Vector3();
    const point = new Vector3();
    expect(box.getClosestPoint(point, closest)).toBe(0);
    const shape = box._nativeShape;
    const find = vi.spyOn(box, "_updateAttachedBody");
    const attach = vi.spyOn(owner, "_addShape");
    const detach = vi.spyOn(owner, "_removeShape");

    box.size.x = 0;
    expect(box.getClosestPoint(point, closest)).toBe(-1);
    expect(box._owner).toBeNull();
    expect(box.attachedBody).toBe(dynamic ? owner : null);
    if (owner instanceof RigidBody) expect(owner["_ownedColliders"]).toHaveLength(0);
    expect(box._nativeShape).toBe(shape);
    child.transform.position.x = 5;
    expect(box.getClosestPoint(point, closest)).toBe(-1);
    expect(detach).toHaveBeenCalledOnce();
    expect(find).not.toHaveBeenCalled();

    root.createChild("new parent").addChild(child);
    expect(attach.mock.calls.length).toBe(0);
    expect(box._owner).toBeNull();

    box.size.x = 1;
    point.x = 5;
    expect(box.getClosestPoint(point, closest)).toBe(0);
    expect(attach).toHaveBeenCalledExactlyOnceWith(box, shape, null);
    expect(box._owner).toBe(owner);
    expect(find).toHaveBeenCalledOnce();
    if (owner instanceof RigidBody) expect(owner["_ownedColliders"]).toHaveLength(1);
  });

  it("reuses the shape when syncing a new RigidBody and its relative pose", () => {
    const child = root.createChild();
    child.transform.position.x = 4;
    const box = child.addComponent(BoxCollider);
    update();
    const shape = box._nativeShape;
    const pose = vi.spyOn(box, "_syncShapePose");
    const attachNative = vi.spyOn(RigidBody.prototype, "_addShape");
    const body = root.addComponent(RigidBody);
    expect(box.attachedBody).toBe(body);
    expect(body["_ownedColliders"]).toHaveLength(0);
    expect(attachNative).not.toHaveBeenCalled();
    expect(pose).not.toHaveBeenCalled();
    update();
    expect(body["_ownedColliders"]).toContain(box);
    expect(attachNative).toHaveBeenCalledExactlyOnceWith(box, shape, null);
    expect(pose).toHaveBeenCalledOnce();
  });

  it("attaches only the final geometry when changing owner and capsule type together", () => {
    const capsule = root.createChild().addComponent(CapsuleCollider);
    capsule.radius = 0.5;
    capsule.height = 3;
    update();
    const original = capsule._nativeShape;

    const body = root.addComponent(RigidBody);
    const attach = vi.spyOn(body, "_addShape");
    capsule.height = 1;
    update();
    const sphere = capsule._nativeShape;
    expect(sphere).not.toBe(original);
    expect(attach).toHaveBeenCalledExactlyOnceWith(capsule, sphere, null);

    capsule.height = 3;
    update();
    expect(attach).toHaveBeenCalledTimes(2);
    expect(attach).toHaveBeenLastCalledWith(capsule, capsule._nativeShape, sphere);
  });

  it("marks ActorPose only for the final static owner before sync", () => {
    const a = root.createChild("A");
    const b = root.createChild("B");
    a.addComponent(RigidBody);
    b.addComponent(RigidBody).isKinematic = true;
    const child = root.createChild("box");
    const box = child.addComponent(BoxCollider);
    const pose = () => box._dirtyFlags & ColliderDirtyFlags.Pose;
    expect(pose()).toBe(ColliderDirtyFlags.Pose);
    update();

    child.transform.position.x = 2;
    expect(pose()).toBe(ColliderDirtyFlags.ActorPose);
    a.addChild(child);
    expect(pose()).toBe(ColliderDirtyFlags.ShapePose);
    expect(box._dirtyFlags & ColliderDirtyFlags.Attachment).toBeTruthy();
    update();

    child.transform.position.y = 3;
    expect(pose()).toBe(ColliderDirtyFlags.ShapePose);
    update();

    b.addChild(child);
    expect(pose()).toBe(ColliderDirtyFlags.ShapePose);
    expect(box._dirtyFlags & ColliderDirtyFlags.Attachment).toBeTruthy();
    update();

    root.addChild(child);
    expect(pose()).toBe(ColliderDirtyFlags.Pose);
    b.addChild(child);
    expect(pose()).toBe(ColliderDirtyFlags.ShapePose);
    root.addChild(child);
    expect(pose()).toBe(ColliderDirtyFlags.Pose);
    expect(physics.raycast(new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0)))).toBe(true);
    expect(box._owner).toBe(physics);
  });

  it("skips ActorPose on first enable and re-enable under a RigidBody", () => {
    root.addComponent(RigidBody);
    const box = root.addComponent(BoxCollider);
    expect(box._dirtyFlags & ColliderDirtyFlags.ActorPose).toBe(0);
    update();
    box.enabled = false;
    root.transform.position.x = 4;
    expect(box._dirtyFlags & ColliderDirtyFlags.ActorPose).toBe(0);
    box.enabled = true;
    expect(box._dirtyFlags & ColliderDirtyFlags.ActorPose).toBe(0);
  });

  it("moves an offset box with its own RigidBody without resyncing the collider", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const box = root.addComponent(BoxCollider);
    box.center.x = 2;
    const ray = new Ray(new Vector3(2, 0, 5), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    const sync = vi.spyOn(box, "_sync");

    root.transform.position.x = 3;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = 5;
    expect(physics.raycast(ray)).toBe(true);

    root.transform.rotation.z = 90;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.set(3, 2, 5);
    expect(physics.raycast(ray)).toBe(true);
    expect(sync).not.toHaveBeenCalled();

    root.transform.scale.x = -1;
    ray.origin.y = -2;
    expect(physics.raycast(ray)).toBe(true);
    expect(sync).toHaveBeenCalledOnce();
  });

  it("syncs shape poses relative to the current actor and only updates static actor poses without a body", () => {
    const child = root.createChild();
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);

    const staticPose = vi.spyOn(physics, "_syncStaticActorPose");
    const shapePose = vi.spyOn(box, "_syncShapePose");
    const body = root.addComponent(RigidBody);
    child.transform.position.x = ray.origin.x = 3;
    expect(physics.raycast(ray)).toBe(true);
    box.center.x = 2;
    ray.origin.x = 5;
    expect(physics.raycast(ray)).toBe(true);
    expect(shapePose).toHaveBeenCalledTimes(2);
    expect(shapePose.mock.calls[0][1]).toBe(root);
    expect(shapePose.mock.calls[1][1]).toBe(root);
    expect(staticPose).not.toHaveBeenCalled();

    body.destroy();
    child.transform.position.x = 6;
    ray.origin.x = 8;
    expect(physics.raycast(ray)).toBe(true);
    expect(staticPose).toHaveBeenCalledExactlyOnceWith(box);
    expect(shapePose).toHaveBeenCalledTimes(3);
    expect(shapePose.mock.calls[2][1]).toBe(child);

    box.center.x = 3;
    ray.origin.x = 9;
    expect(physics.raycast(ray)).toBe(true);
    expect(staticPose).toHaveBeenCalledOnce();
    expect(shapePose).toHaveBeenCalledTimes(4);
  });

  it("resets the child pose when a collider gains its own RigidBody", () => {
    const outer = root.addComponent(RigidBody);
    const child = root.createChild();
    child.transform.position.x = 4;
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(4, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(outer);

    const inner = child.addComponent(RigidBody);
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(inner);
    ray.origin.x = 8;
    expect(physics.raycast(ray)).toBe(false);
  });

  it("changes the shape frame without updating geometry when an ancestor gains or loses a body", () => {
    const child = root.createChild();
    child.transform.position.x = 4;
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(4, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const geometry = vi.spyOn(box as any, "_syncGeometry");
    const pose = vi.spyOn(box as any, "_syncShapePose");
    const sync = vi.spyOn(box, "_sync");
    const body = root.addComponent(RigidBody);
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(body);
    expect(sync).toHaveBeenCalledOnce();
    body.destroy();
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(physics);
    expect(pose).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(geometry).not.toHaveBeenCalled();
  });

  it("only updates geometry when scaling a centered box on its own body", () => {
    root.addComponent(RigidBody);
    const box = root.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(1, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(false);
    const owner = vi.spyOn(box, "_updateAttachedBody");
    const pose = vi.spyOn(box, "_syncShapePose");
    const writePose = vi.spyOn(box._nativeShape!, "setLocalPose");
    root.transform.scale.x = 3;
    expect(physics.raycast(ray)).toBe(true);
    expect(owner).not.toHaveBeenCalled();
    expect(pose).toHaveBeenCalledTimes(1);
    expect(writePose).not.toHaveBeenCalled();
  });

  it.each([true, false])("merges owner, center and size changes in one sync (owner first=%s)", (ownerFirst) => {
    const box = root.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(5, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(false);
    const sync = vi.spyOn(box, "_sync");
    if (ownerFirst) root.addComponent(RigidBody);
    box.size.x = 4;
    box.center.x = 4;
    if (!ownerFirst) root.addComponent(RigidBody);

    expect(physics.raycast(ray)).toBe(true);
    expect(sync).toHaveBeenCalledOnce();
    expect(box._owner).toBe(root.getComponent(RigidBody));
    ray.origin.x = 0;
    expect(physics.raycast(ray)).toBe(false);
  });

  it("checks only the final world scale at sync and skips unchanged geometry", () => {
    const box = root.addComponent(BoxCollider);
    const transform = root.transform;
    const ray = new Ray(new Vector3(1, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(false);
    const scale = vi.spyOn(transform, "lossyWorldScale", "get");
    const writes = vi.spyOn(box["_nativeShape"]["_physX"], "_pxShapeSetBox");

    for (let i = 2; i <= 11; i++) transform.scale.x = i;
    expect(scale).not.toHaveBeenCalled();
    expect(physics.raycast(ray)).toBe(true);
    expect(scale).toHaveBeenCalledOnce();
    expect(writes).toHaveBeenCalledOnce();

    transform.scale.x = 1;
    transform.scale.x = 11;
    expect(physics.raycast(ray)).toBe(true);
    expect(scale).toHaveBeenCalledTimes(2);
    expect(writes).toHaveBeenCalledOnce();
  });

  it("ignores a detached plane when computing the mass of its kinematic owner", () => {
    const body = root.addComponent(RigidBody);
    body.isKinematic = true;
    const box = root.createChild().addComponent(BoxCollider);
    const plane = root.createChild().addComponent(PlaneCollider);
    update();
    expect(plane._owner).toBe(body);

    plane.center.x = NaN;
    box.center.x = 3;
    expect(body.centerOfMass.x).toBeCloseTo(3);
    expect(plane.attachedBody).toBe(body);
    expect(plane._owner).toBeNull();

    plane.center.x = 0;
    update();
    expect(plane._owner).toBe(body);
  });

  it("updates mass once per body and only when the final box dimensions change", () => {
    const body = root.addComponent(RigidBody);
    const a = root.createChild().addComponent(BoxCollider);
    const b = root.createChild().addComponent(BoxCollider);
    update();
    const writes = vi.spyOn(a["_nativeShape"]["_physX"], "_pxShapeSetBox");
    const mass = vi.spyOn(body._nativeActor!, "updateMassAndInertia");

    a.size.x = 2;
    a.entity.transform.scale.x = 0.5;
    b.entity.transform.scale.x = -1;
    update();
    expect(writes).not.toHaveBeenCalled();
    expect(mass).not.toHaveBeenCalled();

    a.size.x = 4;
    b.entity.transform.scale.x = 2;
    update();
    expect(writes).toHaveBeenCalledTimes(2);
    expect(mass).toHaveBeenCalledOnce();
  });

  it("only specifies a change type when isTrigger changes", () => {
    const body = root.addComponent(RigidBody);
    const box = root.createChild().addComponent(BoxCollider);
    update();
    const changed = vi.spyOn(body, "_onShapeChanged");
    box.size.x = 2;
    box.center.y = 1;
    update();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed.mock.calls.every(([collider, type]) => collider === box && type === undefined)).toBe(true);

    box.isTrigger = true;
    expect(changed).toHaveBeenLastCalledWith(box, ShapeModifyFlags.IsTrigger);
  });

  it("updates mass on trigger transitions but ignores geometry and pose edits while triggering", () => {
    const body = root.addComponent(RigidBody);
    root.addComponent(BoxCollider);
    const box = root.createChild().addComponent(BoxCollider);
    box.center.x = 2;
    update();
    expect(body.centerOfMass.x).toBeCloseTo(1);
    const mass = vi.spyOn(body._nativeActor!, "updateMassAndInertia");

    box.isTrigger = true;
    update();
    expect(body.centerOfMass.x).toBeCloseTo(0);
    expect(mass).toHaveBeenCalledOnce();

    box.size.x = 2;
    box.center.x = 6;
    update();
    expect(mass).toHaveBeenCalledOnce();

    box.isTrigger = false;
    update();
    expect(body.centerOfMass.x).toBeCloseTo(4);
    expect(mass).toHaveBeenCalledTimes(2);
  });

  it("keeps a static actor in place and mirrors its center on a scale sign flip", () => {
    const box = root.addComponent(BoxCollider);
    box.center.x = 2;
    const ray = new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const owner = vi.spyOn(box, "_updateAttachedBody");
    const actorPose = vi.spyOn(box._staticActor!, "setWorldTransform");
    const geometry = vi.spyOn(box["_nativeShape"]["_physX"], "_pxShapeSetBox");
    root.transform.scale.x = -1;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = -2;
    expect(physics.raycast(ray)).toBe(true);
    expect(owner).not.toHaveBeenCalled();
    expect(actorPose).not.toHaveBeenCalled();
    expect(geometry).not.toHaveBeenCalled();
  });

  it("follows the changed parent path even when the nearest RigidBody initially stays the same", () => {
    const a = root.createChild("a");
    const b = root.createChild("b");
    const bodyA = a.addComponent(RigidBody);
    const bodyB = b.addComponent(RigidBody);
    const left = a.createChild("left");
    const right = a.createChild("right");
    const group = left.createChild("group");
    const box = group.createChild("box").addComponent(BoxCollider);
    update();
    expect(box._owner).toBe(bodyA);
    const find = vi.spyOn(box, "_updateAttachedBody");

    right.addChild(group);
    update();
    expect(box._owner).toBe(bodyA);
    expect(find).toHaveBeenCalledOnce();

    // Neither the old branch, children of a watched entity, nor the body's own parent affect ownership.
    b.addChild(left);
    group.createChild("sibling");
    root.createChild("wrapper").addChild(a);
    update();
    expect(find).toHaveBeenCalledOnce();

    b.addChild(right);
    expect(box.attachedBody).toBe(bodyB);
    update();
    expect(box._owner).toBe(bodyB);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("refreshes the ownership path immediately and batches transform edits until sync", () => {
    const branch = root.createChild("branch");
    const child = branch.createChild("child");
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(5.5, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(false);

    const find = vi.spyOn(box, "_updateAttachedBody");
    const sync = vi.spyOn(box, "_sync");
    const body = branch.addComponent(RigidBody);
    expect(box["_ownershipPath"]).toHaveLength(2);
    expect(box["_ownershipPath"]![1]).toBe(branch);
    child.transform.position.x = 4;
    child.transform.scale.x = 4;
    expect(find).toHaveBeenCalledOnce();
    expect(sync).not.toHaveBeenCalled();
    expect(physics.raycast(ray)).toBe(true);
    expect(box._owner).toBe(body);
    expect(find).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledOnce();

    body.destroy();
    expect(box["_ownershipPath"]).toHaveLength(3);
    child.transform.scale.x = 1;
    expect(physics.raycast(ray)).toBe(false);
    expect(box._owner).toBe(physics);
    expect(find).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it("transfers a child shape when an intermediate RigidBody is added and removed", () => {
    const outer = root.addComponent(RigidBody);
    const middle = root.createChild("middle");
    const box = middle.createChild("box").addComponent(BoxCollider);
    update();
    expect(box._owner).toBe(outer);

    const inner = middle.addComponent(RigidBody);
    expect(box.attachedBody).toBe(inner);
    expect(box._owner).toBe(outer);
    expect(outer["_ownedColliders"]).toContain(box);
    update();
    expect(box._owner).toBe(inner);
    expect(inner["_ownedColliders"]).toContain(box);
    expect(outer["_ownedColliders"]).not.toContain(box);

    inner.destroy();
    expect(box.attachedBody).toBe(outer);
    expect(box._owner).toBeNull();
    update();
    expect(box._owner).toBe(outer);
    expect(outer["_ownedColliders"]).toContain(box);
  });

  it("notifies colliders on the ownership path without searching unrelated descendants", () => {
    const branch = root.createChild("branch");
    const empty = branch.createChild("unrelated");
    const box = branch.createChild("pivot").createChild("box").addComponent(BoxCollider);
    const nested = branch.createChild("nested");
    const nestedBody = nested.addComponent(RigidBody);
    const nestedBox = nested.createChild("nested-box").addComponent(BoxCollider);
    nested.transform.position.x = 10;
    update();

    const unrelated = vi.spyOn(empty, "getComponent");
    const nestedLookup = vi.spyOn(nestedBox, "_updateAttachedBody");
    const body = branch.addComponent(RigidBody);
    update();
    expect(box._owner).toBe(body);
    const sync = vi.spyOn(box, "_sync");
    body.enabled = false;
    update();
    expect(box._owner).toBe(body);
    body.enabled = true;
    update();
    expect(sync).not.toHaveBeenCalled();

    body.destroy();
    update();
    expect(box._owner).toBe(physics);
    expect(nestedBox._owner).toBe(nestedBody);
    expect(nestedLookup).not.toHaveBeenCalled();
    expect(unrelated).not.toHaveBeenCalledWith(RigidBody);
  });

  it("checks dynamic body support only for rigid bodies and skips pose-only edits after attachment", () => {
    const child = root.createChild();
    const plane = child.addComponent(PlaneCollider);
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    const supportsDynamicBody = vi.spyOn(plane, "_supportsDynamicBody");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(true);
    expect(supportsDynamicBody).not.toHaveBeenCalled();

    const body = root.addComponent(RigidBody);
    // The existing plane cannot be attached even temporarily to a dynamic actor.
    expect(supportsDynamicBody).not.toHaveBeenCalled();
    expect(plane._owner).toBe(physics);
    const bodyCheck = vi.spyOn(body, "_canAttachShape");
    expect(physics.raycast(ray)).toBe(false);
    expect(bodyCheck).toHaveBeenCalledExactlyOnceWith(plane);
    const syncGeometry = vi.spyOn(plane as any, "_syncGeometry");
    child.transform.position.y = 1;
    expect(physics.raycast(ray)).toBe(false);
    expect(bodyCheck).toHaveBeenCalledOnce();
    expect(errors).toHaveBeenCalledOnce();

    body.isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    expect(bodyCheck).toHaveBeenCalledTimes(2);
    expect(syncGeometry).not.toHaveBeenCalled();
    bodyCheck.mockClear();
    child.transform.position.y = 2;
    expect(physics.raycast(ray)).toBe(true);
    expect(bodyCheck).not.toHaveBeenCalled();
  });

  it("reports rejection once per owner and restores the shape on a compatible owner", () => {
    const first = root.createChild("first").addComponent(RigidBody);
    const second = root.createChild("second").addComponent(RigidBody);
    const child = first.entity.createChild("plane");
    const plane = child.addComponent(PlaneCollider);
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(first._canAttachShape(plane)).toBe(false);
    expect(errors).not.toHaveBeenCalled();
    expect(physics.raycast(ray)).toBe(false);
    first.isKinematic = true;
    first.isKinematic = false;
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    first.entity.createChild("another branch").addChild(child);
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledOnce();

    second.entity.addChild(child);
    expect(physics.raycast(ray)).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
    root.addChild(child);
    expect(physics.raycast(ray)).toBe(true);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("restores an excluded plane when the rejecting ancestor body changes or is removed", () => {
    const ancestor = root.createChild("owner");
    const plane = ancestor.createChild("pivot").createChild("plane").addComponent(PlaneCollider);
    const ray = new Ray(new Vector3(0, 2, 0), new Vector3(0, -1, 0));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(physics.raycast(ray)).toBe(true);
    const body = ancestor.addComponent(RigidBody);
    const attachNative = vi.spyOn(body, "_addShape");
    const removeShape = vi.spyOn(body._nativeActor!, "removeShape");
    expect(physics.raycast(ray)).toBe(false);
    expect(plane.attachedBody).toBe(body);
    expect(plane._owner).toBeNull();
    expect(body["_ownedColliders"]).toHaveLength(0);
    const find = vi.spyOn(plane, "_updateAttachedBody");
    expect(attachNative).not.toHaveBeenCalled();
    expect(removeShape).not.toHaveBeenCalled();
    body.isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    expect(plane._owner).toBe(body);
    expect(body["_ownedColliders"]).toContain(plane);
    body.isKinematic = false;
    expect(body["_ownedColliders"]).toHaveLength(0);
    expect(physics.raycast(ray)).toBe(false);
    expect(plane.attachedBody).toBe(body);
    expect(plane._owner).toBeNull();
    expect(find).not.toHaveBeenCalled();
    expect(attachNative).toHaveBeenCalledOnce();
    expect(removeShape).toHaveBeenCalledOnce();
    body.destroy();
    expect(plane._owner).toBeNull();
    expect(physics.raycast(ray)).toBe(true);
    expect(plane._owner).toBe(physics);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("only tracks attached shapes through replacement and motion changes", () => {
    const body = root.addComponent(RigidBody);
    body.isKinematic = true;
    const first = root.addComponent(PlaneCollider);
    const capsule = root.createChild().addComponent(CapsuleCollider);
    const second = root.createChild().addComponent(PlaneCollider);
    const colliders = body["_ownedColliders"];
    expect(colliders).toHaveLength(0);
    update();
    expect(colliders).toHaveLength(3);
    const shape = capsule._nativeShape;
    capsule.height = capsule.radius * 2;
    update();
    expect(capsule._nativeShape).not.toBe(shape);
    expect(colliders).toHaveLength(3);

    body.isKinematic = false;
    expect(colliders).toHaveLength(1);
    expect(colliders[0]).toBe(capsule);
    expect(capsule._ownerIndex).toBe(0);
    expect(first._owner).toBeNull();
    expect(second._owner).toBeNull();
    body.isKinematic = true;
    update();
    expect(colliders).toHaveLength(3);
    expect(colliders).toContain(first);
    expect(colliders).toContain(second);
  });

  it("moves a rejected plane's listeners to the new body and releases them on disable", () => {
    const a = root.createChild().addComponent(RigidBody);
    const b = root.createChild().addComponent(RigidBody);
    const branch = a.entity.createChild();
    const plane = branch.createChild().addComponent(PlaneCollider);
    vi.spyOn(console, "error").mockImplementation(() => {});
    update();
    b.entity.addChild(branch);
    update();
    expect(a["_ownedColliders"]).toHaveLength(0);
    expect(b["_ownedColliders"]).toHaveLength(0);
    const sync = vi.spyOn(plane, "_sync");
    a.isKinematic = true;
    a.destroy();
    update();
    expect(sync).not.toHaveBeenCalled();
    b.isKinematic = true;
    update();
    expect(plane._owner).toBe(b);
    expect(sync).toHaveBeenCalledOnce();

    plane.enabled = false;
    b.isKinematic = false;
    b.destroy();
    update();
    expect(sync).toHaveBeenCalledOnce();
    expect(plane._owner).toBeNull();
    plane.enabled = true;
    update();
    expect(plane._owner).toBe(physics);
  });

  it("shares one ancestor listener until the last collider leaves the branch", () => {
    const branch = root.createChild("branch");
    const register = vi.spyOn(branch, "_registerModifyListener");
    const unregister = vi.spyOn(branch, "_unRegisterModifyListener");
    const first = branch.createChild("first").addComponent(BoxCollider);
    update();
    const clone = first.entity.clone();
    branch.addChild(clone);
    const second = clone.getComponent(BoxCollider)!;
    expect(second._owner).toBeNull();
    expect(second._ownerIndex).toBe(-1);
    update();
    expect(second._owner).toBe(physics);
    expect(register).toHaveBeenCalledOnce();

    const owner = root.createChild("owner");
    const body = owner.addComponent(RigidBody);
    owner.addChild(branch);
    expect(first.attachedBody).toBe(body);
    expect(second.attachedBody).toBe(body);
    expect(second._owner).toBe(physics);

    first.destroy();
    expect(second._ownerIndex).toBe(0);
    expect(unregister).not.toHaveBeenCalled();
    update();
    expect(second._owner).toBe(body);

    root.addChild(branch);
    expect(second.attachedBody).toBeNull();
    update();
    expect(second._owner).toBe(physics);
    expect(register).toHaveBeenCalledOnce();
    second.destroy();
    expect(unregister).toHaveBeenCalledOnce();
  });

  it("tracks parent changes up to a static root and releases listeners while disabled", () => {
    const branch = engine.sceneManager.activeScene.createRootEntity("branch");
    const box = branch.createChild("child").addComponent(BoxCollider);
    const body = root.addComponent(RigidBody);
    try {
      update();
      const find = vi.spyOn(box, "_updateAttachedBody");
      branch.transform.setScale(2, 1, 1);
      update();
      expect(find).not.toHaveBeenCalled();
      root.addChild(branch);
      update();
      expect(box._owner).toBe(body);
      expect(find).toHaveBeenCalledOnce();

      const unregister = vi.spyOn(branch, "_unRegisterModifyListener");
      box.enabled = false;
      expect(unregister).toHaveBeenCalledOnce();
      root.scene!.addRootEntity(branch);
      box.enabled = true;
      update();
      expect(box._owner).toBe(physics);
      root.addChild(branch);
      update();
      expect(box._owner).toBe(body);
    } finally {
      branch.destroy();
    }
  });

  it("updates ownership and raycasts without resubmitting an unchanged shape scale", () => {
    const shapeEntity = root.createChild();
    shapeEntity.transform.setPosition(2, 0, 0);
    shapeEntity.transform.setScale(2, 1, 1);
    const box = shapeEntity.addComponent(BoxCollider);
    const hit = new HitResult();
    const ray = new Ray(new Vector3(2.75, 4, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);
    const geometryWrites = vi.spyOn(box["_nativeShape"]["_physX"], "_pxShapeSetBox");

    const bodyEntity = root.createChild();
    bodyEntity.transform.setPosition(10, 0, 0);
    const body = bodyEntity.addComponent(RigidBody);
    body.isKinematic = true;
    bodyEntity.addChild(shapeEntity);
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x += 10;
    expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);
    expect(box.attachedBody).toBe(body);
    expect(geometryWrites).not.toHaveBeenCalled();
  });

  it("keeps Box geometry and mass unchanged when a UITransform only rotates", () => {
    const parent = root.createChild();
    parent.addComponent(UITransform);
    const entity = parent.createChild();
    const transform = entity.transform;
    const box = entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    const ray = new Ray(new Vector3(0, 0, -3), new Vector3(0, 0, 1));
    expect(physics.raycast(ray, 5)).toBe(true);
    const inertia = body.inertiaTensor.x;
    const shape = box["_nativeShape"]!;
    const geometryWrites = vi.spyOn(shape["_physX"], "_pxShapeSetBox");
    const massRebuilds = vi.spyOn(body._nativeActor!, "updateMassAndInertia");

    for (let degrees = 1; degrees <= 20; degrees++) {
      transform.setRotation(0, 0, degrees);
      expect(physics.raycast(ray, 5)).toBe(true);
    }

    expect(body.inertiaTensor.x).toBe(inertia);
    expect(box["_nativeShape"]).toBe(shape);
    expect(geometryWrites).not.toHaveBeenCalled();
    expect(massRebuilds).not.toHaveBeenCalled();
    box.size.set(2, 2, 2);
    expect(body.inertiaTensor.x).toBeGreaterThan(inertia);
    expect(massRebuilds).toHaveBeenCalledTimes(1);
  });

  describe.each([
    { name: "BoxCollider", Type: BoxCollider },
    { name: "SphereCollider", Type: SphereCollider },
    { name: "CapsuleCollider", Type: CapsuleCollider },
    { name: "PlaneCollider", Type: PlaneCollider }
  ])("$name shared properties", ({ Type }) => {
    it("stores center, contact offset and material before and after synchronization", () => {
      const collider = root.createChild("geometry").addComponent(Type);
      const center = new Vector3(1, 2, -1);
      collider.center = center;
      collider.contactOffset = 0.3;
      expectRejectedValues(collider, "contactOffset", [0]);
      const material = new PhysicsMaterial(engine);
      collider.material = material;
      physics.overlapSphereAll(new Vector3(0, 10, 0), 0.1);

      expectPoint(collider.center, 1, 2, -1);
      expect(collider.center).not.toBe(center);
      expect(collider.material).toBe(material);
      expect(collider.contactOffset).toBe(0.3);

      collider.contactOffset = 2.7;
      expect(collider.contactOffset).toBe(2.7);
      expectRejectedValues(collider, "contactOffset", [0, -2, 2 ** -127, 1e39, NaN, Infinity, -Infinity]);
      collider.material = null;
      expect(collider.material).toBeNull();
    });
  });

  it.each([0, -1, NaN, Layer.Everything])("rejects invalid collision layer %s and keeps query filtering", (value) => {
    const box = root.addComponent(BoxCollider);
    box.collisionLayer = Layer.Layer4;
    expect(physics.overlapSphereAll(new Vector3(), 0.1, Layer.Layer4)[0]).toBe(box);
    expect(() => (box.collisionLayer = value)).toThrow();
    expect(box.collisionLayer).toBe(Layer.Layer4);
    expect(physics.overlapSphereAll(new Vector3(), 0.1, Layer.Layer4)[0]).toBe(box);
    expect(physics.overlapSphereAll(new Vector3(), 0.1, Layer.Layer0)).toHaveLength(0);
  });

  it("applies contactOffset changes to collision detection", () => {
    const box = root.createChild("box").addComponent(BoxCollider);
    const probe = root.createChild("probe");
    probe.transform.setPosition(1.2, 0, 0);
    probe.addComponent(BoxCollider);
    probe.addComponent(RigidBody).useGravity = false;
    const recorder = probe.addComponent(CollisionRecorder);
    update();
    expect(recorder.onCollisionEnter).not.toHaveBeenCalled();

    box.contactOffset = 0.3;
    update();
    expect(recorder.onCollisionEnter).toHaveBeenCalledTimes(1);

    expectRejectedValues(box, "contactOffset", [0]);
    update();
    expect(recorder.onCollisionExit).not.toHaveBeenCalled();

    box.contactOffset = 2 ** -126;
    update();
    expect(recorder.onCollisionExit).toHaveBeenCalledTimes(1);
  });

  it("updates box size through assignment and vector mutation", () => {
    const box = root.addComponent(BoxCollider);
    const closest = new Vector3();
    box.size = new Vector3(2, 4, 6);
    expect(box.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(4);
    expectPoint(closest, 1, 0, 0);
    const geometryWrites = vi.spyOn(box["_nativeShape"]["_physX"], "_pxShapeSetBox");
    root.transform.setScale(2, 1, 1);
    box.size.set(4, 2, 2);
    expect(box.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(1);
    expectPoint(closest, 4, 0, 0);
    expect(geometryWrites).toHaveBeenCalledTimes(1);
  });

  it("updates only the radius of the existing sphere at a fixed scale", () => {
    const sphere = root.addComponent(SphereCollider);
    const ray = new Ray(new Vector3(1, 4, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(false);
    const shape = sphere["_nativeShape"]!;
    const writes = vi.spyOn(shape["_physX"], "_pxShapeSetSphere");
    const pose = vi.spyOn(sphere as any, "_syncShapePose");

    sphere.radius = 0.75;
    sphere.radius = 2;
    expect(physics.raycast(ray)).toBe(true);
    expect(sphere["_nativeShape"]).toBe(shape);
    expect(writes).toHaveBeenCalledOnce();
    expect(pose).not.toHaveBeenCalled();
  });

  it("applies size and scale edits made while a retained box is disabled", () => {
    const box = root.addComponent(BoxCollider);
    const closest = new Vector3();
    const point = new Vector3(10, 0, 0);
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(9.5);
    const writes = vi.spyOn(box["_nativeShape"]!["_physX"], "_pxShapeSetBox");

    box.enabled = false;
    root.transform.scale.x = 2;
    box.enabled = true;
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(9);
    box.enabled = false;
    box.size.x = 3;
    box.enabled = true;
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(7);
    expect(writes).toHaveBeenCalledTimes(2);
  });

  it("updates sphere radius before and after synchronization", () => {
    const sphere = root.addComponent(SphereCollider);
    const closest = new Vector3();
    sphere.radius = 0.5;
    expect(sphere.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(4.5);
    const geometryWrites = vi.spyOn(sphere["_nativeShape"]["_physX"], "_pxShapeSetSphere");
    root.transform.setScale(2, 1, 1);
    sphere.radius = 2;
    expect(sphere.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(1);
    expectPoint(closest, 4, 0, 0);
    expect(geometryWrites).toHaveBeenCalledTimes(1);
  });

  it.each([CapsuleColliderDirection.X, CapsuleColliderDirection.Y, CapsuleColliderDirection.Z])(
    "updates capsule radius, total height and direction %s",
    (direction) => {
      const capsule = root.addComponent(CapsuleCollider);
      capsule.radius = 0.5;
      capsule.height = 3;
      const axis = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)][direction];
      const closest = new Vector3();
      const point = axis.clone().scale(5);
      capsule.direction = direction;
      expect(capsule.getClosestPoint(point, closest)).toBeCloseTo(3.5);
      expectPoint(closest, axis.x * 1.5, axis.y * 1.5, axis.z * 1.5);

      capsule.radius = 1;
      capsule.height = 6;
      expect(capsule.getClosestPoint(point, closest)).toBeCloseTo(2);
      capsule.direction = (direction + 1) % 3;
      expect(capsule.getClosestPoint(point, closest)).toBeCloseTo(4);
      expectPoint(closest, axis.x, axis.y, axis.z);
    }
  );

  it("queries a new capsule along its default Y axis before the first physics step", () => {
    const capsule = root.addComponent(CapsuleCollider);
    capsule.radius = 0.25;
    capsule.height = 4;
    const ray = new Ray(new Vector3(-3, 1, 0), new Vector3(1, 0, 0));
    const hit = new HitResult();
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.collider).toBe(capsule);
    expect(hit.distance).toBeCloseTo(2.75);
  });

  it("rejects invalid CapsuleCollider directions before queueing geometry sync", () => {
    const capsule = root.createChild("invalid-dir-capsule").addComponent(CapsuleCollider);
    const box = root.createChild("healthy-box").addComponent(BoxCollider);
    box.entity.transform.setPosition(10, 0, 0);
    capsule.direction = CapsuleColliderDirection.Z;

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const invalid of ["Y", 99, NaN]) {
      (capsule as any).direction = invalid;
    }
    expect(error).toHaveBeenCalledTimes(3);

    expect(capsule.direction).toBe(CapsuleColliderDirection.Z);
    const closest = new Vector3();
    expect(box.getClosestPoint(new Vector3(12, 0, 0), closest)).toBeCloseTo(1.5);
    expectPoint(closest, 10.5, 0, 0);
  });

  it("applies plane center and entity rotation to raycasts", () => {
    const plane = root.addComponent(PlaneCollider);
    const hit = new HitResult();
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.collider).toBe(plane);
    expect(hit.distance).toBeCloseTo(5);
    expectPoint(hit.normal, 0, 1, 0);
    plane.center = new Vector3(0, 2, 0);
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(3);
    root.transform.setRotation(0, 0, -90);
    ray.origin.set(5, 3, 0);
    ray.direction.set(-1, 0, 0);
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.collider).toBe(plane);
    expect(hit.distance).toBeCloseTo(3);

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const closest = new Vector3(9, 8, 7);
    expect(plane.getClosestPoint(new Vector3(), closest)).toBe(-1);
    expect(errors).toHaveBeenCalledOnce();
    expectPoint(closest, 9, 8, 7);
  });

  it("finds the closest point on a scaled and rotated box, including points inside", () => {
    const box = root.addComponent(BoxCollider);
    box.size.set(2, 4, 6);
    box.center.set(1, 2, 3);
    root.transform.setPosition(10, 20, 30);
    root.transform.setScale(2, 3, 4);
    root.transform.setRotation(0, 90, 0);
    // Scaled center (2,6,12), rotated by the Entity, gives world center (22,26,28).
    // Box half extents (2,6,12) become (12,6,2) in world space.
    const closest = new Vector3();
    expect(box.getClosestPoint(new Vector3(40, 26, 28), closest)).toBeCloseTo(6);
    expectPoint(closest, 34, 26, 28);
    expect(box.getClosestPoint(new Vector3(22, 27, 28), closest)).toBe(0);
    expectPoint(closest, 22, 27, 28);

    root.transform.setScale(1, 1, 1);
    root.transform.setRotation(0, 0, 0);
    expect(box.getClosestPoint(new Vector3(11, 22, 33), closest)).toBe(0);
    expectPoint(closest, 11, 22, 33);
  });

  it("uses the largest absolute world scale for the sphere and signed scale for its center", () => {
    const sphere = root.addComponent(SphereCollider);
    sphere.radius = 2;
    sphere.center.set(1, 2, 3);
    root.transform.setPosition(10, 20, 30);
    root.transform.setScale(-2, 3, 4);
    root.transform.setRotation(0, 90, 0);
    const closest = new Vector3();
    expect(sphere.getClosestPoint(new Vector3(40, 26, 32), closest)).toBeCloseTo(10);
    expectPoint(closest, 30, 26, 32);
    expect(sphere.getClosestPoint(new Vector3(22, 26, 32), closest)).toBe(0);
    expectPoint(closest, 22, 26, 32);
  });

  it.each([CapsuleColliderDirection.X, CapsuleColliderDirection.Y, CapsuleColliderDirection.Z])(
    "scales capsule total height along direction %s and radius across it",
    (direction) => {
      const capsule = root.addComponent(CapsuleCollider);
      capsule.direction = direction;
      capsule.radius = 0.5;
      capsule.height = 3;
      root.transform.setScale(2, 3, 4);
      const scales = [2, 3, 4];
      const radius = 0.5 * Math.max(scales[(direction + 1) % 3], scales[(direction + 2) % 3]);
      const halfTotal = Math.max(3 * scales[direction] * 0.5, radius);
      const axis = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)][direction];
      const closest = new Vector3();
      expect(capsule.getClosestPoint(axis.clone().scale(10), closest)).toBeCloseTo(10 - halfTotal);
      expectPoint(closest, axis.x * halfTotal, axis.y * halfTotal, axis.z * halfTotal);
      expect(capsule.getClosestPoint(new Vector3(), closest)).toBe(0);
      expectPoint(closest, 0, 0, 0);
    }
  );

  it.each(["enabled", "active"])("returns -1 while %s is false and resumes after re-entry", (state) => {
    const box = root.addComponent(BoxCollider);
    const point = new Vector3(2, 0, 0);
    const closest = new Vector3();
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(1.5);
    if (state === "enabled") box.enabled = false;
    else root.isActive = false;
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    closest.set(9, 8, 7);
    expect(box.getClosestPoint(point, closest)).toBe(-1);
    expectPoint(closest, 9, 8, 7);
    expect(warnings).not.toHaveBeenCalled();
    if (state === "enabled") box.enabled = true;
    else root.isActive = true;
    box.size.set(2, 2, 2);
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(1);
  });

  it.each([
    { name: "BoxCollider", Type: BoxCollider },
    { name: "SphereCollider", Type: SphereCollider },
    { name: "CapsuleCollider", Type: CapsuleCollider }
  ])("clones independent $name geometry", ({ Type }) => {
    const source = root.createChild("source");
    const collider = source.addComponent(Type);
    collider.center.set(1, 2, 3);
    if (collider instanceof BoxCollider) collider.size.set(2, 3, 4);
    else collider.radius = 2;
    if (collider instanceof CapsuleCollider) {
      collider.height = 7;
      collider.direction = CapsuleColliderDirection.Z;
    }
    const clone = source.clone();
    root.addChild(clone);
    clone.transform.setPosition(20, 0, 0);
    const copy = clone.getComponent(Type);
    expect(copy).not.toBe(collider);
    expect(copy.center).not.toBe(collider.center);
    expectPoint(copy.center, 1, 2, 3);
    const closest = new Vector3();
    const originalDistance = collider.getClosestPoint(new Vector3(10, 2, 3), closest);
    expect(copy.getClosestPoint(new Vector3(30, 2, 3), closest)).toBeCloseTo(originalDistance);
    if (copy instanceof BoxCollider) copy.size.set(9, 9, 9);
    else {
      if (copy instanceof CapsuleCollider) copy.height = 11;
      copy.radius = 4;
    }
    expect(copy.getClosestPoint(new Vector3(30, 2, 3), closest)).toBeLessThan(originalDistance);
    expect(collider.getClosestPoint(new Vector3(10, 2, 3), closest)).toBeCloseTo(originalDistance);
    clone.destroy();
    expect(collider.getClosestPoint(new Vector3(10, 2, 3), closest)).toBeCloseTo(originalDistance);
  });

  it.each(["isKinematic", "isTrigger"])("keeps a continuous trigger overlap when %s changes", (flag) => {
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(physics.fixedTimeStep);
    const zone = root.createChild("zone");
    zone.addComponent(BoxCollider).isTrigger = true;
    const probe = root.createChild("probe");
    const body = probe.addComponent(RigidBody);
    const collider = probe.addComponent(BoxCollider);
    const events: string[] = [];
    zone.addComponent(
      class extends Script {
        override onTriggerEnter(other: Collider): void {
          events.push(other.enabled ? "enter" : "enter-disabled");
        }
        override onTriggerStay(): void {
          events.push("stay");
        }
        override onTriggerExit(other: Collider): void {
          events.push("exit");
          other.enabled = false;
        }
      }
    );

    const step = (): string[] => {
      engine.update();
      return events.splice(0);
    };
    expect(step()).toEqual(["enter"]);
    for (const value of [true, false]) {
      if (flag === "isKinematic") body.isKinematic = value;
      else collider.isTrigger = value;
      expect(step()).toEqual(["stay"]);
    }
    probe.transform.setPosition(5, 0, 0);
    expect(step()).toEqual(["exit"]);
    expect(collider.enabled).toBe(false);
    expect(step()).toEqual([]);
  });

  it("starts a new trigger overlap when adding or removing the other collider's RigidBody", () => {
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(physics.fixedTimeStep);
    const volume = root.createChild("volume");
    volume.addComponent(BoxCollider);
    const probe = root.createChild("probe");
    const sphere = probe.addComponent(SphereCollider);
    sphere.isTrigger = true;
    probe.addComponent(RigidBody).isKinematic = true;
    const recorder = probe.addComponent(CollisionRecorder);
    engine.update();
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();

    const body = volume.addComponent(RigidBody);
    body.useGravity = false;
    engine.update();
    expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(2);
    expect(recorder.onTriggerExit).not.toHaveBeenCalled();

    body.destroy();
    engine.update();
    expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(3);
    expect(recorder.onTriggerExit).not.toHaveBeenCalled();

    probe.transform.setPosition(10, 0, 0);
    engine.update();
    expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
    expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(3);
  });

  it("returns no closest point while the owning RigidBody is disabled", () => {
    const entity = root.createChild("body box");
    const box = entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    update();
    const closest = new Vector3();
    expect(box.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(4.5);
    body.enabled = false;
    expect(box.getClosestPoint(new Vector3(5, 0, 0), closest)).toBe(-1);
    body.enabled = true;
    update();
    expect(box.getClosestPoint(new Vector3(5, 0, 0), closest)).toBeCloseTo(4.5);
  });

  it("skips compound pose work on write-back but immediately applies child and ancestor edits", () => {
    const body = root.addComponent(RigidBody);
    body.linearVelocity.x = 6;
    const bracket = root.createChild();
    const child = bracket.createChild();
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(-10, 0, 0), new Vector3(1, 0, 0));
    const hit = new HitResult();
    update();
    const pose = vi.spyOn(box as any, "_syncShapePose");
    update();
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(9.7);
    expect(pose).not.toHaveBeenCalled();

    child.transform.position.x = 2;
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(11.7);
    bracket.transform.position.x = 4;
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(15.7);
    bracket.transform.rotation.y = 180;
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.distance).toBeCloseTo(11.7);
  });

  it("reattaches a plane after moving from a rejected body back to a kinematic body", () => {
    const owner = root.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const other = root.createChild();
    other.addComponent(RigidBody);
    const plane = owner.createChild();
    plane.addComponent(PlaneCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const matrix = vi.spyOn(plane.transform, "worldMatrix", "get");
    other.addChild(plane);
    expect(physics.raycast(ray)).toBe(false);
    expect(error).toHaveBeenCalledOnce();
    expect(matrix).not.toHaveBeenCalled();
    owner.addChild(plane);
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each([1, 3])("keeps %i ancestor subscriptions across scale and rotation changes", (depth) => {
    root.addComponent(RigidBody).isKinematic = true;
    let parent = root;
    const ancestors: Entity[] = [];
    for (let i = 0; i < depth; i++) {
      parent = parent.createChild();
      ancestors.push(parent);
    }
    const child = parent.createChild();
    const localMatrix = new Matrix();
    Matrix.translation(new Vector3(2, 0, 0), localMatrix);
    child.transform.localMatrix = localMatrix;
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(2, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const changes = ancestors.flatMap((node) => [
      vi.spyOn(node._localMatrixUpdateFlagManager!, "addListener"),
      vi.spyOn(node._localMatrixUpdateFlagManager!, "removeListener")
    ]);
    // Renderers read the world matrix before the next turn.
    expect(child.transform.worldMatrix.elements[12]).toBe(2);
    const matrix = vi.spyOn(child.transform, "worldMatrix", "get");
    const lookup = vi.spyOn(box, "_updateAttachedBody");
    const pose = vi.spyOn(box as any, "_syncShapePose");
    root.transform.rotation.y = 180;
    ray.origin.x = -2;
    expect(physics.raycast(ray)).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(pose).not.toHaveBeenCalled();
    expect(matrix).not.toHaveBeenCalled();
    root.transform.scale.x = 4;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = -8;
    expect(physics.raycast(ray)).toBe(true);
    for (const change of changes) expect(change).not.toHaveBeenCalled();
  });

  it("keeps the box center in place when a rotated ancestor becomes its rigid body", () => {
    root.transform.setScale(2, 1, 1);
    const arm = root.createChild();
    arm.transform.rotation.z = 45;
    const child = arm.createChild();
    child.transform.rotation.z = -45;
    child.transform.worldPosition = new Vector3(4, 2, 0);
    child.addComponent(BoxCollider).size.set(0.2, 0.2, 0.2);
    const ray = new Ray(new Vector3(4, 2, 5), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);

    arm.addComponent(RigidBody).isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    ray.origin.set(3, 3, 5);
    expect(physics.raycast(ray)).toBe(false);
  });

  it.each(["body", "ancestor"])("keeps the box center when binding after a sheared %s moves", (source) => {
    const node = root.createChild();
    node.transform.localMatrix = new Matrix(5, 0, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    node.transform.position.x = 1;
    const owner = source === "body" ? node : node.createChild();
    const box = owner.addComponent(BoxCollider);
    box.size.set(0.05, 0.05, 0.05);
    box.center.y = 10;
    const center = new Vector3();
    Vector3.transformToVec3(box.center, owner.transform.worldMatrix, center);
    const ray = new Ray(new Vector3(center.x, center.y, 5), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    owner.addComponent(RigidBody).isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each(["body", "ancestor"])("recovers the center after binding with a zero rotation on the %s", (source) => {
    const node = root.createChild();
    node.transform.rotationQuaternion.set(0, 0, 0, 0);
    const owner = source === "body" ? node : node.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const box = owner.addComponent(BoxCollider);
    box.center.x = 2;
    node.transform.rotationQuaternion.identity();
    expect(physics.raycast(new Ray(new Vector3(2, 0, 5), new Vector3(0, 0, -1)))).toBe(true);
  });

  it.each(["body", "child"])("keeps the sheared box edge on the %s after restoring scale", (location) => {
    const owner = root.createChild();
    const node = location === "body" ? owner : owner.createChild();
    node.transform.localMatrix = new Matrix(5, 0, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    node.addComponent(BoxCollider);
    const rotation = node.transform.worldRotationQuaternion.clone().normalize();
    const ray = new Ray(new Vector3(2.44, 0, 8).transformByQuat(rotation), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    const body = owner.addComponent(RigidBody);
    body.isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    root.transform.scale.x = 2;
    root.transform.scale.x = 1;
    expect(physics.raycast(ray)).toBe(true);
    body.destroy();
    expect(physics.raycast(ray)).toBe(true);
  });

  it("keeps a box's width when a sheared parent turns and only the depth is edited", () => {
    root.transform.localMatrix = new Matrix(4, 3, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    const owner = root.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const box = owner.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(2.25, 0, 5), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(false);
    root.transform.rotation.z = 90;
    box.size.z = 2;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = 1.99;
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each(["body", "ancestor"])("uses the current matrix when rescaling a moved, sheared %s", (source) => {
    const node = root.createChild();
    node.transform.localMatrix = new Matrix(5, 0, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    const owner = source === "body" ? node : node.createChild();
    const body = owner.addComponent(RigidBody);
    body.isKinematic = true;
    const box = owner.addComponent(BoxCollider);
    box.size.set(0.05, 0.05, 0.05);
    box.center.y = 1;
    const ray = new Ray(new Vector3(3, 4, 10), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    if (source === "body") body.move(new Vector3(1, 0, 0));
    else node.transform.position.x = 1;
    update();
    ray.origin.x = 4;
    expect(physics.raycast(ray)).toBe(true);
    // Moving rebuilt the matrix from TRS. Scaling now uses those axes, without the original shear.
    for (const scale of [1, 2]) {
      root.transform.setScale(scale, scale, scale);
      Vector3.transformToVec3(box.center, owner.transform.worldMatrix, ray.origin);
      ray.origin.z = 10;
      expect(physics.raycast(ray)).toBe(true);
    }
  });

  it("skips sizing on offset edits but catches a rotation after translation in the same step", () => {
    root.transform.setScale(2, 3, 4);
    const owner = root.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const bracket = owner.createChild();
    const box = bracket.createChild().addComponent(BoxCollider);
    update();
    const geometry = vi.spyOn(box as any, "_syncGeometry");
    box.center.x = 1;
    update();
    bracket.transform.position.y = 1;
    update();
    expect(geometry.mock.calls.length).toBe(0);
    bracket.transform.position.y = 2;
    bracket.transform.rotation.z = 90;
    // The center is now at y=9. Its rotated X edge extends 1.5 units along Y.
    expect(physics.raycast(new Ray(new Vector3(0, 10.25, 5), new Vector3(0, 0, -1)))).toBe(true);
    expect(geometry.mock.calls.length).toBe(1);
  });

  it("preserves a small shear in an explicit matrix under large parent scale", () => {
    root.transform.setScale(1000, 1, 1);
    const child = root.createChild();
    const matrix = new Matrix();
    matrix.elements[4] = 5e-7;
    child.transform.localMatrix = matrix;
    const box = child.addComponent(BoxCollider);
    box.size.set(0.0001, 1, 1);
    box.center.y = 1000;

    const ray = new Ray(new Vector3(0.5, 1000, 5), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
  });

  it("preserves the child offset through a turn and uses the current axes on rescaling", () => {
    root.transform.setScale(2, 3, 4);
    const owner = root.createChild();
    const box = owner.createChild().addComponent(BoxCollider);
    box.center.x = 1;
    box.size.set(0.1, 0.1, 0.1);
    const hit = (x: number, y: number) => physics.raycast(new Ray(new Vector3(x, y, 8), new Vector3(0, 0, -1)));
    expect(hit(2, 0)).toBe(true);
    const body = owner.addComponent(RigidBody);
    body.isKinematic = true;
    body.move(new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2));
    update();
    expect(hit(0, 2)).toBe(true);
    expect(hit(0, 3)).toBe(false);

    root.transform.setScale(1, 1, 1);
    expect(hit(0, 1)).toBe(true);
    root.transform.setScale(2, 3, 4);
    // The child's X axis now points along the parent's Y axis.
    expect(hit(0, 3)).toBe(true);
    expect(hit(0, 2)).toBe(false);
    expect(hit(0, 1)).toBe(false);
  });

  it("updates both nested bodies when a child consumes a scale change first", () => {
    root.transform.setScale(2, 3, 4);
    const parent = root.createChild();
    parent.addComponent(RigidBody).isKinematic = true;
    const child = parent.createChild();
    child.addComponent(RigidBody).isKinematic = true;
    const a = parent.addComponent(BoxCollider);
    const b = child.addComponent(BoxCollider);
    a.center.x = 1;
    b.center.x = -1;
    a.size.set(0.1, 0.1, 0.1);
    b.size.set(0.1, 0.1, 0.1);
    const hit = (x: number) => physics.raycast(new Ray(new Vector3(x, 0, 8), new Vector3(0, 0, -1)));
    expect(hit(2)).toBe(true);
    expect(hit(-2)).toBe(true);
    root.transform.scale.x = 4;
    expect(hit(4)).toBe(true);
    expect(hit(-4)).toBe(true);
    expect(hit(2)).toBe(false);
  });

  it("tracks repeated scale edits after a UI subtree changes parents with a disabled body", () => {
    const a = root.createChild();
    const b = root.createChild();
    a.transform.setScale(2, 3, 4);
    b.transform.setScale(5, 3, 4);
    const panel = a.createChild();
    const child = panel.createChild();
    panel.addComponent(UITransform);
    const body = child.addComponent(RigidBody);
    body.isKinematic = true;
    const box = child.addComponent(BoxCollider);
    box.center.x = 1;
    box.size.set(0.1, 0.1, 0.1);
    const hit = (x: number) => physics.raycast(new Ray(new Vector3(x, 0, 8), new Vector3(0, 0, -1)));
    expect(hit(2)).toBe(true);
    body.enabled = false;
    b.addChild(panel);
    b.transform.scale.x = 6;
    expect(hit(6)).toBe(false);
    body.enabled = true;
    expect(hit(6)).toBe(true);
    b.transform.scale.x = 7;
    b.transform.scale.x = 8;
    expect(hit(8)).toBe(true);
    expect(hit(6)).toBe(false);
  });

  it("refreshes a child box after rotating a non-uniform bracket below a sheared matrix", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const holder = root.createChild();
    // Equal column lengths do not guarantee orthogonal axes.
    holder.transform.localMatrix = new Matrix(5, 0, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    const bracket = holder.createChild();
    bracket.transform.setScale(2, 1, 1);
    const child = bracket.createChild();
    child.transform.rotation.z = 45;
    child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(4, 0, 5), new Vector3(0, 0, -1));
    physics.raycast(ray);
    bracket.transform.rotation.z = 90;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("recovers child geometry after correcting an invalid bracket rotation", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const bracket = root.createChild();
    bracket.transform.setScale(2, 1, 1);
    const child = bracket.createChild();
    child.transform.rotation.z = 45;
    child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    bracket.transform.rotation.z = NaN;
    expect(physics.raycast(ray)).toBe(false);
    bracket.transform.rotation.z = 0;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("tracks the same bracket as a local pose, then a body, then a local pose again", () => {
    const bracket = root.createChild();
    const box = bracket.createChild().addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);

    // The static ownership path already contains both ancestors.
    const outer = root.addComponent(RigidBody);
    outer.isKinematic = true;
    expect(physics.raycast(ray)).toBe(true);
    bracket.transform.position.x = 2;
    ray.origin.x = 2;
    expect(physics.raycast(ray)).toBe(true);

    const inner = bracket.addComponent(RigidBody);
    inner.isKinematic = true;
    expect(box.attachedBody).toBe(inner);
    expect(physics.raycast(ray)).toBe(true);
    const pose = vi.spyOn(box, "_syncShapePose");
    bracket.transform.position.x = 4;
    ray.origin.x = 4;
    expect(physics.raycast(ray)).toBe(true);
    expect(pose).not.toHaveBeenCalled();

    inner.destroy();
    expect(box.attachedBody).toBe(outer);
    expect(physics.raycast(ray)).toBe(true);
    bracket.transform.position.x = 6;
    ray.origin.x = 6;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("rebinds when only the upper part of the path changes under the same body", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const old = root.createChild();
    const inner = old.createChild();
    const box = inner.createChild().addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const replacement = root.createChild();
    replacement.addChild(inner);
    expect(physics.raycast(ray)).toBe(true);
    const pose = vi.spyOn(box as any, "_syncShapePose");
    old.transform.position.x = 3;
    expect(physics.raycast(ray)).toBe(true);
    expect(pose).not.toHaveBeenCalled();
    replacement.transform.position.x = 4;
    expect(physics.raycast(ray)).toBe(false);
    root.addChild(inner);
    expect(physics.raycast(ray)).toBe(true);
    inner.transform.position.x = 2;
    expect(physics.raycast(ray)).toBe(false);
  });

  it("keeps shared listeners when reparenting changes the depth of an ancestor", () => {
    const outer = root.addComponent(RigidBody);
    const branch = root.createChild();
    const first = branch.createChild().createChild().addComponent(BoxCollider);
    const second = branch.createChild().addComponent(BoxCollider);
    branch.addChild(first.entity);

    const changes = [first, second].map((box) => vi.spyOn(box, "_updateAttachedBody"));
    const local = branch._localMatrixUpdateFlagManager!;
    const remove = vi.spyOn(local, "removeListener");
    const add = vi.spyOn(local, "addListener");
    const inner = branch.addComponent(RigidBody);
    expect(first.attachedBody).toBe(inner);
    expect(second.attachedBody).toBe(inner);
    expect(remove).toHaveBeenCalledTimes(2);
    for (const change of changes) expect(change).toHaveBeenCalledOnce();

    inner.destroy();
    expect(first.attachedBody).toBe(outer);
    expect(second.attachedBody).toBe(outer);
    expect(add).toHaveBeenCalledTimes(2);
    for (const change of changes) expect(change).toHaveBeenCalledTimes(2);
  });

  it("switches watched ancestors on the same body and recovers after an invalid ancestor pose", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const old = root.createChild();
    const child = old.createChild();
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const outer = root.createChild();
    const inner = outer.createChild();
    inner.addChild(child);
    expect(physics.raycast(ray)).toBe(true);
    const pose = vi.spyOn(box as any, "_syncShapePose");
    old.transform.position.x = 10;
    expect(physics.raycast(ray)).toBe(true);
    expect(pose).not.toHaveBeenCalled();
    outer.transform.position.x = 3;
    expect(physics.raycast(ray)).toBe(false);
    inner.transform.position.x = -3;
    expect(physics.raycast(ray)).toBe(true);
    outer.transform.position.x = NaN;
    expect(physics.raycast(ray)).toBe(false);
    outer.transform.position.x = 3;
    expect(physics.raycast(ray)).toBe(true);
    outer.transform.setScale(2, 1, 1);
    ray.origin.x = -3.8;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("keeps listening for local pose repairs until the collider is disabled", () => {
    root.addComponent(RigidBody).isKinematic = true;
    const bracket = root.createChild();
    const child = bracket.createChild();
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);

    const matrix = vi.spyOn(child.transform, "worldMatrix", "get");
    const remove = vi.spyOn(bracket._localMatrixUpdateFlagManager!, "removeListener");
    bracket.transform.position.x = NaN;
    expect(physics.raycast(ray)).toBe(false);
    expect(matrix).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    bracket.transform.position.x = 2;
    ray.origin.x = 2;
    expect(physics.raycast(ray)).toBe(true);
    bracket.transform.position.x = NaN;
    expect(physics.raycast(ray)).toBe(false);
    box.enabled = false;
    expect(remove).toHaveBeenCalledOnce();
  });

  it("recovers a plain child after its replaced UI ancestor realigns", () => {
    root.transform.setScale(2, 3, 4);
    const owner = root.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const bracket = owner.createChild();
    bracket.createChild().addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const layout = owner.addComponent(UITransform);
    const transform = bracket.addComponent(UITransform);
    transform.alignRight = 5;
    transform.horizontalAlignment = HorizontalAlignmentMode.Right;
    ray.origin.x = -10;
    expect(physics.raycast(ray)).toBe(true);
    layout.size.x = NaN;
    expect(physics.raycast(ray)).toBe(false);
    layout.size.x = 200;
    ray.origin.x = 90;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("does not resolve dirty world matrices when disabling or destroying a collider", () => {
    const child = root.createChild();
    const box = child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const matrix = vi.spyOn(child.transform, "worldMatrix", "get");
    root.transform.position.x = 2;
    box.enabled = false;
    expect(matrix).not.toHaveBeenCalled();

    box.enabled = true;
    ray.origin.x = 2;
    expect(physics.raycast(ray)).toBe(true);
    matrix.mockClear();
    child.transform.rotation.y = 45;
    box.destroy();
    expect(matrix).not.toHaveBeenCalled();
  });

  it("updates root static positions and rotations without building world matrices", () => {
    root.addComponent(BoxCollider).center.x = 2;
    const ray = new Ray(new Vector3(2, 3, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(ray)).toBe(true);
    const matrix = vi.spyOn(root.transform, "worldMatrix", "get");
    for (let i = 1; i <= 2; i++) {
      root.transform.position.x = i * 10;
      root.transform.rotation.y = i * 180;
      expect(physics.raycast(ray)).toBe(false);
      ray.origin.x = i * 10 + (i === 1 ? -2 : 2);
      expect(physics.raycast(ray)).toBe(true);
    }
    expect(matrix).not.toHaveBeenCalled();
  });

  it("keeps a child collider at its relative pose while the body writes back its motion", () => {
    const entity = root.createChild("moving body");
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    const child = entity.createChild("child collider");
    child.transform.setPosition(2, 0, 0);
    const box = child.addComponent(BoxCollider);
    body.linearVelocity = new Vector3(1, 0, 0);
    update(60);
    const x = entity.transform.position.x;
    expect(x).toBeGreaterThan(0.5);
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(x + 2, 5, 0), new Vector3(0, -1, 0)), hit)).toBe(true);
    expect(hit.collider).toBe(box);
    expect(hit.point.x).toBeCloseTo(x + 2, 1);
    expect(physics.raycast(new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0)), hit)).toBe(false);
  });

  it("keeps the physical half extent when simulated rotation changes the projected world scale", () => {
    const parent = root.createChild("scaled parent");
    parent.transform.setScale(2, 1, 1);
    const entity = parent.createChild("rotating body");
    const box = entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularVelocity.z = 3;
    update(30);
    const transform = entity.transform;
    const point = new Vector3(10, 0, 0);
    Vector3.transformByQuat(point, transform.worldRotationQuaternion, point);
    Vector3.add(point, transform.worldPosition, point);
    const closest = new Vector3();
    expect(transform.lossyWorldScale.x).toBeLessThan(1.1);
    expect(box.getClosestPoint(point, closest)).toBeCloseTo(9, 3);
  });

  it("keeps physical dimensions through a turn and reprojects them when the box becomes static", () => {
    root.transform.setScale(2, 3, 4);
    const entity = root.createChild();
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const hit = (x: number, y: number) => physics.raycast(new Ray(new Vector3(x, y, 8), new Vector3(0, 0, -1)));
    expect(hit(1.2, 0)).toBe(false);
    body.move(new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2));
    update();
    expect(hit(1.2, 0)).toBe(true);
    expect(hit(0, 1.2)).toBe(false);
    body.destroy();
    expect(hit(1.2, 0)).toBe(false);
    expect(hit(0, 1.2)).toBe(true);
  });

  it("retries a child shape after zero scale prevented its first attachment", () => {
    root.transform.setScale(0, 3, 4);
    const entity = root.createChild();
    entity.addComponent(RigidBody).isKinematic = true;
    entity.createChild().addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 0, 8), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(false);
    root.transform.scale.x = 2;
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each(["body", "parent", "thin parent"])("preserves the offset when replacing the %s transform", (target) => {
    if (target === "thin parent") {
      const matrix = new Matrix();
      Matrix.scaling(new Vector3(2, 3, 1e-7), matrix);
      root.transform.localMatrix = matrix;
    } else {
      root.transform.setScale(2, 3, 4);
    }
    const entity = root.createChild();
    entity.addComponent(RigidBody).isKinematic = true;
    const box = entity.addComponent(BoxCollider);
    box.center.x = 1;
    box.size.set(0.1, 0.1, 0.1);
    const ray = new Ray(new Vector3(2, 0, 8), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    entity.transform.rotation.z = 90;
    ray.origin.set(0, 2, 8);
    expect(physics.raycast(ray)).toBe(true);
    const replacement = target === "body" ? entity : root;
    replacement.addComponent(UITransform);
    expect(physics.raycast(ray)).toBe(true);
    root.transform.scale.y = 4;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.y = 4;
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each(["body", "parent"])("updates the box center when replacing a sheared %s transform", (target) => {
    root.transform.localMatrix = new Matrix(4, 3, 0, 0, 3, 4, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1);
    const owner = target === "body" ? root : root.createChild();
    owner.addComponent(RigidBody).isKinematic = true;
    const box = owner.addComponent(BoxCollider);
    box.center.y = 1;
    box.size.set(0.1, 0.1, 0.1);
    const ray = new Ray(new Vector3(3, 4, 8), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);

    // Rebuilding from TRS preserves the Y axis length but drops the shear.
    root.addComponent(UITransform);
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.set(0, 5, 8);
    expect(physics.raycast(ray)).toBe(true);
    update();
    expect(physics.raycast(ray)).toBe(true);
  });

  it.each(["static", "body"])("tracks the first move of a %s collider after Transform replacement", (target) => {
    if (target === "body") root.addComponent(RigidBody).isKinematic = true;
    root.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(0, 0, 4), new Vector3(0, 0, -1));
    expect(physics.raycast(ray)).toBe(true);
    root.addComponent(UITransform).position.x = 5;
    expect(physics.raycast(ray)).toBe(false);
    ray.origin.x = 5;
    expect(physics.raycast(ray)).toBe(true);
  });

  it("does not stretch a child box along Z when its local matrix shears only XY", () => {
    root.transform.setScale(2, 1, 1);
    const parent = root.createChild();
    parent.addComponent(RigidBody).isKinematic = true;
    const child = parent.createChild();
    const matrix = new Matrix();
    matrix.elements[4] = 2;
    child.transform.localMatrix = matrix;
    child.addComponent(BoxCollider);
    const ray = new Ray(new Vector3(5, 0, 0.48), new Vector3(-1, 0, 0));
    expect(physics.raycast(ray)).toBe(true);
    ray.origin.z = 0.52;
    expect(physics.raycast(ray)).toBe(false);
  });

  it("keeps trigger events working when a collider moves between scenes and back", () => {
    const sceneA = engine.sceneManager.activeScene;
    const probe = root.createChild("probe");
    const sphere = probe.addComponent(SphereCollider);
    sphere.isTrigger = true;
    probe.addComponent(RigidBody).isKinematic = true;
    const recorder = probe.addComponent(CollisionRecorder);
    const volume = root.createChild("volume");
    const box = volume.addComponent(BoxCollider);
    update(2);
    expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();

    const sceneB = new Scene(engine);
    engine.sceneManager.addScene(sceneB);
    const flushB = () => sceneB.physics.raycast(new Ray(new Vector3(0, 100, 0), new Vector3(0, -1, 0)));
    const updateB = () => sceneB.physics._update(sceneB.physics.fixedTimeStep);

    try {
      sceneB.addRootEntity(probe);
      flushB();
      sceneA.addRootEntity(probe);
      update();
      expect(recorder.onTriggerEnter).toHaveBeenCalledTimes(2);
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();
      updateB();
      update(2);

      probe.transform.position.x = 10;
      update(2);
      recorder.onTriggerEnter.mockClear();
      probe.transform.position.x = 0;
      update(2);
      expect(recorder.onTriggerEnter).toHaveBeenCalledExactlyOnceWith(box, sphere);

      // Move both sides, then deactivate before the old scene steps.
      recorder.onTriggerEnter.mockClear();
      sceneB.addRootEntity(probe);
      sceneB.addRootEntity(volume);
      flushB();
      probe.isActive = false;
      updateB();
      update(2);
      expect(recorder.onTriggerEnter).not.toHaveBeenCalled();
    } finally {
      sceneB.destroy();
    }
  });

  describe("collision response", () => {
    it.each([false, true])(
      "keeps trigger and solid components on the same dynamic body (kinematic probe=%s)",
      (kinematic) => {
        const box = root.createChild("box");
        box.transform.setPosition(5, 0, 0);
        box.addComponent(BoxCollider).size.set(2, 2, 2);
        const trigger = box.addComponent(BoxCollider);
        trigger.size.set(3, 3, 3);
        trigger.isTrigger = true;
        box.addComponent(RigidBody).useGravity = false;
        const sphere = root.createChild("sphere");
        sphere.addComponent(SphereCollider).radius = 0.5;
        const body = sphere.addComponent(RigidBody);
        body.isKinematic = kinematic;
        body.useGravity = false;
        const recorder = sphere.addComponent(CollisionRecorder);
        if (kinematic) {
          for (let x = 0.25; x <= 8; x += 0.25) {
            body.move(new Vector3(x, 0, 0));
            update();
          }
        } else {
          body.applyForce(new Vector3(500, 0, 0));
          update(120);
        }
        sphere.transform.setPosition(-10, 0, 0);
        update(2);
        expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
        expect(recorder.onTriggerStay).toHaveBeenCalled();
        expect(recorder.onTriggerExit).toHaveBeenCalledOnce();
        expect(recorder.onCollisionEnter).toHaveBeenCalled();
        expect(box.transform.position.x).toBeGreaterThan(5);
      }
    );

    it.each(["static", "dynamic"])("cloned %s collider keeps friction behavior", (kind) => {
      physics.gravity.set(0, -9.81, 0);
      const ground = root.createChild("ground");
      ground.addComponent(PlaneCollider);
      function addSlidingBox(): Entity {
        const entity = root.createChild("sliding box");
        entity.transform.setPosition(0, 0.5, 0);
        const collider = entity.addComponent(BoxCollider);
        const material = new PhysicsMaterial(engine);
        material.dynamicFriction = 1;
        material.staticFriction = 0;
        collider.material = material;
        const body = entity.addComponent(RigidBody);
        body.automaticCenterOfMass = false;
        body.automaticInertiaTensor = false;
        body.inertiaTensor.set(10000000, 10000000, 10000000);
        body.applyForce(new Vector3(1000, 0, 0));
        return entity;
      }
      const source = addSlidingBox();
      update(60);
      const speed = source.getComponent(RigidBody).linearVelocity.x;
      expect(speed).toBeCloseTo(0.97066, 4);
      if (kind === "static") {
        const clone = ground.clone();
        root.addChild(clone);
        ground.isActive = false;
        source.isActive = false;
        const probe = addSlidingBox();
        update(60);
        expect(probe.getComponent(RigidBody).linearVelocity.x).toBeCloseTo(speed, 4);
      } else {
        const clone = source.clone();
        root.addChild(clone);
        clone.transform.position.z = 2;
        expect(clone.getComponent(RigidBody).linearVelocity.x).toBeCloseTo(speed, 4);
        expect(clone.getComponent(BoxCollider).material.dynamicFriction).toBe(1);
        update(120);
        expect(source.getComponent(RigidBody).linearVelocity.x).toBeCloseTo(0, 4);
        expect(clone.getComponent(RigidBody).linearVelocity.x).toBeCloseTo(0, 4);
      }
    });

    it.each(["dynamic", "static", "kinematic"])("dynamic sphere collides with a %s box", (kind) => {
      const ground = root.createChild("ground");
      ground.addComponent(PlaneCollider);
      physics.gravity.set(0, -9.81, 0);
      const boxEntity = root.createChild("box");
      boxEntity.transform.setPosition(5, 1, 0);
      boxEntity.addComponent(BoxCollider).size.set(2, 2, 2);
      if (kind !== "static") boxEntity.addComponent(RigidBody).isKinematic = kind === "kinematic";
      const sphereEntity = root.createChild("sphere");
      sphereEntity.transform.setPosition(0, 1.25, 0);
      sphereEntity.addComponent(SphereCollider).radius = 1.25;
      const body = sphereEntity.addComponent(RigidBody);
      const recorder = sphereEntity.addComponent(CollisionRecorder);
      body.applyForce(new Vector3(500, 0, 0));
      update(120);
      expect(recorder.onCollisionEnter.mock.calls.length).toBeGreaterThan(1);
      expect(recorder.onCollisionStay).toHaveBeenCalled();
      expect(recorder.onCollisionExit).toHaveBeenCalled();
      if (kind === "dynamic") expect(boxEntity.transform.position.x).not.toBe(5);
      else expect(boxEntity.transform.position.x).toBe(5);
    });

    it.each(["static", "kinematic"])("kinematic sphere crosses a solid %s box without collision events", (kind) => {
      const box = root.createChild("box");
      box.addComponent(BoxCollider).size.set(2, 2, 2);
      if (kind === "kinematic") box.addComponent(RigidBody).isKinematic = true;
      const boxRecorder = box.addComponent(CollisionRecorder);
      const sphere = root.createChild("sphere");
      sphere.transform.setPosition(-3, 0, 0);
      sphere.addComponent(SphereCollider).radius = 0.5;
      const body = sphere.addComponent(RigidBody);
      body.isKinematic = true;
      const recorder = sphere.addComponent(CollisionRecorder);
      for (let x = -2.75; x <= 3; x += 0.25) {
        body.move(new Vector3(x, 0, 0));
        update();
      }
      for (const receiver of [recorder, boxRecorder]) {
        expect(receiver.onCollisionEnter).not.toHaveBeenCalled();
        expect(receiver.onCollisionStay).not.toHaveBeenCalled();
        expect(receiver.onCollisionExit).not.toHaveBeenCalled();
      }
      expect(sphere.transform.worldPosition.x).toBe(3);
      expect(box.transform.position.x).toBe(0);
    });

    it.each([
      [false, false],
      [true, false],
      [false, true],
      [true, true]
    ])("trigger toggle with kinematic probe=%s and dynamic target=%s", (kinematicProbe, dynamicTarget) => {
      const target = root.createChild("target");
      const trigger = target.addComponent(BoxCollider);
      if (dynamicTarget) target.addComponent(RigidBody).useGravity = false;
      trigger.isTrigger = true;
      const probe = root.createChild("probe");
      probe.addComponent(SphereCollider).radius = 0.25;
      const body = probe.addComponent(RigidBody);
      body.isKinematic = kinematicProbe;
      body.useGravity = false;
      const recorder = probe.addComponent(CollisionRecorder);
      update(3);
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerStay).toHaveBeenCalledTimes(2);
      expect(recorder.onCollisionEnter).not.toHaveBeenCalled();
      probe.transform.setPosition(5, 0, 0);
      update(2);
      expect(recorder.onTriggerExit).toHaveBeenCalledOnce();

      trigger.isTrigger = false;
      if (kinematicProbe) body.move(new Vector3(0.7, 0, 0));
      else probe.transform.setPosition(0.7, 0, 0);
      update(3);
      expect(recorder.onCollisionEnter).toHaveBeenCalledTimes(kinematicProbe && !dynamicTarget ? 0 : 1);
    });

    it.each([
      ["static", "static", false],
      ["static", "kinematic", true],
      ["static", "dynamic", true],
      ["kinematic", "kinematic", true],
      ["kinematic", "dynamic", true],
      ["dynamic", "dynamic", true]
    ] as const)("reports trigger events for %s-%s trigger pairs (expectsEvents=%s)", (kindA, kindB, expectsEvents) => {
      const makeTrigger = (name: string, kind: "static" | "kinematic" | "dynamic") => {
        const entity = root.createChild(name);
        const trigger = entity.addComponent(BoxCollider);
        trigger.isTrigger = true;
        if (kind !== "static") {
          const body = entity.addComponent(RigidBody);
          body.useGravity = false;
          body.isKinematic = kind === "kinematic";
        }
        return { entity, trigger, recorder: entity.addComponent(CollisionRecorder) };
      };

      const a = makeTrigger("triggerA", kindA);
      const b = makeTrigger("triggerB", kindB);

      update();
      if (!expectsEvents) {
        expect(a.recorder.onTriggerEnter).not.toHaveBeenCalled();
        expect(b.recorder.onTriggerEnter).not.toHaveBeenCalled();
        b.entity.transform.setPosition(5, 0, 0);
        update();
        expect(a.recorder.onTriggerExit).not.toHaveBeenCalled();
        expect(b.recorder.onTriggerExit).not.toHaveBeenCalled();
        return;
      }

      expect(a.recorder.onTriggerEnter).toHaveBeenCalledExactlyOnceWith(b.trigger, a.trigger);
      expect(b.recorder.onTriggerEnter).toHaveBeenCalledExactlyOnceWith(a.trigger, b.trigger);

      update();
      expect(a.recorder.onTriggerStay).toHaveBeenCalled();
      expect(b.recorder.onTriggerStay).toHaveBeenCalled();

      b.entity.transform.setPosition(5, 0, 0);
      update();
      expect(a.recorder.onTriggerExit).toHaveBeenCalledExactlyOnceWith(b.trigger, a.trigger);
      expect(b.recorder.onTriggerExit).toHaveBeenCalledExactlyOnceWith(a.trigger, b.trigger);
    });
  });

  describe("degenerate dimensions and zero world scale", () => {
    it("preserves negative box size and detaches zero-sized or zero-scaled boxes cleanly", () => {
      const entity = root.createChild("degenerate-box");
      entity.transform.setPosition(0, 5, 0);
      const box = entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      const ray = new Ray(new Vector3(-5, 5, 0), new Vector3(1, 0, 0));
      const hit = new HitResult();

      box.size = new Vector3(-2, 2, 2);
      expect(box.size.x).toBe(-2);
      expect(box.size.y).toBe(2);
      expect(physics.raycast(ray, hit)).toBe(false);

      box.size.set(2, 2, 2);
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.collider).toBe(box);
      expect(hit.normal.x).toBeCloseTo(-1, 4);

      // Zeroing an axis live detaches (no stale hitbox, no NaN inertia/pose)
      box.size.x = 0;
      expect(physics.raycast(ray, hit)).toBe(false);
      expect(box.getClosestPoint(new Vector3(5, 5, 0), new Vector3())).toBe(-1);
      physics.gravity.set(0, -9.81, 0);
      update(5);
      expect(Number.isFinite(entity.transform.worldPosition.y)).toBe(true);
      expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

      // Restoring positive size and zeroing world scale detaches and recovers cleanly
      box.size.set(2, 2, 2);
      entity.transform.setPosition(0, 5, 0);
      expect(physics.raycast(ray, hit)).toBe(true);
      entity.transform.setScale(0, 1, 1);
      expect(physics.raycast(ray, hit)).toBe(false);
      update(5);
      expect(Number.isFinite(entity.transform.worldPosition.y)).toBe(true);
      expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

      entity.transform.setScale(1, 1, 1);
      entity.transform.setPosition(0, 5, 0);
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.normal.x).toBeCloseTo(-1, 4);
    });

    it("keeps a sphere queryable after invalid edits and excludes it at zero radius or scale", () => {
      const entity = root.createChild("degenerate-sphere");
      entity.transform.setPosition(0, 5, 0);
      const sphere = entity.addComponent(SphereCollider);
      const body = entity.addComponent(RigidBody);
      const ray = new Ray(new Vector3(-5, 5, 0), new Vector3(1, 0, 0));
      const hit = new HitResult();

      sphere.radius = 1;
      expect(physics.raycast(ray, hit)).toBe(true);
      expectRejectedValues(sphere, "radius", [-1, NaN, Infinity, -Infinity]);
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.collider).toBe(sphere);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      sphere.radius = 0;
      expect(physics.raycast(ray, hit)).toBe(false);
      expect(errors).not.toHaveBeenCalled();
      physics.gravity.set(0, -9.81, 0);
      update(5);
      expect(Number.isFinite(entity.transform.worldPosition.y)).toBe(true);
      expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

      sphere.radius = 1;
      entity.transform.setPosition(0, 5, 0);
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.normal.x).toBeCloseTo(-1, 4);

      entity.transform.setScale(0, 0, 0);
      expect(physics.raycast(ray, hit)).toBe(false);
      update(5);
      expect(Number.isFinite(entity.transform.worldPosition.y)).toBe(true);
      expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

      entity.transform.setScale(2, 1, 1);
      entity.transform.setPosition(0, 5, 0);
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(3, 4);
    });

    it("rejects invalid capsule dimensions and degenerates to a sphere when height is at or below twice the radius", () => {
      const entity = root.createChild("degenerate-capsule");
      entity.transform.setPosition(0, 5, 0);
      const capsule = entity.addComponent(CapsuleCollider);
      const body = entity.addComponent(RigidBody);
      const horizontalRay = new Ray(new Vector3(-5, 5, 0), new Vector3(1, 0, 0));
      const verticalRay = new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0));
      const hit = new HitResult();

      expectRejectedValues(capsule, "radius", [-2, NaN, Infinity, -Infinity]);
      expectRejectedValues(capsule, "height", [-3, NaN, Infinity, -Infinity]);
      expect(physics.raycast(horizontalRay, hit)).toBe(true);
      capsule.radius = 0;
      expect(physics.raycast(horizontalRay, hit)).toBe(false);

      // height === 2 * radius degenerates to a sphere of radius 1
      capsule.radius = 1;
      capsule.height = 2;
      expect(physics.raycast(horizontalRay, hit)).toBe(true);
      expect(hit.collider).toBe(capsule);
      expect(hit.normal.x).toBeCloseTo(-1, 4);
      expect(hit.distance).toBeCloseTo(4, 4);
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4, 4);
      expect(capsule.getClosestPoint(new Vector3(-5, 5, 0), new Vector3())).toBeCloseTo(4, 4);

      // Decreasing height below 2 * radius reuses the sphere shape in-place without recreating it
      const spherePxShape = (capsule["_nativeShape"] as any)._pxShape;
      capsule.height = 0.5;
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4, 4);
      expect((capsule["_nativeShape"] as any)._pxShape).toBe(spherePxShape);

      // Increasing height above 2 * radius restores a full capsule
      capsule.height = 4;
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(3, 4);

      // Scale (0, 1, 1) makes X-direction cylindrical height 0 -> sphere of radius 1
      entity.transform.setScale(0, 1, 1);
      capsule.direction = CapsuleColliderDirection.X;
      expect(physics.raycast(horizontalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4, 4);

      // Scale (1, 0, 0) zeroes X-direction radial scale -> detaches cleanly
      entity.transform.setScale(1, 0, 0);
      expect(physics.raycast(horizontalRay, hit)).toBe(false);
      physics.gravity.set(0, -9.81, 0);
      update(5);
      expect(Number.isFinite(entity.transform.worldPosition.y)).toBe(true);
      expect(Number.isFinite(body.inertiaTensor.x)).toBe(true);

      entity.transform.setPosition(0, 5, 0);
      entity.transform.setScale(0, 1, 1);
      capsule.direction = CapsuleColliderDirection.Y;
      expect(physics.raycast(horizontalRay, hit)).toBe(true);
      expect(hit.collider).toBe(capsule);
    });

    it("preserves world total height (clamped to diameter) under non-uniform CapsuleCollider scaling", () => {
      const entity = root.createChild("total-height-capsule");
      const capsule = entity.addComponent(CapsuleCollider);
      capsule.radius = 1;
      capsule.height = 4;
      const verticalRay = new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0));
      const horizontalRay = new Ray(new Vector3(-10, 0, 0), new Vector3(1, 0, 0));
      const hit = new HitResult();

      entity.transform.setScale(1.5, 1, 1.5);
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(8, 4);
      expect(physics.raycast(horizontalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(8.5, 4);

      entity.transform.setScale(1, 3, 1);
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4, 4);

      entity.transform.setScale(3, 1, 3);
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(7, 4);

      capsule.height = 2;
      entity.transform.setScale(1, 3, 1);
      expect(physics.raycast(verticalRay, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(7, 4);
    });

    it("supports dynamic rigid bodies crouching to a sphere and keeps active triggers across capsule-sphere transitions", () => {
      physics.gravity.set(0, -9.81, 0);
      const ground = root.createChild("ground");
      ground.addComponent(PlaneCollider);

      const zone = root.createChild("trigger-zone");
      zone.transform.setPosition(0, 0.5, 0);
      const triggerBox = zone.addComponent(BoxCollider);
      triggerBox.isTrigger = true;
      triggerBox.size.set(3, 3, 3);
      const recorder = zone.addComponent(CollisionRecorder);

      const entity = root.createChild("crouching-capsule");
      entity.transform.setPosition(0, 0.5, 0);
      const capsule = entity.addComponent(CapsuleCollider);
      capsule.radius = 0.5;
      capsule.height = 2;
      entity.addComponent(RigidBody);

      update(2);
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();

      // Transition capsule -> sphere while staying overlapped: remains supported and preserves trigger pair
      capsule.height = 1;
      update(20);
      expect(entity.transform.worldPosition.y).toBeGreaterThan(0.45);
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();

      // Transition sphere -> capsule: still preserves trigger pair
      capsule.height = 2;
      update(5);
      expect(entity.transform.worldPosition.y).toBeGreaterThan(0.95);
      expect(recorder.onTriggerEnter).toHaveBeenCalledOnce();
      expect(recorder.onTriggerExit).not.toHaveBeenCalled();
    });

    it("detaches non-finite box sizes and Float32 underflow or overflow extents cleanly", () => {
      const ray = new Ray(new Vector3(-5, 5, 0), new Vector3(1, 0, 0));
      const hit = new HitResult();

      const boxEntity = root.createChild("f32-box");
      boxEntity.transform.setPosition(0, 5, 0);
      const box = boxEntity.addComponent(BoxCollider);
      expect(physics.raycast(ray, hit)).toBe(true);
      box.size.x = NaN;
      expect(box.size.x).toBeNaN();
      expect(physics.raycast(ray, hit)).toBe(false);

      for (const invalid of [new Vector3(NaN, 1, 1), new Vector3(1, Infinity, 1), new Vector3(1, 1, -Infinity)]) {
        box.size.set(1, 1, 1);
        expect(physics.raycast(ray, hit)).toBe(true);

        box.size = invalid;
        expect(box.size).toMatchObject({ x: invalid.x, y: invalid.y, z: invalid.z });
        expect(physics.raycast(ray, hit)).toBe(false);
      }

      box.size.set(1, 1, 1);
      expect(physics.raycast(ray, hit)).toBe(true);

      box.size.set(1e-40, 1, 1);
      expect(physics.raycast(ray, hit)).toBe(false);
      box.size.set(1e40, 1, 1);
      expect(physics.raycast(ray, hit)).toBe(false);
      box.size.set(1, 1, 1);
      expect(physics.raycast(ray, hit)).toBe(true);
      boxEntity.destroy();

      const sphereEntity = root.createChild("f32-sphere");
      sphereEntity.transform.setPosition(0, 5, 0);
      const sphere = sphereEntity.addComponent(SphereCollider);
      sphere.radius = 1e-40;
      expect(physics.raycast(ray, hit)).toBe(false);
      sphere.radius = 1e40;
      expect(physics.raycast(ray, hit)).toBe(false);
      sphere.radius = 1;
      expect(physics.raycast(ray, hit)).toBe(true);
      sphereEntity.destroy();

      const capsuleEntity = root.createChild("f32-capsule");
      capsuleEntity.transform.setPosition(0, 5, 0);
      const capsule = capsuleEntity.addComponent(CapsuleCollider);
      // Tiny height with valid radius degenerates to a sphere of radius 0.5
      capsule.height = 1e-40;
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4.5, 4);
      capsule.height = 1e40;
      expect(physics.raycast(ray, hit)).toBe(false);
      capsule.height = 2;
      capsule.radius = 1e-40;
      expect(physics.raycast(ray, hit)).toBe(false);
      capsule.radius = 1e40;
      expect(physics.raycast(ray, hit)).toBe(false);
      capsule.radius = 1;
      expect(physics.raycast(ray, hit)).toBe(true);

      // Float32 sphere degeneration remains valid even when 2 * radius exceeds FLT_MAX.
      capsule.radius = 2e38;
      capsule.height = 4e38;
      expect(capsule.getClosestPoint(new Vector3(0, 5, 0), new Vector3())).toBe(0);
      const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
      capsule.radius = 1;
      capsule.height = 1e39;
      expect(capsule.getClosestPoint(new Vector3(0, 5, 0), new Vector3())).toBe(-1);
      expect(warnings).not.toHaveBeenCalled();
      capsule.height = 4;
      expect(capsule.getClosestPoint(new Vector3(0, 5, 0), new Vector3())).toBe(0);
    });

    it("handles simultaneous CapsuleCollider scale and direction changes without degenerate intermediate geometry", () => {
      const entity = root.createChild("sync-capsule");
      entity.transform.setPosition(0, 5, 0);
      const capsule = entity.addComponent(CapsuleCollider);
      capsule.direction = CapsuleColliderDirection.X;
      const ray = new Ray(new Vector3(-5, 5, 0), new Vector3(1, 0, 0));
      const hit = new HitResult();

      expect(physics.raycast(ray, hit)).toBe(true);
      const api = (capsule["_nativeShape"] as any)._physX;
      const setGeometrySpy = vi.spyOn(api, "_pxShapeSetCapsule");

      // The axis changes from X to Y, but the scaled radius and half-height stay identical.
      const poseSpy = vi.spyOn(capsule["_nativeShape"]!, "setLocalPose");
      entity.transform.setScale(0, 1, 1);
      capsule.direction = CapsuleColliderDirection.Y;
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(4.5);
      expect(setGeometrySpy).not.toHaveBeenCalled();
      expect(poseSpy).toHaveBeenCalledOnce();

      // Same-frame reverse transition: (Y, scale=(0,1,1)) -> (X, scale=(1,0,1)) stays valid
      setGeometrySpy.mockClear();
      entity.transform.setScale(1, 0, 1);
      capsule.direction = CapsuleColliderDirection.X;
      capsule.radius = 0.5;
      capsule.height = 4;
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(3);
      expect(setGeometrySpy).toHaveBeenCalledTimes(1);
    });

    it("avoids per-substep Collider._sync churn during RigidBody._writeBack under uniform scale", () => {
      const entity = root.createChild("falling-box");
      entity.transform.setPosition(0, 20, 0);
      const box = entity.addComponent(BoxCollider);
      entity.addComponent(RigidBody);

      const syncSpy = vi.spyOn(box, "_sync");
      physics.gravity.set(0, -9.81, 0);
      update(1);
      expect(syncSpy).toHaveBeenCalledTimes(1);

      syncSpy.mockClear();
      update(10);
      expect(entity.transform.position.y).toBeLessThan(19.9);
      expect(syncSpy).not.toHaveBeenCalled();

      entity.transform.setScale(2, 2, 2);
      update(1);
      expect(syncSpy).toHaveBeenCalledTimes(1);
    });

    it("honors small world scale edits across all transform entrypoints while keeping uniform rotation zero-churn", () => {
      const downwardRay = (x: number) => new Ray(new Vector3(x, 8, 0), new Vector3(0, -1, 0));
      const hit = new HitResult();
      const nextX = 1.0000005;
      const outside = downwardRay(1_000_000.25);

      // 1. Direct root 1.0000005 scale edit on a large BoxCollider
      const largeRoot = engine.sceneManager.activeScene.createRootEntity("large-scale-root");
      try {
        const box = largeRoot.addComponent(BoxCollider);
        box.size = new Vector3(2_000_000, 2, 2);
        expect(physics.raycast(downwardRay(999_999), hit) && hit.collider === box).toBe(true);
        expect(physics.raycast(outside)).toBe(false);
        largeRoot.transform.setScale(nextX, 1, 1);
        expect(physics.raycast(outside, hit) && hit.collider === box).toBe(true);
      } finally {
        largeRoot.destroy();
      }

      // 2. All child/parent/rotate-then-scale/matrix/reparent entrypoints sync on first raycast
      for (const entry of [
        "child-scale",
        "parent-scale",
        "rotate-then-child-scale",
        "child-scale-then-rotate",
        "rotate-then-parent-scale",
        "localMatrix",
        "worldMatrix",
        "reparent"
      ] as const) {
        const parent = engine.sceneManager.activeScene.createRootEntity(`scale-parent-${entry}`);
        const destination = engine.sceneManager.activeScene.createRootEntity(`scale-dst-${entry}`);
        const child = parent.createChild("collider");
        const matrixEdit = entry === "localMatrix" || entry === "worldMatrix";
        if (matrixEdit) child.transform.setScale(1, 2, 1);
        else parent.transform.setScale(1, 2, 1);
        destination.transform.setScale(nextX, 2, 1);
        const box = child.addComponent(BoxCollider);
        box.size.set(2_000_000, 2, 2);
        try {
          expect(physics.raycast(downwardRay(999_999), hit) && hit.collider === box).toBe(true);
          expect(physics.raycast(outside)).toBe(false);
          const matrix = new Matrix();
          switch (entry) {
            case "child-scale":
              child.transform.setScale(nextX, 1, 1);
              break;
            case "parent-scale":
              parent.transform.setScale(nextX, 2, 1);
              break;
            case "rotate-then-child-scale":
              parent.transform.setRotation(19, 0, 0);
              child.transform.setScale(nextX, 1, 1);
              break;
            case "child-scale-then-rotate":
              child.transform.setScale(nextX, 1, 1);
              parent.transform.setRotation(19, 0, 0);
              break;
            case "rotate-then-parent-scale":
              parent.transform.setRotation(19, 0, 0);
              parent.transform.setScale(nextX, 2, 1);
              break;
            case "localMatrix":
              Matrix.scaling(new Vector3(nextX, 2, 1), matrix);
              child.transform.localMatrix = matrix;
              break;
            case "worldMatrix":
              Matrix.scaling(new Vector3(nextX, 2, 1), matrix);
              child.transform.worldMatrix = matrix;
              break;
            case "reparent":
              destination.addChild(child);
              break;
          }
          expect(physics.raycast(outside, hit) && hit.collider === box).toBe(true);
        } finally {
          parent.destroy();
          destination.destroy();
        }
      }

      // Uniform scale makes pure Y rotation a pose-only edit.
      const bodyEntity = root.createChild("rotate-uniform");
      bodyEntity.transform.setScale(2, 2, 2);
      const body = bodyEntity.addComponent(RigidBody);
      body.isKinematic = true;
      const child = bodyEntity.createChild("collider");
      const box = child.addComponent(BoxCollider);
      expect(physics.raycast(downwardRay(0), hit) && hit.collider === box).toBe(true);
      const inertia = body.inertiaTensor.x;
      const shape = box["_nativeShape"]!;
      const geometryWrites = vi.spyOn(shape["_physX"], "_pxShapeSetBox");
      const massSpy = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
      for (let i = 1; i <= 90; i++) {
        bodyEntity.transform.setRotation(0, i * 3.7, 0);
        expect(physics.raycast(downwardRay(0), hit) && hit.collider === box).toBe(true);
      }
      expect(body.inertiaTensor.x).toBe(inertia);
      expect(box["_nativeShape"]).toBe(shape);
      expect(geometryWrites).not.toHaveBeenCalled();
      expect(massSpy).not.toHaveBeenCalled();

      // 4. Tiny supported scale change 1e-6 -> 1.5e-6 applies accurately
      const tiny = root.createChild("tiny-scale-box");
      tiny.transform.setScale(1e-6, 1e-6, 1e-6);
      const tinyBox = tiny.addComponent(BoxCollider);
      tinyBox.size.set(4e6, 2e6, 4e6);
      update();
      expect(physics.raycast(downwardRay(2.5))).toBe(false);
      tiny.transform.setScale(1.5e-6, 1e-6, 1e-6);
      update();
      expect(physics.raycast(downwardRay(2.5), hit) && hit.collider === tinyBox).toBe(true);
    });

    it("keeps offset center and world pose exact whenever scale updates (static/kinematic, with/without resize, narrow offset)", () => {
      const next = 1.0000005;
      const matrix = new Matrix();
      Matrix.scaling(new Vector3(next, 2, 1), matrix);

      for (const [owner, resize] of [
        ["static", false],
        ["kinematic", false],
        ["static", true]
      ] as const) {
        const live = engine.sceneManager.activeScene.createRootEntity(`offset-live-${owner}-${resize}`);
        const controlRoot = engine.sceneManager.activeScene.createRootEntity(`offset-ctrl-${owner}-${resize}`);
        try {
          const setup = (parent: Entity, final: boolean) => {
            if (owner === "kinematic") parent.addComponent(RigidBody).isKinematic = true;
            const child = parent.createChild("offset-box");
            if (final) child.transform.localMatrix = matrix;
            else child.transform.setScale(1, 2, 1);
            const box = child.addComponent(BoxCollider);
            if (final && resize) box.size.y = 3;
            box.center.set(1, 0, 0);
            return box;
          };
          const box = setup(live, false);
          const control = setup(controlRoot, true);
          const query = new Vector3(Math.fround(0.49999988), 0, 0);
          const closest = new Vector3();
          const before = box.getClosestPoint(query, closest);
          const expected = control.getClosestPoint(query, closest);
          const controlX = closest.x;
          expect(expected).toBeGreaterThan(before);

          box.entity.transform.localMatrix = matrix;
          if (resize) box.size.y = 3;
          const actual = box.getClosestPoint(query, closest);
          expect(actual).toBeCloseTo(expected, 10);
          expect(closest.x).toBeCloseTo(controlX, 10);
        } finally {
          live.destroy();
          controlRoot.destroy();
        }
      }

      // Narrow offset box moves completely clear of the old center after 1 -> 1.0000005 scale edit
      const narrow = engine.sceneManager.activeScene.createRootEntity("narrow-live");
      const narrowCtrl = engine.sceneManager.activeScene.createRootEntity("narrow-ctrl");
      try {
        const makeNarrow = (parent: Entity, x: number) => {
          const child = parent.createChild("offset");
          child.transform.setScale(x, 2, 1);
          const box = child.addComponent(BoxCollider);
          box.center.set(1, 0, 0);
          box.size.set(4e-7, 1, 1);
          return box;
        };
        const box = makeNarrow(narrow, 1);
        const control = makeNarrow(narrowCtrl, next);
        const query = new Vector3(1, 0, 0);
        const closest = new Vector3();
        expect(box.getClosestPoint(query, closest)).toBe(0);
        const expected = control.getClosestPoint(query, closest);
        const controlX = closest.x;
        expect(expected).toBeGreaterThan(2e-7);

        box.entity.transform.setScale(next, 2, 1);
        const actual = box.getClosestPoint(query, closest);
        expect(actual).toBeCloseTo(expected, 10);
        expect(closest.x).toBeCloseTo(controlX, 10);
      } finally {
        narrow.destroy();
        narrowCtrl.destroy();
      }

      // Simultaneous -2^-21 translation + (1 + 2^-21) scale cancellation keeps exact world center across static/kinematic owners
      const shift = 2 ** -21;
      for (const [owner, edit] of [
        ["static", "setters"],
        ["static", "matrix-and-resize"],
        ["same-entity", "setters"],
        ["same-entity", "matrix-and-resize"],
        ["child", "setters"]
      ] as const) {
        const live = engine.sceneManager.activeScene.createRootEntity(`shift-live-${owner}-${edit}`);
        const controlRoot = engine.sceneManager.activeScene.createRootEntity(`shift-ctrl-${owner}-${edit}`);
        const applyEdit = (target: Entity) => {
          if (edit === "matrix-and-resize") {
            const m = new Matrix();
            Matrix.scaling(new Vector3(1 + shift, 2, 1), m);
            m.elements[12] = -shift;
            target.transform.localMatrix = m;
          } else {
            target.transform.setScale(1 + shift, 2, 1);
            target.transform.setPosition(-shift, 0, 0);
          }
        };
        try {
          const setup = (target: Entity, fromFinal: boolean) => {
            if (fromFinal) applyEdit(target);
            else target.transform.setScale(1, 2, 1);
            const body = owner === "static" ? null : target.addComponent(RigidBody);
            if (body) body.isKinematic = true;
            const holder = owner === "child" ? target.createChild("shape") : target;
            const box = holder.addComponent(BoxCollider);
            box.center.set(1, 0, 0);
            box.size.set(4e-7, fromFinal && edit === "matrix-and-resize" ? 3 : 1, 1);
            return box;
          };
          const box = setup(live, false);
          const control = setup(controlRoot, true);
          const point = new Vector3(1, 0, 0);
          const closest = new Vector3();
          expect(box.getClosestPoint(point, closest)).toBe(0);
          expect(control.getClosestPoint(point, closest)).toBe(0);

          applyEdit(live);
          if (edit === "matrix-and-resize") box.size.y = 3;
          expect(box.getClosestPoint(point, closest)).toBe(0);
        } finally {
          live.destroy();
          controlRoot.destroy();
        }
      }
    });
    it.each(["static-position", "static-center", "child-position", "body-center"] as const)(
      "syncs a small position edit without a scale change (%s)",
      (edit) => {
        const bodyEntity = root.createChild(edit);
        if (edit === "child-position" || edit === "body-center") bodyEntity.addComponent(RigidBody).isKinematic = true;
        const holder = edit === "child-position" ? bodyEntity.createChild("shape") : bodyEntity;
        const box = holder.addComponent(BoxCollider);
        box.size.set(4e-7, 1, 1);
        const point = new Vector3();
        const closest = new Vector3();
        expect(box.getClosestPoint(point, closest)).toBe(0);

        const offset = 2 ** -21;
        if (edit === "static-position" || edit === "child-position") holder.transform.setPosition(offset, 0, 0);
        else box.center.x = offset;
        expect(box.getClosestPoint(point, closest)).toBeCloseTo(offset - 2e-7, 10);
      }
    );
  });

  it.each(["static actor", "rigid body", "shape pose"] as const)(
    "applies a small authored rotation to the %s",
    (route) => {
      if (route !== "static actor") root.addComponent(RigidBody).isKinematic = true;
      const shapeEntity = route === "shape pose" ? root.createChild("child") : root;
      const box = shapeEntity.addComponent(BoxCollider);
      box.size.set(200000, 1, 0.04);
      const ray = new Ray(new Vector3(90000, 2, 0), new Vector3(0, -1, 0));
      const hit = new HitResult();
      expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);

      shapeEntity.transform.rotation.y = 0.00005;
      expect(physics.raycast(ray)).toBe(false);
      ray.origin.z = -0.07854;
      expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);
    }
  );

  describe("unchanged local pose under body motion", () => {
    it("accounts for signed body scale and intermediate transforms in the center of mass", () => {
      const bodyEntity = root.createChild("scaled body");
      bodyEntity.transform.setScale(-2, 3, 4);
      bodyEntity.transform.setRotation(0, 0, 90);
      const body = bodyEntity.addComponent(RigidBody);
      const middle = bodyEntity.createChild("rotated descendant");
      middle.transform.setPosition(1, 0, 0);
      middle.transform.setRotation(0, 90, 0);
      const child = middle.createChild("shape");
      child.transform.setPosition(0, 0, 0.5);
      child.addComponent(BoxCollider).center.z = 1;

      // The child origin + center are at (2.5, 0, 0) in body-local space before body scale (-2, 3, 4) -> (-5, 0, 0).
      const center = body.centerOfMass;
      expect(center.x).toBeCloseTo(-5, 6);
      expect(center.y).toBeCloseTo(0, 6);
      expect(center.z).toBeCloseTo(0, 6);
    });

    const verifyNoChurnWhileRotating = (
      setup: "child-position" | "child-center" | "child-mesh" | "same-entity-center" | "mirrored-parent"
    ) => {
      const bodyEntity = root.createChild(setup);
      bodyEntity.transform.setScale(setup === "mirrored-parent" ? -2 : 2, 3, 2);
      const body = bodyEntity.addComponent(RigidBody);
      body.isKinematic = true;
      const holder = setup === "same-entity-center" ? bodyEntity : bodyEntity.createChild("shape");
      if (setup === "child-position" || setup === "child-mesh") holder.transform.setPosition(1, 0, 0.25);
      let collider: BoxCollider | MeshCollider;
      if (setup === "child-mesh") {
        const mesh = holder.addComponent(MeshCollider);
        mesh.isConvex = true;
        mesh.mesh = PrimitiveMesh.createCuboid(engine, 1, 1, 1, { keepMeshData: true });
        collider = mesh;
      } else {
        collider = holder.addComponent(BoxCollider);
      }
      if (setup === "child-center" || setup === "same-entity-center") collider.center.set(1, 0, 0.25);

      const center = new Vector3();
      const closest = new Vector3();
      const hit = new HitResult();
      const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
      const expectHit = () => {
        Vector3.transformCoordinate(collider.center, holder.transform.worldMatrix, center);
        ray.origin.set(center.x, 8, center.z);
        expect(physics.raycast(ray, hit) && hit.collider === collider).toBe(true);
        expect(collider.getClosestPoint(center, closest)).toBe(0);
      };
      expectHit();

      const inertia = body.inertiaTensor.x;
      const shape = collider["_nativeShape"]!;
      const geometryWrites = vi.spyOn(
        shape["_physX"],
        setup === "child-mesh" ? "_pxShapeSetConvexMesh" : "_pxShapeSetBox"
      );
      const poseWrites = vi.spyOn(shape, "setLocalPose");
      const massRebuilds = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
      for (let step = 1; step <= 90; step++) {
        bodyEntity.transform.setRotation(0, step * 3.7, 0);
        expectHit();
      }
      expect(body.inertiaTensor.x).toBe(inertia);
      expect(collider["_nativeShape"]).toBe(shape);
      expect(geometryWrites).not.toHaveBeenCalled();
      expect(poseWrites).not.toHaveBeenCalled();
      expect(massRebuilds).not.toHaveBeenCalled();
    };

    it.each(["same-entity-center", "child-position", "child-center", "child-mesh", "mirrored-parent"] as const)(
      "writes no native geometry, local pose, or mass while a body rotates around an unchanged scale axis (%s)",
      verifyNoChurnWhileRotating
    );

    it.each([true, false])(
      "writes no native geometry, local pose, or mass while translating a compound body (kinematic=%s)",
      (kinematic) => {
        const bodyEntity = root.createChild("translating body");
        const body = bodyEntity.addComponent(RigidBody);
        body.isKinematic = kinematic;
        body.useGravity = false;
        const child = bodyEntity.createChild("shape");
        child.transform.setPosition(0.2, 0, 0);
        const box = child.addComponent(BoxCollider);
        const hit = new HitResult();
        const ray = new Ray(new Vector3(0.2, 8, 0), new Vector3(0, -1, 0));
        const expectHit = () => {
          ray.origin.x = child.transform.worldPosition.x;
          expect(physics.raycast(ray, hit) && hit.collider === box).toBe(true);
        };
        expectHit();

        const inertia = body.inertiaTensor.x;
        const shape = box["_nativeShape"]!;
        const geometryWrites = vi.spyOn(shape["_physX"], "_pxShapeSetBox");
        const poseWrites = vi.spyOn(shape, "setLocalPose");
        const massRebuilds = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
        for (let step = 1; step <= 90; step++) {
          bodyEntity.transform.setPosition(step % 2 === 0 ? 0 : 128, 0, 0);
          expectHit();
        }
        expect(body.inertiaTensor.x).toBe(inertia);
        expect(box["_nativeShape"]).toBe(shape);
        expect(geometryWrites).not.toHaveBeenCalled();
        expect(poseWrites).not.toHaveBeenCalled();
        expect(massRebuilds).not.toHaveBeenCalled();
      }
    );

    it("mirrors Collider.center under negative scale for static colliders and compound pose-only updates", () => {
      const hit = new HitResult();
      const staticEntity = root.createChild("static-mirrored-box");
      staticEntity.transform.setScale(-1, 1, 1);
      const staticBox = staticEntity.addComponent(BoxCollider);
      staticBox.size.set(1, 1, 1);
      staticBox.center.set(2, 0, 0);
      expect(physics.raycast(new Ray(new Vector3(-2, 5, 0), new Vector3(0, -1, 0)), 10, hit)).toBe(true);
      expect(hit.collider).toBe(staticBox);
      expect(physics.raycast(new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0)), 10)).toBe(false);

      const bodyEntity = root.createChild("compound-mirrored-body");
      bodyEntity.transform.setScale(-1, 1, 1);
      bodyEntity.addComponent(RigidBody).isKinematic = true;
      const child = bodyEntity.createChild("mirrored-child");
      child.transform.setPosition(0, 0, 0);
      const childBox = child.addComponent(BoxCollider);
      childBox.size.set(1, 1, 1);
      childBox.center.set(2, 0, 0);
      expect(physics.raycast(new Ray(new Vector3(-2, 5, 0), new Vector3(0, -1, 0)), 10, hit)).toBe(true);
      expect(hit.collider).toBe(childBox);
      expect(physics.raycast(new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0)), 10)).toBe(false);

      // Subsequent position-only child edit must preserve signed world scale.
      child.transform.setPosition(0, 0, 3);
      expect(physics.raycast(new Ray(new Vector3(-2, 5, 3), new Vector3(0, -1, 0)), 10, hit)).toBe(true);
      expect(hit.collider).toBe(childBox);
      expect(physics.raycast(new Ray(new Vector3(2, 5, 3), new Vector3(0, -1, 0)), 10)).toBe(false);
    });

    it("applies localPose to replacement shape before replaceShape when CapsuleCollider degenerates", () => {
      const entity = root.createChild("capsule-replace-order");
      const capsule = entity.addComponent(CapsuleCollider);
      capsule.center.set(1, 2, 3);
      capsule.radius = 1;
      capsule.height = 4;
      const ray = new Ray(new Vector3(1, 10, 3), new Vector3(0, -1, 0));
      expect(physics.raycast(ray, 20)).toBe(true);

      const events: string[] = [];
      const actor = capsule._staticActor!;
      const nativePhysics = engine._nativePhysics!;
      const origCreateSphere = nativePhysics.createSphereShape.bind(nativePhysics);
      const createSpy = vi.spyOn(nativePhysics, "createSphereShape").mockImplementation((...args) => {
        const shape = origCreateSphere(...args);
        const origSetPose = shape.setLocalPose.bind(shape);
        vi.spyOn(shape, "setLocalPose").mockImplementation((pos, rot) => {
          events.push("setLocalPose");
          origSetPose(pos, rot);
        });
        return shape;
      });
      const replaceSpy = vi.spyOn(actor, "replaceShape").mockImplementation(function (this: any, prev, next) {
        events.push("replaceShape");
        return Object.getPrototypeOf(this).replaceShape.call(this, prev, next);
      });

      try {
        capsule.height = 2;
        expect(physics.raycast(ray, 20)).toBe(true);
        expect(events).toEqual(["setLocalPose", "replaceShape"]);
      } finally {
        createSpy.mockRestore();
        replaceSpy.mockRestore();
      }
    });

    it.each(["position", "child position", "center"] as const)(
      "combines %s and size changes in either order",
      (property) => {
        if (property === "child position") root.addComponent(RigidBody).isKinematic = true;
        const box = root.createChild().addComponent(BoxCollider);
        const offset = property === "center" ? box.center : box.entity.transform.position;
        const ray = new Ray(new Vector3(-10, 0, 0), new Vector3(1, 0, 0));
        const hit = new HitResult();
        expect(physics.raycast(ray, hit)).toBe(true);
        offset.x = 4;
        box.size.x = 2;
        expect(physics.raycast(ray, hit)).toBe(true);
        expect(hit.distance).toBeCloseTo(13);
        box.size.x = 4;
        offset.x = 8;
        expect(physics.raycast(ray, hit)).toBe(true);
        expect(hit.distance).toBeCloseTo(16);
      }
    );

    it("updates child center and size independently and reattaches after either becomes invalid", () => {
      root.addComponent(RigidBody).isKinematic = true;
      const box = root.createChild().addComponent(BoxCollider);
      const ray = new Ray(new Vector3(3, 5, 0), new Vector3(0, -1, 0));
      expect(physics.raycast(ray)).toBe(false);
      const lookup = vi.spyOn(box, "_updateAttachedBody");
      const geometry = vi.spyOn(box as any, "_syncGeometry");
      box.center.x = 3;
      expect(physics.raycast(ray)).toBe(true);
      expect(geometry).not.toHaveBeenCalled();

      const pose = vi.spyOn(box as any, "_syncShapePose");
      ray.origin.x = 4;
      expect(physics.raycast(ray)).toBe(false);
      box.size.x = 3;
      expect(physics.raycast(ray)).toBe(true);
      expect(pose).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();

      for (const field of [box.center, box.size]) {
        field.x = NaN;
        expect(physics.raycast(ray)).toBe(false);
        field.x = 3;
        expect(physics.raycast(ray)).toBe(true);
      }
    });

    it("keeps child offset and center across capsule direction changes and sphere replacements", () => {
      root.addComponent(RigidBody).isKinematic = true;
      const child = root.createChild();
      child.transform.position.x = 4;
      const capsule = child.addComponent(CapsuleCollider);
      capsule.center.z = 3;
      capsule.radius = 0.5;
      capsule.height = 4;
      const ray = new Ray(new Vector3(5.5, 5, 3), new Vector3(0, -1, 0));
      expect(physics.raycast(ray)).toBe(false);
      const sync = vi.spyOn(capsule, "_sync");
      capsule.direction = CapsuleColliderDirection.X;
      expect(physics.raycast(ray)).toBe(true);
      expect(sync).toHaveBeenCalledOnce();

      // Editing height alone replaces the shape at the diameter threshold.
      const previous = capsule["_nativeShape"];
      capsule.height = 2 * capsule.radius;
      expect(physics.raycast(ray)).toBe(false);
      const sphere = capsule["_nativeShape"];
      expect(sphere).not.toBe(previous);
      ray.origin.x = 4;
      const hit = new HitResult();
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.collider).toBe(capsule);
      expect(hit.point.y).toBeCloseTo(capsule.radius);
      expect(sync).toHaveBeenCalledTimes(2);

      capsule.height = 4;
      ray.origin.x = 5.5;
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.collider).toBe(capsule);
      expect(capsule["_nativeShape"]).not.toBe(sphere);
      expect(sync).toHaveBeenCalledTimes(3);
    });

    it("keeps pose-only updates across consecutive position and rotation writes without redundant RigidBody lookup", () => {
      const bodyEntity = root.createChild("compound-body");
      const body = bodyEntity.addComponent(RigidBody);
      body.isKinematic = true;
      const child = bodyEntity.createChild("child-box");
      const box = child.addComponent(BoxCollider);
      box.size = new Vector3(4, 1, 1);

      const closest = new Vector3();
      expect(box.getClosestPoint(new Vector3(2, 0, 0), closest)).toBe(0);
      const findBody = vi.spyOn(box, "_updateAttachedBody");

      // Position then rotation: reading world pose re-arms separate Transform change notifications.
      child.transform.worldPosition;
      child.transform.worldRotationQuaternion;
      child.transform.setPosition(10, 0, 0);
      child.transform.setRotation(0, 90, 0);
      expect(box.getClosestPoint(new Vector3(10, 0, 2), closest)).toBeCloseTo(0, 5);
      expect(box.getClosestPoint(new Vector3(12, 0, 0), closest)).toBeCloseTo(1.5, 5);
      expect(findBody).not.toHaveBeenCalled();

      // Rotation then position.
      child.transform.worldPosition;
      child.transform.worldRotationQuaternion;
      child.transform.setRotation(0, 0, 0);
      child.transform.setPosition(-10, 0, 0);
      expect(box.getClosestPoint(new Vector3(-12, 0, 0), closest)).toBe(0);
      expect(box.getClosestPoint(new Vector3(-10, 0, 2), closest)).toBeCloseTo(1.5, 5);
      expect(findBody).not.toHaveBeenCalled();

      // Neither edit order changes the path to the body.
      child.transform.worldPosition;
      child.transform.setPosition(5, 0, 0);
      child.transform.setScale(2, 1, 1);
      expect(box.getClosestPoint(new Vector3(9, 0, 0), closest)).toBe(0);
      expect(findBody).not.toHaveBeenCalled();

      child.transform.worldPosition;
      child.transform.setScale(1, 1, 1);
      child.transform.setPosition(6, 0, 0);
      expect(box.getClosestPoint(new Vector3(8, 0, 0), closest)).toBe(0);
      expect(box.getClosestPoint(new Vector3(9, 0, 0), closest)).toBeCloseTo(1, 5);
      expect(findBody).not.toHaveBeenCalled();

      // Reparenting onto another RigidBody must update ownership.
      const otherEntity = root.createChild("other-body");
      otherEntity.transform.setPosition(0, 20, 0);
      const otherBody = otherEntity.addComponent(RigidBody);
      otherBody.isKinematic = true;
      child.transform.worldPosition;
      child.transform.setPosition(0, 0, 0);
      otherEntity.addChild(child);
      expect(box.getClosestPoint(new Vector3(0, 20, 0), closest)).toBe(0);
      expect(findBody).toHaveBeenCalledOnce();
      expect(box.attachedBody).toBe(otherBody);
      expect(findBody).toHaveBeenCalledOnce();
    });
  });

  it("registers colliders with the scene's engine only while active", () => {
    const map = engine._collidersById;
    expect(Object.getPrototypeOf(map)).toBeNull();

    const detached = engine.createEntity("detached-collider");
    const box = detached.addComponent(BoxCollider);
    const cloned = detached.clone();
    const clonedBox = cloned.getComponent(BoxCollider)!;

    const target = root.createChild("trigger-probe");
    target.transform.setPosition(0.4, 0, 0);
    target.addComponent(RigidBody).isKinematic = true;
    const targetBox = target.addComponent(BoxCollider);
    targetBox.isTrigger = true;
    const recorder = target.addComponent(CollisionRecorder);

    const ray = new Ray(new Vector3(-0.3, 5, 0), new Vector3(0, -1, 0));
    const hit = new HitResult();

    try {
      expect(map[box._id]).toBeUndefined();
      expect(map[clonedBox._id]).toBeUndefined();
      expect(physics.raycast(ray, 10, hit)).toBe(false);

      root.addChild(detached);
      expect(map[box._id]).toBe(box);
      expect(map[clonedBox._id]).toBeUndefined();
      expect(physics.raycast(ray, 10, hit)).toBe(true);
      expect(hit.collider).toBe(box);
      physics._update(physics.fixedTimeStep);
      expect(recorder.onTriggerEnter).toHaveBeenCalledWith(box, targetBox);

      recorder.onTriggerEnter.mockClear();
      root.removeChild(detached);
      expect(map[box._id]).toBeUndefined();
      expect(physics.raycast(ray, 10, hit)).toBe(false);

      root.addChild(detached);
      expect(map[box._id]).toBe(box);
      expect(physics.raycast(ray, 10, hit)).toBe(true);
      expect(hit.collider).toBe(box);
      physics._update(physics.fixedTimeStep);
      expect(recorder.onTriggerEnter).toHaveBeenCalledWith(box, targetBox);
    } finally {
      detached.destroy();
      cloned.destroy();
    }
  });

  it("uses aligned default dimensions for primitive colliders", () => {
    const box = root.createChild("default-box").addComponent(BoxCollider);
    const sphere = root.createChild("default-sphere").addComponent(SphereCollider);
    const capsule = root.createChild("default-capsule").addComponent(CapsuleCollider);

    expectPoint(box.size, 1, 1, 1);
    expect(sphere.radius).toBe(0.5);
    expect(capsule.radius).toBe(0.5);
    expect(capsule.height).toBe(2);
  });

  it("logs an error and returns -1 without changing the output for invalid getClosestPoint inputs", () => {
    const box = root.addComponent(BoxCollider);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const closest = new Vector3(7, 8, 9);

    for (const bad of [NaN, Infinity, -Infinity, 1e39]) {
      expect(box.getClosestPoint(new Vector3(bad, 0, 0), closest)).toBe(-1);
      expectPoint(closest, 7, 8, 9);
      expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("finite Float32"));
      expect(errors.mock.calls[0][0]).not.toContain("not in simulation");
      errors.mockClear();
    }

    expect(box.getClosestPoint(new Vector3(2, 0, 0), closest)).toBeCloseTo(1.5, 4);
    expect(errors).not.toHaveBeenCalled();
  });

  it("detaches non-finite collider centers and world poses cleanly and recovers without leaking shapes", () => {
    const healthy = root.createChild("healthy");
    healthy.transform.setPosition(20, 10, 0);
    const healthyBox = healthy.addComponent(BoxCollider);

    const staticEntity = root.createChild("bad-initial-static");
    staticEntity.transform.setPosition(NaN, 0, 0);
    const staticBox = staticEntity.addComponent(BoxCollider);
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0)), hit)).toBe(false);
    expect(
      physics.raycast(new Ray(new Vector3(20, 15, 0), new Vector3(0, -1, 0)), hit) && hit.collider === healthyBox
    ).toBe(true);

    staticEntity.transform.setPosition(0, 0, 0);
    const rayX = new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0));
    expect(physics.raycast(rayX, hit) && hit.collider === staticBox).toBe(true);

    // Non-finite live static worldPosition on poseOnly path must detach instead of leaving a stale hitbox.
    staticEntity.transform.setPosition(Infinity, 0, 0);
    expect(physics.raycast(rayX)).toBe(false);
    staticEntity.transform.setPosition(0, 0, 0);
    expect(physics.raycast(rayX, hit) && hit.collider === staticBox).toBe(true);

    // Zero or non-finite rotation quaternion must detach and recover cleanly.
    staticEntity.transform.rotationQuaternion.set(0, 0, 0, 0);
    expect(physics.raycast(rayX)).toBe(false);
    staticEntity.transform.rotationQuaternion.set(0, 0, 0, 1);
    expect(physics.raycast(rayX, hit) && hit.collider === staticBox).toBe(true);
    staticEntity.transform.rotationQuaternion.set(NaN, 0, 0, 1);
    expect(physics.raycast(rayX)).toBe(false);
    staticEntity.transform.rotationQuaternion.set(0, 0, 0, 1);
    expect(physics.raycast(rayX, hit) && hit.collider === staticBox).toBe(true);

    // Child collider on kinematic RigidBody with NaN center and poseOnly transform update.
    const bodyEntity = root.createChild("pose-body");
    bodyEntity.addComponent(RigidBody).isKinematic = true;
    const child = bodyEntity.createChild("pose-child");
    const capsule = child.addComponent(CapsuleCollider);
    capsule.center.set(2, 0, 0);
    const bodyRay = new Ray(new Vector3(2, 5, 0), new Vector3(0, -1, 0));
    expect(physics.raycast(bodyRay, hit) && hit.collider === capsule).toBe(true);

    capsule.center.x = NaN;
    expect(physics.raycast(bodyRay)).toBe(false);
    capsule.center.x = 2;
    expect(physics.raycast(bodyRay, hit) && hit.collider === capsule).toBe(true);

    child.transform.setPosition(NaN, 0, 0);
    expect(physics.raycast(bodyRay)).toBe(false);
    child.transform.setPosition(0, 0, 0);
    expect(physics.raycast(bodyRay, hit) && hit.collider === capsule).toBe(true);

    // Same-frame shape replacement + NaN center must not leak or corrupt the replacement shape.
    capsule.height = 1; // triggers capsule -> sphere replacement
    capsule.center.x = NaN;
    expect(physics.raycast(bodyRay)).toBe(false);
    capsule.center.x = 2;
    expect(physics.raycast(bodyRay, hit) && hit.collider === capsule).toBe(true);
    expect(hit.point.y).toBeCloseTo(0.5, 4);
  });
});
