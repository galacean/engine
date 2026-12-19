import { WebGLEngine } from "@galacean/engine";
import {
  BoxCollider,
  CharacterController,
  Entity,
  FixedJoint,
  HingeJoint,
  Rigidbody,
  SpringJoint
} from "@galacean/engine-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPhysics } from "../../utils/physics";

describe("Joint self body binding", () => {
  let engine: WebGLEngine;
  let root: Entity;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
  });

  beforeEach(() => {
    root = engine.sceneManager.activeScene.createRootEntity("joint binding");
  });

  afterEach(() => root.destroy());
  afterAll(() => engine.destroy());

  function simulate(steps: number): void {
    const physics = engine.sceneManager.activeScene.physics;
    for (let i = 0; i < steps; i++) {
      physics._update(physics.fixedTimeStep);
    }
  }

  describe.each([FixedJoint, HingeJoint, SpringJoint])("$name", (JointType) => {
    it.each(["bare", "rigidbody-first", "collider-first", "controller-first"] as const)(
      "constrains the Entity's Rigidbody when added %s",
      (order) => {
        const entity = root.createChild(order);
        entity.transform.setPosition(0, 5, 0);
        const existingBody = order === "rigidbody-first" ? entity.addComponent(Rigidbody) : null;
        if (order === "collider-first") {
          entity.addComponent(BoxCollider).center.set(0, 10, 0);
        } else if (order === "controller-first") {
          entity.addComponent(CharacterController).center.set(0, 10, 0);
        }

        const joint = entity.addComponent(JointType);
        const body = entity.getComponent(Rigidbody);
        expect(body).toBeTruthy();
        if (existingBody) expect(body).toBe(existingBody);
        entity.addComponent(BoxCollider);
        if (joint instanceof SpringJoint) {
          joint.tolerance = 0.01;
          joint.stiffness = 1e4;
          joint.damping = 32;
        }

        simulate(20);
        expect(entity.transform.worldPosition.y).toBeGreaterThan(4.9);
        expect(entity.transform.worldPosition.y).toBeLessThan(5.1);
        joint.enabled = false;
        simulate(20);
        expect(entity.transform.worldPosition.y).toBeLessThan(4.7);
      }
    );
  });

  it("follows the connected kinematic body with a FixedJoint", () => {
    const entity = root.createChild("self");
    entity.transform.setPosition(0, 5, 0);
    entity.addComponent(BoxCollider);
    const joint = entity.addComponent(FixedJoint);

    const peer = root.createChild("peer");
    const connectedBody = peer.addComponent(Rigidbody);
    connectedBody.isKinematic = true;
    peer.addComponent(BoxCollider);
    joint.connectedBody = connectedBody;
    simulate(2);

    peer.transform.setPosition(2, 0, 0);
    simulate(10);
    expect(entity.transform.worldPosition.x).toBeCloseTo(2, 2);
    expect(entity.transform.worldPosition.y).toBeCloseTo(5, 2);
  });
});
