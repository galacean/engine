import { createPhysics } from "../../utils/physics";
import {
  FixedJoint,
  HingeJoint,
  Entity,
  DynamicCollider,
  StaticCollider,
  Script,
  BoxColliderShape,
  Engine
} from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { Vector3 } from "@galacean/engine-math";
import { vi, describe, beforeAll, beforeEach, afterEach, expect, it } from "vitest";

describe("Joint", function () {
  let rootEntity: Entity;
  let engine: Engine;

  function addBox(cubeSize: Vector3, type: typeof DynamicCollider | typeof StaticCollider, pos: Vector3) {
    const boxEntity = rootEntity.createChild("BoxEntity");
    boxEntity.transform.setPosition(pos.x, pos.y, pos.z);

    const physicsBox = new BoxColliderShape();
    physicsBox.getInstanceMaterial().dynamicFriction = 0;
    physicsBox.getInstanceMaterial().staticFriction = 0;
    physicsBox.size = cubeSize;
    const boxCollider = boxEntity.addComponent(type);
    boxCollider.addShape(physicsBox);
    return boxEntity;
  }

  function formatValue(value: number) {
    return Math.round(value * 100000) / 100000;
  }

  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });

    rootEntity = engine.sceneManager.activeScene.createRootEntity("root");
  });

  beforeEach(function () {
    rootEntity.clearChildren();
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -9.81, 0);
  });

  afterEach(() => vi.restoreAllMocks());

  it("preserves the live connection on a failed rebind and allows a manual retry", () => {
    const owner = rootEntity.createChild();
    owner.transform.setPosition(1, 2, 0);
    const original = rootEntity.createChild().addComponent(DynamicCollider);
    original.isKinematic = true;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedCollider = original;

    const parent = rootEntity.createChild();
    parent.transform.setRotation(0, 0, 30);
    parent.transform.setScale(0, 1, 1);
    const middle = parent.createChild();
    middle.transform.setRotation(0, 0, 35);
    const target = middle.createChild();
    target.transform.setRotation(0, 0, -35);
    const flat = target.addComponent(DynamicCollider);
    flat.isKinematic = true;
    expect(() => (joint.connectedCollider = flat)).toThrow(/invertible connected Transform/);
    expect(joint.connectedCollider).toBe(original);
    expect(joint.connectedAnchor).toMatchObject({ x: 1, y: 2, z: 0 });
    original.entity.transform.setPosition(3, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(4, 3);

    joint.automaticConnectedAnchor = false;
    joint.connectedAnchor.set(0, 0, 0);
    joint.connectedCollider = flat;
    expect(() => (joint.automaticConnectedAnchor = true)).toThrow(/invertible connected Transform/);
    expect(joint.automaticConnectedAnchor).toBe(false);
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });
    joint.connectedAnchor.z = 2;
    parent.transform.setPosition(8, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(8, 3);
    expect(owner.transform.worldPosition.z).toBeCloseTo(2, 3);
  });

  it("accepts coincident anchors under zero scale and keeps captured anchors through scale changes", () => {
    const target = rootEntity.createChild();
    const body = target.addComponent(DynamicCollider);
    body.isKinematic = true;
    target.transform.setScale(0, 0, 0);
    const owner = rootEntity.createChild();
    const joint = owner.addComponent(FixedJoint);
    joint.connectedCollider = body;
    expect(joint.connectedAnchor).toMatchObject({ x: 0, y: 0, z: 0 });

    target.transform.setScale(-1e-7, 1, 1);
    owner.transform.setPosition(-4e-7, 0, 0);
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor.x).toBeCloseTo(4, 4);
    target.transform.setScale(0, 1, 1);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(joint.connectedAnchor.x).toBeCloseTo(4, 4);
    target.transform.setScale(2, 1, 1);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(8, 3);
  });

  it("continues entity activation and teardown after skipping a singular joint", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = rootEntity.createChild();
    owner.transform.setPosition(0, 3, 0);
    const target = rootEntity.createChild();
    const body = target.addComponent(DynamicCollider);
    body.isKinematic = true;
    const joint = owner.addComponent(FixedJoint);
    joint.connectedCollider = body;
    owner.isActive = false;
    let enabled = false;
    owner.addComponent(
      class extends Script {
        override onEnable(): void {
          enabled = true;
        }
      }
    );
    target.transform.setScale(0, 1, 1);
    owner.isActive = true;
    expect(enabled).toBe(true);
    expect(joint.automaticConnectedAnchor).toBe(true);
    expect(() => (joint.automaticConnectedAnchor = true)).toThrow(/invertible connected Transform/);
    target.transform.setPosition(5, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(0, 3);
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/invertible connected Transform/));
    owner.isActive = false;
    owner.isActive = true;
    expect(report).toHaveBeenCalledTimes(2);
    target.transform.setScale(1, 1, 1);
    joint.automaticConnectedAnchor = true;
    target.transform.setPosition(7, 0, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.x).toBeCloseTo(2, 3);
    owner.isActive = false;
    owner.destroy();
    expect(owner.destroyed).toBe(true);
  });

  it("recovers from a singular capture during joint activation", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = rootEntity.createChild();
    owner.transform.setPosition(0, 3, 0);
    const target = rootEntity.createChild();
    const body = target.addComponent(DynamicCollider);
    body.isKinematic = true;
    const joint = owner.addComponent(HingeJoint);
    joint.connectedCollider = body;
    joint.enabled = false;
    target.transform.setScale(0, 1, 1);
    // The target point is reachable, but its local coordinates are not unique.
    joint.enabled = true;
    joint.automaticConnectedAnchor = false;
    joint.connectedAnchor.set(0, 1, 0);
    engine.sceneManager.activeScene.physics._update(0.2);
    expect(owner.transform.worldPosition.y).toBeCloseTo(1, 3);
  });

  it("connected to null", function () {
    const box = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 0, 0));

    const joint = box.addComponent(FixedJoint);

    joint.automaticConnectedAnchor = false;
    joint.connectedAnchor = new Vector3(1, 4, 1);
    expect(joint.anchor).deep.include({ x: 0, y: 0, z: 0 });

    expect(joint.connectedAnchor).deep.include({ x: 1, y: 4, z: 1 });
    expect(joint.connectedCollider).eq(null);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box.transform.position).deep.include({ x: 1, y: 4, z: 1 });

    joint.anchor = new Vector3(0, -0.5, 0);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box.transform.position).deep.include({ x: 1, y: 4.5, z: 1 });
  });

  it("connected to another collider", function () {
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(1, 0, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(3, 3, 3));

    const box2Collider = box2.getComponent(DynamicCollider);
    box2Collider.isKinematic = true;

    const joint = box1.addComponent(FixedJoint);
    joint.automaticConnectedAnchor = false;
    joint.connectedCollider = box2.getComponent(DynamicCollider);
    joint.anchor = new Vector3(0, 0.5, 0);
    joint.connectedAnchor = new Vector3(0, -0.5, 0);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box1.transform.position).deep.include({ x: 3, y: 2, z: 3 });

    joint.anchor = new Vector3(0, 1, 0);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(box1.transform.position).deep.include({ x: 3, y: 1.5, z: 3 });
  });

  it("automaticConnectedAnchor", function () {
    const consoleWarnSpy = vi.spyOn(console, "warn");
    const box = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(4, 4, 4));

    // No connectedCollider
    const joint = box.addComponent(FixedJoint);
    joint.automaticConnectedAnchor = true;
    joint.connectedAnchor = new Vector3(1, 1, 1);
    expect(consoleWarnSpy).toBeCalledTimes(1);
    joint.connectedAnchor.y = 3;
    expect(consoleWarnSpy).toBeCalledTimes(2);
    joint.automaticConnectedAnchor = false;
    joint.automaticConnectedAnchor = true;
    expect(joint.connectedAnchor).deep.include({ x: 4, y: 4, z: 4 });

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 4, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    joint.anchor = new Vector3(0, -1, 0);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 3, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    // Has connectedCollider
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2Collider = box2.getComponent(DynamicCollider);
    box2Collider.isKinematic = true;
    joint.connectedCollider = box2Collider;

    expect(joint.connectedAnchor).deep.include({ x: 4, y: -2, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });

    // Change connectedCollider
    const box3 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 3, 0));
    const box3Collider = box3.getComponent(DynamicCollider);
    box3Collider.isKinematic = true;
    joint.connectedCollider = box3Collider;

    expect(joint.connectedAnchor).deep.include({ x: 4, y: 0, z: 4 });
    expect(box.transform.position).deep.include({ x: 4, y: 4, z: 4 });
  });

  it("rotated", function () {
    const box = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(4, 4, 4));
    box.transform.rotation = new Vector3(30, 45, 0);
    box.addComponent(FixedJoint);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.rotation.x)).eq(30);
    expect(formatValue(box.transform.rotation.y)).eq(45);
    expect(formatValue(box.transform.rotation.z)).eq(0);
  });

  it("rotated with connectedCollider", function () {
    const box = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(4, 4, 4));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(4, 4, 4));
    const connectedCollider = box2.getComponent(DynamicCollider);
    box.getComponent(DynamicCollider).useGravity = false;
    connectedCollider.useGravity = false;
    box.transform.rotation = new Vector3(30, 45, 0);
    box2.transform.rotation = new Vector3(20, 45, 50);
    const joint = box.addComponent(FixedJoint);
    joint.connectedCollider = connectedCollider;
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(formatValue(box.transform.rotation.x)).eq(30);
    expect(formatValue(box.transform.rotation.y)).eq(45);
    expect(formatValue(box.transform.rotation.z)).eq(0);
    expect(formatValue(box2.transform.rotation.x)).eq(20);
    expect(formatValue(box2.transform.rotation.y)).eq(45);
    expect(formatValue(box2.transform.rotation.z)).eq(50);
  });

  it("massScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 1, 0));
    const box1Collider = box1.getComponent(DynamicCollider);
    const box2Collider = box2.getComponent(DynamicCollider);
    box1Collider.isKinematic = true;
    const fixedJoint = box2.addComponent(FixedJoint);
    fixedJoint.connectedCollider = box1.getComponent(DynamicCollider);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;

    fixedJoint.massScale = 10;
    expect(fixedJoint.massScale).eq(10);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.massScale = 10.01;
    expect(fixedJoint.massScale).eq(10.01);
    box2Collider.wakeUp();
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it("connectedMassScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 1, 0));
    const box1Collider = box1.getComponent(DynamicCollider);
    const box2Collider = box2.getComponent(DynamicCollider);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedCollider = box2.getComponent(DynamicCollider);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;

    fixedJoint.connectedMassScale = 10;
    expect(fixedJoint.connectedMassScale).eq(10);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.connectedMassScale = 10.01;
    expect(fixedJoint.connectedMassScale).eq(10.01);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it("inertiaScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 1, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(1, 1, 0));
    const fixedJoint = box2.addComponent(FixedJoint);
    const box2Collider = box2.getComponent(DynamicCollider);
    const box1Collider = (fixedJoint.connectedCollider = box1.getComponent(DynamicCollider));
    box1Collider.automaticInertiaTensor = false;
    box2Collider.automaticInertiaTensor = false;
    box1Collider.mass = 0.00001;
    box1Collider.inertiaTensor = new Vector3(1, 1, 1);
    box2Collider.inertiaTensor = new Vector3(1, 1, 1);
    fixedJoint.automaticConnectedAnchor = true;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).eq(477.06462);

    box2.transform.rotation = new Vector3(0, 0, 0);
    box1Collider.angularVelocity = new Vector3(0, 0, 0);
    box2Collider.angularVelocity = new Vector3(0, 0, 0);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(0, 0.01);

    box2Collider.inertiaTensor.y *= 10;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(86.74174, 0.01);

    box2.transform.rotation = new Vector3(0, 0, 0);
    box2Collider.inertiaTensor.y = 1;
    box1Collider.angularVelocity = new Vector3(0, 0, 0);
    box2Collider.angularVelocity = new Vector3(0, 0, 0);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(0, 0.01);

    fixedJoint.inertiaScale = 10;
    expect(fixedJoint.inertiaScale).eq(10);
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(86.74174, 0.01);
  });

  it("connectedInertiaScale", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 1, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(1, 1, 0));
    const fixedJoint = box1.addComponent(FixedJoint);
    const box1Collider = box1.getComponent(DynamicCollider);
    const box2Collider = (fixedJoint.connectedCollider = box2.getComponent(DynamicCollider));
    box1Collider.automaticInertiaTensor = false;
    box2Collider.automaticInertiaTensor = false;
    box1Collider.mass = 0.00001;
    box1Collider.inertiaTensor = new Vector3(1, 1, 1);
    box2Collider.inertiaTensor = new Vector3(1, 1, 1);
    fixedJoint.automaticConnectedAnchor = true;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).eq(477.06451);

    box2.transform.rotation = new Vector3(0, 0, 0);
    box1Collider.angularVelocity = new Vector3(0, 0, 0);
    box2Collider.angularVelocity = new Vector3(0, 0, 0);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(0, 0.01);

    box2Collider.inertiaTensor.y *= 10;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(86.74174, 0.01);

    box2.transform.rotation = new Vector3(0, 0, 0);
    box2Collider.inertiaTensor.y = 1;
    box1Collider.angularVelocity = new Vector3(0, 0, 0);
    box2Collider.angularVelocity = new Vector3(0, 0, 0);
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(0, 0.01);

    fixedJoint.connectedInertiaScale = 10;
    expect(fixedJoint.connectedInertiaScale).eq(10);
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1 / 60);
    expect(formatValue(box2Collider.angularVelocity.y)).closeTo(86.74174, 0.01);
  });

  it("breakForce", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 2, 0));
    const box1Collider = box1.getComponent(DynamicCollider);
    const box2Collider = box2.getComponent(DynamicCollider);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedCollider = box2.getComponent(DynamicCollider);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 10;
    expect(fixedJoint.breakForce).eq(10);

    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);

    fixedJoint.breakForce = 0.9;
    box2Collider.wakeUp();
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).lessThan(0);
  });

  it("breakTorque", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 1, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(1, 1, 0));
    const fixedJoint = box1.addComponent(FixedJoint);
    const box2Collider = box2.getComponent(DynamicCollider);
    fixedJoint.connectedCollider = box2.getComponent(DynamicCollider);
    fixedJoint.automaticConnectedAnchor = true;
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(10);
    expect(Math.abs(box1.transform.position.z)).lessThan(1);

    fixedJoint.breakTorque = 1;
    expect(fixedJoint.breakTorque).eq(1);
    box2Collider.applyTorque(new Vector3(0, 1000, 0));
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(10);
    expect(Math.abs(box1.transform.position.z)).greaterThan(1);
  });

  it("clone", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, -1, 0);
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 2, 0));
    const box1Collider = box1.getComponent(DynamicCollider);
    const box2Collider = box2.getComponent(DynamicCollider);
    box1Collider.isKinematic = true;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.connectedCollider = box2Collider;
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.breakForce = 1;

    const newBox1 = box1.clone();
    rootEntity.addChild(newBox1);
    box1.isActive = false;
    // @ts-ignore
    engine.sceneManager.activeScene.physics._update(1);
    expect(box2Collider.linearVelocity.y).eq(0);
  });

  it("inActive modification", function () {
    const box1 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 5, 0));
    const box2 = addBox(new Vector3(1, 1, 1), DynamicCollider, new Vector3(0, 2, 0));

    box1.isActive = false;
    const fixedJoint = box1.addComponent(FixedJoint);
    fixedJoint.automaticConnectedAnchor = true;
    fixedJoint.automaticConnectedAnchor = false;
    fixedJoint.connectedCollider = null;
    fixedJoint.connectedCollider = box2.getComponent(DynamicCollider);
    fixedJoint.anchor = new Vector3(0, 3, 0);
    fixedJoint.connectedAnchor = new Vector3(0, 3, 0);
    fixedJoint.massScale = 3;
    fixedJoint.inertiaScale = 3;
    fixedJoint.connectedMassScale = 3;
    fixedJoint.connectedInertiaScale = 3;
    fixedJoint.breakForce = 3;
    fixedJoint.breakTorque = 3;
    fixedJoint.destroy();
  });
});
