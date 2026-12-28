import { createPhysics, expectRejectedValues } from "../../utils/physics";
import { dynamicActorOptions } from "./fixtures/dynamicActorOptions";
import {
  AnimationClip,
  AnimationVector3Curve,
  HingeJoint,
  JointLimits,
  JointMotor,
  Entity,
  PhysicsMaterial,
  RigidBody,
  Script,
  BoxCollider,
  Scene,
  Engine
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { MathUtil, Quaternion, Ray, Vector3 } from "@galacean/engine-math";
import { describe, beforeAll, afterAll, beforeEach, expect, it, vi } from "vitest";

describe("HingeJoint", function () {
  const backend = createPhysics();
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
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: backend });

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

  it("disables automaticConnectedAnchor on connectedAnchor edits, recalculates when re-enabled, and clones manual anchors", () => {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = boxEntity.addComponent(HingeJoint);
    const target = rootEntity.createChild();
    const targetBody = target.addComponent(RigidBody);
    targetBody.isKinematic = true;
    joint.connectedBody = targetBody;

    expect(joint.automaticConnectedAnchor).toBe(true);
    const connectedAnchor = joint.connectedAnchor;
    expect(connectedAnchor.y).toBe(5);

    connectedAnchor.set(4, 7, 8);
    joint.connectedAnchor.z = 9;
    expect(joint.automaticConnectedAnchor).toBe(false);
    expect(joint.connectedAnchor).toBe(connectedAnchor);
    expect(Vector3.equals(connectedAnchor, new Vector3(4, 7, 9))).toBe(true);

    joint.anchor.y = 1;
    expect(connectedAnchor.y).toBe(7);

    const clone = boxEntity.clone();
    rootEntity.addChild(clone);
    const clonedJoint = clone.getComponent(HingeJoint);
    expect(clonedJoint.automaticConnectedAnchor).toBe(false);
    expect(Vector3.equals(clonedJoint.connectedAnchor, new Vector3(4, 7, 9))).toBe(true);
    clonedJoint.connectedAnchor.x = 10;
    expect(Vector3.equals(joint.connectedAnchor, new Vector3(4, 7, 9))).toBe(true);
    clone.destroy();

    target.transform.setScale(2, 1, 1);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(boxEntity.transform.worldPosition.x).toBeGreaterThan(0.5);
    expect(boxEntity.transform.worldPosition.z).toBeGreaterThan(0.5);

    boxEntity.transform.setPosition(2, 5, 0);
    boxEntity.transform.setRotation(0, 0, 0);
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(1, 5);
    expect(joint.connectedAnchor.y).toBeCloseTo(6, 5);
    expect(joint.connectedAnchor.z).toBeCloseTo(0, 5);

    joint.automaticConnectedAnchor = false;
    expect(joint.connectedAnchor.x).toBeCloseTo(1, 5);
    expect(joint.connectedAnchor.y).toBeCloseTo(6, 5);
    expect(joint.connectedAnchor.z).toBeCloseTo(0, 5);
  });

  it("keeps both anchors when the caller reuses one vector to change the hinge axis", ({ onTestFinished }) => {
    const scene = backend.createPhysicsScene();
    scene.setGravity(new Vector3());
    const position = new Vector3();
    const rotation = new Quaternion();
    const actor = backend.createDynamicActor(dynamicActorOptions(position, rotation));
    scene.addActor(actor);
    const joint = scene.createHingeJoint(actor, null);
    onTestFinished(() => {
      joint.destroy();
      scene.removeActor(actor);
      actor.destroy();
      scene.destroy();
    });

    const temp = new Vector3();
    joint.setAnchor(temp.set(1, 0, 0));
    joint.setConnectedAnchor(temp.set(2, 0, 0));
    joint.setAxis(temp.set(0, 1, 0));

    for (let i = 0; i < 60; i++) scene.update(1 / 60);
    actor.getWorldTransform(position, rotation);
    // The local anchor at x = 1 must meet the world anchor at x = 2.
    expect(position.x).toBeCloseTo(1);
  });

  it("uses the sampled hinge axis between connected bodies", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    const clip = new AnimationClip("hinge axis");
    const curve = new AnimationVector3Curve();
    curve.addKey({ time: 0, value: new Vector3(0, 2, 0) });
    clip.addCurveBinding("", HingeJoint, "axis", curve);
    const previousAxis = joint.axis;
    clip.sampleAnimation(boxEntity, 0);
    expect(joint.axis).toBe(previousAxis);
    expect(previousAxis).toMatchObject({ x: 0, y: 2, z: 0 });
    expect(formatValue(joint.angle)).eq(0);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(joint.velocity).toBeCloseTo(MathUtil.radianToDegree(6.89082), 3);
    expect(formatValue(joint.angle)).eq(6.58019);
    const angularVelocity = collider2.angularVelocity;
    expect(angularVelocity.y / angularVelocity.length()).toBeCloseTo(1, 4);
  });

  it.each(["body", "joint", "parent", "joint then parent", "parent then joint"])(
    "preserves the hinge zero and limits after disabling and restoring the %s",
    (target) => {
      const physics = engine.sceneManager.activeScene.physics;
      const group = rootEntity.createChild();
      const frame = group.createChild();
      frame.addComponent(RigidBody).isKinematic = true;
      const door = group.createChild();
      const body = door.addComponent(RigidBody);
      body.useGravity = false;
      const hinge = frame.addComponent(HingeJoint);
      hinge.connectedBody = body;
      hinge.axis.set(0, 1, 0);
      hinge.limits = new JointLimits();
      hinge.limits.min = -90;
      hinge.limits.max = 90;
      hinge.useLimits = true;
      door.transform.setRotation(0, 45, 0);
      physics._update(physics.fixedTimeStep);
      expect(hinge.angle).toBeCloseTo(45, 2);

      if (target === "joint then parent") {
        hinge.enabled = false;
        group.isActive = false;
        group.isActive = true;
        hinge.enabled = true;
      } else if (target === "parent then joint") {
        group.isActive = false;
        hinge.enabled = false;
        hinge.enabled = true;
        group.isActive = true;
      } else if (target === "parent") {
        group.isActive = false;
        group.isActive = true;
      } else {
        const component = target === "body" ? body : hinge;
        component.enabled = false;
        component.enabled = true;
      }
      expect(hinge.angle).toBeCloseTo(45, 2);
      hinge.motor = new JointMotor();
      hinge.motor.targetVelocity = 90;
      hinge.useMotor = true;
      physics._update(1);
      expect(hinge.angle).toBeCloseTo(90, 0);
      expect(door.transform.worldRotationQuaternion.y).toBeCloseTo(Math.SQRT1_2, 2);
    }
  );

  it("preserves the world hinge zero after reparenting inside the active scene", () => {
    const door = rootEntity.createChild();
    const hinge = door.addComponent(HingeJoint);
    hinge.axis.set(0, 1, 0);
    door.transform.setRotation(0, 45, 0);
    engine.sceneManager.activeScene.physics._update(1 / 60);
    const angle = hinge.angle;
    expect(Math.abs(angle)).toBeCloseTo(45, 2);

    rootEntity.createChild().addChild(door);
    expect(hinge.angle).toBeCloseTo(angle, 2);

    hinge.enabled = false;
    hinge.enabled = true;
    expect(hinge.angle).toBeCloseTo(angle, 2);
  });

  it("reads the new angle immediately when the door moved while the hinge was disabled", () => {
    const frame = rootEntity.createChild();
    frame.addComponent(RigidBody).isKinematic = true;
    const hinge = frame.addComponent(HingeJoint);
    const door = rootEntity.createChild();
    hinge.connectedBody = door.addComponent(RigidBody);
    hinge.enabled = false;
    door.transform.setRotation(45, 0, 0);
    hinge.enabled = true;
    expect(hinge.angle).toBeCloseTo(45, 2);
  });

  it("refreshes an edited anchor without resetting the hinge zero until the connected body changes", () => {
    const frame = rootEntity.createChild();
    frame.addComponent(RigidBody).isKinematic = true;
    const hinge = frame.addComponent(HingeJoint);
    const door = rootEntity.createChild();
    hinge.connectedBody = door.addComponent(RigidBody);
    hinge.enabled = false;
    door.transform.setRotation(45, 0, 0);
    hinge.anchor.x = 2;
    hinge.enabled = true;
    expect(hinge.connectedAnchor.x).toBeCloseTo(2);
    expect(hinge.angle).toBeCloseTo(45, 2);

    const replacement = rootEntity.createChild();
    replacement.transform.setRotation(60, 0, 0);
    hinge.connectedBody = replacement.addComponent(RigidBody);
    expect(hinge.angle).toBeCloseTo(0, 2);
  });

  it("hardLimit", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useLimits = true;
    const limits = new JointLimits();
    limits.min = -90;
    limits.max = 90;
    limits.contactDistance = MathUtil.radianToDegree(0.1);
    joint.limits = limits;

    expect(formatValue(joint.angle)).eq(0);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(joint.angle).toBeCloseTo(90, 0);

    collider2.applyTorque(new Vector3(0, -1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(joint.angle).toBeCloseTo(-90, 0);
  });

  it("softLimit", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;

    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useLimits = true;
    joint.useSpring = true;
    const limits = new JointLimits();
    limits.min = -90;
    limits.max = 90;
    limits.stiffness = 1000;
    limits.damping = 30;
    joint.limits = limits;

    expect(formatValue(joint.angle)).eq(0);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(joint.angle)).eq(6.27762);
  });

  it("stiffness", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useLimits = true;
    joint.useSpring = true;
    const limits = new JointLimits();
    limits.min = -90;
    limits.max = 90;
    limits.stiffness = 2000;
    limits.damping = 30;
    joint.limits = limits;

    expect(formatValue(joint.angle)).eq(0);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(joint.angle)).eq(-12.93617);
  });

  it("damping", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useLimits = true;
    joint.useSpring = true;
    const limits = new JointLimits();
    limits.min = -90;
    limits.max = 90;
    limits.stiffness = 1000;
    limits.damping = 100;
    joint.limits = limits;

    expect(formatValue(joint.angle)).eq(0);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(joint.angle)).eq(50.06221);
  });

  it.each([
    { min: -360, max: 360, velocity: -120, expected: -177, useSpring: false },
    { min: -360, max: 360, velocity: -120, expected: -177, useSpring: true },
    { min: 0, max: 270, velocity: 120, expected: 177, useSpring: false },
    { min: 0, max: 270, velocity: 120, expected: 177, useSpring: true }
  ])("applies [$min, $max] within ±177° (spring=$useSpring)", ({ min, max, velocity, expected, useSpring }) => {
    const joint = rootEntity.createChild().addComponent(HingeJoint);
    const limits = (joint.limits = new JointLimits());
    limits.min = -10;
    limits.max = 10;
    limits.stiffness = 20000;
    limits.damping = 300;
    joint.useSpring = useSpring;
    joint.useLimits = true;
    const motor = (joint.motor = new JointMotor());
    motor.targetVelocity = velocity;
    motor.forceLimit = 60;
    joint.useMotor = true;

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(0.5);
    expect(Math.abs(joint.angle)).toBeCloseTo(10, 0);

    limits.min = min;
    limits.max = max;
    physics._update(2);
    // A spring limit can yield slightly under motor torque.
    expect(joint.angle).toBeCloseTo(expected, 0);
    expect(limits.min).toBe(min);
    expect(limits.max).toBe(max);
  });

  it("reverses a torque-limited motor with an infinite target velocity", () => {
    const box = addBox(new Vector3(1, 1, 1), new Vector3());
    const joint = box.addComponent(HingeJoint);
    const motor = (joint.motor = new JointMotor());
    motor.forceLimit = 1;
    motor.targetVelocity = -60;
    joint.useMotor = true;
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    expect(joint.angle).toBeLessThan(0);

    motor.targetVelocity = Infinity;
    physics._update(4 * physics.fixedTimeStep);
    expect(joint.angle).toBeGreaterThan(0);
    expect(motor.targetVelocity).toBe(Infinity);
  });

  it("turns 90 degrees in one second at 90 degrees per second", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(0.5, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useMotor = true;
    const motor = new JointMotor();
    motor.targetVelocity = 90;
    joint.motor = motor;

    expect(formatValue(joint.velocity)).eq(0);

    engine.sceneManager.activeScene.physics._update(1);
    expect(joint.velocity).toBeCloseTo(90, 3);
    expect(joint.angle).toBeCloseTo(90, 2);
  });

  it.each([
    { connected: false, target: -90 },
    { connected: false, target: 90 },
    { connected: true, target: -90 },
    { connected: true, target: 90 }
  ])("reports signed axial velocity with connected=$connected and target=$target", ({ connected, target }) => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const owner = rootEntity.createChild();
    owner.transform.setPosition(7, 11, -3);
    owner.transform.setRotation(0, 30, 0);
    const joint = owner.addComponent(HingeJoint);
    joint.axis.set(0, 0, 1);
    const body = owner.getComponent(RigidBody)!;
    body.angularDamping = 0;
    if (connected) {
      const peer = rootEntity.createChild().addComponent(RigidBody);
      peer.isKinematic = true;
      joint.connectedBody = peer;
    }
    body.sleep();
    expect(joint.velocity).toBe(0);
    joint.useMotor = true;
    expect(body.isSleeping()).toBe(true);
    joint.useMotor = false;
    const motor = (joint.motor = new JointMotor());
    motor.targetVelocity = target;
    expect(body.isSleeping()).toBe(true);
    joint.useMotor = true;

    physics._update(physics.fixedTimeStep);
    const angle = joint.angle;
    physics._update(physics.fixedTimeStep);
    expect(joint.velocity).toBeCloseTo(target, 3);
    expect(joint.angle - angle).toBeCloseTo(target * physics.fixedTimeStep, 3);
  });

  it("keeps the same motor torque when the physics time step changes", ({ onTestFinished }) => {
    const scene = new Scene(engine);
    engine.sceneManager.addScene(scene);
    onTestFinished(() => scene.destroy());

    const joint = scene.createRootEntity().addComponent(HingeJoint);
    const body = joint.entity.getComponent(RigidBody)!;
    body.useGravity = false;
    body.angularDamping = 0;
    body.inertiaTensor.set(1, 1, 1);
    const motor = (joint.motor = new JointMotor());
    motor.targetVelocity = 3600;
    motor.forceLimit = 10;
    joint.useMotor = true;

    const duration = 1 / 60;
    for (const frequency of [60, 120, 240]) {
      scene.physics.fixedTimeStep = 1 / frequency;
      const initialVelocity = joint.velocity;
      scene.physics._update(duration);
      // With unit inertia, each equal time interval adds the same angular velocity.
      expect(MathUtil.degreeToRadian(joint.velocity - initialVelocity)).toBeCloseTo(motor.forceLimit * duration, 6);
    }
  });

  it("accelerates a connected body up to the target velocity under a torque limit", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(0.5, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useMotor = true;
    const motor = new JointMotor();
    motor.targetVelocity = 360;
    motor.forceLimit = 0.6;
    joint.motor = motor;

    expect(formatValue(joint.velocity)).eq(0);

    engine.sceneManager.activeScene.physics._update(1);
    expect(joint.velocity).toBeCloseTo(MathUtil.radianToDegree(3.51291), 3);

    engine.sceneManager.activeScene.physics._update(10);
    expect(joint.velocity).toBeCloseTo(360, 3);
  });

  it("preserves the smallest normal gear ratio and an unlimited reverse drive after invalid edits", () => {
    const motor = new JointMotor();
    motor.gearRatio = 2 ** -126;
    expect(motor.gearRatio).toBe(2 ** -126);
    expectRejectedValues(motor, "gearRatio", [2 ** -149, 0, -1, NaN, Infinity, 1e39]);
    motor.targetVelocity = -Infinity;
    expect(motor.targetVelocity).toBe(-Infinity);
    expectRejectedValues(motor, "targetVelocity", [NaN]);
  });

  it("gearRatio", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(0.5, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useMotor = true;
    const motor = new JointMotor();
    motor.targetVelocity = 180;
    motor.gearRatio = 2;
    joint.motor = motor;

    expect(formatValue(joint.velocity)).eq(0);

    engine.sceneManager.activeScene.physics._update(1);
    expect(joint.velocity).toBeCloseTo(90, 3);
  });

  it("freeSpin", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(0.5, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.useMotor = true;
    const motor = new JointMotor();
    motor.targetVelocity = MathUtil.radianToDegree(30);
    motor.freeSpin = false;
    joint.motor = motor;

    expect(formatValue(joint.velocity)).eq(0);
    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(collider2.angularVelocity.y).toBeCloseTo(30, 5);

    motor.freeSpin = true;
    engine.sceneManager.activeScene.physics._update(1);
    expect(collider2.angularVelocity.y).toBeCloseTo(30, 5);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(collider2.angularVelocity.y).toBeCloseTo(95.2, 3);
  });

  it("clone", function () {
    const boxEntity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const boxEntity2 = addBox(new Vector3(1, 1, 1), new Vector3(2, 5, 0));
    const collider = boxEntity.getComponent(RigidBody);
    const collider2 = boxEntity2.getComponent(RigidBody);
    collider.automaticCenterOfMass = true;
    collider2.automaticCenterOfMass = true;
    collider.automaticInertiaTensor = true;
    collider2.automaticInertiaTensor = true;
    collider.isKinematic = true;
    const joint = boxEntity.addComponent(HingeJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedBody = boxEntity2.getComponent(RigidBody);
    joint.anchor = new Vector3(0.5, 0, 0);
    joint.axis = new Vector3(0, 1, 0);
    joint.limits = new JointLimits();
    joint.motor = new JointMotor();

    const newBox = boxEntity.clone();
    boxEntity.isActive = false;
    rootEntity.addChild(newBox);
    const newJoint = newBox.getComponent(HingeJoint);
    expect(formatValue(newJoint.angle)).eq(0);
    expect(newJoint.limits).not.toBe(joint.limits);
    expect(newJoint.motor).not.toBe(joint.motor);

    newJoint.limits.min = -Math.PI;
    expect(joint.limits.min).not.eq(newJoint.limits.min);
    newJoint.motor.targetVelocity = 50;
    expect(joint.motor.targetVelocity).not.eq(newJoint.motor.targetVelocity);

    collider2.applyTorque(new Vector3(0, 1000, 0));
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(newJoint.velocity).toBeCloseTo(MathUtil.radianToDegree(6.89082), 3);
    expect(formatValue(newJoint.angle)).eq(6.58019);
  });

  it("applies changes to a cloned motor independently of the original motor", () => {
    const entity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = entity.addComponent(HingeJoint);
    joint.motor = new JointMotor();
    joint.motor.targetVelocity = 90;
    joint.useMotor = true;
    const clone = entity.clone();
    clone.transform.setPosition(3, 5, 0);
    rootEntity.addChild(clone);
    const cloneJoint = clone.getComponent(HingeJoint);
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(1);
    expect(Math.abs(cloneJoint.velocity)).toBeCloseTo(90, 4);

    cloneJoint.motor.targetVelocity = 180;
    physics._update(1);
    expect(Math.abs(cloneJoint.velocity)).toBeCloseTo(180, 4);
    expect(Math.abs(joint.velocity)).toBeCloseTo(90, 4);
  });

  it("applies inherited and edited rotation limits on a cloned hinge", () => {
    const entity = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = entity.addComponent(HingeJoint);
    joint.limits = new JointLimits();
    joint.limits.min = -20;
    joint.limits.max = 20;
    joint.useLimits = true;
    const clone = entity.clone();
    clone.transform.setPosition(3, 5, 0);
    rootEntity.addChild(clone);
    const cloneJoint = clone.getComponent(HingeJoint);
    const body = clone.getComponent(RigidBody);
    const physics = engine.sceneManager.activeScene.physics;
    const torque = new Vector3(1000, 0, 0);
    body.applyTorque(torque);
    physics._update(1);
    expect(Math.abs(cloneJoint.angle)).toBeCloseTo(20, 1);

    cloneJoint.limits.min = -45;
    cloneJoint.limits.max = 45;
    body.applyTorque(torque);
    physics._update(1);
    expect(Math.abs(cloneJoint.angle)).toBeCloseTo(45, 1);
    expect(joint.limits.min).toBe(-20);
    expect(joint.limits.max).toBe(20);
  });

  it("applies motor settings configured while inactive when the Entity enters simulation", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    box1.isActive = false;
    const hingeJoint = box1.addComponent(HingeJoint);
    hingeJoint.axis = new Vector3(0, 1, 0);
    hingeJoint.useLimits = true;
    hingeJoint.useMotor = true;
    hingeJoint.useSpring = true;
    const limits = new JointLimits();
    limits.min = -90;
    limits.max = 90;
    hingeJoint.limits = limits;
    const motor = new JointMotor();
    motor.targetVelocity = 1;
    hingeJoint.motor = motor;
    box1.isActive = true;
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(Math.abs(hingeJoint.velocity)).toBeGreaterThan(0);
    expect(Math.abs(box1.getComponent(RigidBody).angularVelocity.y)).toBeGreaterThan(0);
    expect(box1.transform.position.y).toBeCloseTo(5, 5);
    hingeJoint.destroy();
    expect(box1.getComponent(HingeJoint)).toBeNull();
  });

  it("handles the antiparallel -X axis and an atomic axis change", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);

    const posBox = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const posJoint = posBox.addComponent(HingeJoint);
    posJoint.axis = new Vector3(1, 0, 0);
    posJoint.motor = new JointMotor();
    posJoint.motor.targetVelocity = 180;
    posJoint.useMotor = true;

    const negBox = addBox(new Vector3(1, 1, 1), new Vector3(3, 5, 0));
    const negJoint = negBox.addComponent(HingeJoint);
    negJoint.axis = new Vector3(-1, 0, 0);
    negJoint.motor = new JointMotor();
    negJoint.motor.targetVelocity = 180;
    negJoint.useMotor = true;

    engine.sceneManager.activeScene.physics._update(1 / 60);
    const posVelX = posBox.getComponent(RigidBody).angularVelocity.x;
    const negVelX = negBox.getComponent(RigidBody).angularVelocity.x;
    expect(posVelX * negVelX).toBeLessThan(0);
    expect(Math.abs(negVelX)).toBeCloseTo(Math.abs(posVelX), 3);

    negJoint.axis.set(0, 0, 1);
    expect(negJoint.axis.z).toBeCloseTo(1, 5);
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(Number.isFinite(negBox.getComponent(RigidBody).angularVelocity.z)).toBe(true);
  });

  it.each([1, -1])("keeps the authored hinge tilt near %sX", (axisX) => {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody);
    body.useGravity = false;
    const joint = box.addComponent(HingeJoint);
    joint.axis = new Vector3(axisX, 0.001, 0);
    const motor = new JointMotor();
    motor.targetVelocity = 180;
    joint.motor = motor;
    joint.useMotor = true;

    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);

    const { x, y } = body.angularVelocity;
    expect(Math.abs(x)).toBeCloseTo(Math.PI, 3);
    expect(y / x).toBeCloseTo(axisX * 0.001, 4);
  });

  it("freezes the computed contact distance until automatic calculation resumes", () => {
    const limits = new JointLimits();
    limits.min = -4;
    limits.max = 4;
    expect(limits.automaticContactDistance).toBe(true);
    limits.automaticContactDistance = false;
    limits.max = 90;
    expect(limits.contactDistance).toBeCloseTo(0.49 * 8);
    limits.automaticContactDistance = true;
    expect(limits.contactDistance).toBeCloseTo(MathUtil.radianToDegree(0.1));
    limits.contactDistance = 2;
    expect(limits.automaticContactDistance).toBe(false);
    expect(limits.contactDistance).toBe(2);
  });

  it("computes default JointLimits contactDistance in degrees for narrow degree ranges", function () {
    const limits = new JointLimits();
    limits.min = -4;
    limits.max = 4;
    expect(limits.contactDistance).toBeCloseTo(0.49 * 8, 6);
    limits.min = 10;
    expect(limits.max).toBe(4);
    expect(limits.contactDistance).toBe(0);
    limits.min = -4;

    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(HingeJoint);
    joint.limits = limits;
    joint.useLimits = true;
    box.getComponent(RigidBody).applyTorque(new Vector3(100, 0, 0));
    engine.sceneManager.activeScene.physics._update(1);
    expect(Math.abs(joint.angle)).toBeLessThanOrEqual(4.5);
  });

  it("reports zero angle and velocity while disabled", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(HingeJoint);
    joint.motor = new JointMotor();
    joint.motor.targetVelocity = 4;
    joint.useMotor = true;
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(joint.angle).toBeGreaterThan(0);
    expect(joint.velocity).toBeGreaterThan(0);
    joint.enabled = false;
    expect(joint.angle).toBe(0);
    expect(joint.velocity).toBe(0);

    const clone = box.clone();
    const clonedJoint = clone.getComponent(HingeJoint);
    expect(clonedJoint.angle).toBe(0);
    expect(clonedJoint.velocity).toBe(0);
    clone.destroy();
  });

  it("initializes motor and limits to null and allows clearing them back to null", function () {
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(HingeJoint);
    expect(joint.motor).toBeNull();
    expect(joint.limits).toBeNull();

    const motor = new JointMotor();
    const limits = new JointLimits();
    joint.motor = motor;
    joint.limits = limits;
    expect(joint.motor).toBe(motor);
    expect(joint.limits).toBe(limits);

    joint.motor = null;
    joint.limits = null;
    expect(joint.motor).toBeNull();
    expect(joint.limits).toBeNull();
    expect(() => {
      motor.targetVelocity = 5;
      limits.max = 30;
    }).not.toThrow();
  });

  it("detaches a cloned hinge from motor and limit settings supplied by its constructor", () => {
    class DoorHinge extends HingeJoint {
      constructor(entity: Entity) {
        super(entity);
        this.motor = new JointMotor();
        this.limits = new JointLimits();
        this.useMotor = true;
        this.useLimits = true;
      }
    }
    const door = rootEntity.createChild();
    door.addComponent(DoorHinge);
    const clone = door.clone();
    rootEntity.addChild(clone);
    const hinge = clone.getComponent(DoorHinge)!;
    const motor = hinge.motor!;
    const limits = hinge.limits!;
    const body = clone.getComponent(RigidBody)!;

    body.sleep();
    motor.targetVelocity = 1;
    expect(body.isSleeping()).toBe(false);
    body.sleep();
    limits.max = 15;
    expect(body.isSleeping()).toBe(false);

    hinge.motor = null;
    hinge.limits = null;
    body.sleep();
    motor.targetVelocity = 5;
    expect(body.isSleeping()).toBe(true);
    limits.max = 30;
    expect(body.isSleeping()).toBe(true);
  });

  it("disables the drive and limits by the next step when their settings are cleared", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);

    const motorBox = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const motorBody = motorBox.getComponent(RigidBody)!;
    motorBody.angularDamping = 0;
    const motorJoint = motorBox.addComponent(HingeJoint);
    const motor = new JointMotor();
    motor.targetVelocity = 6;
    motor.forceLimit = 500;
    motorJoint.motor = motor;
    motorJoint.useMotor = true;

    engine.sceneManager.activeScene.physics._update(0.2);
    expect(motorJoint.velocity).toBeGreaterThan(3);

    motorJoint.motor = null;
    motorBody.angularVelocity.set(0, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(Math.abs(motorJoint.velocity)).toBeLessThan(0.05);

    motorJoint.enabled = false;
    motorJoint.enabled = true;
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(Math.abs(motorJoint.velocity)).toBeLessThan(0.05);

    motorJoint.motor = motor;
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(motorJoint.velocity).toBeGreaterThan(3);

    const limitBox = addBox(new Vector3(1, 1, 1), new Vector3(4, 5, 0));
    const limitBody = limitBox.getComponent(RigidBody)!;
    const limitJoint = limitBox.addComponent(HingeJoint);
    const limits = new JointLimits();
    limits.min = -10;
    limits.max = 10;
    limitJoint.limits = limits;
    limitJoint.useLimits = true;
    limitBody.applyTorque(new Vector3(50, 0, 0));
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(Math.abs(limitJoint.angle)).toBeLessThanOrEqual(11);

    // Clearing limits to null while useLimits=true lets the body spin past the former limit
    limitJoint.limits = null;
    limitBody.applyTorque(new Vector3(80, 0, 0));
    engine.sceneManager.activeScene.physics._update(0.5);
    expect(Math.abs(limitJoint.angle)).toBeGreaterThan(20);
  });

  it("batches motor edits until simulation and respects a subsequent sleep", () => {
    const box = addBox(new Vector3(1, 1, 1), new Vector3());
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(HingeJoint);
    const motor = new JointMotor();
    joint.motor = motor;
    joint.useMotor = true;
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    const native = joint["_nativeJoint"]!;
    const velocity = vi.spyOn(native, "setDriveVelocity");
    const force = vi.spyOn(native, "setDriveForceLimit");
    const ratio = vi.spyOn(native, "setDriveGearRatio");
    const spin = vi.spyOn(native, "setDriveFreeSpin");

    motor.targetVelocity = 1;
    physics.raycast(new Ray(new Vector3(0, 2, 0), new Vector3(0, -1, 0)));
    expect(velocity).not.toHaveBeenCalled();
    motor.targetVelocity = 2;
    motor.targetVelocity = 3;
    expect(motor.targetVelocity).toBe(3);
    body.sleep();
    physics._update(physics.fixedTimeStep);
    expect(body.isSleeping()).toBe(true);
    expect(velocity).toHaveBeenCalledExactlyOnceWith(3);
    expect(force).not.toHaveBeenCalled();
    expect(ratio).not.toHaveBeenCalled();
    expect(spin).not.toHaveBeenCalled();

    motor.forceLimit = 10;
    motor.gearRatio = 2;
    motor.freeSpin = true;
    physics._update(physics.fixedTimeStep);
    expect(velocity).toHaveBeenCalledTimes(1);
    expect(force).toHaveBeenCalledExactlyOnceWith(10);
    expect(ratio).toHaveBeenCalledExactlyOnceWith(2);
    expect(spin).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("applies edits from each physics callback to that step, including after a rebind", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(HingeJoint);
    const motor = new JointMotor();
    joint.motor = motor;
    joint.useMotor = true;
    const velocities: number[] = [];
    owner.addComponent(
      class extends Script {
        override onPhysicsUpdate(): void {
          velocities.push(joint.velocity);
          motor.targetVelocity = 2 * velocities.length;
        }
      }
    );
    engine.update();
    velocities.length = 0;
    const target = rootEntity.createChild().addComponent(RigidBody);
    target.isKinematic = true;
    motor.targetVelocity = 1;
    joint.connectedBody = target;
    physics._update(physics.fixedTimeStep * 2);
    expect(velocities).toHaveLength(2);
    expect(velocities[1]).toBeCloseTo(2);
    expect(joint.velocity).toBeCloseTo(4);
  });

  it("uses the final motor binding and skips limits removed before the step", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const joint = rootEntity.createChild().addComponent(HingeJoint);
    const oldMotor = new JointMotor();
    joint.motor = oldMotor;
    joint.useMotor = true;
    joint.limits = new JointLimits();
    joint.useLimits = true;
    physics._update(physics.fixedTimeStep);

    const native = joint["_nativeJoint"]!;
    const velocity = vi.spyOn(native, "setDriveVelocity");
    const limit = vi.spyOn(native, "setHardLimit");
    oldMotor.targetVelocity = 1;
    joint.motor = new JointMotor();
    joint.motor.targetVelocity = 3;
    joint.limits.max = 20;
    joint.limits = null;
    physics._update(physics.fixedTimeStep);
    expect(velocity).toHaveBeenCalledExactlyOnceWith(3);
    expect(limit).not.toHaveBeenCalled();
    expect(joint.velocity).toBeCloseTo(3);

    const body = joint.entity.getComponent(RigidBody)!;
    body.sleep();
    oldMotor.targetVelocity = 5;
    expect(body.isSleeping()).toBe(true);
  });

  it("keeps a hinge asleep when only the contact distance mode changes", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const joint = rootEntity.createChild().addComponent(HingeJoint);
    const body = joint.entity.getComponent(RigidBody)!;
    const limits = new JointLimits();
    limits.max = 30;
    joint.limits = limits;
    joint.useLimits = true;
    physics._update(physics.fixedTimeStep);
    body.sleep();

    const distance = limits.contactDistance;
    limits.automaticContactDistance = false;
    limits.automaticContactDistance = true;
    limits.contactDistance = distance;
    expect(limits.automaticContactDistance).toBe(false);
    expect(body.isSleeping()).toBe(true);

    limits.contactDistance = 1;
    expect(body.isSleeping()).toBe(false);
  });

  it("wakes only hinges using the edited limits and applies stored values on a mode switch", () => {
    const physics = engine.sceneManager.activeScene.physics;
    const limits = new JointLimits();
    limits.min = -25;
    limits.max = 25;
    const initiallyHard = addBox(new Vector3(1, 1, 1), new Vector3()).addComponent(HingeJoint);
    const initiallySoft = addBox(new Vector3(1, 1, 1), new Vector3(4, 0, 0)).addComponent(HingeJoint);
    initiallySoft.useSpring = true;
    initiallyHard.limits = initiallySoft.limits = limits;
    initiallyHard.useLimits = initiallySoft.useLimits = true;
    physics._update(physics.fixedTimeStep);
    const hardBody = initiallyHard.entity.getComponent(RigidBody)!;
    const softBody = initiallySoft.entity.getComponent(RigidBody)!;
    hardBody.sleep();
    softBody.sleep();

    limits.stiffness = 3;
    expect(hardBody.isSleeping()).toBe(true);
    expect(softBody.isSleeping()).toBe(false);
    softBody.sleep();
    limits.damping = 1;
    expect(hardBody.isSleeping()).toBe(true);
    expect(softBody.isSleeping()).toBe(false);
    softBody.sleep();
    limits.contactDistance = 2;
    expect(hardBody.isSleeping()).toBe(false);
    expect(softBody.isSleeping()).toBe(true);

    physics._update(physics.fixedTimeStep);
    const setSoft = vi.spyOn(initiallyHard["_nativeJoint"]!, "setSoftLimit");
    const setHard = vi.spyOn(initiallySoft["_nativeJoint"]!, "setHardLimit");
    initiallyHard.useSpring = true;
    initiallySoft.useSpring = false;
    physics._update(physics.fixedTimeStep);
    expect(setSoft).toHaveBeenCalledExactlyOnceWith(-25, 25, 3, 1);
    expect(setHard).toHaveBeenCalledExactlyOnceWith(-25, 25, 2);

    limits.min = -30;
    limits.max = 30;
    physics._update(physics.fixedTimeStep);
    expect(setSoft).toHaveBeenCalledTimes(2);
    expect(setHard).toHaveBeenCalledTimes(2);
    expect(setSoft).toHaveBeenLastCalledWith(-30, 30, 3, 1);
    expect(setHard).toHaveBeenLastCalledWith(-30, 30, 2);

    limits.automaticContactDistance = true;
    physics._update(physics.fixedTimeStep);
    expect(setHard).toHaveBeenLastCalledWith(-30, 30, MathUtil.radianToDegree(0.1));
    expect(setSoft).toHaveBeenCalledTimes(2);
  });

  it("wakes sleeping bodies when active HingeJoint constraint parameters change", function () {
    engine.sceneManager.activeScene.physics.gravity.set(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(HingeJoint);
    const nativeJoint = joint["_nativeJoint"]!;
    const setDriveEnabled = vi.spyOn(nativeJoint, "setDriveEnabled");
    const setDriveVelocity = vi.spyOn(nativeJoint, "setDriveVelocity");
    const setLimitEnabled = vi.spyOn(nativeJoint, "setLimitEnabled");
    const setHardLimit = vi.spyOn(nativeJoint, "setHardLimit");
    const setSoftLimit = vi.spyOn(nativeJoint, "setSoftLimit");

    body.sleep();
    joint.useMotor = true;
    joint.useMotor = false;
    const motor = new JointMotor();
    joint.motor = motor;
    motor.targetVelocity = 5;
    motor.forceLimit = 500;
    expect(setDriveEnabled).not.toHaveBeenCalled();
    expect(setDriveVelocity).not.toHaveBeenCalled();
    expect(body.isSleeping()).toBe(true);

    // Enabling useMotor on a sleeping body wakes it and spins it without manual wakeUp()
    joint.useMotor = true;
    expect(body.isSleeping()).toBe(false);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(setDriveEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(setDriveVelocity).toHaveBeenCalledExactlyOnceWith(5);
    expect(joint.velocity).toBeGreaterThan(2);

    body.sleep();
    expect(body.isSleeping()).toBe(true);
    motor.targetVelocity = 3;
    expect(body.isSleeping()).toBe(false);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(joint.velocity).toBeCloseTo(3, 3);

    body.sleep();
    joint.useMotor = false;
    expect(body.isSleeping()).toBe(false);
    body.angularVelocity.set(0, 0, 0);
    body.sleep();
    expect(body.isSleeping()).toBe(true);

    const limits = new JointLimits();
    limits.min = 20;
    limits.max = 40;
    joint.useLimits = true;
    joint.useLimits = false;
    joint.limits = limits;
    joint.useSpring = true;
    limits.min = 15;
    expect(setLimitEnabled).not.toHaveBeenCalled();
    expect(setHardLimit).not.toHaveBeenCalled();
    expect(setSoftLimit).not.toHaveBeenCalled();
    expect(body.isSleeping()).toBe(true);

    joint.useSpring = false;
    joint.useLimits = true;
    expect(body.isSleeping()).toBe(false);
    const physics = engine.sceneManager.activeScene.physics;
    physics._update(physics.fixedTimeStep);
    expect(setLimitEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(setHardLimit).toHaveBeenCalledExactlyOnceWith(15, 40, limits.contactDistance);

    body.sleep();
    limits.min = 25;
    expect(body.isSleeping()).toBe(false);

    body.sleep();
    joint.useSpring = true;
    expect(body.isSleeping()).toBe(false);

    const setAxis = vi.spyOn(joint["_nativeJoint"]!, "setAxis");
    body.sleep();
    joint.axis.x = 0;
    expect(body.isSleeping()).toBe(true);
    joint.axis.y = 1;
    expect(body.isSleeping()).toBe(false);
    body.sleep();
    joint.axis.y = 2;
    expect(body.isSleeping()).toBe(true);
    expect(setAxis).toHaveBeenCalledTimes(1);
    joint.axis.y = -2;
    expect(body.isSleeping()).toBe(false);
    expect(setAxis).toHaveBeenCalledTimes(2);
    setAxis.mockRestore();
  });

  it("rejects non-finite axis edits, uses local +X for zero axis, and reapplies the authored direction on reactivation", function () {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const joint = box.addComponent(HingeJoint);
    const body = box.getComponent(RigidBody)!;
    const motor = new JointMotor();
    motor.targetVelocity = 180;
    motor.forceLimit = 500;
    joint.motor = motor;
    joint.useMotor = true;

    const axis = joint.axis.set(0, 2, 0);
    const setAxis = vi.spyOn(joint["_nativeJoint"]!, "setAxis");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    joint.axis = new Vector3(NaN, 2, 0);
    joint.axis = new Vector3(Infinity, 2, 0);
    axis.x = NaN;
    expect(error).toHaveBeenCalledTimes(3);
    error.mockRestore();
    expect(setAxis).not.toHaveBeenCalled();
    setAxis.mockRestore();

    axis.set(0, 0, 0);
    physics._update(physics.fixedTimeStep);
    expect(Math.abs(body.angularVelocity.x)).toBeGreaterThan(1);
    expect(body.angularVelocity.y).toBeCloseTo(0);

    box.transform.setRotation(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    axis.set(0, 2, 0);
    joint.enabled = false;
    joint.enabled = true;
    physics._update(physics.fixedTimeStep);
    expect(body.angularVelocity.x).toBeCloseTo(0);
    expect(Math.abs(body.angularVelocity.y)).toBeGreaterThan(1);
  });

  it("starts at rest with a rotated connected body and a defaulted local axis", () => {
    const anchor = addBox(new Vector3(1, 1, 1), new Vector3(5, 8, 0));
    anchor.transform.setRotation(0, 90, 0);
    anchor.getComponent(RigidBody)!.isKinematic = true;

    const child = addBox(new Vector3(1, 1, 1), new Vector3(5, 5, 0));
    child.isActive = false;
    const childJoint = child.addComponent(HingeJoint);
    childJoint.axis.set(0, MathUtil.zeroTolerance, 0);
    childJoint.connectedBody = anchor.getComponent(RigidBody)!;
    child.isActive = true;
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(Math.abs(childJoint.angle)).toBeLessThan(1);
  });

  it("keeps hinge axis aligned on +Y when axis changes after a rejected anchor edit", () => {
    const physics = engine.sceneManager.activeScene.physics;
    physics.gravity.set(0, 0, 0);
    const box = addBox(new Vector3(1, 1, 1), new Vector3(0, 5, 0));
    const body = box.getComponent(RigidBody)!;
    const joint = box.addComponent(HingeJoint);
    joint.anchor.set(1, 0, 0);
    expect(joint.connectedAnchor).toMatchObject({ x: 1, y: 5, z: 0 });

    joint.anchor = new Vector3(NaN, 0, 0);
    expect(joint.anchor.x).toBeNaN();
    expect(joint.connectedAnchor).toMatchObject({ x: 1, y: 5, z: 0 });

    joint.axis = new Vector3(0, 1, 0);
    physics._update(physics.fixedTimeStep);
    expect(Math.abs(joint.angle)).toBeLessThan(0.01);
    expect(Vector3.distance(box.transform.rotation, Vector3._zero)).toBeLessThan(0.01);

    const motor = new JointMotor();
    motor.targetVelocity = 180;
    motor.forceLimit = 500;
    joint.motor = motor;
    joint.useMotor = true;
    physics._update(physics.fixedTimeStep);
    expect(Math.abs(body.angularVelocity.y)).toBeGreaterThan(1);
    expect(body.angularVelocity.x).toBeCloseTo(0);
    expect(body.angularVelocity.z).toBeCloseTo(0);

    joint.anchor.set(2, 0, 0);
    expect(joint.connectedAnchor.x).not.toBeNaN();
    expect(Math.abs(joint.connectedAnchor.x - 1)).toBeGreaterThan(0.5);
    physics._update(physics.fixedTimeStep);
    expect(Math.abs(body.angularVelocity.y)).toBeGreaterThan(1);
    expect(body.angularVelocity.x).toBeCloseTo(0);
    expect(body.angularVelocity.z).toBeCloseTo(0);
  });
});
