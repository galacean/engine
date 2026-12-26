import { createPhysics } from "../../utils/physics";
import {
  BoxCollider,
  CapsuleCollider,
  Collision,
  ContactPoint,
  PhysicsMaterial,
  RigidBody,
  Entity,
  Engine,
  HitResult,
  Scene,
  Script
} from "@galacean/engine-core";
import { Ray, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { describe, beforeAll, afterAll, beforeEach, expect, it } from "vitest";

describe("Collision", function () {
  let rootEntity: Entity;
  let engine: Engine;
  let backend: ReturnType<typeof createPhysics>;

  function addBox(cubeSize: Vector3, type: typeof RigidBody | null, pos: Vector3) {
    const boxEntity = rootEntity.createChild("BoxEntity");
    boxEntity.transform.setPosition(pos.x, pos.y, pos.z);

    const physicsBox = boxEntity.addComponent(BoxCollider);
    const material = new PhysicsMaterial(engine);
    material.dynamicFriction = 0;
    material.staticFriction = 0;
    physicsBox.material = material;
    physicsBox.size = cubeSize;
    if (type) {
      boxEntity.addComponent(type);
    }
    return boxEntity;
  }

  function formatValue(value: number) {
    return Math.round(value * 100000) / 100000;
  }

  beforeAll(async function () {
    backend = createPhysics();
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

  it("clones script hit and contact data without sharing mutable results", () => {
    class Probe extends Script {
      hit = new HitResult();
      hits: HitResult[] = [];
      contacts: ContactPoint[] = [];

      override onCollisionEnter(collision: Collision): void {
        collision.getContacts(this.contacts);
      }
    }

    const physics = rootEntity.scene!.physics;
    const body = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3());
    const wall = addBox(new Vector3(1, 1, 1), null, new Vector3(0.3, 0, 0));
    const source = body.addComponent(Probe);
    const ray = new Ray(new Vector3(-3, 0, 0), new Vector3(1, 0, 0));
    physics.raycast(ray, source.hit);
    physics.raycastAll(ray, source.hits);
    physics._update(physics.fixedTimeStep);

    const clone = body.clone();
    const copy = clone.getComponent(Probe)!;
    expect(copy.hit.point).not.toBe(source.hit.point);
    expect(copy.hit.entity).toBe(clone);
    expect(copy.hit.collider).toBe(clone.getComponent(BoxCollider));
    expect(copy.hits.map((hit) => hit.entity)).to.have.members([clone, wall]);
    expect(copy.contacts[0].separation).toBe(source.contacts[0].separation);
    expect(copy.contacts[0].normal).not.toBe(source.contacts[0].normal);

    physics.raycast(ray, 0, copy.hit);
    physics.raycastAll(ray, 0, copy.hits);
    copy.contacts[0].normal.set(0, 0, 0);
    expect(source.hit.entity).toBe(body);
    expect(source.hits.map((hit) => hit.entity)).to.have.members([body, wall]);
    expect(source.contacts[0].normal.length()).toBeCloseTo(1);
    clone.destroy();
  });

  it.each([false, true])(
    "keeps borrowed contacts intact across other scenes and heap growth (contacts: %s)",
    (hasContacts) => {
      const outerScene = engine.sceneManager.activeScene;
      const innerScene = new Scene(engine);
      let ranInner = false;
      if (hasContacts) {
        engine.sceneManager.addScene(innerScene);
        const innerBody = innerScene.createRootEntity();
        innerBody.transform.setPosition(100, 100, 100);
        innerBody.addComponent(BoxCollider);
        innerBody.addComponent(RigidBody);
        innerBody.addComponent(
          class extends Script {
            override onCollisionEnter(): void {
              ranInner = true;
            }
          }
        );
        const innerBox = innerScene.createRootEntity();
        innerBox.transform.setPosition(100.3, 100, 100);
        innerBox.addComponent(BoxCollider);
      }
      const staticBox = addBox(new Vector3(1, 1, 1), null, new Vector3(0.3, 0, 0)).getComponent(BoxCollider);
      const body = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3());
      let ran = false;
      body.addComponent(
        class extends Script {
          override onCollisionEnter(collision: Collision): void {
            const count = collision.contactCount;
            const before: ContactPoint[] = [];
            expect(collision.getContacts(before)).toBe(count);
            const expected = before.map((contact) => ({
              position: contact.position.clone(),
              normal: contact.normal.clone(),
              impulse: contact.impulse.clone(),
              separation: contact.separation
            }));

            innerScene.physics._update(innerScene.physics.fixedTimeStep);
            if (hasContacts) {
              const wasm = backend._physX;
              const buffer = wasm.HEAPF32.buffer;
              const allocation = wasm._malloc(buffer.byteLength);
              if (allocation) wasm._free(allocation);
              expect(allocation).toBeGreaterThan(0);
              expect(wasm.HEAPF32.buffer === buffer).toBe(false);
            }
            expect(count).toBeGreaterThan(0);
            expect(collision.contactCount).toBe(count);
            expect(collision.otherCollider).toBe(staticBox);

            const after: ContactPoint[] = [];
            expect(collision.getContacts(after)).toBe(count);
            for (let i = 0; i < count; i++) {
              expect(after[i].position.x).toBeCloseTo(expected[i].position.x, 5);
              expect(after[i].position.y).toBeCloseTo(expected[i].position.y, 5);
              expect(after[i].position.z).toBeCloseTo(expected[i].position.z, 5);
              expect(after[i].normal.x).toBeCloseTo(expected[i].normal.x, 5);
              expect(after[i].normal.y).toBeCloseTo(expected[i].normal.y, 5);
              expect(after[i].normal.z).toBeCloseTo(expected[i].normal.z, 5);
              expect(after[i].impulse.x).toBeCloseTo(expected[i].impulse.x, 5);
              expect(after[i].impulse.y).toBeCloseTo(expected[i].impulse.y, 5);
              expect(after[i].impulse.z).toBeCloseTo(expected[i].impulse.z, 5);
              expect(after[i].separation).toBeCloseTo(expected[i].separation, 5);
            }
            ran = true;
          }
        }
      );

      try {
        outerScene.physics._update(outerScene.physics.fixedTimeStep);
        expect(ran).toBe(true);
        expect(ranInner).toBe(hasContacts);
      } finally {
        innerScene.destroy();
      }
    }
  );

  it("contacts on the moving body", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(-3, 0, 0));
    const box2 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(0, 0, 0));

    box1.transform.rotate(45, 45, 0);

    return new Promise<void>((done) => {
      box1.addComponent(
        class extends Script {
          onCollisionEnter(collision: Collision): void {
            expect(collision.otherCollider).toBe(box2.getComponent(BoxCollider));
            expect(collision.contactCount).toBe(3);
            expect(collision.selfCollider).toBe(this.entity.getComponent(BoxCollider));
            const contacts: ContactPoint[] = [];
            expect(collision.getContacts(contacts)).toBe(collision.contactCount);
            expect(contacts.length).toBe(3);
            expect(formatValue(contacts[0].position.x)).closeTo(-0.5, 0.1);
            expect(formatValue(contacts[0].separation)).toBe(-0.02022);
            expect(formatValue(contacts[0].normal.x)).toBe(-1);
            expect(formatValue(contacts[0].impulse.x)).toBe(-7.38326);

            done();
          }
        }
      );

      box1.getComponent(RigidBody).applyForce(new Vector3(1000, 0, 0));
      engine.sceneManager.activeScene.physics._update(1);
    });
  });

  it("contacts on the moving body created second", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box2 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(0, 0, 0));
    const box1 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(-3, 0, 0));

    box1.transform.rotate(45, 45, 0);

    return new Promise<void>((done) => {
      box1.addComponent(
        class extends Script {
          onCollisionEnter(collision: Collision): void {
            expect(collision.otherCollider).toBe(box2.getComponent(BoxCollider));
            expect(collision.contactCount).toBe(3);
            expect(collision.selfCollider).toBe(this.entity.getComponent(BoxCollider));
            const contacts: ContactPoint[] = [];
            expect(collision.getContacts(contacts)).toBe(collision.contactCount);
            expect(contacts.length).toBe(3);
            expect(formatValue(contacts[0].position.x)).closeTo(-0.5, 0.1);
            expect(formatValue(contacts[0].separation)).toBe(-0.02022);
            expect(formatValue(contacts[0].normal.x)).toBe(-1);
            expect(formatValue(contacts[0].impulse.x)).toBe(-7.38326);

            done();
          }
        }
      );

      box1.getComponent(RigidBody).applyForce(new Vector3(1000, 0, 0));
      engine.sceneManager.activeScene.physics._update(1);
    });
  });

  it("contacts on the stationary body", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box1 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(-3, 0, 0));
    const box2 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(0, 0, 0));

    box1.transform.rotate(45, 45, 0);

    return new Promise<void>((done) => {
      box2.addComponent(
        class extends Script {
          onCollisionEnter(collision: Collision): void {
            expect(collision.otherCollider).toBe(box1.getComponent(BoxCollider));
            expect(collision.contactCount).toBe(3);
            expect(collision.selfCollider).toBe(this.entity.getComponent(BoxCollider));
            const contacts: ContactPoint[] = [];
            expect(collision.getContacts(contacts)).toBe(collision.contactCount);
            expect(contacts.length).toBe(3);
            expect(formatValue(contacts[0].position.x)).closeTo(-0.5, 0.1);
            expect(formatValue(contacts[0].separation)).toBe(-0.02022);
            expect(formatValue(contacts[0].normal.x)).toBe(1);
            expect(formatValue(contacts[0].impulse.x)).toBe(7.38326);

            done();
          }
        }
      );

      box1.getComponent(RigidBody).applyForce(new Vector3(1000, 0, 0));
      engine.sceneManager.activeScene.physics._update(1);
    });
  });

  it("contacts on the stationary body created first", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const box2 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(0, 0, 0));
    const box1 = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(-3, 0, 0));

    box1.transform.rotate(45, 45, 0);

    return new Promise<void>((done) => {
      box2.addComponent(
        class extends Script {
          onCollisionEnter(collision: Collision): void {
            expect(collision.otherCollider).toBe(box1.getComponent(BoxCollider));
            expect(collision.contactCount).toBe(3);
            expect(collision.selfCollider).toBe(this.entity.getComponent(BoxCollider));
            const contacts: ContactPoint[] = [];
            expect(collision.getContacts(contacts)).toBe(collision.contactCount);
            expect(contacts.length).toBe(3);
            expect(formatValue(contacts[0].position.x)).closeTo(-0.5, 0.1);
            expect(formatValue(contacts[0].separation)).toBe(-0.02022);
            expect(formatValue(contacts[0].normal.x)).toBe(1);
            expect(formatValue(contacts[0].impulse.x)).toBe(7.38326);

            done();
          }
        }
      );

      box1.getComponent(RigidBody).applyForce(new Vector3(1000, 0, 0));
      engine.sceneManager.activeScene.physics._update(1);
    });
  });

  it("reports contact normal from the static collider toward the dynamic receiver", function () {
    engine.sceneManager.activeScene.physics.gravity = new Vector3(0, 0, 0);
    const dynamicBox = addBox(new Vector3(1, 1, 1), RigidBody, new Vector3(-3, 0, 0));
    const staticBox = addBox(new Vector3(1, 1, 1), null, new Vector3(0, 0, 0));

    return new Promise<void>((done) => {
      dynamicBox.addComponent(
        class extends Script {
          onCollisionEnter(collision: Collision): void {
            expect(collision.otherCollider).toBe(staticBox.getComponent(BoxCollider));
            expect(collision.selfCollider).toBe(this.entity.getComponent(BoxCollider));
            const contacts: ContactPoint[] = [];
            expect(collision.getContacts(contacts)).toBe(collision.contactCount);
            expect(contacts.length).toBeGreaterThan(0);
            expect(formatValue(contacts[0].normal.x)).toBe(-1);

            done();
          }
        }
      );

      dynamicBox.getComponent(RigidBody).applyForce(new Vector3(1000, 0, 0));
      engine.sceneManager.activeScene.physics._update(1);
    });
  });

  it.each([false, true])("updates a paused capsule with an unrelated overlap (active=%s)", (hasTriggerPair) => {
    const physics = engine.sceneManager.activeScene.physics;
    const phases: string[] = [];
    if (hasTriggerPair) {
      const trigger = rootEntity.createChild("trigger");
      trigger.transform.setPosition(10, 0, 0);
      trigger.addComponent(BoxCollider).isTrigger = true;
      trigger.addComponent(
        class extends Script {
          override onTriggerEnter(): void {
            phases.push("enter");
          }
          override onTriggerStay(): void {
            phases.push("stay");
          }
          override onTriggerExit(): void {
            phases.push("exit");
          }
        }
      );
      const body = rootEntity.createChild("body");
      body.transform.setPosition(10, 0, 0);
      body.addComponent(BoxCollider);
      body.addComponent(RigidBody);
    }
    physics._update(physics.fixedTimeStep);
    expect(phases).toEqual(hasTriggerPair ? ["enter"] : []);
    expect(engine.isPaused).toBe(true);

    const capsule = rootEntity.createChild("capsule").addComponent(CapsuleCollider);
    const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    const hit = new HitResult();
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(1);

    capsule.height = 1;
    expect(physics.raycast(ray, hit)).toBe(true);
    expect(hit.point.y).toBeCloseTo(0.5);

    capsule.radius = 0;
    expect(physics.raycast(ray)).toBe(false);
    physics._update(physics.fixedTimeStep);
    expect(phases).toEqual(hasTriggerPair ? ["enter", "stay"] : []);
  });
});
