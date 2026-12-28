import { createPhysics, expectRejectedValues } from "../../utils/physics";
import {
  AnimationClip,
  AnimationQuaternionCurve,
  AnimationVector3Curve,
  Engine,
  Entity,
  BoxCollider,
  FixedJoint,
  HingeJoint,
  HitResult,
  RigidBody,
  RigidBodyConstraints,
  SphereCollider,
  MeshCollider,
  PhysicsMaterial,
  PlaneCollider,
  PrimitiveMesh,
  Scene,
  Script,
  Transform
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import { HorizontalAlignmentMode, UITransform } from "@galacean/engine-ui";
import { vi, describe, beforeAll, afterAll, beforeEach, afterEach, expect, it } from "vitest";
import { PrefabParser } from "../../../../packages/loader/src/prefab/PrefabParser";

describe("RigidBody", function () {
  let engine: Engine;
  let rootEntity: Entity;
  let backend: ReturnType<typeof createPhysics>;

  function addPlane(x: number, y: number, z: number) {
    const planeEntity = rootEntity.createChild("PlaneEntity");
    planeEntity.transform.setPosition(x, y, z);
    planeEntity.transform.setScale(20, 1, 20);

    const physicsPlane = planeEntity.addComponent(PlaneCollider);
    const material = new PhysicsMaterial(engine);
    material.dynamicFriction = 0;
    material.staticFriction = 0;
    physicsPlane.material = material;
    return planeEntity;
  }

  function addBox(cubeSize: Vector3, dynamic: boolean, pos: Vector3) {
    const boxEntity = rootEntity.createChild("BoxEntity");
    boxEntity.transform.setPosition(pos.x, pos.y, pos.z);

    const physicsBox = boxEntity.addComponent(BoxCollider);
    const material = new PhysicsMaterial(engine);
    material.dynamicFriction = 0;
    material.staticFriction = 0;
    physicsBox.material = material;
    physicsBox.size = cubeSize;
    if (dynamic) {
      const body = boxEntity.addComponent(RigidBody);
      body.automaticCenterOfMass = false;
      body.automaticInertiaTensor = false;
    }
    return boxEntity;
  }

  function useFixedTimeStep(): number {
    const step = engine.sceneManager.activeScene.physics.fixedTimeStep;
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(step);
    return step;
  }

  function hitsBoxAtX(box: BoxCollider, x: number): boolean {
    const ray = new Ray(new Vector3(x, 0, 3), new Vector3(0, 0, -1));
    const hit = new HitResult();
    return box.entity.scene.physics.raycast(ray, 6, hit) && hit.collider === box;
  }

  function formatValue(value: number) {
    return Math.round(value * 100000) / 100000;
  }

  beforeAll(async function () {
    backend = createPhysics();
    engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      physics: backend
    });

    rootEntity = engine.sceneManager.activeScene.createRootEntity("root");
  });

  afterAll(() => engine.destroy());

  beforeEach(function () {
    while (rootEntity.children.length) {
      rootEntity.children[0].destroy();
    }
    engine.resourceManager.gc();
  });

  afterEach(() => vi.restoreAllMocks());

  it.each(["root translation", "root rotation", "child rotation"])(
    "syncs consecutive %s edits without reading the world matrix",
    (edit) => {
      const entity =
        edit === "child rotation" ? rootEntity.createChild() : engine.sceneManager.activeScene.createRootEntity();
      const body = entity.addComponent(RigidBody);
      body.isKinematic = true;
      const box = entity.addComponent(BoxCollider);
      box.center.x = 2;
      const transform = entity.transform;
      const position = new Vector3();
      const rotation = new Quaternion();
      try {
        expect(hitsBoxAtX(box, 2)).toBe(true);
        const matrix = vi.spyOn(transform, "worldMatrix", "get");
        for (const step of [1, 2]) {
          const moving = edit === "root translation";
          if (moving) transform.position.x = 3 * step;
          else transform.setRotation(0, 180 * step, 0);
          const x = moving ? 3 * step : 0;
          expect(hitsBoxAtX(box, x + (moving || step === 2 ? 2 : -2))).toBe(true);
          body._nativeActor!.getWorldTransform(position, rotation);
          expect(position.x).toBeCloseTo(x);
          expect(Math.abs(rotation.y)).toBeCloseTo(moving || step === 2 ? 0 : 1);
        }
        expect(matrix).not.toHaveBeenCalled();
      } finally {
        entity.destroy();
      }
    }
  );

  it("linearDamping", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.linearVelocity = new Vector3(1, 0, 0);
    boxCollider.linearDamping = 0;
    expect(boxCollider.linearDamping).eq(0);

    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(1);

    boxCollider.linearDamping = 0.1;
    expect(boxCollider.linearDamping).eq(0.1);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(0.90476);
  });

  it("angularDamping", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.angularVelocity = new Vector3(0, 1, 0);
    boxCollider.angularDamping = 0;
    expect(boxCollider.angularDamping).eq(0);

    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.angularVelocity.y)).eq(1);

    boxCollider.angularDamping = 0.1;
    expect(boxCollider.angularDamping).eq(0.1);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.angularVelocity.y)).eq(0.90476);
  });

  it("linearVelocity", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(0);
    expect(formatValue(box.transform.position.x)).eq(0);

    boxCollider.linearVelocity = new Vector3(1, 0, 0);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(1);
    expect(formatValue(box.transform.position.x)).eq(1);
  });

  it("omits invalid vectors when creating a body or its clone without rewriting the source", () => {
    const entity = new Entity(engine);
    const body = entity.addComponent(RigidBody);
    body.linearVelocity.set(1, 2, 3);
    body.centerOfMass.set(2, 1, 3);
    body.inertiaTensor.set(2, 3, 4);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    body.linearVelocity.x = NaN;
    body.angularVelocity.set(4, Infinity, 1e40);
    body.centerOfMass.y = NaN;
    body.inertiaTensor.x = -1;
    expect(error).toHaveBeenCalledTimes(4);

    const clone = entity.clone();
    expect(body.linearVelocity.x).toBeNaN();
    expect(body.angularVelocity.y).toBe(Infinity);
    expect(body.centerOfMass.y).toBeNaN();
    expect(body.inertiaTensor.x).toBe(-1);
    const createActor = vi.spyOn(backend, "createDynamicActor");
    rootEntity.addChild(entity);
    rootEntity.addChild(clone);
    expect(createActor).toHaveBeenCalledTimes(2);
    for (const [options] of createActor.mock.calls) {
      expect(options.linearVelocity).toBeUndefined();
      expect(options.angularVelocity).toBeUndefined();
      expect(options.centerOfMass).toBeUndefined();
      expect(options.inertiaTensor).toBeUndefined();
    }
  });

  it("rejects edits through the same velocity reference until all components are valid", () => {
    const body = rootEntity.createChild().addComponent(RigidBody);
    for (const key of ["linearVelocity", "angularVelocity"] as const) {
      const velocity = body[key];
      velocity.set(1, 2, 3);
      velocity.x = NaN;
      velocity.z = 4;
      expect(velocity.x).toBeNaN();
      velocity.x = 5;
      expect(body[key]).toMatchObject({ x: 5, y: 2, z: 4 });
    }
  });

  it("uses the actor's manual mass properties when a component edit failed before recomputation", () => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    entity.addComponent(BoxCollider);
    const actor = body._nativeActor!;
    const update = vi.spyOn(actor, "updateMassAndInertia");
    body.centerOfMass.set(0, 1, 0);
    body.centerOfMass.x = Infinity;
    body.mass = 2;
    engine.update();
    expect(update).toHaveBeenCalledWith(2, expect.objectContaining({ x: 0, y: 1, z: 0 }), null);
    expect(body.centerOfMass.x).toBe(Infinity);

    body.automaticCenterOfMass = true;
    body.inertiaTensor.set(1, 2, 3);
    body.inertiaTensor.y = NaN;
    body.mass = 3;
    engine.update();
    expect(update).toHaveBeenCalledWith(3, null, expect.objectContaining({ x: 1, y: 2, z: 3 }));
    expect(body.inertiaTensor.y).toBeNaN();
    expect(Number.isFinite(entity.transform.position.x)).toBe(true);
  });

  it("rejects non-finite initial velocities and submits valid velocities on a detached clone", () => {
    useFixedTimeStep();
    const api = backend._physX;
    const linearWrites = vi.spyOn(api, "_pxBodySetLinearVelocity");
    const angularWrites = vi.spyOn(api, "_pxBodySetAngularVelocity");
    const entity = new Entity(engine);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    body.linearVelocity = new Vector3(NaN, 1, 0);
    body.angularVelocity = new Vector3(0, NaN, 1);
    expect(error).toHaveBeenCalledTimes(2);
    const clone = entity.clone();
    const clonedBody = clone.getComponent(RigidBody)!;
    rootEntity.addChild(clone);
    expect(linearWrites).not.toHaveBeenCalled();
    expect(angularWrites).not.toHaveBeenCalled();
    expect(clonedBody.linearVelocity.lengthSquared()).toBe(0);
    expect(clonedBody.angularVelocity.lengthSquared()).toBe(0);

    body.linearVelocity.set(2, 1, 0);
    body.angularVelocity.set(0, 3, 1);
    rootEntity.addChild(entity);
    expect(linearWrites).toHaveBeenCalledTimes(1);
    expect(angularWrites).toHaveBeenCalledTimes(1);
    expect(body.linearVelocity).toMatchObject({ x: 2, y: 1, z: 0 });
    expect(body.angularVelocity).toMatchObject({ x: 0, y: 3, z: 1 });
    engine.update();
    expect(clonedBody.linearVelocity.lengthSquared()).toBe(0);
    expect(body.linearVelocity.x).toBeGreaterThan(0);
  });

  it("angularVelocity", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.angularVelocity.y)).eq(0);
    expect(formatValue(box.transform.rotation.y)).eq(0);

    boxCollider.angularVelocity = new Vector3(0, Math.PI / 4, 0);
    boxCollider.angularDamping = 0;
    engine.sceneManager.activeScene.physics._update(1);
    expect(boxCollider.angularVelocity.y).toBeCloseTo(Math.PI / 4, 6);
    expect(formatValue(box.transform.rotation.y)).closeTo(45, 0.0001);

    boxCollider.maxAngularVelocity = Math.PI / 8;
    engine.sceneManager.activeScene.physics._update(1);
    expect(boxCollider.angularVelocity.y).toBeCloseTo(Math.PI / 8, 6);
  });

  it("syncs edits on the free axis after writing back a horizontally aligned body", () => {
    const parent = rootEntity.createChild();
    parent.addComponent(UITransform);
    const entity = parent.createChild();
    const transform = entity.transform as UITransform;
    transform.horizontalAlignment = HorizontalAlignmentMode.Center;
    const collider = entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.linearVelocity.set(0, 120, 0);

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    // Reading worldPosition here would clear the layout's dirty flag and mask a missed notification.
    transform.position.y = 5;
    const hit = new HitResult();
    expect(physics.raycast(new Ray(new Vector3(0, 5, -2), new Vector3(0, 0, 1)), 4, hit)).toBe(true);
    expect(hit.collider).toBe(collider);
  });

  it("mass", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);

    boxCollider.mass = 1;
    expect(boxCollider.mass).eq(1);
    boxCollider.applyForce(new Vector3(1, 0, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(0.01667);
    boxCollider.mass = 0.01;
    expect(boxCollider.mass).eq(0.01);

    boxCollider.linearVelocity.x = 0;
    boxCollider.applyForce(new Vector3(1, 0, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.linearVelocity.x)).eq(1.66667);
  });

  it.each(["automatic", "manual", "disabled while editing", "disabled after editing"] as const)(
    "applies a pending mass once when %s",
    (mode) => {
      const physics = engine.sceneManager.activeScene.physics;
      const entity = rootEntity.createChild("body");
      entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      body.useGravity = false;
      physics._update(physics.fixedTimeStep);

      const actor = body._nativeActor!;
      const setMassProperties = vi.spyOn(actor, "setMassProperties");
      const updateMassAndInertia = vi.spyOn(actor, "updateMassAndInertia");
      const manual = mode !== "automatic";
      if (mode === "disabled while editing") body.enabled = false;
      body.mass = 10;
      if (mode === "disabled after editing") body.enabled = false;
      if (manual) {
        body.centerOfMass = new Vector3();
        body.inertiaTensor = new Vector3(1, 1, 1);
        body.automaticCenterOfMass = false;
        body.automaticInertiaTensor = false;
      }
      body.enabled = true;
      body.applyForce(new Vector3(10, 0, 0));
      physics._update(physics.fixedTimeStep);

      expect(body.linearVelocity.x).toBeCloseTo(physics.fixedTimeStep, 5);
      if (manual) {
        expect(setMassProperties.mock.calls.filter(([mass]) => mass !== undefined)).toEqual([[10]]);
        expect(updateMassAndInertia).not.toHaveBeenCalled();
      } else {
        expect(updateMassAndInertia).toHaveBeenCalledExactlyOnceWith(10, null, null);
        expect(setMassProperties).not.toHaveBeenCalled();
      }
    }
  );

  it("cancels multiple queued mass updates and applies the latest masses after re-enabling", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const bodies = [0, 5, 10].map((x) => {
      const entity = rootEntity.createChild();
      entity.transform.setPosition(x, 0, 0);
      entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      body.useGravity = false;
      return body;
    });
    physics._update(physics.fixedTimeStep);

    for (let i = 0; i < bodies.length; i++) bodies[i].mass = i + 2;
    bodies[0].enabled = bodies[2].enabled = false;
    bodies[0].enabled = bodies[2].enabled = true;
    const force = new Vector3(12, 0, 0);
    for (const body of bodies) body.applyForce(force);
    physics._update(physics.fixedTimeStep);

    for (let i = 0; i < bodies.length; i++) {
      expect(bodies[i].linearVelocity.x).toBeCloseTo((12 / (i + 2)) * physics.fixedTimeStep, 5);
    }
  });

  it.each([true, false])("does not resync colliders owned by an independent RigidBody (enabled: %s)", (enabled) => {
    const physics = engine.sceneManager.activeScene.physics;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const outer = rootEntity.createChild();
      const body = outer.addComponent(RigidBody);
      const ownedBox = outer.createChild().addComponent(BoxCollider);
      const ownedPlane = outer.createChild().addComponent(PlaneCollider);
      const nested = outer.createChild();
      const nestedBody = nested.addComponent(RigidBody);
      const nestedCollider = nested.createChild().addComponent(PlaneCollider);
      nestedBody.enabled = enabled;

      const ray = new Ray(new Vector3(0, 8, 0), new Vector3(0, -1, 0));
      physics.raycast(ray, 10);
      const ownedBoxSync = vi.spyOn(ownedBox, "_sync");
      const ownedPlaneSync = vi.spyOn(ownedPlane, "_sync");
      const nestedSync = vi.spyOn(nestedCollider, "_sync");
      body.isKinematic = true;
      physics.raycast(ray, 10);
      expect(ownedBoxSync).not.toHaveBeenCalled();
      expect(ownedPlaneSync).toHaveBeenCalledOnce();
      expect(nestedSync).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it("keeps infinite mass when enabling automatic inertia in the same batch", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const entity = addBox(new Vector3(1, 1, 1), true, new Vector3());
    const body = entity.getComponent(RigidBody);
    body.useGravity = false;
    physics._update(physics.fixedTimeStep);

    body.mass = 0;
    body.automaticInertiaTensor = true;
    body.applyForce(new Vector3(10, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(body.linearVelocity.x).toBeCloseTo(0, 6);
  });

  it.each([false, true])("updates the center of an infinite-mass body regardless of a prior read (%s)", (readFirst) => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    body.inertiaTensor = new Vector3(2, 3, 4);
    const box = entity.addComponent(BoxCollider);
    box.center.x = 3;
    if (readFirst) expect(body.centerOfMass.x).toBe(3);
    body.mass = 0;
    expect(body.centerOfMass.x).toBe(3);
    box.center.x = 7;
    expect(body.centerOfMass.x).toBe(7);

    body.applyForce(new Vector3(1 / step, 0, 0));
    body.applyTorque(new Vector3(0, 0, 4 / step));
    engine.update();
    expect(body.linearVelocity.x).toBe(0);
    expect(body.angularVelocity.z).toBeCloseTo(1);
  });

  it.each([
    [1, false],
    [1, true],
    [1e-15, false],
    [1e-15, true]
  ] as const)("derives consistent automatic inertia at zero mass (scale=%s, read=%s)", (scale, readFirst) => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    const box = entity.addComponent(BoxCollider);
    box.size.set(2, 4, 6);
    box.center.x = 3;
    body.mass = 2;
    if (readFirst) expect(body.inertiaTensor.z).toBeCloseTo(10 / 3);
    entity.transform.setScale(scale, scale, scale);
    body.mass = 0;

    const clone = entity.clone();
    clone.transform.setPosition(0, 0, 20);
    rootEntity.addChild(clone);
    const cloneBody = clone.getComponent(RigidBody);
    const torque = new Vector3(0, 0, 4 / step);
    body.applyTorque(torque);
    cloneBody.applyTorque(torque);
    engine.update();

    const inertia = scale === 1 ? 5 / 3 : 1;
    expect(body.inertiaTensor.z).toBeCloseTo(inertia);
    expect(body.angularVelocity.z).toBeCloseTo(4 / inertia);
    expect(cloneBody.angularVelocity.z).toBeCloseTo(4 / inertia);
  });

  it("preserves a finite pose through a shrink animation and restores the mass frame when the shape grows again", () => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    const box = entity.addComponent(BoxCollider);
    box.center.x = 3;
    for (let i = 0; i < 150; i++) {
      entity.transform.scale.scale(0.8);
      engine.update();
    }
    expect(entity.transform.worldPosition).toMatchObject({ x: 0, y: 0, z: 0 });

    body.mass = 7;
    body.applyForce(new Vector3(14 / step, 0, 0));
    engine.update();
    expect(body.linearVelocity.x).toBeCloseTo(2);
    entity.transform.setScale(1, 1, 1);
    expect(body.centerOfMass.x).toBe(3);
  });

  it.each(["removed", "trigger"])("resets the automatic center when the last solid is %s at infinite mass", (edit) => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.mass = 0;
    const box = entity.addComponent(BoxCollider);
    box.center.x = 3;
    expect(body.centerOfMass.x).toBe(3);
    if (edit === "removed") box.destroy();
    else box.isTrigger = true;
    expect(body.centerOfMass.x).toBe(0);
  });

  it.each([0, 1])("keeps the world mass frame fixed when the box grows about the same center (mass=%s)", (mass) => {
    const entity = rootEntity.createChild();
    entity.transform.setPosition(2.5, 3.5, 4.5);
    entity.transform.setRotation(23, 53, 61);
    const body = entity.addComponent(RigidBody);
    body.mass = mass;
    body.inertiaTensor = new Vector3(2, 3, 4);
    const box = entity.addComponent(BoxCollider);
    box.center.set(1, 4, -3);

    body.useGravity = false;
    const physics = entity.scene.physics;
    physics._update(physics.fixedTimeStep);
    const initialPosition = entity.transform.worldPosition.clone();
    const initialRotation = entity.transform.worldRotationQuaternion.clone();
    const initialCenter = body.centerOfMass.clone();
    for (let i = 0; i < 32; i++) {
      box.size.y = 2 + (i % 2);
      physics._update(physics.fixedTimeStep);
    }
    expect(Vector3.distance(entity.transform.worldPosition, initialPosition)).toBe(0);
    expect(entity.transform.worldRotationQuaternion.clone()).toEqual(initialRotation);
    expect(Vector3.distance(body.centerOfMass, initialCenter)).toBe(0);
  });

  it("locks the supplied mass vectors even when they reference the body's own values", () => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    const box = entity.addComponent(BoxCollider);
    box.center.x = 3;
    box.size.set(2, 4, 6);
    const center = body.centerOfMass;
    const tensor = body.inertiaTensor;
    box.center.x = 7;
    box.size.y = 8;
    body.centerOfMass = center;
    body.inertiaTensor = tensor;
    expect(body.automaticCenterOfMass).toBe(false);
    expect(body.automaticInertiaTensor).toBe(false);
    expect(body.centerOfMass.x).toBe(3);
    expect(body.inertiaTensor.x).toBeCloseTo(13 / 3);
  });

  it("tips a box when its center of mass moves beyond its support", () => {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    addBox(new Vector3(1, 1, 2), false, new Vector3(0, -1.5, 0));
    boxCollider.automaticInertiaTensor = true;
    boxCollider.centerOfMass = new Vector3(0, 0, 0);
    engine.sceneManager.activeScene.physics._update(1);
    expect(Math.abs(box.transform.rotation.z)).lessThan(0.1);

    boxCollider.wakeUp();
    boxCollider.centerOfMass = new Vector3(1, 0, 0);
    engine.sceneManager.activeScene.physics._update(1.5);
    expect(Math.abs(box.transform.rotation.z)).greaterThan(90);
  });

  it("recomputes automatic inertia about the current center of mass", () => {
    const entity = rootEntity.createChild();
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    expect(body.inertiaTensor.y).toBeCloseTo(1 / 6, 5);

    body.centerOfMass.x = 1;
    expect(body.inertiaTensor.x).toBeCloseTo(1 / 6, 5);
    expect(body.inertiaTensor.y).toBeCloseTo(7 / 6, 5);
    body.automaticCenterOfMass = true;
    expect(body.inertiaTensor.y).toBeCloseTo(1 / 6, 5);
  });

  it("keeps the new center when inertia is set manually in the same step", () => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    engine.update();

    body.centerOfMass = new Vector3(1, 0, 0);
    body.inertiaTensor = new Vector3(1, 1, 1);
    body.applyForceAtPosition(new Vector3(0, 1, 0), new Vector3());
    engine.update();
    expect(body.angularVelocity.z).toBeCloseTo(-step, 5);
  });

  it("uses the updated principal axes for torque applied immediately after moving the center of mass", () => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    engine.update();

    body.centerOfMass.set(1, 1, 0);
    body.applyTorque(new Vector3(1, -1, 0));
    engine.update();

    // The torque is perpendicular to the offset, so the unit cube's moment increases by 1² + 1².
    const moment = 1 / 6 + 2;
    expect(body.angularVelocity.x).toBeCloseTo(step / moment, 5);
    expect(body.angularVelocity.y).toBeCloseTo(-step / moment, 5);
  });

  it("automaticCenterOfMass", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.automaticCenterOfMass = true;
    expect(boxCollider.automaticCenterOfMass).toBeTruthy();
    boxCollider.automaticInertiaTensor = true;
    expect(boxCollider.centerOfMass).to.deep.include({ x: 0, y: 0, z: 0 });

    const newBoxShape = box.addComponent(BoxCollider);
    newBoxShape.size = new Vector3(2, 2, 2);
    newBoxShape.center = new Vector3(1, 0, 0);
    expect(boxCollider.centerOfMass).to.deep.include({ x: 0.5, y: 0, z: 0 });
    newBoxShape.destroy();
    box.getComponent(BoxCollider).center = new Vector3(1, 0, 0);
    expect(boxCollider.centerOfMass).to.deep.include({ x: 1, y: 0, z: 0 });
    box.getComponent(BoxCollider).destroy();
    expect(boxCollider.centerOfMass).to.deep.include({ x: 0, y: 0, z: 0 });
  });

  it("inertiaTensor", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.automaticCenterOfMass = false;

    boxCollider.automaticInertiaTensor = true;
    expect(boxCollider.automaticInertiaTensor).toBeTruthy();
    boxCollider.inertiaTensor = new Vector3(0, 1, 0);
    boxCollider.applyTorque(new Vector3(0, 10, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(1);
    expect(boxCollider.angularVelocity.y).toBeCloseTo(0.15853, 5);

    boxCollider.inertiaTensor = new Vector3(0, 2, 0);
    boxCollider.angularVelocity.y = 0;
    boxCollider.applyTorque(new Vector3(0, 10, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(2);
    expect(boxCollider.angularVelocity.y).toBeCloseTo(0.07927, 5);
  });

  it("rejects subnormal inertia without changing the computed tensor or locking an axis", () => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    entity.addComponent(BoxCollider);
    const tensor = body.inertiaTensor;
    const initial = tensor.clone();
    body.inertiaTensor = new Vector3(1e-40, 1, 1);
    tensor.z = 1e-50;
    expect(Vector3.equals(body.inertiaTensor, initial)).toBe(true);
    expect(body.automaticInertiaTensor).toBe(true);
    tensor.set(0, 1, 2 ** -126);
    expect(body.inertiaTensor.x).toBe(0);
  });

  it("keeps the largest finite moment when correcting another axis after a failed edit", () => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    const max = 3.4028234663852886e38;
    const tensor = body.inertiaTensor;
    tensor.set(max, 2, 3);
    tensor.y = -1;
    expect(tensor).toMatchObject({ x: max, y: -1, z: 3 });
    tensor.y = 4;
    expect(entity.clone().getComponent(RigidBody)!.inertiaTensor).toMatchObject({ x: max, y: 4, z: 3 });
  });

  it.each([
    [0.1, 1e-36],
    // A cube's moment is mass * size² / 6. At Float32 max, reading back the stored inverse overflows.
    [3, (3.4028234663852886e38 * 2) / 3]
  ])("keeps automatic inertia finite for a cube of size %s and mass %s", (size, mass) => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    entity.addComponent(BoxCollider).size.set(size, size, size);
    body.mass = mass;
    engine.update();
    expect(Number.isFinite(entity.transform.position.y)).toBe(true);
    expect(Number.isFinite(body.angularVelocity.x)).toBe(true);
    expect(body.inertiaTensor).toMatchObject({ x: 1, y: 1, z: 1 });
    expect(body.automaticInertiaTensor).toBe(true);
    body.mass = 1;
    expect(body.inertiaTensor.x).toBeCloseTo((size * size) / 6, 6);
  });

  it("scales tiny moments to the requested mass before validating automatic inertia", () => {
    const entity = rootEntity.createChild();
    const size = 1e-8;
    entity.addComponent(BoxCollider).size.set(size, size, size);
    const body = entity.addComponent(RigidBody);
    expect(body.inertiaTensor.x / (size ** 2 / 6)).toBeCloseTo(1, 4);
  });

  it.each([0, 45])("uses unit inertia for an unusable principal moment at %s degrees of world rotation", (angle) => {
    const entity = rootEntity.createChild();
    entity.transform.setRotation(0, 0, angle);
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    // At this offset the cube's own moment is lost when adding the parallel-axis term in Float32.
    body.centerOfMass.set(10000, 10000, 0);
    expect(body.inertiaTensor).toMatchObject({ x: 1, y: 1, z: 1 });
  });

  it("automaticInertiaTensor", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);

    boxCollider.automaticCenterOfMass = true;
    boxCollider.automaticInertiaTensor = true;
    expect(boxCollider.automaticInertiaTensor).toBeTruthy();
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(0.66667);

    const newBoxShape = box.addComponent(BoxCollider);
    newBoxShape.size = new Vector3(2, 2, 2);
    newBoxShape.center = new Vector3(1, 0, 0);
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(0.91667);
    newBoxShape.destroy();
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(0.66667);
    box.getComponent(BoxCollider).destroy();
    expect(formatValue(boxCollider.inertiaTensor.y)).eq(1);
  });

  it("keeps the previous damping and constraints on invalid edits", () => {
    const body = rootEntity.createChild().addComponent(RigidBody);
    body.linearDamping = 1;
    body.angularDamping = 2;
    expectRejectedValues(body, "linearDamping", [-1e-7, NaN, Infinity, 1e39]);
    expectRejectedValues(body, "angularDamping", [-1, NaN, Infinity, 1e39]);
    expectRejectedValues(body, "constraints", [-1, 64, 1.5]);
  });

  it("maxAngularVelocity", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.maxAngularVelocity = 200;
    expectRejectedValues(boxCollider, "maxAngularVelocity", [-1, NaN, Infinity, Number.MAX_VALUE]);
    boxCollider.angularDamping = 0;
    boxCollider.angularVelocity = new Vector3(0, 300, 0);
    expect(boxCollider.maxAngularVelocity).eq(200);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(boxCollider.angularVelocity.y)).eq(200);
  });

  it("applyForceAtPosition uses world space with an offset center of mass on a rotated body", function () {
    const setupBox = () => {
      const box = addBox(new Vector3(2, 2, 2), true, new Vector3(5, 2, -3));
      box.transform.setRotation(0, 90, 0);
      const collider = box.getComponent(RigidBody);
      collider.mass = 1;
      collider.useGravity = false;
      collider.centerOfMass = new Vector3(1, 0, 0);
      collider.inertiaTensor = new Vector3(1, 1, 1);
      return collider;
    };

    const force = new Vector3(1, 0, 0);
    const position = new Vector3(5, 3, -4);

    const reference = setupBox();
    reference.applyForce(force);
    reference.applyTorque(new Vector3(0, 0, -1));
    engine.sceneManager.activeScene.physics._update(1);
    const referenceLinearVelocity = reference.linearVelocity.clone();
    const referenceAngularVelocity = reference.angularVelocity.clone();
    expect(referenceLinearVelocity.x).toBeGreaterThan(0);
    expect(referenceAngularVelocity.z).toBeLessThan(0);

    while (rootEntity.children.length) rootEntity.children[0].destroy();

    const target = setupBox();
    target.applyForceAtPosition(force, position);
    engine.sceneManager.activeScene.physics._update(1);

    expect(formatValue(target.linearVelocity.x)).eq(formatValue(referenceLinearVelocity.x));
    expect(formatValue(target.linearVelocity.y)).eq(formatValue(referenceLinearVelocity.y));
    expect(formatValue(target.linearVelocity.z)).eq(formatValue(referenceLinearVelocity.z));
    expect(formatValue(target.angularVelocity.x)).eq(formatValue(referenceAngularVelocity.x));
    expect(formatValue(target.angularVelocity.y)).eq(formatValue(referenceAngularVelocity.y));
    expect(formatValue(target.angularVelocity.z)).eq(formatValue(referenceAngularVelocity.z));
  });

  it("maxDepenetrationVelocity", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const box2 = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    const boxCollider2 = box2.getComponent(RigidBody);

    boxCollider.automaticCenterOfMass = true;
    boxCollider.automaticInertiaTensor = true;
    boxCollider2.automaticCenterOfMass = true;
    boxCollider2.automaticInertiaTensor = true;

    boxCollider.maxDepenetrationVelocity = boxCollider2.maxDepenetrationVelocity = 0;
    engine.sceneManager.activeScene.physics._update(1);
    expect(boxCollider.linearVelocity.x).eq(0);
    boxCollider2.maxDepenetrationVelocity = boxCollider.maxDepenetrationVelocity = 10;
    expect(boxCollider2.maxDepenetrationVelocity).eq(10);
    expectRejectedValues(boxCollider, "maxDepenetrationVelocity", [-1, NaN, Infinity, -Infinity, 1e39]);
    expect(boxCollider.maxDepenetrationVelocity).eq(10);
    boxCollider.wakeUp();
    boxCollider2.wakeUp();
    engine.sceneManager.activeScene.physics._update(1);
    expect(Math.abs(boxCollider.linearVelocity.x)).gt(1);
  });

  it("sleepThreshold", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addPlane(0, -1, 0);
    const boxCollider = box.getComponent(RigidBody);
    engine.sceneManager.activeScene.physics._update(1);

    expect(boxCollider.isSleeping()).true;
    boxCollider.linearVelocity = new Vector3(1, 0, 0);
    engine.sceneManager.activeScene.physics._update(1);
    expect(boxCollider.isSleeping()).false;

    boxCollider.sleepThreshold = 100;
    expect(boxCollider.sleepThreshold).eq(100);
    expectRejectedValues(boxCollider, "sleepThreshold", [-1, NaN, Infinity, -Infinity, 1e39]);
    expect(boxCollider.sleepThreshold).eq(100);
    engine.sceneManager.activeScene.physics._update(1);
    expect(boxCollider.isSleeping()).true;
  });

  it("solverIterations", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    addBox(new Vector3(2, 2, 2), false, new Vector3(1, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    expect(boxCollider.solverIterations).eq(4);

    // Include inputs that would wrap when converted to native solver counts.
    expectRejectedValues(boxCollider, "solverIterations", [NaN, Infinity, -Infinity]);
    boxCollider.solverIterations = 0;
    expect(boxCollider.solverIterations).eq(1);
    boxCollider.solverIterations = -10;
    expect(boxCollider.solverIterations).eq(1);
    boxCollider.solverIterations = 300;
    expect(boxCollider.solverIterations).eq(255);
    boxCollider.solverIterations = 6.6;
    expect(boxCollider.solverIterations).eq(7);

    boxCollider.solverIterations = 1;
    boxCollider.applyForce(new Vector3(10, 0, 0));

    engine.sceneManager.activeScene.physics._update(1 / 60);

    // Exercise the minimum accepted iteration count in a real contact.
    expect(Number.isFinite(boxCollider.linearVelocity.x)).toBe(true);
    expect(Math.abs(formatValue(boxCollider.linearVelocity.x))).lessThan(10);

    box.isActive = false;
    const box2 = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider2 = box2.getComponent(RigidBody);
    expect(boxCollider2.solverIterations).eq(4);

    boxCollider2.solverIterations = 10;
    expect(boxCollider2.solverIterations).eq(10);
    boxCollider2.applyForce(new Vector3(10, 0, 0));
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(Math.abs(formatValue(boxCollider2.linearVelocity.x))).lessThan(4);
  });

  it("useGravity", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 10, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.useGravity = false;
    const boxClone = box.clone();
    boxClone.transform.position.x = 5;
    box.parent.addChild(boxClone);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.position.y)).eq(10);
    expect(formatValue(boxClone.transform.position.y)).eq(10);

    boxCollider.useGravity = true;
    boxCollider.wakeUp();
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.position.y)).lessThan(10);
  });

  it("keeps the simulated mass when an assignment cannot be represented", () => {
    const entity = addBox(new Vector3(1, 1, 1), true, new Vector3());
    const body = entity.getComponent(RigidBody)!;
    body.useGravity = false;
    body.mass = 2;
    expectRejectedValues(body, "mass", [-1, NaN, Infinity, Number.MAX_VALUE, 1e-50]);
    const physics = entity.scene.physics;
    body.applyForce(new Vector3(4 / physics.fixedTimeStep, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(body.linearVelocity.x).toBeCloseTo(2);
  });

  it.each(["detached", "disabled"] as const)("clears old velocities when a %s body sleeps before waking", (state) => {
    const step = useFixedTimeStep();
    const entity = new Entity(engine);
    entity.transform.position.y = 10;
    const body = entity.addComponent(RigidBody);
    entity.addComponent(BoxCollider);
    body.useGravity = false;

    if (state === "disabled") {
      rootEntity.addChild(entity);
      body.applyForce(new Vector3(5 / step, 0, 0));
      body.applyTorque(new Vector3(0, 0, 3 / step));
      engine.update();
      expect(entity.transform.worldPosition.x).toBeGreaterThan(0);
      body.enabled = false;
    } else {
      body.linearVelocity.set(5, 0, 0);
      body.angularVelocity.set(0, 0, 3);
    }
    const position = entity.transform.worldPosition.x;
    body.sleep();
    expect(body.linearVelocity.lengthSquared()).toBe(0);
    expect(body.angularVelocity.lengthSquared()).toBe(0);

    if (state === "detached") rootEntity.addChild(entity);
    else body.enabled = true;
    body.wakeUp();
    engine.update();
    expect(entity.transform.worldPosition.x).toBeCloseTo(position, 6);
    expect(body.angularVelocity.lengthSquared()).toBe(0);
  });

  it("honors sleep requested in onAwake before a child collider enters the scene", () => {
    const entity = new Entity(engine, "compound sleep on awake");
    entity.transform.position.y = 5;
    const body = entity.addComponent(RigidBody);
    entity.addComponent(
      class extends Script {
        onAwake(): void {
          body.sleep();
          expect(body.isSleeping()).toBe(true);
        }
      }
    );
    entity.createChild("child-shape").addComponent(BoxCollider);
    rootEntity.addChild(entity);

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    expect(body.isSleeping()).toBe(true);
    expect(entity.transform.worldPosition.y).toBe(5);
  });

  it("computes kinematic mass from solid shapes when a trigger plane is attached", () => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const box = entity.createChild().addComponent(BoxCollider);
    box.size.set(2, 4, 6);
    box.center.x = 3;
    entity.createChild().addComponent(PlaneCollider).isTrigger = true;

    expect(body.centerOfMass.x).toBeCloseTo(3);
    expect(body.inertiaTensor.x).toBeCloseTo((4 ** 2 + 6 ** 2) / 12);
  });

  it("computes inertia for a Collider far from the RigidBody origin", () => {
    const entity = rootEntity.createChild("offset box");
    const body = entity.addComponent(RigidBody);
    const shape = entity.addComponent(BoxCollider);
    shape.size.set(1, 1, 1);
    shape.center.x = 2048;

    body.mass = 2;
    expect(body.mass).toBeCloseTo(2);
    expect(body.centerOfMass.x).toBeCloseTo(2048);
    expect(body.inertiaTensor.x).toBeCloseTo(1 / 3);
    expect(body.inertiaTensor.y).toBeCloseTo(1 / 3);
    expect(body.inertiaTensor.z).toBeCloseTo(1 / 3);

    const inertia = body.inertiaTensor.clone();
    body.isKinematic = true;
    const trigger = entity.createChild().addComponent(PlaneCollider);
    trigger.isTrigger = true;
    expect(Vector3.equals(body.inertiaTensor, inertia)).toBe(true);
    trigger.center.y = 3;
    expect(Vector3.equals(body.inertiaTensor, inertia)).toBe(true);
    shape.size.x = 2;
    expect(body.inertiaTensor.x).toBeCloseTo(1 / 3, 5);
    expect(body.inertiaTensor.y).toBeCloseTo(5 / 6, 5);

    body.centerOfMass.x = 2049;
    expect(body.inertiaTensor.y).toBeCloseTo(5 / 6 + 2, 5);
  });

  it.each([
    [true, true, false],
    [true, false, false],
    [false, true, false],
    [false, false, false],
    [true, true, true],
    [true, false, true],
    [false, true, true],
    [false, false, true]
  ])(
    "clone preserves mass properties (automatic center: %s, automatic inertia: %s, kinematic: %s)",
    function (automaticCenterOfMass, automaticInertiaTensor, isKinematic) {
      const entity = rootEntity.createChild("source");
      const collider = entity.addComponent(RigidBody);
      const shape = entity.addComponent(BoxCollider);
      shape.size.set(2, 4, 6);
      shape.center.set(1, 2, 3);
      collider.mass = 3;
      collider.automaticCenterOfMass = automaticCenterOfMass;
      collider.automaticInertiaTensor = automaticInertiaTensor;
      if (!automaticCenterOfMass) {
        collider.centerOfMass.set(-1, -2, -3);
      }
      if (!automaticInertiaTensor) {
        collider.inertiaTensor.set(2, 3, 4);
      }
      const centerOfMass = collider.centerOfMass.clone();
      const inertiaTensor = collider.inertiaTensor.clone();
      collider.isKinematic = isKinematic;

      const clone = entity.clone();
      rootEntity.addChild(clone);
      const clonedCollider = clone.getComponent(RigidBody);
      expect(clonedCollider.automaticCenterOfMass).eq(automaticCenterOfMass);
      expect(clonedCollider.automaticInertiaTensor).eq(automaticInertiaTensor);
      expect(clonedCollider.isKinematic).eq(isKinematic);
      expect(clonedCollider.mass).eq(3);
      if (!automaticCenterOfMass) {
        expect(Vector3.equals(clonedCollider.centerOfMass, centerOfMass)).true;
      }
      if (!automaticInertiaTensor) {
        expect(Vector3.equals(clonedCollider.inertiaTensor, inertiaTensor)).true;
      }

      clonedCollider.isKinematic = false;
      expect(Vector3.equals(clonedCollider.centerOfMass, centerOfMass)).true;
      expect(Vector3.equals(clonedCollider.inertiaTensor, inertiaTensor)).true;

      const clonedShape = clone.getComponent(BoxCollider);
      clonedShape.center.set(0, -2, -3);
      clonedShape.size.set(4, 6, 8);
      clonedCollider.mass = 6;
      expect(Vector3.equals(clonedCollider.centerOfMass, automaticCenterOfMass ? clonedShape.center : centerOfMass))
        .true;
      // The manual center is one unit away along X, adding m * 1² to the Y and Z moments.
      const shift = automaticCenterOfMass ? 0 : clonedCollider.mass;
      const expectedInertiaTensor = automaticInertiaTensor ? new Vector3(50, 40 + shift, 26 + shift) : inertiaTensor;
      expect(clonedCollider.inertiaTensor.x).toBeCloseTo(expectedInertiaTensor.x, 5);
      expect(clonedCollider.inertiaTensor.y).toBeCloseTo(expectedInertiaTensor.y, 5);
      expect(clonedCollider.inertiaTensor.z).toBeCloseTo(expectedInertiaTensor.z, 5);
      if (!automaticCenterOfMass) {
        clonedCollider.centerOfMass.set(-4, -5, -6);
        expect(clonedCollider.centerOfMass).to.deep.include({ x: -4, y: -5, z: -6 });
      }
      if (!automaticInertiaTensor) {
        clonedCollider.inertiaTensor.set(6, 7, 8);
        expect(Vector3.equals(clonedCollider.inertiaTensor, new Vector3(6, 7, 8))).true;
      }
      expect(Vector3.equals(collider.centerOfMass, centerOfMass)).true;
      expect(Vector3.equals(collider.inertiaTensor, inertiaTensor)).true;
    }
  );

  describe.each(["new", "cloned", "reshaped", "reenabled"])("automatic mass properties on a %s collider", (state) => {
    it.each([
      ["centerOfMass", "automaticCenterOfMass", false],
      ["inertiaTensor", "automaticInertiaTensor", false],
      ["centerOfMass", "automaticCenterOfMass", true],
      ["inertiaTensor", "automaticInertiaTensor", true]
    ] as const)("selects %s when disabling %s (kinematic: %s)", (property, automatic, isKinematic) => {
      const entity = rootEntity.createChild("source");
      const source = entity.addComponent(RigidBody);
      const shape = entity.addComponent(BoxCollider);
      shape.size.set(2, 4, 6);
      shape.center.set(1, 2, 3);
      source.mass = 3;

      let target = source;
      if (state === "cloned" || state === "reshaped") {
        const clone = entity.clone();
        rootEntity.addChild(clone);
        target = clone.getComponent(RigidBody);
      }
      if (state === "reshaped") {
        const clonedShape = target.entity.getComponent(BoxCollider);
        clonedShape.size.set(4, 6, 8);
        clonedShape.center.set(3, 4, 5);
      } else if (state === "reenabled") {
        target[property].set(2, 3, 4);
        target[automatic] = true;
      }

      target.isKinematic = isKinematic;
      target[automatic] = false;
      target.mass = 6;
      target.isKinematic = false;

      const expected =
        property === "centerOfMass"
          ? state === "reshaped"
            ? new Vector3(3, 4, 5)
            : new Vector3(1, 2, 3)
          : state === "reshaped"
            ? new Vector3(25, 20, 13)
            : new Vector3(13, 10, 5);
      const actual = target[property];
      expect(actual.x).toBeCloseTo(expected.x, 5);
      expect(actual.y).toBeCloseTo(expected.y, 5);
      expect(actual.z).toBeCloseTo(expected.z, 5);
      target[property].set(6, 7, 8);
      expect(Vector3.equals(target[property], new Vector3(6, 7, 8))).true;
    });
  });

  it("recalculates automatic mass properties when solid colliders become triggers and back", () => {
    const entity = rootEntity.createChild("compound body");
    const body = entity.addComponent(RigidBody);
    body.mass = 6;
    const left = entity.addComponent(BoxCollider);
    left.size.set(2, 2, 2);
    left.center.x = -2;
    const right = entity.addComponent(BoxCollider);
    right.size.set(2, 2, 2);
    right.center.x = 2;

    const expectMassProperties = (centerX: number, inertiaX: number, inertiaYZ: number) => {
      expect(body.centerOfMass).deep.include({ x: centerX, y: 0, z: 0 });
      const inertia = body.inertiaTensor;
      expect(inertia.x).toBeCloseTo(inertiaX, 5);
      expect(inertia.y).toBeCloseTo(inertiaYZ, 5);
      expect(inertia.z).toBeCloseTo(inertiaYZ, 5);
    };

    expectMassProperties(0, 4, 28);
    right.isTrigger = true;
    expectMassProperties(-2, 4, 4);
    left.isTrigger = true;
    expectMassProperties(0, 1, 1);
    right.isTrigger = false;
    expectMassProperties(2, 4, 4);
    left.isTrigger = false;
    expectMassProperties(0, 4, 28);
  });

  it("isKinematic", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 1, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.isKinematic = true;
    engine.sceneManager.activeScene.physics._update(1);
    expect(box.transform.position.y).eq(1);

    boxCollider.isKinematic = false;
    boxCollider.wakeUp();
    engine.sceneManager.activeScene.physics._update(1);
    expect(box.transform.position.y).below(1);
  });

  it("applies a pending mesh removal before switching to dynamic", function () {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const bodyEntity = rootEntity.createChild("mesh body");
    bodyEntity.addComponent(BoxCollider);
    const body = bodyEntity.addComponent(RigidBody);
    body.isKinematic = true;
    const child = bodyEntity.createChild("mesh child");
    const mesh = child.addComponent(MeshCollider);
    mesh.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 2, { keepMeshData: true });
    const physics = engine.sceneManager.activeScene.physics;
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    const hit = new HitResult();
    expect(physics.raycast(ray, 10, hit) && hit.collider === mesh).toBe(true);
    expect(errors).not.toHaveBeenCalled();
    physics._update(physics.fixedTimeStep);

    // Reparent and switch in the same frame: the native actor must not keep the pending triangle mesh
    rootEntity.addChild(child);
    body.isKinematic = false;
    body.wakeUp();
    expect(physics.raycast(ray, 10, hit) && hit.collider === mesh).toBe(true);
    for (let i = 0; i < 30; i++) {
      physics._update(physics.fixedTimeStep);
    }
    expect(errors).not.toHaveBeenCalled();
    expect(bodyEntity.transform.position.y).below(-0.1);
  });

  it.each([false, true])("rechecks a non-convex mesh across kinematic transitions (isTrigger=%s)", (isTrigger) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const physics = engine.sceneManager.activeScene.physics;
    const entity = rootEntity.createChild("kinematic-mesh-body");
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const mesh = entity.addComponent(MeshCollider);
    mesh.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 2, { keepMeshData: true });
    mesh.isTrigger = isTrigger;
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));

    expect(physics.raycast(ray, 10)).toBe(!isTrigger);
    expect(errors).toHaveBeenCalledTimes(isTrigger ? 1 : 0);
    errors.mockClear();

    body.isKinematic = false;
    expect(body.isKinematic).toBe(false);
    expect(physics.raycast(ray, 10)).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("non-kinematic RigidBody"));

    body.isKinematic = true;
    expect(body.isKinematic).toBe(true);
    expect(physics.raycast(ray, 10)).toBe(!isTrigger);
  });

  it("constraints", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    expect(boxCollider.constraints).eq(RigidBodyConstraints.None);

    boxCollider.constraints = RigidBodyConstraints.FreezePositionX;
    boxCollider.applyForce(new Vector3(10, 0, 10));
    engine.sceneManager.activeScene.physics._update(1);
    expect(box.transform.position.x).eq(0);
    expect(box.transform.position.z).greaterThan(0);
  });

  it.each([false, true])("keeps useCCD=%s effective after kinematic transitions", (useCCD) => {
    const box = addBox(new Vector3(1, 1, 1), true, new Vector3(-5, 0, 0));
    const body = box.getComponent(RigidBody);
    body.useGravity = false;
    expect(body.useCCD).toBe(false);
    body.useCCD = useCCD;
    body.isKinematic = true;
    body.move(new Vector3(-4, 0, 0));
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(1 / 60);
    expect(box.transform.position.x).toBeCloseTo(-4, 5);
    addBox(new Vector3(0.1, 10, 10), false, new Vector3());
    body.isKinematic = false;
    body.linearVelocity.set(600, 0, 0);
    physics._update(1 / 60);

    expect(box.transform.position.x > 0).toBe(!useCCD);
    expect(body.linearVelocity.x < 600).toBe(useCCD);
  });

  it.each([false, true])("controls swept impacts against a dynamic target with useCCD=%s", (useCCD) => {
    const projectile = rootEntity.createChild();
    projectile.transform.setPosition(-5, 0, 0);
    const sphere = projectile.addComponent(SphereCollider);
    sphere.radius = 0.5;
    const body = projectile.addComponent(RigidBody);
    body.useGravity = false;

    const box = addBox(new Vector3(0.1, 40, 40), true, new Vector3());
    const target = box.getComponent(RigidBody);
    target.useGravity = false;
    target.mass = 20;
    for (const collider of [sphere, box.getComponent(BoxCollider)]) {
      const material = new PhysicsMaterial(engine);
      material.staticFriction = material.dynamicFriction = 1;
      material.bounciness = 0;
      collider.material = material;
    }

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(1 / 60);
    body.useCCD = true;
    body.useCCD = useCCD;
    body.linearVelocity.set(600, 0, 120);
    physics._update(1 / 60);

    expect(projectile.transform.worldPosition.x > box.transform.worldPosition.x).toBe(!useCCD);
    expect(target.linearVelocity.x > 0).toBe(useCCD);
    expect(target.linearVelocity.z).toBeCloseTo(0, 4);
  });

  it.each([false, true])("controls speculative contacts on kinematic bodies with useCCD=%s", (useCCD) => {
    const moving = addBox(new Vector3(1, 1, 1), true, new Vector3(-5, 0, 0));
    const target = addBox(new Vector3(1, 1, 1), true, new Vector3());
    const movingBody = moving.getComponent(RigidBody);
    const targetBody = target.getComponent(RigidBody);
    movingBody.isKinematic = true;
    targetBody.useGravity = false;
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(1 / 60);
    movingBody.useCCD = true;
    movingBody.useCCD = useCCD;
    movingBody.move(new Vector3(5, 0, 0));
    physics._update(1 / 60);

    expect(targetBody.linearVelocity.x > 0).toBe(useCCD);
  });

  it("sleep", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    expect(boxCollider.isSleeping()).false;
    boxCollider.sleep();
    expect(boxCollider.isSleeping()).true;
  });

  it("wakes only the remaining body when disabling a sleeping joint peer", () => {
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    const body = owner.getComponent(RigidBody)!;
    const peer = rootEntity.createChild().addComponent(RigidBody);
    joint.connectedBody = peer;
    body.sleep();
    peer.sleep();
    expect(body.isSleeping()).toBe(true);
    expect(peer.isSleeping()).toBe(true);

    const wake = vi.spyOn(peer._nativeActor!, "wakeUp");
    peer.enabled = false;
    expect(body.isSleeping()).toBe(false);
    expect(wake).not.toHaveBeenCalled();
  });

  it("wakeUp", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.sleep();
    expect(boxCollider.isSleeping()).true;
    boxCollider.wakeUp();
    expect(boxCollider.isSleeping()).false;
  });

  it.each(["applyForce", "applyForceAtPosition", "applyTorque"] as const)(
    "%s leaves a sleeping body asleep only for zero input",
    (method) => {
      const physics = engine.sceneManager.activeScene.physics;
      const body = rootEntity.createChild().addComponent(RigidBody);
      body.useGravity = false;
      const point = new Vector3(0, 1, 0);
      body.sleep();
      body[method](new Vector3(), point);
      physics._update(physics.fixedTimeStep);
      expect(body.isSleeping()).toBe(true);

      body[method](new Vector3(0, 0, 1), point);
      expect(body.isSleeping()).toBe(false);
    }
  );

  it("applyForce", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);

    boxCollider.applyForce(new Vector3(30, 0, 30));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.position.x)).eq(0.5);
    expect(formatValue(box.transform.position.z)).eq(0.5);
  });

  it("applyTorque", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);

    boxCollider.automaticCenterOfMass = true;
    boxCollider.automaticInertiaTensor = true;

    boxCollider.applyTorque(new Vector3(0, 10, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.rotation.y)).eq(13.96578);
  });

  it("move", function () {
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const boxCollider = box.getComponent(RigidBody);
    boxCollider.isKinematic = false;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    boxCollider.move(new Vector3(1, 0, 0));
    expect(error).toHaveBeenCalledWith(expect.stringContaining("isKinematic"));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.position.x)).eq(0);

    boxCollider.isKinematic = true;
    boxCollider.move(new Vector3(1, 0, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.position.x)).eq(1);
  });

  it("clones simulated velocities that have not been read", () => {
    const source = rootEntity.createChild();
    source.addComponent(BoxCollider);
    const body = source.addComponent(RigidBody);
    body.useGravity = false;
    const physics = source.scene.physics;
    body.applyForce(new Vector3(2 / physics.fixedTimeStep, 0, 0));
    body.applyTorque(new Vector3(0, 0, 1 / physics.fixedTimeStep));
    physics._update(physics.fixedTimeStep);

    const clone = source.clone();
    try {
      const clonedBody = clone.getComponent(RigidBody)!;
      expect(clonedBody.linearVelocity.x).toBeCloseTo(2, 5);
      expect(clonedBody.angularVelocity.z).toBeGreaterThan(1);
      expect(Vector3.equals(clonedBody.linearVelocity, body.linearVelocity)).toBe(true);
      expect(Vector3.equals(clonedBody.angularVelocity, body.angularVelocity)).toBe(true);
    } finally {
      clone.destroy();
    }
  });

  it("clones simulated velocities without overwriting a prior velocity reference on the source body", () => {
    const source = rootEntity.createChild();
    source.addComponent(BoxCollider);
    const body = source.addComponent(RigidBody);
    body.useGravity = false;
    const prevLinear = body.linearVelocity;
    const prevAngular = body.angularVelocity;
    expect(prevLinear.x).toBe(0);
    expect(prevAngular.z).toBe(0);

    const physics = source.scene.physics;
    body.applyForce(new Vector3(2 / physics.fixedTimeStep, 0, 0));
    body.applyTorque(new Vector3(0, 0, 1 / physics.fixedTimeStep));
    physics._update(physics.fixedTimeStep);

    const clone = source.clone();
    try {
      expect(prevLinear.x).toBe(0);
      expect(prevAngular.z).toBe(0);
      const clonedBody = clone.getComponent(RigidBody)!;
      expect(clonedBody.linearVelocity.x).toBeCloseTo(2, 5);
      expect(clonedBody.angularVelocity.z).toBeGreaterThan(1);
    } finally {
      clone.destroy();
    }
  });

  it.each([true, false])(
    "keeps untouched manual mass defaults after clone and activation (manual COM: %s)",
    (manualCenter) => {
      const entity = new Entity(engine);
      const box = entity.addComponent(BoxCollider);
      box.center.set(3, 0, 0);
      const body = entity.addComponent(RigidBody);
      if (manualCenter) body.automaticCenterOfMass = false;
      else body.automaticInertiaTensor = false;

      const clone = entity.clone();
      entity.destroy();
      rootEntity.addChild(clone);
      const clonedBody = clone.getComponent(RigidBody)!;
      const center = clonedBody.centerOfMass;

      expect(clonedBody.automaticCenterOfMass).toBe(!manualCenter);
      expect(clonedBody.automaticInertiaTensor).toBe(manualCenter);
      expect(center.x).toBeCloseTo(manualCenter ? 0 : 3, 5);
      if (!manualCenter) expect(Vector3.equals(clonedBody.inertiaTensor, new Vector3(1, 1, 1))).toBe(true);
    }
  );

  it("assigns the retained velocity vectors after simulation changes the native velocities", () => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    const linear = body.linearVelocity;
    const angular = body.angularVelocity;
    body.applyTorque(new Vector3(0, 0, 10));
    engine.update();
    expect(entity.transform.worldPosition.y).toBeLessThan(0);

    body.linearVelocity = linear;
    body.angularVelocity = angular;
    expect(body.linearVelocity.lengthSquared()).toBe(0);
    expect(body.angularVelocity.lengthSquared()).toBe(0);
  });

  it("discards obsolete manual components when returning to automatic mass properties before registration", () => {
    const entity = rootEntity.createChild();
    entity.isActive = false;
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    const center = body.centerOfMass.set(10, 20, 30);
    const inertia = body.inertiaTensor.set(2, 3, 4);
    body.automaticCenterOfMass = true;
    body.automaticInertiaTensor = true;
    center.x = 7;
    inertia.z = 5;

    entity.isActive = true;
    expect(body.centerOfMass).to.deep.include({ x: 7, y: 0, z: 0 });
    expect(body.inertiaTensor).to.deep.include({ x: 1, y: 1, z: 5 });
  });

  it("discards a cloned principal axis when switching back to automatic inertia before registration", () => {
    const step = useFixedTimeStep();
    const source = rootEntity.createChild();
    const body = source.addComponent(RigidBody);
    const shape = source.createChild();
    shape.transform.setRotation(0, 0, 30);
    shape.addComponent(BoxCollider).size.set(2, 4, 6);
    body.inertiaTensor.set(2, 3, 4);

    const clone = source.clone();
    clone.transform.position.x = 20;
    clone.getChild(0).transform.setRotation(0, 0, 0);
    const clonedBody = clone.getComponent(RigidBody)!;
    clonedBody.automaticInertiaTensor = true;
    clonedBody.inertiaTensor.set(2, 3, 4);
    clonedBody.useGravity = false;
    clonedBody.angularDamping = 0;
    rootEntity.addChild(clone);
    clonedBody.applyTorque(new Vector3(2 / step, 0, 0));
    engine.update();

    expect(clonedBody.angularVelocity.x).toBeCloseTo(1, 5);
    expect(clonedBody.angularVelocity.y).toBeCloseTo(0, 5);
  });

  it("stores velocities before scene entry and clones the current simulated velocities independently", () => {
    const source = new Entity(engine, "velocity source");
    source.addComponent(BoxCollider);
    const body = source.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    body.linearVelocity = new Vector3(2, 3, 4);
    body.angularVelocity = new Vector3(10, 20, 30);
    expect(Vector3.equals(body.linearVelocity, new Vector3(2, 3, 4))).toBe(true);
    expect(Vector3.equals(body.angularVelocity, new Vector3(10, 20, 30))).toBe(true);
    rootEntity.addChild(source);
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(source.transform.position.x).toBeCloseTo(2 / 60, 5);
    const linear = body.linearVelocity.clone();
    const angular = body.angularVelocity.clone();
    const clone = source.clone();
    clone.transform.setPosition(10, 0, 0);
    rootEntity.addChild(clone);
    const clonedBody = clone.getComponent(RigidBody);
    expect(Vector3.equals(clonedBody.linearVelocity, linear)).toBe(true);
    expect(Vector3.equals(clonedBody.angularVelocity, angular)).toBe(true);
    expect(clonedBody.linearVelocity).not.toBe(body.linearVelocity);
    expect(clonedBody.angularVelocity).not.toBe(body.angularVelocity);
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(clone.transform.position.x).toBeCloseTo(10 + linear.x / 60, 5);
    clonedBody.linearVelocity.set(0, 0, 0);
    clonedBody.angularVelocity.set(0, 0, 0);
    expect(Vector3.equals(body.linearVelocity, linear)).toBe(true);
    expect(Vector3.equals(body.angularVelocity, angular)).toBe(true);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true]
  ] as const)("keeps velocities consistent before first enable (raycast=%s, edit=%s)", (query, edit) => {
    useFixedTimeStep();
    const entity = new Entity(engine);
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.enabled = false;
    body.useGravity = false;
    const linear = body.linearVelocity.set(4, 0, 0);
    const angular = body.angularVelocity.set(0, 0, 2);
    body.isKinematic = true;
    expect(linear.lengthSquared()).toBe(0);
    expect(angular.lengthSquared()).toBe(0);
    linear.x = 5;
    angular.z = 3;
    const clone = entity.clone();
    try {
      const cloneBody = clone.getComponent(RigidBody)!;
      expect(cloneBody.linearVelocity.lengthSquared()).toBe(0);
      expect(cloneBody.angularVelocity.lengthSquared()).toBe(0);
    } finally {
      clone.destroy();
    }
    rootEntity.addChild(entity);
    if (query) {
      const ray = new Ray(new Vector3(10, 10, 10), new Vector3(1, 0, 0));
      expect(engine.sceneManager.activeScene.physics.raycast(ray, 2)).toBe(false);
    }
    body.isKinematic = false;
    if (edit) {
      linear.y = 1;
      angular.x = 1;
    }
    body.enabled = true;

    engine.update();
    expect(entity.transform.worldPosition.x).toBe(0);
    expect(body.linearVelocity.length()).toBeCloseTo(edit ? 1 : 0);
    expect(body.angularVelocity.length()).toBeCloseTo(edit ? 1 : 0);
  });

  it("applies detached body settings when its actor enters simulation", () => {
    const step = useFixedTimeStep();
    const entity = new Entity(engine);
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.linearDamping = 4;
    body.angularDamping = 8;
    body.maxAngularVelocity = 2;
    body.constraints = RigidBodyConstraints.FreezePositionX;
    body.linearVelocity.set(1, 0, 2);
    body.angularVelocity.set(0, 0, 10);

    rootEntity.addChild(entity);
    engine.update();
    expect(entity.transform.worldPosition.x).toBe(0);
    expect(body.linearVelocity.z).toBeCloseTo(2 * (1 - 4 * step), 5);
    expect(body.angularVelocity.z).toBeCloseTo(2, 5);

    engine.update();
    expect(body.angularVelocity.z).toBeCloseTo(2 * (1 - 8 * step), 5);
  });

  it("ignores kinematic move requests before registration", () => {
    useFixedTimeStep();
    const entity = new Entity(engine);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;

    body.move(new Vector3(1, 0, 0));
    rootEntity.addChild(entity);
    engine.update();
    expect(entity.transform.worldPosition.x).toBe(0);
    body.move(new Vector3(1, 0, 0));
    engine.update();
    expect(entity.transform.worldPosition.x).toBe(1);
  });

  it("uses manually assigned mass properties until automatic calculation is enabled again", () => {
    const box = rootEntity.createChild();
    box.addComponent(BoxCollider).size.set(2, 2, 2);
    const body = box.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;

    body.centerOfMass = new Vector3(0, 1, 0);
    body.inertiaTensor.y = 9;
    expect(body.automaticCenterOfMass).toBe(false);
    expect(body.automaticInertiaTensor).toBe(false);
    expect(body.centerOfMass.y).toBe(1);

    const physics = engine.sceneManager.activeScene.physics;
    body.applyTorque(new Vector3(0, 1, 0));
    physics._update(physics.fixedTimeStep);
    expect(body.angularVelocity.y).toBeCloseTo(physics.fixedTimeStep / 9, 5);

    body.automaticCenterOfMass = true;
    body.automaticInertiaTensor = true;
    expect(body.centerOfMass.length()).toBe(0);
    expect(body.inertiaTensor.y).toBeCloseTo(2 / 3, 5);
  });

  it("rejects invalid manual inertiaTensor without disabling automatic recomputation", () => {
    const step = useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.angularDamping = 0;
    const child = entity.createChild();
    child.transform.rotation.z = 30;
    child.addComponent(BoxCollider).size.set(2, 4, 6);
    engine.update();

    const torque = new Vector3(1 / step, 0, 0);
    body.applyTorque(torque);
    engine.update();
    const response = body.angularVelocity.clone();
    expect(Math.abs(response.y)).toBeGreaterThan(0.01);

    body.angularVelocity.set(0, 0, 0);
    entity.transform.setRotation(0, 0, 0);
    body.inertiaTensor = new Vector3(-1, 2, 3);
    body.inertiaTensor = new Vector3(NaN, 2, 3);
    expect(body.automaticInertiaTensor).toBe(true);

    const updateMass = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
    child.transform.position.x = 3;
    body.mass = 2;
    engine.update();
    expect(updateMass).toHaveBeenCalledTimes(1);
    expect(body.centerOfMass.x).toBeCloseTo(3, 5);
  });

  it("rejects an invalid detached centerOfMass without blocking subsequent automatic or manual updates", () => {
    useFixedTimeStep();
    const entity = new Entity(engine);
    entity.addComponent(BoxCollider).size.set(2, 4, 6);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.centerOfMass = new Vector3(1e40, 0, 0);
    expect(body.automaticCenterOfMass).toBe(true);
    rootEntity.addChild(entity);
    const updateMass = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
    const setMass = vi.spyOn(body._nativeActor!, "setMassProperties");
    engine.update();
    expect(updateMass).toHaveBeenCalledTimes(1);
    expect(body.centerOfMass.length()).toBe(0);

    const offset = 2;
    body.centerOfMass.set(offset, 0, 0);
    expect(body.automaticCenterOfMass).toBe(false);
    expect(setMass).toHaveBeenCalledWith(undefined, body.centerOfMass);
    engine.update();
    expect(updateMass).toHaveBeenCalledTimes(2);
    expect(body.centerOfMass.x).toBe(offset);
    expect(body.inertiaTensor.x).toBeCloseTo(13 / 3, 5);
    expect(body.inertiaTensor.y).toBeCloseTo(10 / 3 + offset ** 2, 5);
  });

  it("keeps scene queries and closest points at the current pose until the kinematic step", () => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    entity.transform.setPosition(-2, 0, 0);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const box = entity.addComponent(BoxCollider);
    const target = new Vector3(2, 0, 0);
    const closest = new Vector3();

    body.move(target);
    expect(entity.transform.worldPosition.x).toBe(-2);
    expect(hitsBoxAtX(box, -2)).toBe(true);
    expect(hitsBoxAtX(box, 2)).toBe(false);
    expect(box.getClosestPoint(target, closest)).toBeCloseTo(3.5);

    engine.update();
    expect(entity.transform.worldPosition.x).toBe(2);
    expect(hitsBoxAtX(box, -2)).toBe(false);
    expect(hitsBoxAtX(box, 2)).toBe(true);
    expect(box.getClosestPoint(target, closest)).toBe(0);
  });

  it("lets a dynamic body fall asleep naturally after resting on a surface", () => {
    addPlane(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), true, new Vector3(0, 2, 0));
    const body = box.getComponent(RigidBody);
    const physics = engine.sceneManager.activeScene.physics;

    for (let i = 0; i < 240 && !body.isSleeping(); i++) physics._update(physics.fixedTimeStep);
    expect(body.isSleeping()).toBe(true);
    expect(box.transform.worldPosition.y).toBeCloseTo(0.5, 2);
  });

  it.each([true, false])("merges partial inherited prefab input with manual input first: %s", async (inputFirst) => {
    const baseUrl = "test://manual-physics.prefab";
    const base = await PrefabParser.parse(engine, baseUrl, {
      version: "2.0",
      refs: [],
      entities: [{ name: "body", components: [0, 1, 2] }],
      components: [
        { type: "RigidBody", props: { centerOfMass: { x: 1, y: 2, z: 3 }, inertiaTensor: { x: 4, y: 5, z: 6 } } },
        { type: "HingeJoint", props: { connectedAnchor: { x: 1, y: 2, z: 3 } } },
        { type: "FixedJoint" }
      ],
      root: 0
    });
    vi.spyOn(engine.resourceManager, "getResourceByRef").mockResolvedValue(base);
    const massInput = { centerOfMass: { x: 7 }, inertiaTensor: { z: 9 } };
    const massMode = { automaticCenterOfMass: false, automaticInertiaTensor: false };
    const jointInput = { connectedAnchor: { y: 8 } };
    const jointMode = { automaticConnectedAnchor: false };
    const anchorInput = { anchor: { x: 1, y: 2, z: 3 } };
    const prefab = await PrefabParser.parse(engine, "test://manual-physics-override.prefab", {
      version: "2.0",
      refs: [{ url: baseUrl }],
      entities: [
        {
          instance: {
            asset: 0,
            overrides: {
              componentProps: [
                {
                  path: [],
                  selector: { type: "RigidBody", index: 0 },
                  props: inputFirst ? { ...massInput, ...massMode } : { ...massMode, ...massInput }
                },
                {
                  path: [],
                  selector: { type: "HingeJoint", index: 0 },
                  props: inputFirst ? { ...jointInput, ...jointMode } : { ...jointMode, ...jointInput }
                },
                {
                  path: [],
                  selector: { type: "FixedJoint", index: 0 },
                  props: inputFirst ? { ...anchorInput, ...jointMode } : { ...jointMode, ...anchorInput }
                }
              ]
            }
          }
        }
      ],
      components: [],
      root: 0
    });
    const instance = prefab.instantiate();
    rootEntity.addChild(instance);
    const body = instance.getComponent(RigidBody);
    const joint = instance.getComponent(HingeJoint);
    const fixed = instance.getComponent(FixedJoint);
    expect(body.automaticCenterOfMass).toBe(false);
    expect(body.automaticInertiaTensor).toBe(false);
    expect(joint.automaticConnectedAnchor).toBe(false);
    expect(Vector3.equals(body.centerOfMass, new Vector3(7, 2, 3))).toBe(true);
    expect(Vector3.equals(body.inertiaTensor, new Vector3(4, 5, 9))).toBe(true);
    expect(Vector3.equals(joint.connectedAnchor, new Vector3(1, 8, 3))).toBe(true);
    expect(fixed.automaticConnectedAnchor).toBe(false);
    expect(Vector3.equals(fixed.anchor, new Vector3(1, 2, 3))).toBe(true);
    expect(Vector3.equals(fixed.connectedAnchor, new Vector3())).toBe(true);
  });

  it("ignores force, torque, and move calls after destroy while the entity stays active", function () {
    const dynamicBox = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const dynamicBody = dynamicBox.getComponent(RigidBody);
    dynamicBody.destroy();
    expect(dynamicBody.destroyed).toBe(true);
    expect(() => dynamicBody.applyForce(new Vector3(10, 0, 0))).not.toThrow();
    expect(() => dynamicBody.applyForceAtPosition(new Vector3(10, 0, 0), new Vector3(0, 1, 0))).not.toThrow();
    expect(() => dynamicBody.applyTorque(new Vector3(0, 10, 0))).not.toThrow();

    const kinematicBox = addBox(new Vector3(2, 2, 2), true, new Vector3(5, 0, 0));
    const kinematicBody = kinematicBox.getComponent(RigidBody);
    kinematicBody.isKinematic = true;
    kinematicBody.destroy();
    expect(kinematicBody.destroyed).toBe(true);
    expect(() => kinematicBody.move(new Vector3(1, 2, 3))).not.toThrow();
  });

  it.each([0, 1e-7])("overrides a pending move only for a different animated orientation (w=%s)", (w) => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    entity.transform.rotationQuaternion = new Quaternion(0, 1, 0, 0);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const box = entity.addComponent(BoxCollider);
    body.move(new Vector3(10, 0, 0));
    const curve = new AnimationQuaternionCurve();
    curve.addKey({ time: 0, value: new Quaternion(0, -1, 0, w) });
    const clip = new AnimationClip("orientation");
    clip.addCurveBinding("", Transform, "rotationQuaternion", curve);
    clip.sampleAnimation(entity, 0);

    expect(hitsBoxAtX(box, 0)).toBe(true);
    engine.update();
    const x = w === 0 ? 10 : 0;
    expect(entity.transform.position.x).toBe(x);
    expect(hitsBoxAtX(box, x)).toBe(true);
  });

  it("keeps a pending move when a short rotation track samples the original orientation", () => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    body.move(new Vector3(10, 0, 0));
    const curve = new AnimationQuaternionCurve();
    curve.addKey({ time: 0, value: new Quaternion().rotateY(0.001) });
    curve.addKey({ time: 1, value: new Quaternion().rotateY(-0.001) });
    const clip = new AnimationClip("short arc");
    clip.addCurveBinding("", Transform, "rotationQuaternion", curve);
    clip.sampleAnimation(entity, 0.5);
    engine.update();
    expect(entity.transform.position.x).toBe(10);
  });

  it("accumulates small kinematic moves from the published world pose", () => {
    const entity = rootEntity.createChild("small steps");
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const { transform } = entity;
    useFixedTimeStep();
    const rotation = new Quaternion();
    for (let i = 0; i < 3; i++) {
      Quaternion.rotateZ(transform.worldRotationQuaternion, 1e-6, rotation);
      body.move(new Vector3(transform.worldPosition.x + 5e-7, 0, 0), rotation);
      engine.update();
    }
    expect(transform.worldPosition.x).toBeCloseTo(1.5e-6, 12);
    expect(transform.worldRotationQuaternion.z).toBeCloseTo(Math.sin(1.5e-6), 12);
  });

  it("preserves both position and rotation when move(pos) and move(rot) are called in the same step", function () {
    const physics = engine.sceneManager.activeScene.physics;
    const targetRot = new Quaternion();
    Quaternion.rotationYawPitchRoll(Math.PI / 2, 0, 0, targetRot);

    // Move position first so rotation must preserve the queued translation.
    const boxA = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const bodyA = boxA.getComponent(RigidBody);
    bodyA.isKinematic = true;
    bodyA.centerOfMass = new Vector3(0.5, 0.25, -0.5);
    bodyA.move(new Vector3(4, 2, -1));
    bodyA.move(targetRot);
    physics._update(physics.fixedTimeStep);
    expect(boxA.transform.worldPosition.x).toBeCloseTo(4, 4);
    expect(boxA.transform.worldPosition.y).toBeCloseTo(2, 4);
    expect(boxA.transform.worldPosition.z).toBeCloseTo(-1, 4);
    expect(Math.abs(Quaternion.dot(boxA.transform.worldRotationQuaternion, targetRot))).toBeCloseTo(1, 4);

    // Reverse the calls so translation must preserve the queued rotation.
    const boxB = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 5, 0));
    const bodyB = boxB.getComponent(RigidBody);
    bodyB.isKinematic = true;
    bodyB.move(targetRot);
    bodyB.move(new Vector3(-3, 6, 2));
    physics._update(physics.fixedTimeStep);
    expect(boxB.transform.worldPosition.x).toBeCloseTo(-3, 4);
    expect(boxB.transform.worldPosition.y).toBeCloseTo(6, 4);
    expect(boxB.transform.worldPosition.z).toBeCloseTo(2, 4);
    expect(Math.abs(Quaternion.dot(boxB.transform.worldRotationQuaternion, targetRot))).toBeCloseTo(1, 4);

    // A direct Transform edit becomes the starting pose for the next move.
    bodyB.move(new Vector3(99, 99, 99));
    boxB.transform.setPosition(10, 11, 12);
    const rot2 = new Quaternion();
    Quaternion.rotationYawPitchRoll(0, Math.PI / 4, 0, rot2);
    bodyB.move(rot2);
    physics._update(physics.fixedTimeStep);
    expect(boxB.transform.worldPosition.x).toBeCloseTo(10, 4);
    expect(boxB.transform.worldPosition.y).toBeCloseTo(11, 4);
    expect(boxB.transform.worldPosition.z).toBeCloseTo(12, 4);
    expect(Math.abs(Quaternion.dot(boxB.transform.worldRotationQuaternion, rot2))).toBeCloseTo(1, 4);
  });

  it("queries child edits immediately and applies the compound body target on the next step", () => {
    useFixedTimeStep();
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;
    const child = entity.createChild();
    child.transform.setPosition(2, 0, 0);
    const shape = child.addComponent(BoxCollider);
    expect(body.centerOfMass.x).toBeCloseTo(2);

    const other = addBox(new Vector3(1, 1, 1), true, new Vector3(20, 0, 0));
    const physics = entity.scene.physics;
    const syncBodiesAndColliders = vi.spyOn(physics, "_syncBodiesAndColliders");
    const updateMass = vi.spyOn(body._nativeActor!, "updateMassAndInertia");
    child.transform.position.x = 3;
    other.transform.position.x = 25;
    const rotation = new Quaternion().rotateZ(Math.PI / 2);
    body.move(new Vector3(10, 0, 0));
    body.move(rotation);
    expect(syncBodiesAndColliders).not.toHaveBeenCalled();
    expect(updateMass).not.toHaveBeenCalled();

    const hit = new HitResult();
    const ray = new Ray(new Vector3(10, 3, 3), new Vector3(0, 0, -1));
    expect(hitsBoxAtX(shape, 3)).toBe(true);
    expect(physics.raycast(ray, 6)).toBe(false);
    expect(hitsBoxAtX(other.getComponent(BoxCollider)!, 25)).toBe(true);
    expect(updateMass).not.toHaveBeenCalled();

    engine.update();
    expect(physics.raycast(ray, 6, hit)).toBe(true);
    expect(hit.collider).toBe(shape);
    expect(updateMass).toHaveBeenCalledTimes(1);
    expect(body.centerOfMass.x).toBeCloseTo(3);
    expect(entity.transform.worldPosition.x).toBeCloseTo(10, 5);
    expect(Math.abs(Quaternion.dot(entity.transform.worldRotationQuaternion, rotation))).toBeCloseTo(1, 5);
  });

  it("ignores kinematic move targets with zero or non-finite rotations", function () {
    const physics = engine.sceneManager.activeScene.physics;
    const initialRot = new Quaternion();
    Quaternion.rotationYawPitchRoll(Math.PI / 2, 0, 0, initialRot);
    const box = addBox(new Vector3(2, 2, 2), true, new Vector3(1, 2, 3));
    box.transform.worldRotationQuaternion = initialRot;
    const body = box.getComponent(RigidBody);
    body.isKinematic = true;

    for (const invalidRot of [
      new Quaternion(0, 0, 0, 0),
      new Quaternion(Number.NaN, 0, 0, 1),
      new Quaternion(Number.POSITIVE_INFINITY, 0, 0, 1)
    ]) {
      body.move(new Vector3(9, 8, 7), invalidRot);
      body.move(invalidRot);
    }
    physics._update(physics.fixedTimeStep);
    expect(box.transform.worldPosition.x).toBeCloseTo(1, 4);
    expect(box.transform.worldPosition.y).toBeCloseTo(2, 4);
    expect(box.transform.worldPosition.z).toBeCloseTo(3, 4);
    expect(Math.abs(Quaternion.dot(box.transform.worldRotationQuaternion, initialRot))).toBeCloseTo(1, 4);

    // An invalid rotation must also leave an already queued valid target intact.
    const validRot = new Quaternion();
    Quaternion.rotationYawPitchRoll(0, Math.PI / 4, 0, validRot);
    body.move(new Vector3(4, 5, 6), validRot);
    body.move(new Vector3(99, 99, 99), new Quaternion(0, 0, 0, 0));
    body.move(new Quaternion(Number.NaN, 0, 0, 1));
    physics._update(physics.fixedTimeStep);
    expect(box.transform.worldPosition.x).toBeCloseTo(4, 4);
    expect(box.transform.worldPosition.y).toBeCloseTo(5, 4);
    expect(box.transform.worldPosition.z).toBeCloseTo(6, 4);
    expect(Math.abs(Quaternion.dot(box.transform.worldRotationQuaternion, validRot))).toBeCloseTo(1, 4);
  });

  it.each(["convex-then-dynamic", "dynamic-then-convex", "clear-then-dynamic"] as const)(
    "switches a kinematic body with an active non-convex MeshCollider to dynamic (%s)",
    function (order) {
      const physics = engine.sceneManager.activeScene.physics;
      const entity = rootEntity.createChild(`mesh-to-dynamic-${order}`);
      entity.transform.setPosition(0, 5, 0);
      const body = entity.addComponent(RigidBody);
      body.isKinematic = true;
      const meshCollider = entity.addComponent(MeshCollider);
      meshCollider.isConvex = false;
      meshCollider.mesh = PrimitiveMesh.createCuboid(engine, 2, 2, 2, { keepMeshData: true });

      const ray = new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0));
      const hit = new HitResult();
      expect(physics.raycast(ray, hit)).toBe(true);
      expect(hit.collider).toBe(meshCollider);

      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      if (order === "convex-then-dynamic") {
        meshCollider.isConvex = true;
        body.isKinematic = false;
      } else if (order === "dynamic-then-convex") {
        body.isKinematic = false;
        meshCollider.isConvex = true;
      } else {
        meshCollider.mesh = null;
        body.isKinematic = false;
      }

      const queryHit = new HitResult();
      expect(physics.raycast(ray, queryHit) && queryHit.collider === meshCollider).toBe(order !== "clear-then-dynamic");
      body.wakeUp();
      for (let i = 0; i < 18; i++) {
        physics._update(physics.fixedTimeStep);
      }
      expect(errors).not.toHaveBeenCalled();
      expect(entity.transform.position.y).toBeLessThan(4.8);
      expect(body.linearVelocity.y).toBeLessThan(0);
    }
  );

  it.each(["none", "same-position", "different-position"] as const)(
    "keeps a pending kinematic move until an ancestor transform actually changes (%s)",
    (parentEdit) => {
      const physics = engine.sceneManager.activeScene.physics;
      const parent = rootEntity.createChild("ancestor");
      parent.transform.setPosition(0.3, 0, 0);
      const child = parent.createChild("kinematic actor");
      // The world position is stored as Float64, while recomputing it from the Float32 world matrix rounds it
      child.transform.worldPosition = new Vector3(0.2, 0, 0);
      const body = child.addComponent(RigidBody);
      body.isKinematic = true;
      const box = child.addComponent(BoxCollider);
      const hit = new HitResult();
      const hits = (x: number, z: number) =>
        physics.raycast(new Ray(new Vector3(x, 8, z), new Vector3(0, -1, 0)), hit) && hit.collider === box;
      expect(hits(0.2, 0)).toBe(true);
      expect(hits(0.2, 3)).toBe(false);

      body.move(new Vector3(0.2, 0, 3));
      if (parentEdit !== "none") {
        parent.transform.setPosition(parentEdit === "same-position" ? 0.3 : 1.3, 0, 0);
      }
      physics._update(physics.fixedTimeStep);

      if (parentEdit === "different-position") {
        // An actual ancestor edit overrides the pending kinematic target
        expect(hits(1.2, 0)).toBe(true);
        expect(hits(1.2, 3)).toBe(false);
      } else {
        expect(hits(0.2, 3)).toBe(true);
        expect(hits(0.2, 0)).toBe(false);
      }
    }
  );

  it("keeps the world center fixed when animation repeats the same mass properties", () => {
    const entity = rootEntity.createChild();
    entity.transform.setPosition(2.5, 3.5, 4.5);
    entity.transform.setRotation(23, 53, 61);
    const body = entity.addComponent(RigidBody);
    const clip = new AnimationClip("constant mass frame");
    const centers = new AnimationVector3Curve();
    centers.addKey({ time: 0, value: new Vector3(1, 4, -3) });
    clip.addCurveBinding("", RigidBody, "centerOfMass", centers);
    clip.sampleAnimation(entity, 0);

    body.useGravity = false;
    const physics = entity.scene.physics;
    physics._update(physics.fixedTimeStep);
    const initialPosition = entity.transform.worldPosition.clone();
    const initialRotation = entity.transform.worldRotationQuaternion.clone();
    const initialCenter = body.centerOfMass.clone();
    for (let i = 0; i < 32; i++) {
      clip.sampleAnimation(entity, 0);
      physics._update(physics.fixedTimeStep);
    }
    expect(Vector3.distance(entity.transform.worldPosition, initialPosition)).toBe(0);
    expect(entity.transform.worldRotationQuaternion.clone()).toEqual(initialRotation);
    expect(Vector3.distance(body.centerOfMass, initialCenter)).toBe(0);
  });

  it("ignores non-finite force inputs and force calls on kinematic bodies", () => {
    const physics = engine.sceneManager.activeScene.physics;

    const kinematicBox = addBox(new Vector3(2, 2, 2), true, new Vector3(0, 0, 0));
    const kinematicBody = kinematicBox.getComponent(RigidBody);
    kinematicBody.isKinematic = true;
    expect(() => kinematicBody.applyForce(new Vector3(5, 0, 0))).not.toThrow();
    expect(() => kinematicBody.applyForceAtPosition(new Vector3(5, 0, 0), new Vector3(0, 1, 0))).not.toThrow();
    physics._update(physics.fixedTimeStep);
    expect(kinematicBody.linearVelocity.length()).toBe(0);
    expect(kinematicBody.angularVelocity.length()).toBe(0);

    const dynamicBox = addBox(new Vector3(2, 2, 2), true, new Vector3(5, 0, 0));
    const dynamicBody = dynamicBox.getComponent(RigidBody);
    dynamicBody.mass = 2;
    dynamicBody.useGravity = false;
    dynamicBody.linearDamping = 0;
    dynamicBody.angularDamping = 0;

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    dynamicBody.applyForce(new Vector3(NaN, 0, 0));
    dynamicBody.applyForce(new Vector3(Infinity, 0, 0));
    dynamicBody.applyForceAtPosition(new Vector3(NaN, 1, 0), new Vector3(5, 1, 0));
    dynamicBody.applyForceAtPosition(new Vector3(1, 0, 0), new Vector3(5, Infinity, 0));
    dynamicBody.applyTorque(new Vector3(NaN, 0, 0));
    expect(error).toHaveBeenCalledTimes(5);
    physics._update(physics.fixedTimeStep);
    expect(dynamicBody.linearVelocity.length()).toBe(0);
    expect(dynamicBody.angularVelocity.length()).toBe(0);

    dynamicBody.applyForce(new Vector3(2 / physics.fixedTimeStep, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(dynamicBody.linearVelocity.x).toBeCloseTo(1, 4);
  });

  it("detaches reparented child shapes when a disabled RigidBody moves across scenes", () => {
    const sourceScene = engine.sceneManager.activeScene;
    const otherScene = new Scene(engine);
    engine.sceneManager.addScene(otherScene);
    try {
      const parent = sourceScene.createRootEntity("disabled-body");
      parent.transform.setPosition(0, 50, 0);
      const body = parent.addComponent(RigidBody);
      const child = parent.createChild("reparented-child");
      const box = child.addComponent(BoxCollider);

      const ray = new Ray(new Vector3(0, 55, 0), new Vector3(0, -1, 0));
      expect(sourceScene.physics.raycast(ray, 10)).toBe(true);

      body.enabled = false;
      const newParent = sourceScene.createRootEntity("new-parent");
      newParent.transform.setPosition(0, 50, 0);
      newParent.addChild(child);
      otherScene.addRootEntity(parent);
      body.enabled = true;

      expect(box.attachedBody).toBeNull();
      expect(otherScene.physics.raycast(ray, 10)).toBe(false);
      expect(sourceScene.physics.raycast(ray, 10)).toBe(true);
      parent.transform.setPosition(0, 80, 0);
      expect(otherScene.physics.raycast(new Ray(new Vector3(0, 85, 0), new Vector3(0, -1, 0)), 10)).toBe(false);
    } finally {
      otherScene.destroy();
    }
  });

  it("excludes a reparented collider when freezing mass properties on an inactive entity", () => {
    const parent = rootEntity.createChild();
    const body = parent.addComponent(RigidBody);
    parent.addComponent(BoxCollider);
    const child = parent.createChild();
    child.transform.position.x = 4;
    const box = child.addComponent(BoxCollider);
    expect(body.centerOfMass.x).toBeCloseTo(2);

    // Deactivate the old owner before a physics step or query can transfer the shape.
    rootEntity.addChild(child);
    parent.isActive = false;
    body.automaticCenterOfMass = false;
    body.automaticInertiaTensor = false;
    parent.isActive = true;

    expect(hitsBoxAtX(box, 4)).toBe(true);
    expect(body.centerOfMass.x).toBe(0);
    expect(body.inertiaTensor.x).toBe(1);
  });

  it("flushes mass edits on disabled rigid bodies when reading centerOfMass or inertiaTensor", () => {
    const entity = rootEntity.createChild("disabled-mass");
    const child = entity.createChild();
    const box = child.addComponent(BoxCollider);
    box.size.set(2, 2, 2);
    box.center.set(3, 0, 0);
    const body = entity.addComponent(RigidBody);
    body.mass = 2;
    const baseInertiaX = body.inertiaTensor.x;

    body.enabled = false;
    body.mass = 10;
    child.transform.position.x = 2;
    body.automaticCenterOfMass = false;
    expect(body.centerOfMass.x).toBeCloseTo(5, 4);
    expect(body.inertiaTensor.x).toBeCloseTo(baseInertiaX * 5, 4);
  });

  it("includes solid planes when freezing a disabled body after switching it to kinematic", () => {
    const entity = rootEntity.createChild();
    const body = entity.addComponent(RigidBody);
    const box = entity.addComponent(BoxCollider);
    box.center.x = 3;
    entity.createChild().addComponent(PlaneCollider);
    expect(body.centerOfMass.x).toBe(3);

    body.enabled = false;
    body.isKinematic = true;
    box.center.x = 7;
    body.automaticCenterOfMass = false;
    body.enabled = true;
    // A solid plane has no finite mass, so the last computed center is retained.
    expect(body.centerOfMass.x).toBe(3);
  });

  // TODO(core): Core can move the entity before unregistering its body from the old scene.
  it.skip("reads the updated actor pose when an earlier onDisable moves its entity across scenes", () => {
    const otherScene = new Scene(engine);
    engine.sceneManager.addScene(otherScene);
    try {
      const destination = otherScene.createRootEntity();
      const parent = rootEntity.createChild();
      const entity = parent.createChild();
      entity.addComponent(RigidBody);
      const collider = entity.addComponent(BoxCollider);
      const closest = new Vector3();
      parent.createChild().addComponent(
        class extends Script {
          override onDisable(): void {
            destination.addChild(entity);
            entity.transform.position.x = 5;
            collider.getClosestPoint(new Vector3(10, 0, 0), closest);
          }
        }
      );

      parent.isActive = false;
      expect(closest.x).toBeCloseTo(5.5);
    } finally {
      otherScene.destroy();
    }
  });

  it("skips writeback for settled sleeping bodies while preserving sleeping nested body world poses", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const box = addBox(new Vector3(1, 1, 1), true, new Vector3(0, 30, 0));
    const body = box.getComponent(RigidBody);
    body.useGravity = false;
    body.sleep();
    physics._update(physics.fixedTimeStep);
    expect(body.isSleeping()).toBe(true);

    const writeBack = vi.spyOn(body, "_writeBack");
    for (let i = 0; i < 3; i++) {
      box.transform.position.copyFrom(box.transform.position);
      physics._update(physics.fixedTimeStep);
    }
    expect(writeBack).not.toHaveBeenCalled();
    body.wakeUp();
    body.linearVelocity.set(1, 0, 0);
    physics._update(physics.fixedTimeStep);
    expect(writeBack).toHaveBeenCalledOnce();
    expect(box.transform.worldPosition.x).toBeGreaterThan(0);

    const parent = rootEntity.createChild("moving-parent");
    const parentBody = parent.addComponent(RigidBody);
    parentBody.isKinematic = true;
    const child = parent.createChild("sleeping-child");
    child.transform.setPosition(0, 20, 0);
    child.addComponent(BoxCollider);
    const childBody = child.addComponent(RigidBody);
    childBody.useGravity = false;
    childBody.sleep();
    physics._update(physics.fixedTimeStep);

    parentBody.move(new Vector3(10, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(child.transform.worldPosition.x).toBeCloseTo(0, 4);
    expect(child.transform.worldPosition.y).toBeCloseTo(20, 4);
  });

  it("re-arms child transform dirty flags after compound RigidBody writeback", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const parent = rootEntity.createChild("compound-move");
    const body = parent.addComponent(RigidBody);
    body.useGravity = false;
    body.linearVelocity = new Vector3(2, 0, 0);
    const child = parent.createChild("child");
    const box = child.addComponent(BoxCollider);

    physics._update(physics.fixedTimeStep);
    child.transform.position.set(0, 5, 0);
    const hit = new HitResult();
    expect(
      physics.raycast(new Ray(new Vector3(parent.transform.worldPosition.x, 8, 0), new Vector3(0, -1, 0)), 10, hit)
    ).toBe(true);
    expect(hit.collider).toBe(box);
    expect(hit.point.y).toBeCloseTo(5.5, 2);
  });

  // TODO(core): Core tries to unregister a body destroyed before its first activation.
  it.skip("keeps a body destroyed by an earlier onEnable callback out of simulation", () => {
    const entity = new Entity(engine);
    entity.transform.position.y = 10;
    entity.addComponent(
      class extends Script {
        override onEnable(): void {
          body.destroy();
        }
      }
    );
    const body = entity.addComponent(RigidBody);
    entity.addComponent(BoxCollider);
    rootEntity.addChild(entity);

    useFixedTimeStep();
    engine.update();
    expect(entity.getComponent(RigidBody)).toBeNull();
    expect(entity.transform.worldPosition.y).toBe(10);
  });

  // TODO(core): Core dispatches scene removal after onDisable has already destroyed the actor.
  it.skip("releases the registered actor when an earlier onDisable callback destroys the body", () => {
    const entity = rootEntity.createChild();
    entity.addComponent(
      class extends Script {
        override onDisable(): void {
          body.destroy();
        }
      }
    );
    const createActor = vi.spyOn(backend, "createDynamicActor");
    const body = entity.addComponent(RigidBody);
    const release = vi.spyOn(createActor.mock.results[0].value, "destroy");

    entity.isActive = false;
    expect(body.destroyed).toBe(true);
    expect(createActor).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("applies sleep() during entity deactivation without deferring sleep to re-activation", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const deactEntity = rootEntity.createChild("deact-sleep");
    deactEntity.addComponent(BoxCollider);
    let sleptInDisable = false;
    deactEntity.addComponent(
      class extends Script {
        override onDisable(): void {
          deactBody.sleep();
          sleptInDisable = deactBody.isSleeping();
        }
      }
    );
    const deactBody = deactEntity.addComponent(RigidBody);
    deactBody.useGravity = false;
    deactEntity.isActive = false;
    expect(sleptInDisable).toBe(true);

    deactEntity.isActive = true;
    physics._update(physics.fixedTimeStep);
    expect(deactBody.isSleeping()).toBe(false);
  });

  it.each([false, true])("reads nested poses in onPhysicsUpdate and onUpdate (parent added last=%s)", (parentLast) => {
    const step = rootEntity.scene.physics.fixedTimeStep;
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(2 * step);
    const parent = rootEntity.createChild();
    const child = parent.createChild();
    child.transform.setPosition(10, 0, 0);
    const box = child.addComponent(BoxCollider);
    for (const entity of parentLast ? [child, parent] : [parent, child]) {
      entity.addComponent(RigidBody).useGravity = false;
    }
    engine.update();

    const stepStarts: number[][] = [];
    const midpoints: number[] = [];
    let hitAfterTeleport = false;
    parent.addComponent(
      class extends Script {
        override onPhysicsUpdate(): void {
          stepStarts.push([parent.transform.worldPosition.x, child.transform.worldPosition.x]);
        }

        override onUpdate(): void {
          midpoints.push((parent.transform.worldPosition.x + child.transform.worldPosition.x) / 2);
          if (midpoints.length === 1) {
            child.transform.setWorldPosition(20, 0, 0);
            hitAfterTeleport = hitsBoxAtX(box, 20);
          }
        }
      }
    );
    parent.getComponent(RigidBody)!.linearVelocity.x = 1 / step;
    child.getComponent(RigidBody)!.linearVelocity.x = 2 / step;
    engine.update();
    expect(midpoints).toEqual([8]);
    expect(hitAfterTeleport).toBe(true);
    expect(hitsBoxAtX(box, 14)).toBe(false);
    engine.update();
    expect(stepStarts).toEqual([
      [0, 10],
      [1, 12],
      [2, 20],
      [3, 22]
    ]);
    expect(midpoints).toEqual([8, 14]);
    expect(child.transform.worldPosition.x).toBeCloseTo(24);
    expect(hitsBoxAtX(box, 24)).toBe(true);
  });

  it("skips pose actor refreshes when removing static colliders and updates only changed dynamic slots", () => {
    const physics = rootEntity.scene.physics;
    const bodies = [1, 2, 3].map((x) => {
      const entity = rootEntity.createChild(`pose-${x}`);
      entity.transform.setPosition(x, 0, 0);
      const body = entity.addComponent(RigidBody);
      body.useGravity = false;
      body.linearVelocity = new Vector3(1, 0, 0);
      return body;
    });
    const staticEntity = rootEntity.createChild("static-collider");
    const staticCollider = staticEntity.addComponent(BoxCollider);

    physics._update(physics.fixedTimeStep);

    const nativeScene = physics._nativePhysicsScene as any;
    const setActor = vi.spyOn(backend._physX, "_pxSceneSetBody");

    staticCollider.enabled = false;
    physics._update(physics.fixedTimeStep);
    expect(setActor).not.toHaveBeenCalled();

    const movedActor = bodies[2]._nativeActor! as any;
    bodies[0].destroy();
    physics._update(physics.fixedTimeStep);
    expect(setActor).toHaveBeenNthCalledWith(1, nativeScene._pxScene, 0, movedActor._pxActor);
    expect(setActor).toHaveBeenNthCalledWith(2, nativeScene._pxScene, 2, 0);
    expect(setActor).toHaveBeenCalledTimes(2);

    engine.resourceManager.gc();
    bodies[2].linearVelocity = new Vector3(2, 0, 0);
    const beforeX = bodies[2].entity.transform.worldPosition.x;
    physics._update(physics.fixedTimeStep);
    expect(bodies[2].entity.transform.worldPosition.x).toBeGreaterThan(beforeX);
    expect(setActor).toHaveBeenCalledTimes(2);

    bodies[1].destroy();
    bodies[2].destroy();
    engine.resourceManager.gc();
    expect(nativeScene.readBodyPoses(0).offset).toBe(0);
  });

  it("reads slot-0 offsets from readBodyPoses when skipping leading settled kinematic bodies (first > 0, offset != 0)", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const settled = [10, 20].map((x, index) => {
      const entity = rootEntity.createChild(`settled-kinematic-${index}`);
      entity.transform.setPosition(x, 0, 0);
      entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      body.isKinematic = true;
      return body;
    });

    const movingEntity = rootEntity.createChild("moving-after-kinematic");
    movingEntity.transform.setPosition(0, 30, 0);
    movingEntity.addComponent(BoxCollider);
    const movingBody = movingEntity.addComponent(RigidBody);
    movingBody.useGravity = false;
    movingBody.linearVelocity = new Vector3(4, 0, 0);

    // First step settles slots 0 and 1 so subsequent steps start pose readback at first = 2.
    physics._update(physics.fixedTimeStep);
    const prevX = movingEntity.transform.worldPosition.x;
    expect(prevX).toBeGreaterThan(0);

    const nativeScene = physics._nativePhysicsScene;
    const readPoses = vi.spyOn(nativeScene, "readBodyPoses");
    const settledWriteBack = settled.map((body) => vi.spyOn(body, "_writeBack"));
    try {
      physics._update(physics.fixedTimeStep);

      expect(readPoses).toHaveBeenCalledTimes(1);
      expect(readPoses).toHaveBeenCalledWith(2);

      const captured = readPoses.mock.results[0].value;
      expect(captured.offset).toBeGreaterThan(0);

      const slot2Start = captured.offset + 2 * 8;
      expect(captured.values[slot2Start]).toBeGreaterThan(prevX);
      expect(movingEntity.transform.worldPosition.x).toBeCloseTo(captured.values[slot2Start], 5);
      expect(movingEntity.transform.worldPosition.x).toBeLessThan(5);
      expect(captured.values[slot2Start + 7]).toBe(0);

      for (const spy of settledWriteBack) expect(spy).not.toHaveBeenCalled();
      expect(settled[0].entity.transform.worldPosition.x).toBeCloseTo(10, 5);
      expect(settled[1].entity.transform.worldPosition.x).toBeCloseTo(20, 5);
    } finally {
      readPoses.mockRestore();
      for (const spy of settledWriteBack) spy.mockRestore();
    }
  });

  it("does not re-dirty moving bodies during write-back while still syncing subsequent user Transform edits", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const entity = rootEntity.createChild("writeback-dirty-check");
    const box = entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.linearVelocity = new Vector3(1, 0, 0);
    body.angularVelocity = new Vector3(0, 1, 0);

    physics._update(physics.fixedTimeStep);
    const setWorldTransform = vi.spyOn(body._nativeActor!, "setWorldTransform");
    try {
      physics._update(physics.fixedTimeStep);
      expect(setWorldTransform).not.toHaveBeenCalled();

      entity.transform.setPosition(0, 5, 0);
      const hit = new HitResult();
      expect(physics.raycast(new Ray(new Vector3(0, 5, 5), new Vector3(0, 0, -1)), 10, hit)).toBe(true);
      expect(hit.collider).toBe(box);
      expect(physics.raycast(new Ray(new Vector3(0, 0, 5), new Vector3(0, 0, -1)), 10, hit)).toBe(false);
      expect(setWorldTransform).toHaveBeenCalledTimes(1);
    } finally {
      setWorldTransform.mockRestore();
    }
  });

  it("does not sync native pose on a co-moving child RigidBody when parent write-back shifts its Transform equally", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const parent = rootEntity.createChild("co-moving-parent");
    parent.addComponent(BoxCollider);
    const parentBody = parent.addComponent(RigidBody);
    parentBody.useGravity = false;
    parentBody.linearVelocity = new Vector3(1, 0, 0);

    const child = parent.createChild("co-moving-child");
    child.transform.setPosition(0, 5, 0);
    child.addComponent(BoxCollider);
    const childBody = child.addComponent(RigidBody);
    childBody.useGravity = false;
    childBody.linearVelocity = new Vector3(1, 0, 0);

    physics._update(physics.fixedTimeStep);
    const setChildWorldTransform = vi.spyOn(childBody._nativeActor!, "setWorldTransform");
    const syncChildPose = vi.spyOn(childBody, "_syncPose");
    try {
      physics._update(physics.fixedTimeStep);
      expect(syncChildPose).not.toHaveBeenCalled();
      expect(setChildWorldTransform).not.toHaveBeenCalled();

      // Subsequent user edits on the child still fire transform updates and teleport the native actor.
      child.transform.setPosition(0, 10, 0);
      physics._update(physics.fixedTimeStep);
      expect(syncChildPose).toHaveBeenCalledTimes(1);
      expect(setChildWorldTransform).toHaveBeenCalledTimes(1);
      expect(child.transform.worldPosition.y).toBeCloseTo(10, 4);
    } finally {
      syncChildPose.mockRestore();
      setChildWorldTransform.mockRestore();
    }
  });

  it("skips native write-back on stationary kinematic bodies while still syncing move() and parent pose changes", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const entity = rootEntity.createChild("stationary-kinematic");
    entity.addComponent(BoxCollider);
    const body = entity.addComponent(RigidBody);
    body.isKinematic = true;

    physics._update(physics.fixedTimeStep);
    const publish = vi.spyOn(entity.transform, "worldPosition", "set");
    try {
      physics._update(physics.fixedTimeStep);
      physics._update(physics.fixedTimeStep);
      expect(publish).not.toHaveBeenCalled();

      body.move(new Vector3(2, 0, 0));
      physics._update(physics.fixedTimeStep);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(entity.transform.position.x).toBeCloseTo(2, 4);

      physics._update(physics.fixedTimeStep);
      expect(publish).toHaveBeenCalledTimes(1);

      entity.transform.setPosition(5, 0, 0);
      physics._update(physics.fixedTimeStep);
      expect(entity.transform.position.x).toBeCloseTo(5, 4);
      expect(publish).toHaveBeenCalledTimes(1);
    } finally {
      publish.mockRestore();
    }

    const parent = rootEntity.createChild("kinematic-parent");
    parent.addComponent(BoxCollider);
    const parentBody = parent.addComponent(RigidBody);
    parentBody.useGravity = false;
    parentBody.linearVelocity = new Vector3(1, 0, 0);

    const child = parent.createChild("kinematic-child");
    child.transform.position.z = 2;
    child.addComponent(BoxCollider);
    const childBody = child.addComponent(RigidBody);
    childBody.isKinematic = true;

    physics._update(physics.fixedTimeStep);
    physics._update(physics.fixedTimeStep);
    expect(parent.transform.worldPosition.x).toBeGreaterThan(0);
    expect(child.transform.worldPosition.x).toBeCloseTo(0, 4);
  });

  it("uses the current sleeping pose after the body mass frame changes", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const parent = rootEntity.createChild("kinematic-parent");
    const driver = parent.addComponent(RigidBody);
    driver.isKinematic = true;
    const child = parent.createChild("sleeping-child");
    child.transform.position.x = 9;
    child.addComponent(BoxCollider);
    const sleeping = child.addComponent(RigidBody);
    sleeping.useGravity = false;
    sleeping.sleep();
    physics._update(physics.fixedTimeStep);
    expect(child.transform.worldPosition.x).toBe(9);

    // The Float32 body-to-mass transforms lose the 9-unit offset at this scale without waking the body.
    sleeping.centerOfMass.x = 1e9;
    const nativePosition = new Vector3();
    sleeping._nativeActor!.getWorldTransform(nativePosition, new Quaternion());
    driver.move(new Vector3(20, 0, 0));
    physics._update(physics.fixedTimeStep);

    expect(parent.transform.worldPosition.x).toBe(20);
    expect(child.transform.worldPosition.x).toBe(nativePosition.x);
    expect(sleeping.isSleeping()).toBe(true);
  });

  it("rejects physics components and materials before insertion when physics is not initialized on the Engine", async () => {
    const noPhysicsEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    try {
      const scene = noPhysicsEngine.sceneManager.activeScene;
      const detached = noPhysicsEngine.createEntity("detached-no-physics");
      expect(() => detached.addComponent(RigidBody)).toThrow();
      expect(() => detached.addComponent(BoxCollider)).toThrow();
      expect(() => new PhysicsMaterial(noPhysicsEngine)).toThrow();
      expect(detached.getComponent(RigidBody)).toBeNull();
      expect(detached.getComponent(BoxCollider)).toBeNull();
      expect(() => scene.addRootEntity(detached)).not.toThrow();
      expect(() => scene.removeRootEntity(detached)).not.toThrow();
      expect(detached.scene).toBeNull();
      detached.destroy();
    } finally {
      expect(() => noPhysicsEngine.destroy()).not.toThrow();
    }
  });

  it.each([true, false])(
    "applies manual inertia along the RigidBody's local axes regardless of rotated geometry or step timing (enabled=%s)",
    (enabled) => {
      const physics = engine.sceneManager.activeScene.physics;

      for (const settleAutoFirst of [false, true]) {
        const entity = rootEntity.createChild();
        const body = entity.addComponent(RigidBody);
        body.useGravity = false;
        body.angularDamping = 0;
        const child = entity.createChild();
        child.addComponent(BoxCollider).size.set(2, 4, 6);
        const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
        expect(physics.raycast(ray, 10)).toBe(true);

        body.enabled = enabled;
        child.transform.rotation.z = 30;
        child.transform.position.x = 3;
        if (settleAutoFirst) {
          expect(physics.raycast(ray, 10)).toBe(false);
          // Populate automatic principal axes before switching to manual inertia.
          expect(body.inertiaTensor.x).toBeCloseTo(13 / 3, 4);
        }
        body.inertiaTensor = new Vector3(2, 3, 4);
        body.automaticCenterOfMass = false;
        body.enabled = true;
        expect(body.centerOfMass.x).toBeCloseTo(3);

        const clone = entity.clone();
        clone.transform.position.x = 20;
        rootEntity.addChild(clone);
        const clonedBody = clone.getComponent(RigidBody)!;
        clonedBody.useGravity = false;
        clonedBody.angularDamping = 0;

        body.applyTorque(new Vector3(3 / physics.fixedTimeStep, 0, 0));
        clonedBody.applyTorque(new Vector3(3 / physics.fixedTimeStep, 0, 0));
        physics._update(physics.fixedTimeStep);
        expect(body.angularVelocity.x).toBeCloseTo(1.5, 4);
        expect(body.angularVelocity.y).toBeCloseTo(0, 5);
        expect(clonedBody.angularVelocity.x).toBeCloseTo(1.5, 4);
        expect(clonedBody.angularVelocity.y).toBeCloseTo(0, 5);

        entity.destroy();
        clone.destroy();
      }

      // Disabling automaticInertiaTensor freezes diagonal values along local axes too.
      const frozenEntity = rootEntity.createChild();
      const frozenBody = frozenEntity.addComponent(RigidBody);
      frozenBody.useGravity = false;
      frozenBody.angularDamping = 0;
      const frozenChild = frozenEntity.createChild();
      frozenChild.transform.rotation.z = 30;
      frozenChild.addComponent(BoxCollider).size.set(2, 4, 6);
      expect(frozenBody.inertiaTensor.x).toBeCloseTo(13 / 3, 4);
      frozenBody.automaticInertiaTensor = false;

      const frozenClone = frozenEntity.clone();
      frozenClone.transform.position.x = 20;
      rootEntity.addChild(frozenClone);
      const clonedFrozenBody = frozenClone.getComponent(RigidBody)!;
      clonedFrozenBody.useGravity = false;
      clonedFrozenBody.angularDamping = 0;

      const torque = frozenBody.inertiaTensor.x / physics.fixedTimeStep;
      frozenBody.applyTorque(new Vector3(torque, 0, 0));
      clonedFrozenBody.applyTorque(new Vector3(torque, 0, 0));
      physics._update(physics.fixedTimeStep);
      expect(frozenBody.angularVelocity.x).toBeCloseTo(1, 4);
      expect(frozenBody.angularVelocity.y).toBeCloseTo(0, 5);
      expect(clonedFrozenBody.angularVelocity.x).toBeCloseTo(1, 4);
      expect(clonedFrozenBody.angularVelocity.y).toBeCloseTo(0, 5);
      frozenEntity.destroy();
      frozenClone.destroy();
    }
  );

  it("retains scalar mass edits made while the body is disabled", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const deferred = rootEntity.createChild("disabled-mass-defer");
    const deferredBody = deferred.addComponent(RigidBody);
    deferredBody.useGravity = false;
    deferred.addComponent(BoxCollider).size.set(2, 2, 2);
    physics._update(physics.fixedTimeStep);
    deferredBody.enabled = false;
    deferredBody.mass = 5;
    deferredBody.inertiaTensor = new Vector3(2, 3, 4);
    deferredBody.enabled = true;
    deferredBody.applyForce(new Vector3(5 / physics.fixedTimeStep, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(deferredBody.linearVelocity.x).toBeCloseTo(1, 4);
  });

  it("flushes mass only for the accessed RigidBody without triggering cross-body inertia recomputation", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const makeBody = (name: string, x: number) => {
      const entity = rootEntity.createChild(name);
      entity.transform.setPosition(x, 0, 0);
      const collider = entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      body.useGravity = false;
      return { body, collider };
    };

    const a = makeBody("body-a", 0);
    const b = makeBody("body-b", 10);
    const c = makeBody("body-c", 20);
    const d = makeBody("body-d", 30);
    physics._update(physics.fixedTimeStep);

    const spyA = vi.spyOn(a.body._nativeActor!, "updateMassAndInertia");
    const spies = [b, c, d].map(({ body }) => vi.spyOn(body._nativeActor!, "updateMassAndInertia"));

    // Reading A's inertia should leave the other dirty bodies queued.
    a.collider.size.set(2, 2, 2);
    b.collider.size.set(2, 2, 2);
    c.collider.size.set(2, 3, 2);
    d.collider.size.set(3, 2, 2);

    expect(a.body.inertiaTensor.x).toBeCloseTo(2 / 3);
    expect(spyA).toHaveBeenCalledTimes(1);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();

    // Second shape edit batch on B/C/D before the fixed step; each body should recompute only once at step.
    b.collider.size.set(4, 2, 2);
    c.collider.size.set(2, 4, 2);
    d.collider.size.set(2, 2, 4);
    physics._update(physics.fixedTimeStep);

    expect(spyA).toHaveBeenCalledTimes(1);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(b.body.inertiaTensor.x).toBeCloseTo((1 * (4 + 4)) / 12, 4);
    expect(c.body.inertiaTensor.x).toBeCloseTo((1 * (16 + 4)) / 12, 4);
    expect(d.body.inertiaTensor.x).toBeCloseTo((1 * (4 + 16)) / 12, 4);
  });

  it("skips resyncing already-attached colliders across isKinematic and enable toggles while updating moved children", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const cast = (x: number, z = 0) => {
      const hit = new HitResult();
      return physics.raycast(new Ray(new Vector3(x, 4, z), new Vector3(0, -1, 0)), 10, hit) ? hit.collider : null;
    };

    const entity = rootEntity.createChild("compound-skip-clean");
    const body = entity.addComponent(RigidBody);
    body.useGravity = false;
    body.isKinematic = true;

    const boxes = [0, 4, 8].map((x, index) => {
      const child = entity.createChild(`box-${index}`);
      child.transform.setPosition(x, 0, 0);
      return child.addComponent(BoxCollider);
    });
    const plane = entity.createChild("plane").addComponent(PlaneCollider);
    expect(cast(50)).toBe(plane);

    const boxSyncSpies = boxes.map((box) => vi.spyOn(box, "_sync"));
    const planeSyncSpy = vi.spyOn(plane, "_sync");
    const clearSpies = () => {
      for (const spy of boxSyncSpies) spy.mockClear();
      planeSyncSpy.mockClear();
    };

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Toggling isKinematic in both directions skips clean attached boxes and syncs only the plane.
      body.isKinematic = false;
      expect(cast(50)).toBeNull();
      expect(cast(4)).toBe(boxes[1]);
      for (const spy of boxSyncSpies) expect(spy).not.toHaveBeenCalled();
      expect(planeSyncSpy).toHaveBeenCalledTimes(1);
      clearSpies();

      body.isKinematic = true;
      expect(cast(50)).toBe(plane);
      for (const spy of boxSyncSpies) expect(spy).not.toHaveBeenCalled();
      expect(planeSyncSpy).toHaveBeenCalledTimes(1);
      clearSpies();

      // Moving one child box before switching to dynamic syncs only that box and the plane.
      boxes[1].entity.transform.setPosition(12, 0, 0);
      body.isKinematic = false;
      expect(cast(12)).toBe(boxes[1]);
      expect(cast(4)).toBeNull();
      expect(boxSyncSpies[0]).not.toHaveBeenCalled();
      expect(boxSyncSpies[1]).toHaveBeenCalledTimes(1);
      expect(boxSyncSpies[2]).not.toHaveBeenCalled();
      expect(planeSyncSpy).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
    }

    // Disabling and re-enabling an unchanged body skips resyncing all attached boxes.
    boxes[1].entity.transform.setPosition(4, 0, 0);
    expect(cast(4)).toBe(boxes[1]);
    clearSpies();

    body.enabled = false;
    body.enabled = true;
    expect(cast(4)).toBe(boxes[1]);
    for (const spy of boxSyncSpies) expect(spy).not.toHaveBeenCalled();

    // Disabling the body, moving a child box, translating and rotating the body, then re-enabling updates all world poses and COM.
    body.enabled = false;
    boxes[1].entity.transform.setPosition(13, 0, 0);
    entity.transform.setPosition(100, 0, 20);
    entity.transform.setRotation(0, 90, 0);
    body.enabled = true;

    expect(cast(100, 20)).toBe(boxes[0]);
    expect(cast(100, 7)).toBe(boxes[1]);
    expect(cast(100, 12)).toBe(boxes[2]);
    expect(cast(4, 0)).toBeNull();
    expect(body.centerOfMass.x).toBeCloseTo(7, 4);
  });

  it("wakes dynamic bodies on kinematic release, re-enable, gravity enable, and constraint unlock without manual wakeUp", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const step = (count: number) => {
      for (let i = 0; i < count; i++) physics._update(physics.fixedTimeStep);
    };

    // 1. Active kinematic -> dynamic falls immediately without calling wakeUp().
    const activeDrop = addBox(new Vector3(1, 1, 1), true, new Vector3(0, 10, 0));
    const activeBody = activeDrop.getComponent(RigidBody)!;
    activeBody.isKinematic = true;
    step(5);
    activeBody.isKinematic = false;
    expect(activeBody.isSleeping()).toBe(false);
    step(10);
    expect(activeDrop.transform.worldPosition.y).toBeLessThan(9.9);

    // 2. Disabled kinematic -> dynamic -> re-enable falls immediately without calling wakeUp().
    const reenableDrop = addBox(new Vector3(1, 1, 1), true, new Vector3(5, 10, 0));
    const reenableBody = reenableDrop.getComponent(RigidBody)!;
    reenableBody.isKinematic = true;
    step(5);
    reenableBody.enabled = false;
    reenableBody.isKinematic = false;
    reenableBody.enabled = true;
    expect(reenableBody.isSleeping()).toBe(false);
    step(10);
    expect(reenableDrop.transform.worldPosition.y).toBeLessThan(9.9);

    // 3. Auto-slept zero-gravity body wakes and falls when useGravity becomes true.
    const gravityDrop = addBox(new Vector3(1, 1, 1), true, new Vector3(10, 10, 0));
    const gravityBody = gravityDrop.getComponent(RigidBody)!;
    gravityBody.useGravity = false;
    step(60);
    expect(gravityBody.isSleeping()).toBe(true);
    gravityBody.useGravity = true;
    expect(gravityBody.isSleeping()).toBe(false);
    step(10);
    expect(gravityDrop.transform.worldPosition.y).toBeLessThan(9.9);

    // 4. Auto-slept constrained body wakes on axis unlock, while adding locks keeps a sleeping body asleep.
    const constraintDrop = addBox(new Vector3(1, 1, 1), true, new Vector3(15, 10, 0));
    const constraintBody = constraintDrop.getComponent(RigidBody)!;
    constraintBody.constraints = RigidBodyConstraints.FreezePositionY;
    step(60);
    expect(constraintBody.isSleeping()).toBe(true);
    constraintBody.constraints = RigidBodyConstraints.FreezePositionY | RigidBodyConstraints.FreezePositionX;
    expect(constraintBody.isSleeping()).toBe(true);
    constraintBody.constraints = RigidBodyConstraints.None;
    expect(constraintBody.isSleeping()).toBe(false);
    step(10);
    expect(constraintDrop.transform.worldPosition.y).toBeLessThan(9.9);
  });

  it("synchronizes dynamic and static actor poses across lifecycle changes, zero quaternions, and NaN positions", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const makeKinematic = (parent: Entity, name: string, x: number, y = 0) => {
      const entity = parent.createChild(name);
      entity.transform.setPosition(x, y, 0);
      const collider = entity.addComponent(BoxCollider);
      const body = entity.addComponent(RigidBody);
      body.isKinematic = true;
      body.useGravity = false;
      return { entity, collider, body };
    };

    // 1. Remove and re-enable bodies, updating poses and kinematic targets on remaining and re-enabled actors.
    const first = makeKinematic(rootEntity, "slot-first", 0);
    const middle = makeKinematic(rootEntity, "slot-middle", 10);
    const tail = makeKinematic(rootEntity, "slot-tail", 20);
    expect(hitsBoxAtX(first.collider, 0)).toBe(true);
    expect(hitsBoxAtX(middle.collider, 10)).toBe(true);
    expect(hitsBoxAtX(tail.collider, 20)).toBe(true);

    // Removing `first` and `middle` leaves `tail` active and updating.
    first.body.enabled = false;
    middle.body.enabled = false;
    tail.entity.transform.setPosition(30, 0, 0);
    expect(hitsBoxAtX(tail.collider, 20)).toBe(false);
    expect(hitsBoxAtX(tail.collider, 30)).toBe(true);

    // Re-enabling a previously disabled body after transform edits + move() target update.
    first.entity.transform.setPosition(40, 0, 0);
    first.body.enabled = true;
    expect(hitsBoxAtX(first.collider, 40)).toBe(true);
    first.body.move(new Vector3(50, 0, 0));
    expect(hitsBoxAtX(first.collider, 40)).toBe(true);
    physics._update(physics.fixedTimeStep);
    expect(hitsBoxAtX(first.collider, 50)).toBe(true);
    expect(first.entity.transform.position.x).toBeCloseTo(50);

    // 2. Child added before parent triggers _sortBodies() during simulation.
    const parentEntity = rootEntity.createChild("sort-parent");
    parentEntity.transform.setPosition(60, 0, 0);
    const child = makeKinematic(parentEntity, "sort-child", 15);
    const parentCollider = parentEntity.addComponent(BoxCollider);
    const parentBody = parentEntity.addComponent(RigidBody);
    parentBody.isKinematic = true;
    parentBody.useGravity = false;
    physics._update(physics.fixedTimeStep);

    parentEntity.transform.setPosition(70, 0, 0);
    child.entity.transform.setPosition(20, 0, 0);
    expect(hitsBoxAtX(parentCollider, 70)).toBe(true);
    expect(hitsBoxAtX(child.collider, 90)).toBe(true);
    expect(hitsBoxAtX(parentCollider, 60)).toBe(false);

    // 3. After resource GC, subsequent transforms, kinematic targets, NaN poses, and zero quaternions behave identically.
    engine.resourceManager.gc();
    parentEntity.transform.setPosition(100, 0, 0);
    expect(hitsBoxAtX(parentCollider, 100)).toBe(true);
    expect(hitsBoxAtX(child.collider, 120)).toBe(true);

    // Zero quaternion falls back to identity rotation, and NaN position keeps the prior valid pose (isSane()).
    const offsetEntity = rootEntity.createChild("pose-fallback");
    offsetEntity.transform.setPosition(140, 0, 0);
    offsetEntity.transform.setRotation(0, 180, 0);
    const offsetCollider = offsetEntity.addComponent(BoxCollider);
    offsetCollider.center.set(2, 0, 0);
    const offsetBody = offsetEntity.addComponent(RigidBody);
    offsetBody.isKinematic = true;
    offsetBody.useGravity = false;
    expect(hitsBoxAtX(offsetCollider, 138)).toBe(true);
    offsetEntity.transform.rotationQuaternion.set(0, 0, 0, 0);
    expect(hitsBoxAtX(offsetCollider, 142)).toBe(true);
    offsetBody.move(new Vector3(150, 0, 0));
    offsetEntity.transform.setPosition(Number.NaN, 0, 0);
    expect(hitsBoxAtX(offsetCollider, 142)).toBe(true);
    physics._update(physics.fixedTimeStep);
    expect(hitsBoxAtX(offsetCollider, 152)).toBe(true);
    expect(hitsBoxAtX(offsetCollider, 142)).toBe(false);

    // Static collider pose sync with non-zero center and rotation update.
    const staticEntity = rootEntity.createChild("static-pose");
    staticEntity.transform.setPosition(200, 0, 0);
    staticEntity.transform.setRotation(0, 180, 0);
    const staticCollider = staticEntity.addComponent(BoxCollider);
    staticCollider.center.set(2, 0, 0);
    expect(hitsBoxAtX(staticCollider, 198)).toBe(true);
    staticEntity.transform.setPosition(210, 0, 0);
    staticEntity.transform.setRotation(0, 0, 0);
    expect(hitsBoxAtX(staticCollider, 212)).toBe(true);
    expect(hitsBoxAtX(staticCollider, 198)).toBe(false);
  });
});
