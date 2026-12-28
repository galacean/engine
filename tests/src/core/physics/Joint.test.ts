import { createPhysics, expectRejectedValues } from "../../utils/physics";
import {
  AnimationBoolCurve,
  AnimationClip,
  AnimationVector3Curve,
  FixedJoint,
  HingeJoint,
  Joint,
  JointLimits,
  JointMotor,
  SpringJoint,
  Entity,
  RigidBody,
  RigidBodyConstraints,
  BoxCollider,
  Engine,
  PhysicsMaterial,
  Scene,
  Script
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { HorizontalAlignmentMode, UITransform } from "@galacean/engine-ui";
import { Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import {
  ParserContext,
  ParserType
} from "../../../../packages/loader/src/resource-deserialize/resources/parser/ParserContext";
import { SceneParser } from "../../../../packages/loader/src/resource-deserialize/resources/scene/SceneParser";
import type { SceneFile } from "../../../../packages/loader/src/schema/SceneSchema";
import { vi, describe, beforeAll, afterAll, beforeEach, afterEach, expect, it, onTestFinished } from "vitest";

describe("Joint", function () {
  let rootEntity: Entity;
  let engine: Engine;

  function addBox(cubeSize: Vector3, pos: Vector3) {
    const boxEntity = rootEntity.createChild("BoxEntity");
    boxEntity.transform.setPosition(pos.x, pos.y, pos.z);

    const physicsBox = boxEntity.addComponent(BoxCollider);
    const material = new PhysicsMaterial(engine);
    material.dynamicFriction = 0;
    material.staticFriction = 0;
    physicsBox.material = material;
    physicsBox.size = cubeSize;
    boxEntity.addComponent(RigidBody);
    return boxEntity;
  }

  function formatValue(value: number) {
    return Math.round(value * 100000) / 100000;
  }

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });

    rootEntity = engine.sceneManager.activeScene.createRootEntity("root");
  });

  afterAll(() => engine.destroy());

  beforeEach(function () {
    while (rootEntity.children.length) {
      rootEntity.children[0].destroy();
    }
    engine.resourceManager.gc();
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -9.81, 0);
  });

  afterEach(() => vi.restoreAllMocks());

  it("preserves nonnegative joint limits beyond the Float32 range", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const spring = rootEntity.createChild().addComponent(SpringJoint);
    const hinge = rootEntity.createChild().addComponent(HingeJoint);
    const motor = new JointMotor();
    hinge.motor = motor;
    hinge.useMotor = true;
    for (const value of [Number.MAX_VALUE, Infinity, 0]) {
      spring.breakForce = value;
      spring.breakTorque = value;
      spring.maxDistance = value;
      motor.forceLimit = value;
      physics._update(physics.fixedTimeStep);
      expect(spring.breakForce).toBe(value);
      expect(spring.breakTorque).toBe(value);
      expect(spring.maxDistance).toBe(value);
      expect(motor.forceLimit).toBe(value);
    }
    for (const key of ["breakForce", "breakTorque", "maxDistance"] as const) {
      spring[key] = 10;
      expectRejectedValues(spring, key, [-1, -Infinity, NaN]);
    }
    motor.forceLimit = 10;
    expectRejectedValues(motor, "forceLimit", [-1, -Infinity, NaN]);
  });

  it("preserves joint settings and automatic contact distance on invalid edits", () => {
    const spring = rootEntity.createChild().addComponent(SpringJoint);
    const limits = new JointLimits();
    for (const key of ["minDistance", "tolerance", "stiffness", "damping"] as const) {
      spring[key] = 1;
      expectRejectedValues(spring, key, [-1, NaN, Infinity, Number.MAX_VALUE]);
    }
    limits.stiffness = limits.damping = 1;
    limits.max = 30;
    for (const key of ["stiffness", "damping", "contactDistance"] as const) {
      expectRejectedValues(limits, key, [-1, NaN, Infinity, Number.MAX_VALUE]);
    }
    expect(limits.automaticContactDistance).toBe(true);
    limits.max = 4;
    expect(limits.contactDistance).toBeCloseTo(4 * 0.49);
    expectRejectedValues(limits, "min", [NaN, -Infinity]);
    expectRejectedValues(limits, "max", [NaN, Infinity]);
  });

  it("automatically adds a RigidBody and can reconnect from a body to world space", () => {
    const entity = rootEntity.createChild("joint");
    entity.transform.setPosition(0, 5, 0);
    const joint = entity.addComponent(FixedJoint);
    const body = entity.getComponent(RigidBody);
    expect(body).toBeInstanceOf(RigidBody);
    expect(entity.getComponents(RigidBody, []).length).toBe(1);
    const anchor = rootEntity.createChild("anchor").addComponent(RigidBody);
    anchor.isKinematic = true;
    joint.connectedBody = anchor;
    expect(joint.connectedBody).toBe(anchor);
    joint.connectedBody = null;
    expect(joint.connectedBody).toBeNull();
    engine.sceneManager.activeScene.physics._update(1);
    expect(entity.transform.position.y).toBeCloseTo(5, 5);
  });

  it("connected to null", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 0, 0));

    const joint = box.addComponent(FixedJoint);

    joint.automaticConnectedAnchor = false;
    joint.connectedAnchor = new Vector3(1, 4, 1);
    expect(joint.anchor).deep.include({ x: 0, y: 0, z: 0 });

    expect(joint.connectedAnchor).deep.include({ x: 1, y: 4, z: 1 });
    expect(joint.connectedBody).eq(null);

    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box.transform.position).deep.include({ x: 1, y: 4, z: 1 });

    joint.anchor = new Vector3(0, -0.5, 0);

    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box.transform.position).deep.include({ x: 1, y: 4.5, z: 1 });
  });

  it("connected to another RigidBody", function () {
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(1, 0, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(3, 3, 3));

    const box2Collider = box2.getComponent(RigidBody);
    box2Collider.isKinematic = true;

    const joint = box1.addComponent(FixedJoint);
    joint.automaticConnectedAnchor = false;
    joint.connectedBody = box2.getComponent(RigidBody);
    joint.anchor = new Vector3(0, 0.5, 0);
    joint.connectedAnchor = new Vector3(0, -0.5, 0);

    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box1.transform.position).deep.include({ x: 3, y: 2, z: 3 });

    joint.anchor = new Vector3(0, 1, 0);

    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box1.transform.position).deep.include({ x: 3, y: 1.5, z: 3 });
  });

  it.each(["first activation", "pool reuse", "scene transfer"])(
    "captures the new world anchor when reparenting on %s",
    (scenario) => {
      const scene = engine.sceneManager.activeScene;
      const parent = rootEntity.createChild();
      parent.transform.position.x = 10;
      const door = new Entity(engine);
      door.transform.position.x = 2;
      door.addComponent(RigidBody).useGravity = false;
      const joint = door.addComponent(FixedJoint);

      if (scenario === "first activation") {
        expect(door.transform.worldPosition.x).toBe(2);
      } else if (scenario === "pool reuse") {
        scene.addRootEntity(door);
        scene.removeRootEntity(door);
      } else {
        const source = new Scene(engine);
        engine.sceneManager.addScene(source);
        onTestFinished(() => source.destroy());
        source.addRootEntity(door);
      }

      parent.addChild(door);
      expect(joint.connectedAnchor.x).toBe(12);
      scene.physics._update(0.2);
      expect(door.transform.worldPosition.x).toBeCloseTo(12);
    }
  );

  it("rebinds a nested world joint when a pooled group returns to the same scene", () => {
    const scene = engine.sceneManager.activeScene;
    const group = scene.createRootEntity();
    const box = group.createChild();
    box.transform.position.x = 2;
    const joint = box.addComponent(FixedJoint);
    scene.removeRootEntity(group);

    const parent = rootEntity.createChild();
    parent.transform.position.x = 10;
    parent.addChild(group);
    scene.physics._update(0.2);
    expect(joint.connectedAnchor.x).toBeCloseTo(12);
    expect(box.transform.worldPosition.x).toBeCloseTo(12);
  });

  it("rebinds a world joint when the whole group moves to a new scene", () => {
    const source = new Scene(engine);
    engine.sceneManager.addScene(source);
    onTestFinished(() => source.destroy());
    const group = source.createRootEntity();
    const door = group.createChild();
    door.transform.position.x = 2;
    const joint = door.addComponent(FixedJoint);
    const parent = rootEntity.createChild();
    parent.transform.setPosition(10, 0, 0);
    parent.transform.setRotation(0, 0, 90);
    parent.addChild(group);
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(joint.connectedAnchor.x).toBeCloseTo(10);
    expect(door.transform.worldPosition.y).toBeCloseTo(2);
    expect(door.transform.worldRotationQuaternion.z).toBeCloseTo(Math.SQRT1_2);
  });

  it("automaticConnectedAnchor", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(4, 4, 4));

    const joint = box.addComponent(FixedJoint);
    expect(joint.connectedAnchor).deep.include({ x: 4, y: 4, z: 4 });

    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 4, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    const body = box.getComponent(RigidBody)!;
    body.sleep();
    expect(body.isSleeping()).toBe(true);
    joint.anchor = new Vector3(0, -1, 0);
    expect(body.isSleeping()).toBe(false);

    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 3, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2Collider = box2.getComponent(RigidBody);
    box2Collider.isKinematic = true;
    joint.connectedBody = box2Collider;

    expect(joint.connectedAnchor).deep.include({ x: 4, y: -2, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    const box3 = addBox(new Vector3(1, 1, 1), new Vector3(0, 3, 0));
    const box3Collider = box3.getComponent(RigidBody);
    box3Collider.isKinematic = true;
    joint.connectedBody = box3Collider;

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 0, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });
  });

  it.each([true, false])(
    "defers automatic connectedAnchor calculation until the joint is active (managed scene=%s)",
    (managed) => {
      const scene = managed ? engine.sceneManager.activeScene : new Scene(engine);
      const owner = scene.createRootEntity("joint owner");
      const target = scene.createRootEntity("joint target");
      try {
        owner.transform.setPosition(10, 0, 0);
        owner.addComponent(BoxCollider);
        const joint = owner.addComponent(FixedJoint);
        owner.getComponent(RigidBody).useGravity = false;
        joint.enabled = false;

        joint.anchor.set(2, 0, 0);
        expect(joint.connectedAnchor.x).toBe(10);

        target.transform.setPosition(5, 0, 0);
        const targetBody = target.addComponent(RigidBody);
        targetBody.isKinematic = true;
        targetBody.enabled = false;
        joint.connectedBody = targetBody;
        expect(joint.connectedAnchor.x).toBe(10);

        targetBody.enabled = true;
        joint.enabled = true;
        expect(joint.connectedAnchor.x).toBe(7);

        joint.automaticConnectedAnchor = false;
        scene.physics._update(1 / 60);
        expect(owner.transform.worldPosition.x).toBeCloseTo(10, 5);
      } finally {
        owner.destroy();
        target.destroy();
        if (!managed) scene.destroy();
      }
    }
  );

  it("rotated", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(4, 4, 4));
    box.transform.rotation = new Vector3(30, 45, 0);
    box.addComponent(FixedJoint);
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.rotation.x)).eq(30);
    expect(formatValue(box.transform.rotation.y)).eq(45);
    expect(formatValue(box.transform.rotation.z)).eq(0);
  });

  it("rotated with connectedBody", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(4, 4, 4));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(4, 4, 4));
    const connectedBody = box2.getComponent(RigidBody);
    box.getComponent(RigidBody).useGravity = false;
    connectedBody.useGravity = false;
    box.transform.rotation = new Vector3(30, 45, 0);
    box2.transform.rotation = new Vector3(20, 45, 50);
    const joint = box.addComponent(FixedJoint);
    joint.connectedBody = connectedBody;
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.rotation.x)).eq(30);
    expect(formatValue(box.transform.rotation.y)).eq(45);
    expect(formatValue(box.transform.rotation.z)).eq(0);
    expect(formatValue(box2.transform.rotation.x)).eq(20);
    expect(formatValue(box2.transform.rotation.y)).eq(45);
    expect(formatValue(box2.transform.rotation.z)).eq(50);
  });

  it.each(["entering the scene", "reconnecting to world space"])("preserves world rotation when %s", (transition) => {
    const anchor = rootEntity.createChild("rotated anchor");
    anchor.transform.setRotation(0, 0, 60);
    const anchorBody = anchor.addComponent(RigidBody);
    anchorBody.isKinematic = true;
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    box.transform.setRotation(0, 30, 0);

    if (transition === "entering the scene") {
      rootEntity.createChild("other joint").addComponent(FixedJoint).connectedBody = anchorBody;
      box.addComponent(FixedJoint);
    } else {
      const joint = box.addComponent(FixedJoint);
      joint.connectedBody = anchorBody;
      joint.connectedBody = null;
    }

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    expect(box.transform.rotation.x).toBeCloseTo(0, 4);
    expect(box.transform.rotation.y).toBeCloseTo(30, 4);
    expect(box.transform.rotation.z).toBeCloseTo(0, 4);
  });

  it("massScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 1, 0));
    const box1Collider = box1.getComponent(RigidBody);
    const box2Collider = box2.getComponent(RigidBody);
    box1Collider.isKinematic = true;
    const fixedJoint = box2.addComponent(FixedJoint);
    fixedJoint.connectedBody = box1.getComponent(RigidBody);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;

    fixedJoint.massScale = 10;
    expect(fixedJoint.massScale).eq(10);

    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.massScale = 10.01;
    expect(fixedJoint.massScale).eq(10.01);
    box2Collider.wakeUp();
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it("connectedMassScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 1, 0));
    const box1Collider = box1.getComponent(RigidBody);
    const box2Collider = box2.getComponent(RigidBody);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedBody = box2.getComponent(RigidBody);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;

    fixedJoint.connectedMassScale = 10;
    expect(fixedJoint.connectedMassScale).eq(10);

    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.connectedMassScale = 10.01;
    expect(fixedJoint.connectedMassScale).eq(10.01);
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it.each([false, true])("scales mass and inertia together (connected side=%s)", (connected) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    const ownerBody = owner.getComponent(RigidBody)!;
    const otherBody = rootEntity.createChild().addComponent(RigidBody);
    ownerBody.angularDamping = otherBody.angularDamping = 0;
    joint.connectedBody = otherBody;
    if (connected) joint.connectedMassScale = 2;
    else joint.massScale = 2;
    const moving = connected ? otherBody : ownerBody;
    moving.linearVelocity.set(3, 0, 0);
    moving.angularVelocity.set(3, 0, 0);

    physics._update(physics.fixedTimeStep);
    for (const body of [ownerBody, otherBody]) {
      expect(body.linearVelocity.x).toBeCloseTo(2, 3);
      expect(body.angularVelocity.x).toBeCloseTo(2, 3);
      expect(body.mass).toBe(1);
    }
  });

  it.each([{ Type: FixedJoint }, { Type: HingeJoint }])("keeps $Type.name broken when the hook resumes", ({ Type }) => {
    const physics = engine.sceneManager.activeScene.physics;
    const hook = rootEntity.createChild();
    const hookBody = hook.addComponent(RigidBody);
    hookBody.isKinematic = true;
    const box = rootEntity.createChild().addComponent(RigidBody);
    const joint = hook.addComponent(Type);
    joint.connectedBody = box;
    joint.breakForce = 1;

    let reenabled = false;
    hook.addComponent(
      class extends Script {
        override onPhysicsUpdate(): void {
          if (!joint.pendingDestroy || reenabled) return;
          reenabled = true;
          hookBody.enabled = false;
          hookBody.enabled = true;
          // A second break would hide an accidental reconnection.
          joint.breakForce = Infinity;
        }
      }
    );
    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(physics.fixedTimeStep * 6);
    engine.update();
    expect(reenabled).toBe(true);
    expect(box.linearVelocity.y).toBeLessThan(-0.5);
    expect(joint.destroyed).toBe(true);
    expect(hook.getComponent<Joint>(Type)).toBeNull();

    hook.addComponent(Type).connectedBody = box;
    const height = box.entity.transform.worldPosition.y;
    physics._update(0.2);
    expect(box.entity.transform.worldPosition.y).toBeCloseTo(height, 3);
  });

  it("respects sleep() called in onUpdate after a spring breaks", () => {
    const box = rootEntity.createChild().addComponent(RigidBody);
    const spring = box.entity.addComponent(SpringJoint);
    spring.breakForce = 1;
    spring.connectedAnchor.y = 2;
    box.entity.addComponent(
      class extends Script {
        override onUpdate(): void {
          box.sleep();
        }
      }
    );

    vi.spyOn(engine.time, "deltaTime", "get").mockReturnValue(engine.sceneManager.activeScene.physics.fixedTimeStep);
    engine.update();
    expect(spring.destroyed).toBe(true);
    expect(box.isSleeping()).toBe(true);
  });

  it("retains a fixed joint's world frame until the automatic anchor is explicitly refreshed", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    joint.enabled = false;
    owner.transform.setPosition(2, 0, 0);
    owner.transform.setRotation(0, 30, 0);
    joint.enabled = true;
    physics._update(0.5);
    expect(owner.transform.position.x).toBeCloseTo(0, 3);
    expect(owner.transform.rotation.y).toBeCloseTo(0, 2);

    joint.enabled = false;
    owner.transform.setPosition(3, 0, 0);
    joint.automaticConnectedAnchor = true;
    joint.enabled = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(3);
  });

  it("breakForce", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 2, 0));
    const box1Collider = box1.getComponent(RigidBody);
    const box2Collider = box2.getComponent(RigidBody);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedBody = box2.getComponent(RigidBody);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;
    expect(fixedJoint.breakForce).eq(10);

    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.breakForce = 0.9;
    box2Collider.wakeUp();
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it("breakTorque", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 1, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(1, 1, 0));
    const fixedJoint = box1.addComponent(FixedJoint);
    const box2Collider = box2.getComponent(RigidBody);
    fixedJoint.connectedBody = box2.getComponent(RigidBody);
    fixedJoint.automaticConnectedAnchor = true;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(10);
    expect(Math.abs(box1.transform.position.z)).lessThan(1);

    fixedJoint.breakTorque = 1;
    expect(fixedJoint.breakTorque).eq(1);
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(10);
    expect(Math.abs(box1.transform.position.z)).greaterThan(1);
  });

  it("clone", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 2, 0));
    const box1Collider = box1.getComponent(RigidBody);
    const box2Collider = box2.getComponent(RigidBody);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedBody = box2Collider;
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 1;

    const newBox1 = box1.clone();
    rootEntity.addChild(newBox1);
    box1.isActive = false;
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);
  });

  it.each(["inside", "outside"])("updates a cloned joint when its connected body scales %s the clone", (location) => {
    const group = rootEntity.createChild("assembly");
    const anchorEntity = (location === "inside" ? group : rootEntity).createChild("anchor");
    anchorEntity.transform.setPosition(0, 5, 0);
    const anchor = anchorEntity.addComponent(RigidBody);
    anchor.isKinematic = true;
    const host = group.createChild("host");
    host.transform.setPosition(1, 5, 0);
    host.addComponent(BoxCollider);
    const joint = host.addComponent(FixedJoint);
    joint.connectedBody = anchor;
    joint.automaticConnectedAnchor = false;
    joint.connectedAnchor.set(1, 0, 0);

    const clone = group.clone();
    group.isActive = false;
    rootEntity.addChild(clone);
    const cloneHost = clone.findByName("host");
    const cloneJoint = cloneHost.getComponent(FixedJoint);
    const cloneAnchor = location === "inside" ? clone.findByName("anchor").getComponent(RigidBody) : anchor;
    expect(cloneJoint.connectedBody).toBe(cloneAnchor);
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    expect(cloneHost.transform.worldPosition.x).toBeCloseTo(1, 5);

    cloneAnchor.entity.transform.setScale(2, 1, 1);
    physics._update(physics.fixedTimeStep);
    expect(cloneHost.transform.worldPosition.x).toBeCloseTo(2, 5);
    expect(cloneJoint.connectedAnchor.x).toBe(1);
  });

  it("releases a cloned joint's constructor connection when it is cleared", () => {
    const target = rootEntity.createChild().addComponent(RigidBody);
    target.isKinematic = true;
    class Pin extends FixedJoint {
      constructor(entity: Entity) {
        super(entity);
        this.connectedBody = target;
        this.connectedAnchor.set(1, 0, 0);
      }
    }
    const source = rootEntity.createChild();
    source.addComponent(Pin);
    const clone = source.clone();
    rootEntity.addChild(clone);
    const joint = clone.getComponent(Pin)!;
    expect(joint.connectedBody).toBe(target);
    joint.connectedBody = null;
    target.entity.transform.setScale(2, 1, 1);
    joint.automaticConnectedAnchor = true;
    const pinnedX = joint.connectedAnchor.x;
    clone.transform.setPosition(pinnedX + 3, 0, 0);
    target.enabled = false;
    expect(joint.connectedAnchor.x).toBe(pinnedX);
    expect(source.getComponent(Pin)!.connectedBody).toBe(target);
  });

  it("applies joint settings configured while inactive when the Entity enters simulation", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), new Vector3(0, 2, 0));

    box1.isActive = false;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.automaticConnectedAnchor = false;
    fixedJoint.connectedBody = null;
    fixedJoint.connectedBody = box2.getComponent(RigidBody);
    fixedJoint.anchor = new Vector3(0, 3, 0);
    fixedJoint.connectedAnchor = new Vector3(0, 3, 0);
    fixedJoint.massScale = 3;
    fixedJoint.connectedMassScale = 3;
    fixedJoint.breakForce = 3;
    fixedJoint.breakTorque = 3;
    box2.getComponent(RigidBody).isKinematic = true;
    box1.isActive = true;
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(fixedJoint.connectedBody).toBe(box2.getComponent(RigidBody));
    expect(box1.transform.position.y).toBeCloseTo(2, 5);
    fixedJoint.destroy();
    expect(box1.getComponent(FixedJoint)).toBeNull();
  });

  it("stops tracking scale on both bodies after joint destruction and allows teardown after failed creation", async function () {
    const anchor = rootEntity.createChild("anchor");
    const anchorBody = anchor.addComponent(RigidBody);
    const host = rootEntity.createChild("host");
    const joint = host.addComponent(HingeJoint);
    joint.connectedBody = anchorBody;

    const onScale = vi.spyOn(joint, "_onBodyScaleChanged");
    joint.destroy();
    anchor.transform.setScale(2, 2, 2);
    host.transform.setScale(3, 3, 3);
    expect(onScale).not.toHaveBeenCalled();

    const noPhysicsEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    try {
      const entity = noPhysicsEngine.sceneManager.activeScene.createRootEntity("no-physics-joint");
      expect(() => entity.addComponent(HingeJoint)).toThrow();
      expect(() => entity.destroy()).not.toThrow();
    } finally {
      noPhysicsEngine.destroy();
    }
  });

  it("clones joints without warnings in automatic and manual connectedAnchor modes", function () {
    const autoBox = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const autoJoint = autoBox.addComponent(FixedJoint);
    autoJoint.anchor = new Vector3(0, 0.5, 0);

    const manualBox = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const manualJoint = manualBox.addComponent(FixedJoint);
    manualJoint.automaticConnectedAnchor = false;
    manualJoint.connectedAnchor = new Vector3(2, 6, 0);

    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const autoClone = autoBox.clone();
    const manualClone = manualBox.clone();
    rootEntity.addChild(autoClone);
    rootEntity.addChild(manualClone);

    expect(warnings).not.toHaveBeenCalled();
    const clonedAutoJoint = autoClone.getComponent(FixedJoint);
    const clonedManualJoint = manualClone.getComponent(FixedJoint);
    expect(clonedAutoJoint.anchor.y).toBeCloseTo(0.5, 5);
    expect(clonedManualJoint.automaticConnectedAnchor).toBe(false);
    expect(clonedManualJoint.connectedAnchor).deep.include({ x: 2, y: 6, z: 0 });

    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(autoClone.transform.position.y).toBeCloseTo(5, 4);
    expect(manualClone.transform.position.y).toBeCloseTo(6, 4);
  });

  it("updates an unwritten connectedAnchor on in-place anchor edits until automatic mode is disabled", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(1, 2, 3));
    const joint = box.addComponent(FixedJoint);
    joint.anchor.set(0, 1, 0);
    expect(joint.connectedAnchor.x).toBeCloseTo(1, 5);
    expect(joint.connectedAnchor.y).toBeCloseTo(3, 5);
    expect(joint.connectedAnchor.z).toBeCloseTo(3, 5);

    joint.automaticConnectedAnchor = false;
    joint.anchor.set(0, 2, 0);
    expect(joint.connectedAnchor.x).toBeCloseTo(1, 5);
    expect(joint.connectedAnchor.y).toBeCloseTo(3, 5);
    expect(joint.connectedAnchor.z).toBeCloseTo(3, 5);
  });

  it("detaches a destroyed connectedBody cleanly on access and re-enable", function () {
    const anchor = addBox(new Vector3(1, 1, 1), new Vector3(0, 10, 0));
    const anchorBody = anchor.getComponent(RigidBody);
    anchorBody.isKinematic = true;

    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(FixedJoint);
    joint.connectedBody = anchorBody;
    engine.sceneManager.activeScene.physics._update(1 / 60);

    anchor.destroy();
    expect(joint.connectedBody).toBeNull();

    joint.enabled = false;
    joint.enabled = true;
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box.transform.position.y).toBeCloseTo(5, 4);
  });

  it("rejects the joint's own body, destroyed bodies, and bodies from another engine", async function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const ownBody = box.getComponent(RigidBody);
    const joint = box.addComponent(FixedJoint);

    expect(() => (joint.connectedBody = ownBody)).toThrow(/to itself/);
    const destroyedBody = rootEntity.createChild("destroyed").addComponent(RigidBody);
    destroyedBody.destroy();
    expect(() => (joint.connectedBody = destroyedBody)).toThrow(/destroyed/);
    expect(joint.connectedBody).toBeNull();

    const otherEngine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      physics: engine._nativePhysics!
    });
    try {
      const foreignBody = otherEngine.sceneManager.activeScene.createRootEntity("foreign").addComponent(RigidBody);
      expect(() => {
        joint.connectedBody = foreignBody;
      }).toThrow();
    } finally {
      otherEngine.destroy();
    }
  });

  it("rejects duplicate RigidBody on the same Entity", function () {
    expect(() => new Entity(engine, "dup-rb-1", RigidBody, RigidBody)).toThrow(/already has a RigidBody/);
    const entity = new Entity(engine, "joint-then-rb", FixedJoint);
    expect(() => entity.addComponent(RigidBody)).toThrow(/already has a RigidBody/);
    entity.destroy();
  });

  it("detaches an active joint immediately when connectedBody is destroyed without toggling enabled", function () {
    const anchor = addBox(new Vector3(1, 1, 1), new Vector3(0, 10, 0));
    const anchorBody = anchor.getComponent(RigidBody)!;
    anchorBody.isKinematic = true;

    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(FixedJoint);
    joint.connectedBody = anchorBody;
    engine.sceneManager.activeScene.physics._update(1 / 60);

    // Destroy only the connected RigidBody while the anchor entity stays alive
    anchorBody.destroy();
    expect(() => anchor.transform.setScale(2, 2, 2)).not.toThrow();
    expect(joint.connectedBody).toBeNull();

    // Keep the joint enabled to verify rebinding to a world-space anchor.
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(box.transform.position.y).toBeCloseTo(5, 3);

    const newAnchor = addBox(new Vector3(1, 1, 1), new Vector3(0, 8, 0));
    const newAnchorBody = newAnchor.getComponent(RigidBody)!;
    newAnchorBody.isKinematic = true;
    joint.automaticConnectedAnchor = false;
    joint.connectedBody = newAnchorBody;
    joint.anchor.set(0, 0, 0);
    joint.connectedAnchor.set(0, 0, 0);
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box.transform.position.y).toBeCloseTo(8, 3);
  });

  it("wakes sleeping bodies when an active joint is disabled or destroyed", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(FixedJoint);

    engine.sceneManager.activeScene.physics._update(0.6);
    expect(body.isSleeping()).toBe(true);
    expect(box.transform.position.y).toBeCloseTo(5, 3);

    joint.destroy();
    expect(body.isSleeping()).toBe(false);
    engine.sceneManager.activeScene.physics._update(0.3);
    expect(box.transform.position.y).toBeLessThan(4.8);
  });

  it("coalesces common and spring parameters without losing edits on other joints during removal", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const removed = rootEntity.createChild().addComponent(FixedJoint);
    const spring = rootEntity.createChild().addComponent(SpringJoint);
    const native = spring["_nativeJoint"]!;
    const stiffness = vi.spyOn(native, "setStiffness");
    const damping = vi.spyOn(native, "setDamping");
    const mass = vi.spyOn(native, "setMassScale");
    const threshold = vi.spyOn(native, "setBreakForce");

    removed.breakForce = 5;
    spring.stiffness = 20;
    spring.stiffness = 30;
    spring.massScale = 2;
    spring.massScale = 1;
    spring.breakForce = 100;
    spring.breakTorque = 200;
    removed.destroy();
    physics._update(physics.fixedTimeStep * 2);
    expect(stiffness).toHaveBeenCalledExactlyOnceWith(30);
    expect(damping).not.toHaveBeenCalled();
    expect(mass).toHaveBeenCalledExactlyOnceWith(1);
    expect(threshold).toHaveBeenCalledExactlyOnceWith(100, 200, spring.instanceId);
  });

  it("retains unsupported joint mass scales without waking either body", function () {
    const physics = engine.sceneManager.activeScene.physics;
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const connected = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const other = connected.getComponent(RigidBody)!;
    const scene = physics._nativePhysicsScene;
    const create = scene.createFixedJoint.bind(scene);
    const factory = vi.spyOn(scene, "createFixedJoint").mockImplementation((actor, target) => {
      const joint = create(actor, target);
      joint.setMassScale = joint.setConnectedMassScale = undefined;
      return joint;
    });
    try {
      const joint = box.addComponent(FixedJoint);
      joint.connectedBody = other;
      body.sleep();
      other.sleep();
      expect(body.isSleeping() && other.isSleeping()).toBe(true);
      joint.massScale = 2;
      joint.connectedMassScale = 3;
      expect(joint.massScale).toBe(2);
      expect(joint.connectedMassScale).toBe(3);
      expect(body.isSleeping() && other.isSleeping()).toBe(true);
      joint.enabled = false;
      joint.enabled = true;
    } finally {
      factory.mockRestore();
    }
  });

  it("validates massScale and connectedMassScale, supports Infinity, and wakes sleeping bodies", function () {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity = new Vector3(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const connected = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const connectedBody = connected.getComponent(RigidBody)!;
    const joint = box.addComponent(FixedJoint);
    joint.connectedBody = connectedBody;

    expectRejectedValues(joint, "massScale", [0, -1, NaN, -Infinity, 1e-40]);
    expectRejectedValues(joint, "connectedMassScale", [0, -1, NaN, -Infinity, 1e-40]);

    joint.massScale = 1e40;
    expect(joint.massScale).toBe(1e40);
    joint.massScale = Infinity;
    expect(joint.massScale).toBe(Infinity);
    body.linearVelocity = new Vector3(1, 0, 0);
    physics._update(physics.fixedTimeStep);
    expect(body.linearVelocity.x).toBeCloseTo(1, 4);
    expect(connectedBody.linearVelocity.x).toBeCloseTo(1, 4);

    joint.massScale = 1;
    joint.connectedMassScale = 1e40;
    expect(joint.connectedMassScale).toBe(1e40);
    joint.connectedMassScale = Infinity;
    expect(joint.connectedMassScale).toBe(Infinity);
    body.linearVelocity = new Vector3(0, 0, 0);
    connectedBody.linearVelocity = new Vector3(1, 0, 0);
    physics._update(physics.fixedTimeStep);
    expect(connectedBody.linearVelocity.x).toBeCloseTo(1, 4);
    expect(body.linearVelocity.x).toBeCloseTo(1, 4);

    body.sleep();
    expect(body.isSleeping()).toBe(true);
    joint.massScale = 2;
    expect(body.isSleeping()).toBe(false);

    body.sleep();
    joint.connectedMassScale = 2;
    expect(body.isSleeping()).toBe(false);
  });

  it("suspends a joint across scenes and reconnects when both bodies share a scene", function () {
    const secondScene = new Scene(engine, "second-joint-scene");
    const secondRoot = secondScene.createRootEntity("second-root");
    try {
      const anchor = addBox(new Vector3(1, 1, 1), new Vector3(0, 10, 0));
      const anchorBody = anchor.getComponent(RigidBody)!;
      anchorBody.isKinematic = true;

      const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
      const joint = box.addComponent(FixedJoint);
      joint.automaticConnectedAnchor = false;
      joint.connectedAnchor.set(0, -5, 0);
      joint.connectedBody = anchorBody;
      const physics = engine.sceneManager.activeScene.physics;
      physics._update(1 / 60);

      secondRoot.addChild(anchor);
      expect(joint.connectedBody).toBe(anchorBody);
      physics._update(0.2);
      secondScene.physics._update(0.2);
      expect(box.transform.position.y).toBeLessThan(4.9);

      rootEntity.addChild(anchor);
      physics._update(0.2);
      expect(box.transform.position.y).toBeCloseTo(5, 3);

      const group = rootEntity.createChild("joint-group");
      const pairAnchor = group.createChild("pair-anchor");
      pairAnchor.transform.setPosition(0, 10, 0);
      pairAnchor.addComponent(BoxCollider);
      const pairAnchorBody = pairAnchor.addComponent(RigidBody);
      pairAnchorBody.isKinematic = true;

      const pairBox = group.createChild("pair-box");
      pairBox.transform.setPosition(0, 6, 0);
      pairBox.addComponent(BoxCollider);
      pairBox.addComponent(RigidBody);
      const pairJoint = pairBox.addComponent(FixedJoint);
      pairJoint.connectedBody = pairAnchorBody;

      secondRoot.addChild(group);
      expect(pairJoint.connectedBody).toBe(pairAnchorBody);
      secondScene.physics._update(0.2);
      expect(pairBox.transform.position.y).toBeCloseTo(6, 3);
    } finally {
      secondScene.destroy();
    }
  });

  it("keeps an authored connection pending until both bodies are registered", function () {
    const secondScene = new Scene(engine, "pending-joint-scene");
    try {
      const anchor = secondScene.createRootEntity("anchor");
      anchor.transform.setPosition(0, 10, 0);
      const anchorBody = anchor.addComponent(RigidBody);
      anchorBody.isKinematic = true;

      const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
      const joint = box.addComponent(FixedJoint);
      joint.automaticConnectedAnchor = false;
      joint.connectedAnchor.set(0, -5, 0);
      joint.connectedBody = anchorBody;
      const physics = engine.sceneManager.activeScene.physics;
      expect(joint.connectedBody).toBe(anchorBody);
      physics._update(0.2);
      expect(box.transform.position.y).toBeLessThan(4.9);

      anchorBody.enabled = false;
      rootEntity.addChild(anchor);
      physics._update(0.2);
      expect(box.transform.position.y).toBeLessThan(4.5);

      anchorBody.enabled = true;
      physics._update(0.2);
      expect(box.transform.position.y).toBeCloseTo(5, 3);

      const boxBody = box.getComponent(RigidBody)!;
      boxBody.enabled = false;
      anchor.transform.setPosition(0, 11, 0);
      physics._update(0.2);
      expect(box.transform.position.y).toBeCloseTo(5, 3);

      boxBody.enabled = true;
      physics._update(0.2);
      expect(box.transform.position.y).toBeCloseTo(6, 3);
    } finally {
      secondScene.destroy();
    }
  });

  it("preserves joint connections across SceneManager.mergeScenes in either root order", function () {
    for (const bodyFirst of [true, false]) {
      const srcScene = new Scene(engine, `merge-src-${bodyFirst}`);
      const dstScene = new Scene(engine, `merge-dst-${bodyFirst}`);
      try {
        const makeRootBox = (name: string, y: number, kinematic: boolean) => {
          const e = new Entity(engine, name);
          e.transform.setPosition(0, y, 0);
          e.addComponent(BoxCollider);
          const rb = e.addComponent(RigidBody);
          rb.isKinematic = kinematic;
          return { entity: e, body: rb };
        };
        const anchor = makeRootBox("anchor", 10, true);
        const follower = makeRootBox("follower", 6, false);
        const mergeJoint = follower.entity.addComponent(FixedJoint);
        mergeJoint.connectedBody = anchor.body;

        if (bodyFirst) {
          srcScene.addRootEntity(anchor.entity);
          srcScene.addRootEntity(follower.entity);
        } else {
          srcScene.addRootEntity(follower.entity);
          srcScene.addRootEntity(anchor.entity);
        }

        engine.sceneManager.mergeScenes(srcScene, dstScene);
        expect(srcScene.rootEntitiesCount).toBe(0);
        expect(dstScene.rootEntitiesCount).toBe(2);
        expect(mergeJoint.connectedBody).toBe(anchor.body);
        dstScene.physics._update(0.2);
        expect(follower.entity.transform.position.y).toBeCloseTo(6, 3);
      } finally {
        srcScene.destroy();
        dstScene.destroy();
      }
    }
  });

  it("cleans up Joint and RigidBody on entity.destroy and deferred destroy", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(FixedJoint);
    const physics = engine.sceneManager.activeScene.physics;
    const ray = new Ray(new Vector3(-3, 5, 0), new Vector3(1, 0, 0));

    expect(physics.raycast(ray, 10)).toBe(true);

    // Entity destruction tears down Joint before RigidBody cleanly
    expect(() => box.destroy()).not.toThrow();
    expect(joint.destroyed).toBe(true);
    expect(body.destroyed).toBe(true);
    expect(physics.raycast(ray, 10)).toBe(false);

    // Deferred destroy within a frame: destroying Joint then RigidBody flushes cleanly at end of frame
    const deferredBox = addBox(new Vector3(1, 1, 1), new Vector3(0, 6, 0));
    const deferredBody = deferredBox.getComponent(RigidBody)!;
    const deferredJoint = deferredBox.addComponent(FixedJoint);
    deferredBox.addComponent(
      class extends Script {
        override onUpdate(): void {
          deferredJoint.destroy();
          deferredBody.destroy();
          expect(deferredJoint.pendingDestroy).toBe(true);
          expect(deferredBody.pendingDestroy).toBe(true);
          expect(deferredBody.destroyed).toBe(false);
        }
      }
    );
    engine.update();
    expect(deferredJoint.destroyed).toBe(true);
    expect(deferredBody.destroyed).toBe(true);
    expect(deferredBox.getComponent(RigidBody)).toBeNull();
  });

  // TODO(core): Core can activate a joint already destroyed by an earlier onEnable.
  it.skip.each([false, true])("destroys a queued joint during activation (remove body=%s)", (removeBody) => {
    const host = new Entity(engine);
    host.addComponent(
      class extends Script {
        override onEnable(): void {
          joint.destroy();
          if (removeBody) body.destroy();
        }
      }
    );
    const body = host.addComponent(RigidBody);
    const joint = host.addComponent(FixedJoint);
    rootEntity.addChild(host);
    expect(host.getComponent(FixedJoint)).toBeNull();
    if (removeBody) {
      expect(host.getComponent(RigidBody)).toBeNull();
    } else {
      body.linearVelocity.set(2, 0, 0);
      engine.sceneManager.activeScene.physics._update(0.5);
      expect(host.transform.worldPosition.x).toBeCloseTo(1, 4);
    }
  });

  // TODO(core): Core skips scene removal if onDisable detaches the host before the joint is processed.
  it.skip("releases a joint destroyed while its deactivating host leaves the hierarchy", () => {
    const parent = rootEntity.createChild();
    const host = parent.createChild();
    const body = host.addComponent(RigidBody);
    host.addComponent(
      class extends Script {
        override onDisable(): void {
          if (!joint.destroyed) {
            joint.destroy();
            host.parent = null;
          }
        }
      }
    );
    const joint = host.addComponent(FixedJoint);
    parent.isActive = false;
    rootEntity.addChild(host);
    body.linearVelocity.set(2, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(host.getComponent(FixedJoint)).toBeNull();
    expect(host.transform.worldPosition.x).toBeCloseTo(1, 4);
  });

  it.each([
    [0, 35],
    [30, 60]
  ])(
    "keeps a resampled local anchor fixed in the world after rotating parent %i and body %i degrees",
    (parentAngle, angle) => {
      const parent = rootEntity.createChild();
      parent.transform.setRotation(0, 0, parentAngle);
      const host = parent.createChild();
      const joint = host.addComponent(SpringJoint);
      joint.anchor.set(1, 0, 0);
      const worldAnchor = joint.connectedAnchor.clone();
      host.transform.setRotation(0, 0, angle);
      joint.anchor.set(1, 0, 0);
      expect(Vector3.distance(joint.connectedAnchor, worldAnchor)).toBe(0);
    }
  );

  it("keeps the world anchor when animation resamples the local anchor at Float32 precision after scaling a disabled spring", () => {
    const host = rootEntity.createChild();
    const joint = host.addComponent(SpringJoint);
    joint.anchor.set(0.1, 0, 0);
    joint.enabled = false;
    host.transform.position.x = 3;
    host.transform.scale.x = 2;
    const curve = new AnimationVector3Curve();
    curve.addKey({ time: 0, value: new Vector3(Math.fround(0.1), 0, 0) });
    const clip = new AnimationClip("hold anchor");
    clip.addCurveBinding("", SpringJoint, "anchor", curve);
    clip.sampleAnimation(host, 0);
    joint.enabled = true;
    expect(joint.connectedAnchor.x).toBe(0.1);
  });

  it("keeps a spring tied to its world anchor while animation samples a constant local anchor", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const host = rootEntity.createChild();
    const spring = host.addComponent(SpringJoint);
    spring.maxDistance = 1;
    spring.stiffness = 20000;
    spring.damping = 30;
    spring.tolerance = 0;
    const curve = new AnimationVector3Curve();
    curve.addKey({ time: 0, value: new Vector3() });
    const clip = new AnimationClip("hold anchor");
    clip.addCurveBinding("", SpringJoint, "anchor", curve);
    host.getComponent(RigidBody)!.linearVelocity.set(8, 0, 0);
    for (let i = 0; i < 120; i++) {
      clip.sampleAnimation(host, i * physics.fixedTimeStep);
      physics._update(physics.fixedTimeStep);
    }
    expect(spring.connectedAnchor.x).toBe(0);
    expect(Math.abs(host.transform.worldPosition.x)).toBeLessThanOrEqual(1);
  });

  it("allows sleep while animation holds automaticConnectedAnchor and wakes the body when recapture moves the anchor", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(3, 0, 0));
    const joint = box.addComponent(FixedJoint);
    const body = box.getComponent(RigidBody)!;
    const curve = new AnimationBoolCurve();
    curve.addKey({ time: 0, value: true });
    const clip = new AnimationClip("hold automatic anchor");
    clip.addCurveBinding("", FixedJoint, "automaticConnectedAnchor", curve);

    for (let frame = 0; frame < 120; frame++) {
      clip.sampleAnimation(box, frame * physics.fixedTimeStep);
      physics._update(physics.fixedTimeStep);
    }
    expect(body.isSleeping()).toBe(true);

    joint.connectedAnchor.x = 5;
    body.sleep();
    expect(body.isSleeping()).toBe(true);
    clip.sampleAnimation(box, 0);
    expect(joint.connectedAnchor.x).toBe(3);
    expect(body.isSleeping()).toBe(false);
  });

  it("disables automaticConnectedAnchor on connectedAnchor assignment and keeps the calculated anchor when disabled", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(FixedJoint);
    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(joint.connectedAnchor).deep.include({ x: 0, y: 5, z: 0 });

    joint.connectedAnchor = new Vector3(0, 7, 0);
    expect(joint.automaticConnectedAnchor).toBe(false);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(box.transform.position.y).toBeGreaterThan(5.5);

    joint.automaticConnectedAnchor = true;
    const recalculatedY = joint.connectedAnchor.y;
    expect(recalculatedY).toBeCloseTo(box.transform.position.y, 4);

    joint.automaticConnectedAnchor = false;
    joint.anchor = new Vector3(0, 1, 0);
    expect(joint.connectedAnchor.y).toBeCloseTo(recalculatedY, 4);

    joint.automaticConnectedAnchor = true;
    expect(joint.automaticConnectedAnchor).toBe(true);
    const body = box.getComponent(RigidBody)!;
    body.sleep();
    expect(body.isSleeping()).toBe(true);
    joint.connectedAnchor = joint.connectedAnchor;
    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(body.isSleeping()).toBe(true);

    const curve = new AnimationVector3Curve();
    curve.addKey({ time: 0, value: joint.connectedAnchor.clone() });
    const clip = new AnimationClip("hold connected anchor");
    clip.addCurveBinding("", FixedJoint, "connectedAnchor", curve);
    clip.sampleAnimation(box, 0);
    expect(joint.automaticConnectedAnchor).toBe(false);
    expect(body.isSleeping()).toBe(true);

    joint.automaticConnectedAnchor = true;
    box.transform.setPosition(3, 5, 0);
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBe(3);
  });

  it.each([true, false])(
    "loads manual connectedAnchor from an active Scene regardless of prop order (connectedAnchorFirst=%s)",
    async function (connectedAnchorFirst) {
      const connectedJointProps = connectedAnchorFirst
        ? {
            connectedAnchor: { x: 2, y: -2, z: 0 },
            anchor: { x: 0, y: 0, z: 0 },
            connectedBody: { $component: { entity: [0], type: "RigidBody", index: 0 } },
            automaticConnectedAnchor: false
          }
        : {
            automaticConnectedAnchor: false,
            connectedBody: { $component: { entity: [0], type: "RigidBody", index: 0 } },
            anchor: { x: 0, y: 0, z: 0 },
            connectedAnchor: { x: 2, y: -2, z: 0 }
          };
      const worldJointProps = connectedAnchorFirst
        ? {
            connectedAnchor: { x: 0, y: 0, z: 0 },
            anchor: { x: 0, y: 1, z: 0 },
            automaticConnectedAnchor: false
          }
        : {
            automaticConnectedAnchor: false,
            anchor: { x: 0, y: 1, z: 0 },
            connectedAnchor: { x: 0, y: 0, z: 0 }
          };

      const data: SceneFile = {
        version: "2.0",
        refs: [],
        entities: [
          { name: "target", position: [0, 10, 0], components: [0] },
          { name: "follower", position: [0, 5, 0], components: [1, 2, 3] },
          { name: "worldFollower", position: [10, 5, 0], components: [4, 5, 6] }
        ],
        components: [
          { type: "RigidBody", props: { isKinematic: true } },
          { type: "BoxCollider" },
          { type: "RigidBody", props: { useGravity: false } },
          { type: "FixedJoint", props: connectedJointProps },
          { type: "BoxCollider" },
          { type: "RigidBody", props: { useGravity: false } },
          { type: "FixedJoint", props: worldJointProps }
        ],
        scene: {
          rootEntities: [0, 1, 2],
          background: { mode: 0, color: [0, 0, 0, 1] }
        }
      };

      const scene = new Scene(engine);
      engine.sceneManager.addScene(scene);
      try {
        const parser = new SceneParser(data, new ParserContext(engine, ParserType.Scene, scene), scene);
        parser.start();
        await parser.promise;

        const follower = scene.rootEntities[1];
        const connectedJoint = follower.getComponent(FixedJoint)!;
        const targetBody = scene.rootEntities[0].getComponent(RigidBody)!;
        expect(connectedJoint.connectedBody).toBe(targetBody);
        expect(connectedJoint.automaticConnectedAnchor).toBe(false);
        expect(Vector3.equals(connectedJoint.connectedAnchor, new Vector3(2, -2, 0))).toBe(true);

        const worldFollower = scene.rootEntities[2];
        const worldJoint = worldFollower.getComponent(FixedJoint)!;
        expect(worldJoint.automaticConnectedAnchor).toBe(false);
        expect(Vector3.equals(worldJoint.connectedAnchor, new Vector3(0, 0, 0))).toBe(true);

        scene.physics._update(0.2);
        expect(follower.transform.position.x).toBeGreaterThan(0.5);
        expect(follower.transform.position.y).toBeGreaterThan(6);
        expect(worldFollower.transform.position.x).toBeLessThan(9);
        expect(worldFollower.transform.position.y).toBeLessThan(4);
      } finally {
        scene.destroy();
      }
    }
  );

  it.each(["disconnect", "destroy body", "destroy disabled body", "destroy entity", "destroy during update"])(
    "uses the authored manual anchor as world coordinates on %s",
    (action) => {
      const physics = engine.sceneManager.activeScene.physics;
      physics.gravity.set(0, 0, 0);
      const target = rootEntity.createChild();
      target.transform.setPosition(10, 0, 0);
      target.transform.setScale(2, 1, 1);
      const body = target.addComponent(RigidBody);
      body.isKinematic = true;

      const owner = rootEntity.createChild();
      owner.transform.setPosition(6, 0, 0);
      const joint = owner.addComponent(FixedJoint);
      joint.connectedBody = body;
      joint.connectedAnchor.set(-2, 0, 0);
      physics._update(physics.fixedTimeStep);
      expect(owner.transform.worldPosition.x).toBeCloseTo(6, 3);

      switch (action) {
        case "disconnect":
          joint.connectedBody = null;
          break;
        case "destroy body":
          body.destroy();
          break;
        case "destroy disabled body":
          body.enabled = false;
          body.destroy();
          break;
        case "destroy entity":
          target.destroy();
          break;
        case "destroy during update":
          owner.addComponent(
            class extends Script {
              override onUpdate(): void {
                target.destroy();
              }
            }
          );
          engine.update();
          break;
      }
      expect(joint.connectedBody).toBeNull();
      expect(joint.automaticConnectedAnchor).toBe(false);
      expect(joint.connectedAnchor.x).toBe(-2);
      physics._update(0.2);
      expect(owner.transform.worldPosition.x).toBeCloseTo(-2, 3);
    }
  );

  it("preserves the automatic world anchor when a moving connected body is destroyed", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const target = addBox(new Vector3(1, 1, 1), new Vector3());
    const targetBody = target.getComponent(RigidBody)!;
    const follower = addBox(new Vector3(1, 1, 1), new Vector3(2, 0, 0));
    const joint = follower.addComponent(FixedJoint);
    joint.connectedBody = targetBody;
    joint.connectedAnchor.set(2, 0, 0);
    targetBody.linearVelocity.set(8, 0, 0);
    follower.getComponent(RigidBody)!.linearVelocity.set(8, 0, 0);
    physics._update(1);
    const before = follower.transform.worldPosition.x;
    expect(before).toBeGreaterThan(2);

    const worldJoint = target.addComponent(FixedJoint);
    expect(worldJoint.connectedAnchor.x).toBeCloseTo(before - 2, 3);
    worldJoint.destroy();
    joint.connectedAnchor.x = -3;
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(2, 3);
    targetBody.destroy();
    expect(joint.connectedAnchor.x).toBeCloseTo(before, 3);
    physics._update(physics.fixedTimeStep);
    expect(follower.transform.worldPosition.x).toBeCloseTo(before, 3);
  });

  it("allows joints under non-uniform parent scale to sleep while waking sleeping joints on scale changes", function () {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);

    for (const { parentScale, anchor } of [
      { parentScale: new Vector3(2, 1, 1), anchor: new Vector3(0, 0, 0) },
      { parentScale: new Vector3(1, 2, 1), anchor: new Vector3(0, 1, 0) }
    ]) {
      const parent = rootEntity.createChild("non-uniform-parent");
      parent.transform.scale = parentScale;
      const child = parent.createChild("hinge-child");
      child.addComponent(BoxCollider);
      const body = child.addComponent(RigidBody);
      const joint = child.addComponent(HingeJoint);
      joint.anchor.copyFrom(anchor);
      body.angularVelocity.set(0.01, 0, 0);

      for (let i = 0; i < 60 && !body.isSleeping(); i++) {
        physics._update(physics.fixedTimeStep);
      }
      expect(body.isSleeping()).toBe(true);
      parent.destroy();
    }

    // Sleeping joint wakes on an external scale change and resolves to the scaled anchor.
    const scaledBox = addBox(new Vector3(1, 1, 1), new Vector3(1, 0, 0));
    const scaledBody = scaledBox.getComponent(RigidBody)!;
    const scaledJoint = scaledBox.addComponent(FixedJoint);
    scaledJoint.automaticConnectedAnchor = false;
    scaledJoint.anchor.set(1, 0, 0);
    scaledJoint.connectedAnchor.set(2, 0, 0);

    physics._update(physics.fixedTimeStep);
    scaledBody.sleep();
    expect(scaledBody.isSleeping()).toBe(true);

    scaledBox.transform.setScale(1, 2, 1);
    expect(scaledBody.isSleeping()).toBe(true);
    scaledBox.transform.setScale(2, 1, 1);
    expect(scaledBody.isSleeping()).toBe(false);
    physics._update(0.2);
    expect(scaledBox.transform.position.x).toBeCloseTo(0, 2);

    // Explicit anchor edits continue to wake sleeping bodies immediately.
    scaledBody.sleep();
    expect(scaledBody.isSleeping()).toBe(true);
    scaledJoint.anchor.set(0.5, 0, 0);
    expect(scaledBody.isSleeping()).toBe(false);
  });

  it.each([true, false])("uses the physical position when UI layout overrides writeback (UI owns joint=%s)", (onUI) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const parent = rootEntity.createChild();
    parent.addComponent(UITransform);
    const aligned = parent.createChild();
    (aligned.transform as UITransform).horizontalAlignment = HorizontalAlignmentMode.Center;
    const body = aligned.addComponent(RigidBody);
    body.isKinematic = true;
    aligned.addComponent(BoxCollider);
    body.move(new Vector3(5, 0, 0));
    physics._update(physics.fixedTimeStep);
    expect(aligned.transform.worldPosition.x).toBe(0);

    const box = addBox(new Vector3(1, 1, 1), new Vector3(7, 0, 0));
    const joint = (onUI ? aligned : box).addComponent(FixedJoint);
    joint.connectedBody = onUI ? box.getComponent(RigidBody) : body;
    expect(joint.connectedAnchor.x).toBeCloseTo(onUI ? -2 : 2);
    physics._update(0.2);
    expect(box.transform.worldPosition.x).toBeCloseTo(7);
  });

  it.each([0, 30])("keeps a fixed box in place under shear, a thin axis and %s° parent rotation", (angle) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const scaled = rootEntity.createChild();
    scaled.transform.setScale(1, 1, 1e-7);
    const rotated = scaled.createChild();
    rotated.transform.rotation.y = 30;

    const parent = rootEntity.createChild();
    parent.transform.rotation.y = angle;
    const connected = parent.createChild();
    connected.transform.localMatrix = rotated.transform.worldMatrix;
    const body = connected.addComponent(RigidBody);
    body.isKinematic = true;

    const initial = new Vector3(0, 0, 1);
    const box = addBox(new Vector3(1, 1, 1), initial);
    const joint = box.addComponent(FixedJoint);
    joint.connectedBody = body;
    // Check the anchor without rounding the combined matrix to Float32.
    const point = joint.connectedAnchor.clone().transformCoordinate(connected.transform.localMatrix);
    point.transformCoordinate(parent.transform.worldMatrix);
    expect(Vector3.distance(point, initial)).toBeLessThan(1e-5);
    physics._update(0.2);
    expect(Vector3.distance(box.transform.worldPosition, initial)).toBeLessThan(1e-5);
  });

  it("recomputes the connected anchor from the current matrix after moving a sheared body", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const scaled = rootEntity.createChild();
    scaled.transform.setScale(2, 1, 1);
    const rotated = scaled.createChild();
    rotated.transform.rotation.z = 45;
    const target = rootEntity.createChild();
    target.transform.localMatrix = rotated.transform.worldMatrix;
    const body = target.addComponent(RigidBody);
    body.isKinematic = true;
    const follower = rootEntity.createChild();
    const expected = new Vector3(0, 1, 0).transformCoordinate(target.transform.worldMatrix);
    follower.transform.position = expected;
    const joint = follower.addComponent(FixedJoint);
    joint.connectedBody = body;
    joint.connectedAnchor.set(0, 1, 0);
    body.move(new Vector3(1, 0, 0));
    expected.x++;
    physics._update(0.2);
    expect(Vector3.distance(follower.transform.worldPosition, expected)).toBeLessThan(1e-4);
    rootEntity.transform.setScale(1, 1, 1);
    expected.set(0, 1, 0).transformCoordinate(target.transform.worldMatrix);
    physics._update(0.2);
    expect(Vector3.distance(follower.transform.worldPosition, expected)).toBeLessThan(1e-4);
  });

  it("uses the local origin for an explicitly flattened and rotated matrix", () => {
    const source = rootEntity.createChild();
    source.transform.setScale(1, 1, 0);
    const tilted = source.createChild();
    tilted.transform.rotation.y = 30;
    const target = rootEntity.createChild();
    target.transform.localMatrix = tilted.transform.worldMatrix;
    const owner = rootEntity.createChild();
    owner.transform.position.z = 1;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = target.addComponent(RigidBody);
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });
  });

  it.each([30, 60])("recovers a world anchor through two thin axes with %s° X rotation", (angleX) => {
    const parent = rootEntity.createChild();
    parent.transform.setScale(1e-7, 1, 1e-7);
    const target = parent.createChild();
    target.transform.setRotation(angleX, 30, 30);
    const owner = rootEntity.createChild();
    owner.transform.position.x = 1;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = target.addComponent(RigidBody);
    const point = joint.connectedAnchor
      .clone()
      .transformByQuat(target.transform.rotationQuaternion)
      .multiply(parent.transform.scale);
    expect(Vector3.distance(point, owner.transform.position)).toBeLessThan(1e-6);
  });

  it.each([2, 1e-7])("preserves local anchors between matching rotated bodies under X scale %s", (scale) => {
    const parent = rootEntity.createChild();
    parent.transform.setScale(scale, 1, 1);
    const a = parent.createChild();
    const b = parent.createChild();
    for (const child of [a, b]) {
      child.transform.rotation.z = 45;
      child.addComponent(RigidBody).isKinematic = true;
    }
    const joint = a.addComponent(FixedJoint);
    joint.anchor.x = 1;
    joint.connectedBody = b.getComponent(RigidBody);
    for (const angle of [0, 30, 90]) {
      parent.transform.rotation.z = angle;
      joint.automaticConnectedAnchor = true;
      expect(Vector3.distance(joint.connectedAnchor, joint.anchor)).toBeLessThan(1e-6);
    }
  });

  it.each([
    { name: "a rotated child with non-uniform parent scale", scale: new Vector3(2, 1, 1), angle: 45 },
    { name: "a rotated child with uniform parent scale", scale: new Vector3(2, 2, 2), angle: 45 },
    { name: "an aligned child with non-uniform parent scale", scale: new Vector3(2, 3, 4), angle: 0 }
  ])("captures the world anchor for $name", ({ scale, angle }) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);

    const parent = rootEntity.createChild("scaled-parent");
    parent.transform.scale = scale;
    const child = parent.createChild("rotated-child");
    child.transform.setPosition(3, 0, 0);
    child.transform.setRotation(0, 0, angle);
    child.addComponent(BoxCollider);
    child.addComponent(RigidBody);
    const autoJoint = child.addComponent(FixedJoint);
    const anchor = new Vector3(1, 2, 3);
    autoJoint.anchor.copyFrom(anchor);
    const expected = anchor.clone().transformCoordinate(child.transform.worldMatrix);
    expect(Vector3.distance(autoJoint.connectedAnchor, expected)).toBeLessThan(1e-5);

    const initial = child.transform.worldPosition.clone();
    physics._update(0.2);
    expect(Vector3.distance(child.transform.worldPosition, initial)).toBeLessThan(0.005);
  });

  it.each([0, 1])("keeps a slack joint asleep when its body rotates with local anchor X=%s", (anchorX) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const parent = rootEntity.createChild("non-uniform-scale-parent");
    parent.transform.setScale(2, 1, 1);
    const spinner = parent.createChild("spinner");
    spinner.addComponent(BoxCollider);
    const spinnerBody = spinner.addComponent(RigidBody);
    const peer = addBox(new Vector3(1, 1, 1), new Vector3(5, 0, 0));
    const peerBody = peer.getComponent(RigidBody)!;
    const spring = spinner.addComponent(SpringJoint);
    spring.connectedBody = peerBody;
    spring.anchor.set(anchorX, 0, 0);
    spring.maxDistance = 20;
    physics._update(physics.fixedTimeStep);
    peerBody.sleep();
    expect(peerBody.isSleeping()).toBe(true);

    let sleepingAtEnter: boolean | undefined;
    const trigger = rootEntity.createChild();
    trigger.addComponent(BoxCollider).isTrigger = true;
    trigger.addComponent(
      class extends Script {
        override onTriggerEnter(): void {
          sleepingAtEnter = peerBody.isSleeping();
        }
      }
    );
    const setAnchor = vi.spyOn((spring as any)._nativeJoint, "setAnchor");
    spinnerBody.angularVelocity.set(0, 0, 1);
    for (let step = 1; step <= 2; step++) {
      physics._update(physics.fixedTimeStep);
      expect(setAnchor).not.toHaveBeenCalled();
      expect(peerBody.isSleeping()).toBe(true);
    }
    expect(sleepingAtEnter).toBe(true);
  });

  it("keeps a sleeping peer asleep when a Float32 rotation leaves the anchor on its axis", () => {
    const parent = rootEntity.createChild();
    parent.transform.setScale(2, 1, 1);
    const spinner = parent.createChild();
    spinner.addComponent(RigidBody).isKinematic = true;
    const peer = addBox(new Vector3(1, 1, 1), new Vector3(5, 0, 0)).getComponent(RigidBody)!;
    const spring = spinner.addComponent(SpringJoint);
    spring.connectedBody = peer;
    spring.anchor.z = 1;
    spring.maxDistance = 20;
    peer.sleep();
    expect(peer.isSleeping()).toBe(true);

    const halfAngle = Math.PI / 8;
    spinner.transform.rotationQuaternion.set(0, 0, Math.fround(Math.sin(halfAngle)), Math.fround(Math.cos(halfAngle)));
    expect(peer.isSleeping()).toBe(true);
  });

  it("aligns both anchors after two joint endpoints rotate in one step", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const scaled = rootEntity.createChild();
    scaled.transform.setScale(2, 3, 4);
    const owner = scaled.createChild();
    const body = owner.addComponent(RigidBody);
    const peer = scaled.createChild().addComponent(RigidBody);
    body.isKinematic = true;
    peer.isKinematic = true;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = peer;
    joint.connectedAnchor.set(0, 1, 0);
    joint.anchor.set(1, 0, 0);

    // The offsets rotate from X to Y and Y to Z, keeping their original lengths of 2 and 3.
    const rotation = new Quaternion(0.5, 0.5, 0.5, 0.5);
    body.move(rotation);
    peer.move(rotation);
    physics._update(physics.fixedTimeStep);
    body.isKinematic = false;
    body.constraints = RigidBodyConstraints.FreezeRotation;
    physics._update(0.5);
    expect(owner.transform.worldPosition.y).toBeCloseTo(-2, 2);
    expect(owner.transform.worldPosition.z).toBeCloseTo(3, 2);
  });

  it("wakes sleeping bodies when breakForce, breakTorque, massScale, or connectedMassScale change", function () {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, -10, 0);

    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(FixedJoint);
    joint.breakForce = 100;

    for (let i = 0; i < 60 && !body.isSleeping(); i++) {
      physics._update(physics.fixedTimeStep);
    }
    expect(body.isSleeping()).toBe(true);

    joint.massScale = 2;
    expect(body.isSleeping()).toBe(false);

    body.sleep();
    joint.connectedMassScale = 2;
    expect(body.isSleeping()).toBe(false);

    body.sleep();
    joint.breakTorque = 50;
    expect(body.isSleeping()).toBe(false);

    body.sleep();
    expect(body.isSleeping()).toBe(true);
    joint.breakForce = 1;
    expect(body.isSleeping()).toBe(false);
    physics._update(0.3);
    expect(box.transform.position.y).toBeLessThan(4.8);
  });

  it("preserves local and automatic connected anchors under an aligned mirror", function () {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);

    const parent = rootEntity.createChild("mirrored-joint-parent");
    parent.transform.setScale(-1, 1, 1);
    const child = parent.createChild("mirrored-joint-child");
    const fixed = child.addComponent(FixedJoint);
    fixed.anchor.set(2, 0, 0);
    expect(fixed.connectedAnchor.x).toBeCloseTo(-2, 4);
    expect(fixed.connectedAnchor.y).toBeCloseTo(0, 4);
    expect(fixed.connectedAnchor.z).toBeCloseTo(0, 4);
    physics._update(0.2);
    expect(child.transform.worldPosition.x).toBeCloseTo(0, 3);
    expect(child.transform.worldPosition.z).toBeCloseTo(0, 3);

    const target = parent.createChild("mirrored-target");
    const targetBody = target.addComponent(RigidBody);
    targetBody.isKinematic = true;
    const owner = addBox(new Vector3(1, 1, 1), new Vector3(5, 3, 2));
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = targetBody;
    expect(joint.connectedAnchor.x).toBeCloseTo(-5, 3);
    expect(joint.connectedAnchor.y).toBeCloseTo(3, 4);
    expect(joint.connectedAnchor.z).toBeCloseTo(2, 3);

    joint.automaticConnectedAnchor = false;
    target.transform.worldPosition = new Vector3(1, 0, 0);
    physics._update(0.2);
    expect(Vector3.distance(owner.transform.worldPosition, new Vector3(6, 3, 2))).toBeLessThan(0.001);
  });

  it("keeps the anchor and box center together through a turn and a scale edit", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const parent = rootEntity.createChild();
    parent.transform.setScale(2, 3, 1);
    const arm = parent.createChild();
    const body = arm.addComponent(RigidBody);
    body.isKinematic = true;
    const box = arm.addComponent(BoxCollider);
    box.center.x = 1;
    box.size.set(0.1, 0.1, 0.1);
    const follower = rootEntity.createChild();
    follower.transform.position.x = 2;
    const joint = follower.addComponent(FixedJoint);
    joint.connectedBody = body;
    joint.connectedAnchor.x = 1;

    const check = (y: number) => {
      physics._update(0.2);
      expect(follower.transform.worldPosition.y).toBeCloseTo(y, 3);
      expect(physics.raycast(new Ray(new Vector3(0, y, 5), new Vector3(0, 0, -1)))).toBe(true);
    };
    arm.transform.rotation.z = 90;
    check(2);
    parent.transform.scale.y = 4;
    check(4);
  });

  it("preserves nested anchor lengths when the parent body turns", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const scaled = rootEntity.createChild();
    scaled.transform.setScale(2, 3, 4);
    const parent = scaled.createChild();
    const mount = parent.addComponent(RigidBody);
    mount.isKinematic = true;
    const target = parent.createChild().addComponent(RigidBody);
    target.isKinematic = true;
    const owner = rootEntity.createChild();
    owner.transform.position.x = 2;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = target;
    joint.connectedAnchor.x = 1;
    mount.move(new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2));
    // The second step solves the joint after the parent's rotation has been written back.
    physics._update(physics.fixedTimeStep * 2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(2, 4);

    scaled.transform.scale.x = 2.001;
    physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(2.001, 4);

    // A body added after the turn binds along the parent's current Y axis.
    const late = parent.createChild().addComponent(RigidBody);
    late.isKinematic = true;
    const lateJoint = late.entity.addComponent(FixedJoint);
    lateJoint.anchor.x = 1;
    expect(lateJoint.connectedAnchor.y).toBeCloseTo(3, 4);
  });

  it("follows successive scale edits on a connected body without a collider", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const parent = rootEntity.createChild();
    parent.transform.setScale(2, 1, 1);
    const target = parent.createChild().addComponent(RigidBody);
    target.isKinematic = true;
    const owner = rootEntity.createChild();
    owner.transform.setPosition(2, 0, 0);
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = target;
    joint.connectedAnchor.set(1, 0, 0);

    for (const x of [3, 5]) {
      parent.transform.setScale(x - 0.5, 1, 1);
      parent.transform.setScale(x, 1, 1);
      physics._update(physics.fixedTimeStep);
      expect(owner.transform.worldPosition.x).toBeCloseTo(x, 4);
    }
  });

  it("accepts coincident anchors under zero scale and keeps captured anchors through scale changes", () => {
    const target = rootEntity.createChild();
    const body = target.addComponent(RigidBody);
    body.isKinematic = true;
    target.transform.setScale(0, 0, 0);
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    joint.connectedBody = body;
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });

    target.transform.setScale(-2, 1, 1);
    owner.transform.setPosition(-8, 0, 0);
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(4, 4);
    target.transform.setScale(0, 1, 1);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(joint.connectedAnchor.x).toBeCloseTo(4, 4);
    target.transform.setScale(2, 1, 1);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(8, 3);
  });

  it.each([true, false])("uses the target origin for a singular automatic capture (joint active=%s)", (active) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const target = rootEntity.createChild();
    target.transform.setPosition(4, 1, 0);
    target.transform.setScale(0, 1, 1);
    const body = target.addComponent(RigidBody);
    body.isKinematic = true;
    const owner = rootEntity.createChild();
    owner.transform.setPosition(2, 3, -1);
    const joint = owner.addComponent(FixedJoint);
    joint.enabled = active;
    joint.connectedBody = body;
    joint.enabled = true;
    expect(joint.connectedBody).toBe(body);
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });

    joint.anchor.set(0, 1, 0);
    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });
    target.transform.setPosition(7, 5, 2);
    physics._update(0.2);
    expect(Vector3.distance(owner.transform.worldPosition, new Vector3(7, 4, 2))).toBeLessThan(0.001);
  });

  it("rejects non-finite anchor edits on a world joint without corrupting connectedAnchor or waking the body", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const owner = rootEntity.createChild();
    owner.transform.setPosition(2, 0, 0);
    const body = owner.addComponent(RigidBody);
    const joint = owner.addComponent(FixedJoint);
    joint.anchor.set(1, 0, 0);
    expect(joint.connectedAnchor).toMatchObject({ x: 3, y: 0, z: 0 });

    body.sleep();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    joint.anchor = new Vector3(NaN, 0, 0);
    expect(joint.anchor.x).toBeNaN();
    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(joint.connectedAnchor).toMatchObject({ x: 3, y: 0, z: 0 });
    expect(body.isSleeping()).toBe(true);

    joint.anchor = new Vector3(1e39, 0, 0);
    expect(joint.anchor.x).toBe(1e39);
    expect(joint.connectedAnchor).toMatchObject({ x: 3, y: 0, z: 0 });
    expect(body.isSleeping()).toBe(true);

    joint.anchor.x = NaN;
    expect(error).toHaveBeenCalledTimes(3);
    joint.anchor.set(1, 0, 0);
    expect(body.isSleeping()).toBe(true);
    owner.transform.setScale(1e39, 1, 1);
    expect(joint.connectedAnchor).toMatchObject({ x: 3, y: 0, z: 0 });
    expect(body.isSleeping()).toBe(true);

    body.wakeUp();
    physics._update(0.2);
    expect(Vector3.distance(owner.transform.worldPosition, new Vector3(2, 0, 0))).toBeLessThan(0.001);

    owner.transform.setScale(2, 1, 1);
    physics._update(0.2);
    expect(Vector3.distance(owner.transform.worldPosition, new Vector3(1, 0, 0))).toBeLessThan(0.001);

    joint.anchor.set(0.5, 0, 0);
    expect(joint.connectedAnchor.x).toBeCloseTo(owner.transform.worldPosition.x + 1, 3);
  });

  it("keeps a rejected anchor out of the simulation even when scaling makes it fit Float32", () => {
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    joint.anchor.x = 1;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    joint.anchor.x = 1e39;
    expect(error).toHaveBeenCalledOnce();
    owner.transform.setScale(0.001, 1, 1);
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(1);

    joint.enabled = false;
    joint.enabled = true;
    expect(joint.connectedAnchor.x).toBe(0);
  });

  it("keeps the automatic world anchor after rejecting a connected anchor edit", () => {
    const owner = rootEntity.createChild();
    owner.transform.position.x = 3;
    const joint = owner.addComponent(FixedJoint);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    joint.connectedAnchor.x = NaN;
    expect(error).toHaveBeenCalledOnce();

    joint.enabled = false;
    owner.transform.position.x = 10;
    joint.enabled = true;
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(joint.connectedAnchor.x).toBeNaN();
    expect(owner.transform.position.x).toBeCloseTo(3);
  });

  it.each([NaN, 1e39])(
    "rejects non-finite connectedAnchor (%s) without leaving automatic mode or corrupting activation",
    (invalidX) => {
      const physics = engine.sceneManager.activeScene.physics;
      physics.gravity.set(0, 0, 0);
      const target = rootEntity.createChild();
      const targetBody = target.addComponent(RigidBody);
      targetBody.isKinematic = true;

      const owner = rootEntity.createChild();
      owner.transform.setRotation(0, 0, 90);
      owner.isActive = false;
      owner.addComponent(RigidBody);
      const joint = owner.addComponent(FixedJoint);
      joint.connectedBody = targetBody;
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      joint.connectedAnchor = new Vector3(invalidX, 0, 0);
      joint.connectedAnchor.set(invalidX, 0, 0);
      expect(error).toHaveBeenCalledTimes(2);
      expect(joint.automaticConnectedAnchor).toBe(true);
      joint.connectedAnchor.set(2, 0, 0);
      owner.isActive = true;

      physics._update(0.2);
      expect(joint.automaticConnectedAnchor).toBe(false);
      expect(owner.transform.worldPosition.x).toBeCloseTo(2, 3);
      expect(owner.transform.rotation.z).toBeCloseTo(90, 2);
    }
  );

  it("falls back to origin when world-joint automatic connectedAnchor overflows Float32", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const owner = rootEntity.createChild();
    owner.transform.setPosition(2e38, 0, 0);
    owner.addComponent(RigidBody);
    const joint = owner.addComponent(FixedJoint);
    joint.anchor.set(2e38, 0, 0);

    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });
  });
});
