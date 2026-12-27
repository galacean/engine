import { createPhysics, expectRejectedValues } from "../../utils/physics";
import { dynamicActorOptions } from "./fixtures/dynamicActorOptions";
import {
  BoxCollider,
  CapsuleCollider,
  CharacterController,
  Collider,
  Collision,
  RigidBody,
  Entity,
  HitResult,
  Layer,
  PhysicsScene,
  Scene,
  Script,
  SphereCollider
} from "@galacean/engine-core";
import { Ray, Vector3, Quaternion } from "@galacean/engine-math";
import { type IPhysicsScene, type ITriggerEvent } from "@galacean/engine-design";
import { WebGLEngine } from "@galacean/engine";
import { vi, describe, beforeAll, beforeEach, afterAll, expect, it, afterEach } from "vitest";

class CollisionTestScript extends Script {
  onCollisionEnter(collision: Collision): void {}

  onCollisionStay(collision: Collision): void {
    this.setEntityProperties(collision.selfCollider, collision.otherCollider);
  }

  onCollisionExit(collision: Collision): void {}

  onTriggerEnter(other: Collider, self: Collider): void {}

  onTriggerStay(other: Collider, self: Collider): void {
    this.setEntityProperties(self, other);
  }

  onTriggerExit(other: Collider, self: Collider): void {}

  setEntityProperties(self: Collider, other: Collider): void {
    for (const [collider, x] of [
      [other, -10],
      [self, 10]
    ] as const) {
      const body = collider.attachedBody;
      if (body?.isKinematic) body.move(new Vector3(x, 0, 0));
      else if (body) body.applyForce(new Vector3(x * 10, 0, 0));
      else collider.entity.transform.position = new Vector3(x, 0, 0);
    }
  }
}

class CollisionConsumerScript extends Script {
  onCollisionEnter(): void {}
}

class TriggerConsumerScript extends Script {
  onTriggerEnter(): void {}
}

function updatePhysics(physics: PhysicsScene): void {
  physics._update(2);
}

// Run deterministic physics time inside a real engine frame, including its deferred destruction phase.
function updateEnginePhysics(engine: WebGLEngine): void {
  const scene = engine.sceneManager.activeScene;
  const stepEntity = scene.createRootEntity("physics-step");
  stepEntity.addComponent(
    class extends Script {
      onUpdate(): void {
        scene.physics._update(1);
      }
    }
  );
  try {
    engine.update();
  } finally {
    stepEntity.destroy();
  }
}

function watchSetContactEventEnabled(physicsScene: PhysicsScene) {
  return vi.spyOn(physicsScene._nativePhysicsScene, "setContactEventEnabled");
}

function watchCollisionCallbacks(script: CollisionTestScript): void {
  vi.spyOn(script, "onCollisionEnter");
  vi.spyOn(script, "onCollisionStay");
  vi.spyOn(script, "onCollisionExit");
  vi.spyOn(script, "onTriggerEnter");
  vi.spyOn(script, "onTriggerStay");
  vi.spyOn(script, "onTriggerExit");
}

function createOverlap(root: Entity, x = 0) {
  const sensor = root.createChild("sensor");
  sensor.transform.setPosition(x, 0, 0);
  const trigger = sensor.addComponent(BoxCollider);
  trigger.isTrigger = true;
  const probe = root.createChild("probe");
  probe.transform.setPosition(x, 0, 0);
  probe.addComponent(RigidBody).isKinematic = true;
  return { sensor, trigger, probe, other: probe.addComponent(BoxCollider) };
}

function setColliderProps(entity: Entity, isDynamic: boolean, isTrigger: boolean, isKinematic: boolean): void {
  entity.getComponent(Collider)?.destroy();
  entity.getComponent(RigidBody)?.destroy();
  entity.transform.setPosition(0, 0, 0);
  entity.transform.setRotation(0, 0, 0);
  if (isDynamic) {
    entity.addComponent(RigidBody).isKinematic = isKinematic;
  }
  entity.addComponent(BoxCollider).isTrigger = isTrigger;
}

describe("Physics Test", () => {
  describe("PhysXPhysics", () => {
    let enginePhysX: WebGLEngine;
    let physicsScene: PhysicsScene;
    let physicsBackend: ReturnType<typeof createPhysics>;

    beforeAll(async () => {
      physicsBackend = createPhysics();
      enginePhysX = await WebGLEngine.create({
        canvas: document.createElement("canvas"),
        physics: physicsBackend
      });
      physicsScene = enginePhysX.sceneManager.activeScene.physics;
    });

    beforeEach(() => {
      physicsScene.gravity = new Vector3(0, -9.81, 0);
      physicsScene.fixedTimeStep = 1 / 60;
    });

    afterAll(() => enginePhysX.destroy());

    it("constructor", () => {
      expect(enginePhysX.sceneManager.scenes[0].physics.gravity.y).to.eq(-9.81);
      expect(enginePhysX.sceneManager.scenes[0].physics.fixedTimeStep).to.eq(1 / 60);
    });

    it("gravity", () => {
      enginePhysX.sceneManager.scenes[0].physics.gravity = new Vector3(-10, 100, 0);
      expect(enginePhysX.sceneManager.scenes[0].physics.gravity).to.be.deep.include({ x: -10, y: 100, z: 0 });
    });

    it("lifts a box that fell asleep on the floor when gravity reverses", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("reverse-gravity");
      try {
        const floor = root.createChild("floor");
        floor.transform.setPosition(0, -0.5, 0);
        floor.addComponent(BoxCollider).size.set(5, 1, 5);
        const box = root.createChild("box");
        box.transform.setPosition(0, 1.5, 0);
        box.addComponent(BoxCollider);
        const body = box.addComponent(RigidBody);

        updatePhysics(physicsScene);
        const restingHeight = box.transform.position.y;
        expect(restingHeight).toBeCloseTo(0.5, 2);
        expect(body.isSleeping()).toBe(true);

        physicsScene.gravity.y = 9.81;
        expect(body.isSleeping()).toBe(false);
        physicsScene._update(physicsScene.fixedTimeStep * 30);
        expect(box.transform.position.y).toBeGreaterThan(restingHeight);
      } finally {
        root.destroy();
      }
    });

    it("wakes only dynamic bodies using gravity when the Float32 gravity changes", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("gravity");
      try {
        const body = root.createChild().addComponent(RigidBody);
        const weightless = root.createChild().addComponent(RigidBody);
        weightless.useGravity = false;
        const kinematic = root.createChild().addComponent(RigidBody);
        kinematic.isKinematic = true;
        body.sleep();
        weightless.sleep();

        physicsScene.gravity.set(0, Math.fround(-9.81), 0);
        expect(body.isSleeping()).toBe(true);

        physicsScene.gravity.y = 9.81;
        expect(body.isSleeping()).toBe(false);
        expect(weightless.isSleeping()).toBe(true);
        expect(kinematic.isSleeping()).toBe(true);

        body.sleep();
        physicsScene.gravity = new Vector3(0, 9.81, 0);
        expect(body.isSleeping()).toBe(true);
        physicsScene.gravity = new Vector3(1, 9.81, 0);
        expect(body.isSleeping()).toBe(false);
      } finally {
        root.destroy();
      }
    });

    it("ignores native gravity updates when physics is uninitialized or destroyed", async () => {
      const noPhysicsEngine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      const noPhysics = noPhysicsEngine.sceneManager.activeScene.physics;
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        noPhysics.gravity = new Vector3(1, -2, 3);
        noPhysics.gravity.set(4, -5, 6);
        expect(noPhysics.gravity).to.be.deep.include({ x: 4, y: -5, z: 6 });
        expect(error).not.toHaveBeenCalled();
        noPhysics.gravity.y = NaN;
        expect(error).toHaveBeenCalledOnce();
        expect(noPhysics.gravity.y).toBeNaN();
      } finally {
        error.mockRestore();
        noPhysicsEngine.destroy();
      }

      const destroyedScene = new Scene(enginePhysX, "destroyed-gravity");
      enginePhysX.sceneManager.addScene(destroyedScene);
      const destroyedPhysics = destroyedScene.physics;
      destroyedScene.destroy();
      expect(() => {
        destroyedPhysics.gravity = new Vector3(0, -1, 0);
        destroyedPhysics.gravity.set(1, 2, 3);
      }).not.toThrow();
    });

    it("keeps invalid edits in the gravity vector without applying them to bodies", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const root = scene.createRootEntity("invalid-gravity");
      root.transform.setPosition(0, 10, 0);
      root.addComponent(BoxCollider);
      const body = root.addComponent(RigidBody);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        physicsScene.gravity = new Vector3(0, -10, 0);
        const gravity = physicsScene.gravity;
        physicsScene.gravity = new Vector3(0, NaN, 0);
        expect(physicsScene.gravity).toBe(gravity);
        expect(gravity.y).toBeNaN();
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(Number.isFinite(root.transform.position.y)).toBe(true);
        expect(root.transform.position.y).toBeLessThan(10);
        expect(body.linearVelocity.y).toBeLessThan(0);

        physicsScene.gravity = new Vector3(0, 1e39, 0);
        expect(gravity.y).toBe(1e39);
        gravity.y = Infinity;
        expect(error).toHaveBeenCalledTimes(3);
        expect(physicsScene.gravity.y).toBe(Infinity);
        const beforeOverflow = root.transform.position.y;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(Number.isFinite(root.transform.position.y)).toBe(true);
        expect(root.transform.position.y).toBeLessThan(beforeOverflow);
        expect(Number.isFinite(body.linearVelocity.y)).toBe(true);

        gravity.y = 200;
        const beforeRecovery = body.linearVelocity.y;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(body.linearVelocity.y).toBeGreaterThan(beforeRecovery);
      } finally {
        error.mockRestore();
        physicsScene.gravity = new Vector3(0, -9.81, 0);
        root.destroy();
      }
    });

    it.each([true, false])(
      "delivers Stay on the next step after enabling a script in an existing overlap (edge listeners: %s)",
      (registerEdges) => {
        const root = enginePhysX.sceneManager.activeScene.createRootEntity();
        const { sensor, trigger, probe, other: collider } = createOverlap(root);
        const edges: string[] = [];
        let stays = 0;
        if (registerEdges) {
          sensor.addComponent(
            class extends Script {
              override onTriggerEnter(other: Collider): void {
                expect(other).toBe(collider);
                edges.push("enter");
              }
              override onTriggerExit(other: Collider): void {
                expect(other).toBe(collider);
                edges.push("exit");
              }
            }
          );
        }
        const step = () => physicsScene._update(physicsScene.fixedTimeStep);
        try {
          step();
          step();
          expect(edges).toEqual(registerEdges ? ["enter"] : []);
          expect(stays).toBe(0);

          const listener = sensor.addComponent(class extends Script {});
          listener.onTriggerStay = (other: Collider, self: Collider) => {
            expect(other).toBe(collider);
            expect(self).toBe(trigger);
            stays++;
          };
          step();
          expect(stays).toBe(1);
          expect(edges).toEqual(registerEdges ? ["enter"] : []);

          listener.enabled = false;
          step();
          expect(stays).toBe(1);
          listener.enabled = true;
          step();
          expect(stays).toBe(2);

          probe.transform.setPosition(5, 0, 0);
          step();
          expect(edges).toEqual(registerEdges ? ["enter", "exit"] : []);
        } finally {
          root.destroy();
        }
      }
    );

    it("propagates errors from onTriggerEnter", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity();
      const { probe } = createOverlap(root);
      const error = new Error("interrupted enter");
      probe.addComponent(
        class extends Script {
          override onTriggerEnter(): void {
            throw error;
          }
        }
      );
      expect(() => physicsScene._update(physicsScene.fixedTimeStep)).toThrow(error);
      root.destroy();
    });

    it.each(["scene", "entity", "collider"])("queries inside a trigger callback after disabling the %s", (mode) => {
      const scene = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(scene);
      const { sensor, trigger, probe } = createOverlap(scene.createRootEntity());
      const hits: HitResult[] = [];
      const later = vi.fn();
      sensor.addComponent(
        class extends Script {
          override onTriggerEnter(): void {
            if (mode === "scene") scene.isActive = false;
            else if (mode === "entity") sensor.isActive = false;
            else trigger.enabled = false;
            scene.physics.raycastAll(new Ray(new Vector3(0, 0, 3), new Vector3(0, 0, -1)), hits);
          }
        }
      );
      sensor.addComponent(
        class extends Script {
          override onTriggerEnter = later;
        }
      );

      scene.physics._update(scene.physics.fixedTimeStep);
      expect(hits.some((hit) => hit.collider === trigger)).toBe(mode === "scene");
      expect(hits.some((hit) => hit.entity === probe)).toBe(true);
      expect(later).toHaveBeenCalledTimes(mode === "collider" ? 1 : 0);
      scene.destroy();
    });

    it("delivers Enter after a sibling moves the receiver to another scene during onDisable", () => {
      const start = performance.now();
      const clock = vi.spyOn(performance, "now").mockReturnValue(start);
      const source = enginePhysX.sceneManager.activeScene;
      const destination = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(destination);
      destination.physics.fixedTimeStep = 1 / 64;

      try {
        enginePhysX.update();
        const parent = source.createRootEntity();
        const sensor = parent.createChild();
        const onEnter = vi.fn();
        sensor.addComponent(
          class extends Script {
            override onTriggerEnter(other: Collider, self: Collider): void {
              onEnter(other, self);
            }
          }
        );
        parent.createChild().addComponent(
          class extends Script {
            override onDisable(): void {
              destination.addRootEntity(sensor);
            }
          }
        );

        parent.isActive = false;
        expect(sensor.scene).toBe(destination);
        const trigger = sensor.addComponent(BoxCollider);
        trigger.isTrigger = true;
        const probe = destination.createRootEntity();
        probe.addComponent(RigidBody).isKinematic = true;
        const collider = probe.addComponent(BoxCollider);
        clock.mockReturnValue(start + 1000 / 64);
        enginePhysX.update();

        expect(onEnter).toHaveBeenCalledExactlyOnceWith(collider, trigger);
      } finally {
        clock.mockRestore();
      }
    });

    it.each(["trigger", "collision"])("stops %s callbacks when the first listener deactivates the scene", (kind) => {
      const scene = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(scene);
      const start = performance.now();
      const clock = vi.spyOn(performance, "now").mockReturnValue(start);
      scene.physics.fixedTimeStep = 1 / 64;
      const enter = vi.fn(() => {
        scene.isActive = false;
      });
      const disable = vi.fn();
      class Listener extends Script {
        onTriggerEnter = enter;
        onCollisionEnter = enter;
        onDisable = disable;
      }
      try {
        enginePhysX.update();
        for (const x of [0, 5]) {
          const body = scene.createRootEntity();
          body.transform.setPosition(x, 0, 0);
          body.addComponent(RigidBody).useGravity = false;
          body.addComponent(BoxCollider);
          const zone = scene.createRootEntity();
          zone.transform.setPosition(x, 0, 0);
          zone.addComponent(BoxCollider).isTrigger = kind === "trigger";
          for (const entity of [body, zone]) {
            entity.addComponent(Listener);
            entity.addComponent(Listener);
          }
        }

        clock.mockReturnValue(start + 1000 / 64);
        enginePhysX.update();
        expect(disable).toHaveBeenCalledTimes(8);
        expect(enter).toHaveBeenCalledTimes(1);
      } finally {
        scene.destroy();
        clock.mockRestore();
      }
    });

    it("delivers the trigger to its new owner without sending the old owner an exit in another scene", () => {
      const source = enginePhysX.sceneManager.activeScene;
      const destination = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(destination);
      const start = performance.now();
      const clock = vi.spyOn(performance, "now").mockReturnValue(start);
      source.physics.fixedTimeStep = 1 / 64;
      try {
        enginePhysX.update();
        const zone = source.createRootEntity().addComponent(BoxCollider);
        zone.isTrigger = true;
        const oldOwner = source.createRootEntity();
        oldOwner.addComponent(RigidBody).isKinematic = true;
        const oldEnter = vi.fn();
        const oldExit = vi.fn();
        oldOwner.addComponent(
          class extends Script {
            onTriggerEnter = oldEnter;
            onTriggerExit = oldExit;
          }
        );
        const child = oldOwner.createChild();
        const collider = child.addComponent(BoxCollider);
        const newOwner = source.createRootEntity();
        newOwner.addComponent(RigidBody).isKinematic = true;
        const newEnter = vi.fn();
        newOwner.addComponent(
          class extends Script {
            onTriggerEnter = newEnter;
          }
        );

        clock.mockReturnValue(start + 1000 / 64);
        enginePhysX.update();
        expect(oldEnter).toHaveBeenCalledExactlyOnceWith(zone, collider);
        newOwner.addChild(child);
        destination.addRootEntity(oldOwner);
        clock.mockReturnValue(start + 2000 / 64);
        enginePhysX.update();
        expect(oldExit.mock.calls.length).toBe(0);
        expect(newEnter).toHaveBeenCalledExactlyOnceWith(zone, collider);
      } finally {
        destination.destroy();
        clock.mockRestore();
      }
    });

    it("keeps later trigger receivers when the first Stay handler changes their ownership", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity();
      const step = () => physicsScene._update(physicsScene.fixedTimeStep);

      createOverlap(root);
      step();
      const driver = createOverlap(root, 10).trigger;
      step();
      const later = createOverlap(root, 20);
      const newOwner = root.createChild();
      const body = newOwner.addComponent(RigidBody);
      body.isKinematic = true;
      step();

      driver.entity.addComponent(
        class extends Script {
          override onTriggerStay(): void {
            newOwner.addChild(later.trigger.entity);
            physicsScene.raycast(new Ray(new Vector3(20, 0, -5), new Vector3(0, 0, 1)));
          }
        }
      );
      const stay = vi.fn();
      later.trigger.entity.addComponent(
        class extends Script {
          onTriggerStay = stay;
        }
      );

      step();
      expect(later.trigger.attachedBody).toBe(body);
      expect(stay).toHaveBeenCalledExactlyOnceWith(later.other, later.trigger);
    });

    it("accepts positive normal Float32 steps and preserves the last valid value on error", () => {
      physicsScene.fixedTimeStep = 2 ** -126;
      expect(physicsScene.fixedTimeStep).toBe(2 ** -126);
      expectRejectedValues(physicsScene, "fixedTimeStep", [NaN, Infinity, -Infinity, 0, -1, 2 ** -127, 1e39]);
    });

    describe("rigid body writeback order", () => {
      let root: Entity;
      const step = () => physicsScene._update(physicsScene.fixedTimeStep);

      beforeEach(() => {
        root = enginePhysX.sceneManager.activeScene.createRootEntity();
      });

      it("skips RigidBody lookups on unrelated ancestors and Transform-only children of pooled objects", () => {
        const branch = root.createChild();
        branch.addComponent(Script);
        const moving = branch.createChild();
        moving.addComponent(RigidBody).isKinematic = true;
        const pooled = root.createChild();
        pooled.isActive = false;
        const trail = pooled.createChild("trail");
        pooled.addComponent(RigidBody);
        const decoration = root.createChild();
        step();

        const lookup = vi.spyOn(branch, "getComponent");
        const trailLookup = vi.spyOn(trail, "getComponent");
        moving.transform.position.x++;
        pooled.isActive = true;
        pooled.addChild(decoration);
        physicsScene.raycast(new Ray(new Vector3(), new Vector3(1, 0, 0)));
        step();
        expect(lookup).not.toHaveBeenCalledWith(RigidBody);
        expect(trailLookup).not.toHaveBeenCalledWith(RigidBody);
      });

      it("uses the new parent when a pooled branch moves while inactive", () => {
        const branch = root.createChild();
        const child = branch.createChild().addComponent(RigidBody);
        child.isKinematic = true;
        step();

        branch.isActive = false;
        const target = root.createChild();
        target.addChild(branch);
        branch.isActive = true;
        const parent = target.addComponent(RigidBody);
        parent.useGravity = false;
        parent.linearVelocity.x = 6;
        child.move(new Vector3(5, 0, 0));
        step();

        expect(target.transform.worldPosition.x).toBeCloseTo(0.1, 4);
        expect(child.entity.transform.worldPosition.x).toBeCloseTo(5, 4);
      });

      it("orders an existing child even if an intermediate body never finishes activation", () => {
        const child = root.createChild().addComponent(RigidBody);
        child.isKinematic = true;
        const branch = root.createChild();
        branch.isActive = false;
        const parent = branch.createChild().addComponent(RigidBody);
        parent.useGravity = false;
        parent.linearVelocity.x = 6;
        const controller = parent.entity.createChild();
        const middle = controller.createChild().addComponent(RigidBody);
        branch.addComponent(
          class extends Script {
            override onEnable(): void {
              middle.entity.addChild(child.entity);
            }
          }
        );
        controller.addComponent(
          class extends Script {
            override onEnable(): void {
              middle.enabled = false;
            }
          }
        );

        branch.isActive = true;
        child.move(new Vector3(5, 0, 0));
        step();
        expect(parent.entity.transform.worldPosition.x).toBeCloseTo(0.1, 4);
        expect(child.entity.transform.worldPosition.x).toBeCloseTo(5, 4);
      });

      it("keeps a move target when the intermediate body is disabled before writeback", () => {
        const branch = root.createChild();
        const middle = branch.addComponent(RigidBody);
        const parent = root.createChild().addComponent(RigidBody);
        parent.useGravity = false;
        parent.linearVelocity.x = 6;
        const child = branch.createChild().addComponent(RigidBody);
        child.isKinematic = true;
        step();

        parent.entity.addChild(branch);
        child.move(new Vector3(5, 0, 0));
        middle.enabled = false;
        step();
        expect(child.entity.transform.worldPosition.x).toBeCloseTo(5, 4);
      });

      it.each(["active", "inactive"])("keeps a child independent when moved to an %s target in onDisable", (state) => {
        const branch = root.createChild();
        const child = branch.createChild();
        child.addComponent(RigidBody).useGravity = false;
        const parent = root.createChild().addComponent(RigidBody);
        parent.useGravity = false;
        parent.linearVelocity.x = 6;
        const target = state === "active" ? parent.entity : parent.entity.createChild();
        target.isActive = state === "active";
        branch.createChild().addComponent(
          class extends Script {
            override onDisable(): void {
              target.addChild(child);
              target.isActive = true;
            }
          }
        );
        step();

        branch.isActive = false;
        const x = child.transform.worldPosition.x;
        step();
        expect(parent.entity.transform.worldPosition.x).toBeCloseTo(0.2, 4);
        expect(child.transform.worldPosition.x).toBeCloseTo(x, 4);
      });

      it("updates the branch before onDisable moves its former parent underneath it", () => {
        const formerParent = root.createChild();
        const branch = formerParent.createChild();
        const pool = root.createChild();
        pool.isActive = false;
        const body = branch.createChild().addComponent(RigidBody);
        body.isKinematic = true;
        branch.createChild().addComponent(
          class extends Script {
            override onDisable(): void {
              branch.addChild(formerParent);
            }
          }
        );

        pool.addChild(branch);
        expect(formerParent.parent).toBe(branch);
        pool.isActive = true;
        body.move(new Vector3(5, 0, 0));
        step();
        expect(body.entity.transform.worldPosition.x).toBeCloseTo(5, 4);
      });

      it("forgets the old parent when a script promotes a subtree to a scene root during deactivation", () => {
        const branch = root.createChild();
        const parent = branch.createChild().addComponent(RigidBody);
        parent.useGravity = false;
        const subtree = parent.entity.createChild();
        const child = subtree.createChild().addComponent(RigidBody);
        child.useGravity = false;
        child.linearVelocity.x = 6;
        branch.createChild().addComponent(
          class extends Script {
            override onDisable(): void {
              root.scene!.addRootEntity(subtree);
            }
          }
        );
        step();

        branch.isActive = false;
        // Reverse the original hierarchy after the subtree becomes a root.
        child.entity.addChild(parent.entity);
        const x = parent.entity.transform.worldPosition.x;
        step();
        expect(child.entity.transform.worldPosition.x).toBeCloseTo(0.2, 4);
        expect(parent.entity.transform.worldPosition.x).toBeCloseTo(x, 4);
      });

      it("writes a new parent before the remaining child when a sibling is disabled", () => {
        const branch = root.createChild();
        const child = branch.createChild().addComponent(RigidBody);
        child.isKinematic = true;
        const sibling = branch.createChild().addComponent(RigidBody);
        step();

        sibling.enabled = false;
        const parent = branch.addComponent(RigidBody);
        parent.useGravity = false;
        parent.linearVelocity.x = 6;
        step();
        expect(branch.transform.worldPosition.x).toBeCloseTo(0.1, 4);
        expect(child.entity.transform.worldPosition.x).toBeCloseTo(0, 4);
      });

      it("keeps writeback slots local to each scene when reparenting a transferred body in onDisable", () => {
        const source = new Scene(enginePhysX);
        const destination = new Scene(enginePhysX);
        enginePhysX.sceneManager.addScene(source);
        enginePhysX.sceneManager.addScene(destination);
        const stepBoth = () => {
          source.physics._update(source.physics.fixedTimeStep);
          destination.physics._update(destination.physics.fixedTimeStep);
        };
        const spare = source.createRootEntity().addComponent(RigidBody);
        const moving = source.createRootEntity().addComponent(RigidBody);
        const branch = source.createRootEntity();
        const transferred = branch.createChild();
        transferred.addComponent(RigidBody).isKinematic = true;

        const child = destination.createRootEntity();
        child.addComponent(RigidBody).isKinematic = true;
        const target = destination.createRootEntity();
        target.addComponent(RigidBody).isKinematic = true;
        const other = destination.createRootEntity().addComponent(RigidBody);
        moving.useGravity = other.useGravity = false;
        moving.linearVelocity.x = 6;
        other.linearVelocity.x = -6;
        branch.createChild().addComponent(
          class extends Script {
            override onDisable(): void {
              target.addChild(transferred);
            }
          }
        );
        stepBoth();

        branch.isActive = false;
        expect(transferred.scene).toBe(destination);

        // Reorder both lists. The old slot of the transferred body belongs to "other" in the destination.
        transferred.addChild(child);
        spare.enabled = false;
        stepBoth();
        expect(moving.entity.transform.worldPosition.x).toBeCloseTo(0.2, 4);
        expect(other.entity.transform.worldPosition.x).toBeCloseTo(-0.2, 4);
      });

      it.each(["keep enabled", "disable", "destroy"])(
        "preserves world poses after a transfer in onDisable (%s)",
        (action) => {
          const destination = enginePhysX.sceneManager.activeScene;
          const source = new Scene(enginePhysX);
          enginePhysX.sceneManager.addScene(source);
          const stepBoth = () => {
            step();
            source.physics._update(source.physics.fixedTimeStep);
          };
          const branch = source.createRootEntity();
          const child = branch.createChild();
          const body = child.addComponent(RigidBody);
          body.isKinematic = true;
          const target = destination.createRootEntity();
          target.transform.position.x = 10;
          const moving = target.addComponent(RigidBody);
          moving.useGravity = false;
          moving.linearVelocity.x = 6;
          branch.createChild().addComponent(
            class extends Script {
              override onDisable(): void {
                target.addChild(child);
              }
            }
          );
          stepBoth();

          branch.isActive = false;
          expect(child.scene).toBe(destination);
          if (action === "keep enabled") {
            // A settled kinematic body must still ignore its new parent's simulated motion.
            const x = child.transform.worldPosition.x;
            stepBoth();
            stepBoth();
            expect(child.transform.worldPosition.x).toBeCloseTo(x, 4);
            expect(target.transform.worldPosition.x).toBeCloseTo(10.3, 4);
            return;
          }
          if (action === "disable") {
            body.enabled = false;
            const x = child.transform.worldPosition.x;
            body.move(new Vector3(17, 0, 0));
            source.physics._update(source.physics.fixedTimeStep);
            expect(child.transform.worldPosition.x).toBeCloseTo(x, 4);
          } else {
            body.destroy();
          }

          destination.physics.raycast(new Ray(new Vector3(), new Vector3(1, 0, 0)));
          destination.physics._update(destination.physics.fixedTimeStep);
          expect(target.transform.worldPosition.x).toBeCloseTo(10.2, 4);
        }
      );
    });

    it("keeps nested rigid body poses independent after reparenting, disabling a body, and changing scenes", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity();
      const destination = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(destination);
      try {
        const removable = root.createChild();
        removable.transform.setPosition(-10, 0, 0);
        removable.addComponent(BoxCollider);
        const removableBody = removable.addComponent(RigidBody);
        removableBody.useGravity = false;
        const branch = root.createChild();
        const child = branch.createChild();
        child.transform.setPosition(10, 0, 0);
        child.addComponent(BoxCollider);
        child.addComponent(RigidBody).useGravity = false;
        const parent = root.createChild();
        parent.addComponent(BoxCollider);
        const parentBody = parent.addComponent(RigidBody);
        parentBody.useGravity = false;
        parentBody.linearVelocity.set(6, 0, 0);
        physicsScene._update(physicsScene.fixedTimeStep);

        branch.parent = parent;
        const childX = child.transform.worldPosition.x;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(parent.transform.worldPosition.x).toBeCloseTo(0.2, 4);
        expect(child.transform.worldPosition.x).toBeCloseTo(childX, 4);

        removableBody.enabled = false;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(parent.transform.worldPosition.x).toBeCloseTo(0.3, 4);
        expect(child.transform.worldPosition.x).toBeCloseTo(childX, 4);

        destination.addRootEntity(root);
        destination.physics._update(destination.physics.fixedTimeStep);
        expect(parent.transform.worldPosition.x).toBeCloseTo(0.4, 4);
        expect(child.transform.worldPosition.x).toBeCloseTo(childX, 4);
      } finally {
        root.destroy();
        destination.destroy();
      }
    });

    it("enables native contact events for any active collision callback script", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("contact-event-global");
      const setContactEventEnabled = watchSetContactEventEnabled(physicsScene);
      const script = root.createChild("script-only").addComponent(CollisionConsumerScript);

      try {
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);
        expect(setContactEventEnabled).toHaveBeenLastCalledWith(true);

        script.enabled = false;
        expect(setContactEventEnabled).toHaveBeenCalledTimes(2);
        expect(setContactEventEnabled).toHaveBeenLastCalledWith(false);
      } finally {
        setContactEventEnabled.mockRestore();
        root.destroy();
      }
    });

    it("toggles native contact events only at active collision callback count boundaries", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("contact-event-enabled");
      const setContactEventEnabled = watchSetContactEventEnabled(physicsScene);
      const script1 = root.createChild("script-1").addComponent(CollisionConsumerScript);

      try {
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);
        expect(setContactEventEnabled).toHaveBeenLastCalledWith(true);

        const script2 = root.createChild("script-2").addComponent(CollisionConsumerScript);
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);

        script1.enabled = false;
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);

        script2.enabled = false;
        expect(setContactEventEnabled).toHaveBeenCalledTimes(2);
        expect(setContactEventEnabled).toHaveBeenLastCalledWith(false);
      } finally {
        setContactEventEnabled.mockRestore();
        root.destroy();
      }
    });

    it("stops collecting native contact events when the last consumer is disabled", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("contact-boundary");
      const entity1 = root.createChild("dynamic-1");
      const entity2 = root.createChild("dynamic-2");
      const script = entity1.addComponent(CollisionConsumerScript);
      const api = physicsBackend._physX;
      const stepEvents = vi.spyOn(api, "_pxSceneStep");
      const gravity = physicsScene.gravity.clone();

      try {
        physicsScene.gravity = new Vector3(0, 0, 0);
        setColliderProps(entity1, true, false, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsScene);
        expect(stepEvents.mock.results.some((result) => result.value > 0)).toBe(true);

        stepEvents.mockClear();
        script.enabled = false;
        setColliderProps(entity1, true, false, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsScene);
        expect(stepEvents).toHaveBeenCalled();
        expect(stepEvents.mock.results.every((result) => result.value === 0)).toBe(true);

        stepEvents.mockClear();
        script.enabled = true;
        setColliderProps(entity1, true, false, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsScene);
        expect(stepEvents.mock.results.some((result) => result.value > 0)).toBe(true);
      } finally {
        physicsScene.gravity = gravity;
        stepEvents.mockRestore();
        root.destroy();
      }
    });

    it("does not toggle native contact events during fixed substeps", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const fixedTimeStep = physicsScene.fixedTimeStep;
      const root = scene.createRootEntity("contact-event-substeps");
      const entity = root.createChild("body");
      entity.addComponent(BoxCollider);
      const setContactEventEnabled = watchSetContactEventEnabled(physicsScene);
      entity.addComponent(CollisionConsumerScript);

      try {
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);
        expect(setContactEventEnabled).toHaveBeenLastCalledWith(true);

        physicsScene.fixedTimeStep = 1 / 480;
        physicsScene._update(1 / 60);
        expect(setContactEventEnabled).toHaveBeenCalledTimes(1);
      } finally {
        physicsScene.fixedTimeStep = fixedTimeStep;
        setContactEventEnabled.mockRestore();
        root.destroy();
      }
    });

    it("keeps native contact events disabled without blocking trigger callbacks", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("contact-event-trigger-only");
      const setContactEventEnabled = watchSetContactEventEnabled(physicsScene);
      const triggerEntity = root.createChild("trigger");
      const triggerCollider = triggerEntity.addComponent(RigidBody);
      triggerCollider.isKinematic = true;
      const triggerShape = triggerEntity.addComponent(BoxCollider);
      triggerShape.isTrigger = true;
      root.createChild("static").addComponent(BoxCollider);
      const script = triggerEntity.addComponent(TriggerConsumerScript);
      const triggerEnter = vi.spyOn(script, "onTriggerEnter");

      try {
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(setContactEventEnabled).not.toHaveBeenCalled();
        expect(triggerEnter).toHaveBeenCalled();
      } finally {
        triggerEnter.mockRestore();
        setContactEventEnabled.mockRestore();
        root.destroy();
      }
    });

    describe("queries during and after a query tree rebuild", () => {
      let scene: Scene;

      beforeEach(() => {
        // A fresh scene keeps the query tree rebuild independent of earlier tests.
        scene = new Scene(enginePhysX);
        enginePhysX.sceneManager.addScene(scene);
        vi.spyOn(enginePhysX.time, "deltaTime", "get").mockReturnValue(scene.physics.fixedTimeStep);
      });

      function checkFinalPose(collider: Collider, moveTo: (x: number) => void) {
        // In a one-object scene the second move lands between the full refit and the tree swap.
        enginePhysX.update();
        moveTo(3);
        for (let i = 0; i < 6; i++) enginePhysX.update();
        moveTo(6);

        const center = new Vector3(6, 0, 0);
        const ray = new Ray(new Vector3(6, 5, 0), new Vector3(0, -1, 0));
        const hit = new HitResult();
        for (let i = 0; i < 12; i++) {
          enginePhysX.update();
          expect(scene.physics.raycast(ray, hit)).toBe(true);
          expect(hit.collider).toBe(collider);
          expect(scene.physics.overlapSphereAll(center, 0.1)).toContain(collider);
        }
      }

      it("keeps a kinematic move visible from the first simulated step", () => {
        const entity = scene.createRootEntity();
        const body = entity.addComponent(RigidBody);
        body.isKinematic = true;
        checkFinalPose(entity.addComponent(BoxCollider), (x) => body.move(new Vector3(x, 0, 0)));
      });

      it("keeps a stopped character visible", () => {
        const entity = scene.createRootEntity();
        const controller = entity.addComponent(CharacterController);
        checkFinalPose(controller, (x) => {
          controller.move(new Vector3(x - entity.transform.worldPosition.x, 0, 0), 0.0001, scene.physics.fixedTimeStep);
        });
      });

      it.each(["static", "kinematic", "sleeping"])("keeps a %s collider visible after a teleport", (kind) => {
        const entity = scene.createRootEntity();
        const body = kind === "static" ? null : entity.addComponent(RigidBody);
        if (body) body.isKinematic = kind === "kinematic";
        checkFinalPose(entity.addComponent(BoxCollider), (x) => {
          entity.transform.setPosition(x, 0, 0);
          if (kind === "sleeping") body!.sleep();
        });
      });

      function addBox(x: number) {
        const entity = scene.createRootEntity();
        entity.transform.setPosition(x, 0, 0);
        entity.addComponent(RigidBody).isKinematic = true;
        return entity.addComponent(BoxCollider);
      }

      function prepareTreeForRefit() {
        // A fifth box starts a rebuild with the first and last boxes in separate leaves.
        const first = addBox(-20);
        for (let i = 1; i < 4; i++) addBox(-20 + i * 0.05);
        enginePhysX.update();
        const last = addBox(3);
        for (let i = 0; i < 7; i++) enginePhysX.update();
        return { first, last };
      }

      function expectBoxAt(x: number, box: BoxCollider) {
        const ray = new Ray(new Vector3(x, 5, 0), new Vector3(0, -1, 0));
        const hit = new HitResult();
        expect(scene.physics.raycast(ray, hit)).toBe(true);
        expect(hit.collider).toBe(box);
      }

      it("keeps a stationary collider visible when a new collider reuses its slot before refit", () => {
        const { first, last } = prepareTreeForRefit();
        first.entity.destroy();
        const replacement = addBox(30);
        enginePhysX.update(); // Refit the new tree.
        enginePhysX.update(); // Switch queries to it.
        expectBoxAt(3, last);
        expectBoxAt(30, replacement);
      });

      it("keeps a moved collider visible when another collider is removed before the tree swap", () => {
        const { first, last } = prepareTreeForRefit();
        enginePhysX.update(); // Refit the new tree.

        // Flush the move before deletion relocates the last box into the first slot.
        last.entity.transform.position.x = 6;
        expectBoxAt(6, last);
        first.entity.destroy();
        enginePhysX.update();
        expectBoxAt(6, last);
      });
    });

    it("raycast", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const raycastTestRoot = root.createChild("root");

      const boxShape = raycastTestRoot.addComponent(BoxCollider);
      let ray = new Ray(new Vector3(3, 3, 3), new Vector3(0, 1, 0).normalize());
      expect(physicsScene.raycast(ray)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Everything)).to.eq(false);

      ray = new Ray(new Vector3(3, 3, 3), new Vector3(-1, -1, -1).normalize());
      expect(physicsScene.raycast(ray)).to.eq(true);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE)).to.eq(true);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Everything)).to.eq(true);

      // Test that raycast with outHitResult works correctly.
      ray = new Ray(new Vector3(3, 3, 3), new Vector3(-1, -1.25, -1).normalize());
      const outHitResult = new HitResult();
      physicsScene.raycast(ray, outHitResult);
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(4.718, 0.01);
      expect(outHitResult.point.x).to.be.closeTo(0.5, 0.01);
      expect(outHitResult.point.y).to.be.closeTo(-0.124, 0.01);
      expect(outHitResult.point.z).to.be.closeTo(0.5, 0.01);
      expect(outHitResult.normal).to.be.deep.include({ x: 1, y: 0, z: 0 });
      expect(outHitResult.entity).to.be.eq(raycastTestRoot);

      // Test that raycast with outHitResult works correctly.
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, outHitResult)).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(4.718, 0.01);
      expect(outHitResult.point.x).to.be.closeTo(0.5, 0.01);
      expect(outHitResult.point.y).to.be.closeTo(-0.124, 0.01);
      expect(outHitResult.point.z).to.be.closeTo(0.5, 0.01);
      expect(outHitResult.normal).to.be.deep.include({ x: 1, y: 0, z: 0 });
      expect(outHitResult.entity).to.be.eq(raycastTestRoot);

      // Test that raycast nothing if layer is not match.
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Layer1, outHitResult)).to.eq(false);
      expect(outHitResult.distance).to.be.eq(0);
      expect(outHitResult.point).to.be.deep.include({ x: 0, y: 0, z: 0 });
      expect(outHitResult.normal).to.be.deep.include({ x: 0, y: 0, z: 0 });
      expect(outHitResult.entity).to.be.null;

      // Use an origin strictly inside the box to avoid a boundary hit.
      // Use a strictly-inside origin (2.9,2.9,2.9) rather than the box corner
      // (3,3,3), which is a boundary point whose hit/miss depends on PhysX edge
      // tolerance and can flake regardless of the initial-overlap-skip behavior.
      boxShape.size = new Vector3(6, 6, 6);
      ray = new Ray(new Vector3(2.9, 2.9, 2.9), new Vector3(0, -1, 0).normalize());
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(false);
      expect(outHitResult.distance).to.be.eq(0);
      expect(outHitResult.entity).to.be.null;

      // Test that raycast works correctly if shape is not at origin of coordinate.
      boxShape.size = new Vector3(1, 1, 1);
      ray = new Ray(new Vector3(-2, 0, 1.7), new Vector3(1, 0, 0).normalize());
      raycastTestRoot.transform.position = new Vector3(0, 0, 0.85);
      boxShape.center = new Vector3(0, 0, 0.85);
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(raycastTestRoot);

      // Test that raycast works correctly if distance eq 0 or less than 0.
      expect(physicsScene.raycast(ray, 0, Layer.Everything, outHitResult)).to.eq(false);
      expect(physicsScene.raycast(ray, -1, Layer.Everything, outHitResult)).to.eq(false);

      boxShape.enabled = false;
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, outHitResult)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Everything, outHitResult)).to.eq(false);

      const rootEntityCharacter = root.createChild("root_character");
      rootEntityCharacter.transform.position = new Vector3(0, 0, 0);

      const characterController = rootEntityCharacter.addComponent(CharacterController);
      characterController.collisionLayer = Layer.Layer3;

      // Test that raycast character controller.
      ray = new Ray(new Vector3(-2, 0, 0), new Vector3(1, 0, 0).normalize());
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Layer3, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.equal(rootEntityCharacter);

      characterController.center = new Vector3(0, 0, 0.85);
      updatePhysics(enginePhysX.sceneManager.scenes[0].physics);

      // Test that raycast works correctly if shape is not at origin of coordinate.
      ray = new Ray(new Vector3(-2, 0, 0.85), new Vector3(1, 0, 0).normalize());
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.equal(rootEntityCharacter);
      // A controller center offset does not move its Entity.
      expect(rootEntityCharacter.transform.position).to.be.deep.include({ x: 0, y: 0, z: 0 });

      // Test that raycast nothing if character controller is disabled.
      characterController.enabled = false;
      expect(physicsScene.raycast(ray, outHitResult)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, outHitResult)).to.eq(false);
      expect(physicsScene.raycast(ray, Number.MAX_VALUE, Layer.Everything, outHitResult)).to.eq(false);

      root.destroy();
    });

    it("writes the hit point into a scene marker's position", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity();
      const collider = root.createChild("box").addComponent(BoxCollider);
      const marker = root.createChild("marker");
      const hit = new HitResult();
      hit.point = marker.transform.position;
      expect(physicsScene.raycast(new Ray(new Vector3(-2, 0, 0), new Vector3(1, 0, 0)), hit)).toBe(true);
      expect(hit.collider).toBe(collider);
      expect(marker.transform.worldPosition.x).toBeCloseTo(-0.5);
      expect(hit.normal).to.deep.include({ x: -1, y: 0, z: 0 });
      root.destroy();
    });

    it("non-unit direction", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      root.createChild("box").addComponent(BoxCollider);
      updatePhysics(physicsScene);

      // The box spans z in [-0.5, 0.5], so its front face is 4.5 away from z = 5.
      const origin = new Vector3(0, 0, 5);
      const shortDir = new Vector3(0, 0, -0.1);
      const longDir = new Vector3(0, 0, -10);
      const outHitResult = new HitResult();

      // distance is a length in world units, whatever the length of the direction.
      expect(physicsScene.raycast(new Ray(origin, shortDir), 6, outHitResult)).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(4.5, 1e-4);
      expect(physicsScene.raycast(new Ray(origin, longDir), 6, outHitResult)).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(4.5, 1e-4);
      expect(physicsScene.raycast(new Ray(origin, longDir), 4)).to.eq(false);

      const halfExtents = new Vector3(0.1, 0.1, 0.1);
      expect(physicsScene.boxCast(origin, halfExtents, shortDir, 6)).to.eq(true);
      expect(physicsScene.boxCast(origin, halfExtents, longDir, 4)).to.eq(false);
      expect(physicsScene.sphereCast(origin, 0.1, shortDir, 6)).to.eq(true);
      expect(physicsScene.sphereCast(origin, 0.1, longDir, 4)).to.eq(false);
      expect(physicsScene.capsuleCast(origin, 0.1, 0.7, shortDir, 6)).to.eq(true);
      expect(physicsScene.capsuleCast(origin, 0.1, 0.7, longDir, 4)).to.eq(false);

      // The caller's vectors are left untouched.
      expect(shortDir.z).to.eq(-0.1);
      expect(longDir.z).to.eq(-10);

      root.destroy();
    });

    it("degenerate direction", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      root.createChild("box").addComponent(BoxCollider);
      updatePhysics(physicsScene);

      // The box spans z in [-0.5, 0.5], so its front face is 4.5 away from z = 5.
      const origin = new Vector3(0, 0, 5);
      const inside = new Vector3(0, 0, 0);
      const zeroDir = new Vector3(0, 0, 0);
      const tinyDir = new Vector3(0, 0, -1e-8);
      const outHitResult = new HitResult();

      // A unit direction still hits the front face and fills the hit result.
      expect(physicsScene.raycast(new Ray(origin, new Vector3(0, 0, -1)), 6, outHitResult)).to.eq(true);
      expect(outHitResult.collider).to.not.eq(null);

      // `Vector3.normalize` leaves directions no longer than `MathUtil.zeroTolerance` untouched, so
      // those have no unit form: the queries report a miss and clear the caller's hit result instead
      // of casting a scaled distance or letting the backends answer with an initial overlap hit.
      expect(physicsScene.raycast(new Ray(inside, zeroDir), 6, outHitResult)).to.eq(false);
      expect(outHitResult.collider).to.eq(null);
      expect(physicsScene.raycast(new Ray(inside, tinyDir), 6)).to.eq(false);

      const halfExtents = new Vector3(0.1, 0.1, 0.1);
      expect(physicsScene.boxCast(inside, halfExtents, tinyDir, 6)).to.eq(false);
      expect(physicsScene.sphereCast(inside, 0.1, tinyDir, 6)).to.eq(false);
      expect(physicsScene.capsuleCast(inside, 0.1, 0.7, tinyDir, 6)).to.eq(false);

      root.destroy();
    });

    describe("raycastAll", () => {
      const ray = new Ray(new Vector3(-3, 0, 0), new Vector3(1, 0, 0));
      let root: Entity;
      let near: BoxCollider;
      let far: BoxCollider;

      beforeEach(() => {
        root = enginePhysX.sceneManager.activeScene.createRootEntity("raycast-all");
        near = root.createChild("near").addComponent(BoxCollider);
        far = root.createChild("far").addComponent(BoxCollider);
        far.entity.transform.setPosition(5, 0, 0);
        far.collisionLayer = Layer.Layer1;
      });

      afterEach(() => root.destroy());

      it("returns independent arrays when no output is supplied", () => {
        const allHits = physicsScene.raycastAll(ray);
        const nearHits = physicsScene.raycastAll(ray, 5);
        expect(nearHits).toHaveLength(1);
        expect(nearHits[0].collider).toBe(near);
        expect(allHits.map((hit) => hit.collider)).to.have.members([near, far]);
        expect(allHits).not.toContain(nearHits[0]);
        expect(physicsScene.raycastAll(ray, 100, Layer.Nothing)).toHaveLength(0);
        expect(physicsScene.raycastAll(ray, 0)).toHaveLength(0);
      });

      it("returns the hit count and reuses slots as the count changes", () => {
        const first = new HitResult();
        const second = new HitResult();
        const results = [first, second];
        expect(physicsScene.raycastAll(ray, results)).toBe(2);
        expect(results.map((hit) => hit.entity)).to.have.members([near.entity, far.entity]);
        expect(results.map((hit) => hit.distance)).to.have.members([2.5, 7.5]);

        expect(physicsScene.raycastAll(ray, 5, results)).toBe(1);
        expect(results[0]).toBe(first);
        expect(first.collider).toBe(near);
        expect(second.collider).toBeNull();
        expect(second.entity).toBeNull();

        const shifted = new Ray(new Vector3(-4, 0, 0), ray.direction);
        expect(physicsScene.raycastAll(shifted, Number.MAX_VALUE, Layer.Everything, results)).toBe(2);
        expect(results[1]).toBe(second);
        expect(results.map((hit) => hit.distance)).to.have.members([3.5, 8.5]);

        expect(physicsScene.raycastAll(ray, 0, Layer.Everything, results)).toBe(0);
        expect(results).toHaveLength(2);
        expect(results.every((hit) => hit.collider === null && hit.entity === null)).toBe(true);
      });

      it("keeps a valid hit when an unused slot references the same object", () => {
        const hit = new HitResult();
        const results = [hit, hit];
        expect(physicsScene.raycastAll(ray, 5, results)).toBe(1);
        expect(results[0].collider?.instanceId).toBe(near.instanceId);
        expect(results[0].entity?.instanceId).toBe(near.entity.instanceId);

        expect(physicsScene.raycastAll(ray, 0, results)).toBe(0);
        expect(hit.collider).toBeNull();
        expect(hit.entity).toBeNull();
      });

      it("uses default distance and layer mask for omitted arguments", () => {
        const results: HitResult[] = [];
        const count: number = physicsScene.raycastAll(ray, undefined, results);
        expect(count).toBe(2);

        const hits: HitResult[] = physicsScene.raycastAll(ray, 5, Layer.Everything, undefined);
        expect(hits).toHaveLength(1);
        expect(hits[0].collider).toBe(near);

        expect(physicsScene.raycastAll(ray, undefined, Layer.Layer1, results)).toBe(1);
        expect(results[0].collider).toBe(far);
        expect(physicsScene.raycastAll(ray, 5, undefined, results)).toBe(1);
        expect(results[0].collider).toBe(near);
        expect(physicsScene.raycastAll(ray, undefined, undefined, results)).toBe(2);
        expect(results.map((hit) => hit.collider)).to.have.members([near, far]);
      });

      it("fills sparse arrays and clears stale references beyond empty slots", () => {
        const results = new Array<HitResult>(4);
        const supplied = new HitResult();
        results[1] = supplied;
        results[3] = physicsScene.raycastAll(ray, 5)[0];
        expect(physicsScene.raycastAll(ray, results)).toBe(2);
        expect(results).toHaveLength(4);
        expect(results[1]).toBe(supplied);
        expect(results[3].entity).toBeNull();
        expect(results[3].collider).toBeNull();

        const [first, second] = results;
        expect(physicsScene.raycastAll(new Ray(ray.origin, new Vector3()), results)).toBe(0);
        expect(first.collider).toBeNull();
        expect(second.collider).toBeNull();
        expect(physicsScene.raycastAll(ray, results)).toBe(2);
        expect(results[0]).toBe(first);
        expect(results[1]).toBe(second);
      });

      it("isolates independent queries from shallow copies of an output array", () => {
        const first = physicsScene.raycastAll(ray, 5);
        const copy = first.slice();
        physicsScene.raycastAll(ray, 0, first);
        physicsScene.raycastAll(ray, 0, copy);

        const independent = physicsScene.raycastAll(ray);
        expect(independent.map((hit) => hit.collider)).to.have.members([near, far]);
        expect(independent).not.toContain(first[0]);
      });

      it("respects slots reordered, replaced or removed by the caller", () => {
        const results = physicsScene.raycastAll(ray);
        const [first, second] = results;
        results.reverse();
        physicsScene.raycastAll(ray, results);
        expect(results[0]).toBe(second);
        expect(results[1]).toBe(first);

        results.shift();
        physicsScene.raycastAll(ray, results);
        expect(results[0]).toBe(first);
        expect(results).not.toContain(second);

        const replacement = new HitResult();
        results[0] = replacement;
        physicsScene.raycastAll(ray, results);
        expect(results[0]).toBe(replacement);
        expect(results).not.toContain(first);

        const discarded = results.slice();
        results.length = 0;
        physicsScene.raycastAll(ray, results);
        expect(results.some((hit) => discarded.includes(hit))).toBe(false);
        expect(results.map((hit) => hit.collider)).to.have.members([near, far]);
      });

      it("keeps unused slots private when reusing an array across scenes", ({ onTestFailed }) => {
        const otherScene = new Scene(enginePhysX);
        onTestFailed(() => otherScene.destroy());
        enginePhysX.sceneManager.addScene(otherScene);
        const otherRoot = otherScene.createRootEntity();
        otherRoot.addComponent(BoxCollider);

        const results = physicsScene.raycastAll(ray);
        const [active, spare] = results;
        expect(otherScene.physics.raycastAll(ray, results)).toBe(1);
        const independent = physicsScene.raycastAll(ray);
        expect(independent).not.toContain(active);
        expect(independent).not.toContain(spare);
        expect(active.entity).toBe(otherRoot);
        expect(spare.entity).toBeNull();
        expect(spare.collider).toBeNull();

        otherScene.destroy();
        enginePhysX.resourceManager.gc();
        expect(physicsScene.raycastAll(ray, results)).toBe(2);
        expect(results[0]).toBe(active);
        expect(results[1]).toBe(spare);
      });
    });

    it("isolates collider lookups and ray hits between engines", async () => {
      const other = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: createPhysics() });
      const ray = new Ray(new Vector3(-3, 1250, 0), new Vector3(1, 0, 0));
      const first = enginePhysX.sceneManager.activeScene!.createRootEntity();
      try {
        const otherScene = other.sceneManager.activeScene!;
        const second = otherScene.createRootEntity();
        first.transform.setPosition(0, 1250, 0);
        second.transform.setPosition(0, 1250, 0);
        const a = first.addComponent(BoxCollider);
        const b = second.addComponent(BoxCollider);
        expect(enginePhysX._collidersById[b._id]).toBeUndefined();
        expect(other._collidersById[a._id]).toBeUndefined();

        const hits = physicsScene.raycastAll(ray);
        const otherHits = otherScene.physics.raycastAll(ray);
        expect(hits[0].collider).toBe(a);
        expect(otherHits[0].collider).toBe(b);
        expect(otherHits[0]).not.toBe(hits[0]);
      } finally {
        first.destroy();
        other.destroy();
      }
    });

    it("resolves a collider through the scene's engine when two engines share a physics backend", async () => {
      const other = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: physicsBackend });
      const entity = enginePhysX.createEntity();
      try {
        const scene = other.sceneManager.activeScene!;
        const box = entity.addComponent(BoxCollider);
        scene.addRootEntity(entity);

        const ray = new Ray(new Vector3(-3, 0, 0), new Vector3(1, 0, 0));
        const hit = new HitResult();
        expect(scene.physics.raycast(ray, hit)).toBe(true);
        expect(hit.collider).toBe(box);
        expect(scene.physics.raycastAll(ray)[0].collider).toBe(box);
        expect(scene.physics.overlapSphereAll(new Vector3(), 1)[0]).toBe(box);

        box.enabled = false;
        expect(other._collidersById[box._id]).toBeUndefined();
      } finally {
        entity.destroy();
        other.destroy();
      }
    });

    it("query filters follow native shape and layer changes", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physics = scene.physics;
      const root = scene.createRootEntity("native-query-filters");
      const near = root.createChild("near");
      const nearShape = near.addComponent(BoxCollider);
      nearShape.collisionLayer = Layer.Layer1;
      const far = root.createChild("far");
      far.transform.position = new Vector3(4, 0, 0);
      const farShape = far.addComponent(BoxCollider);
      farShape.collisionLayer = Layer.Layer31;
      const ray = new Ray(new Vector3(-3, 0, 0), new Vector3(2, 0, 0));
      const originalDirection = ray.direction.clone();
      const hit = new HitResult();
      const hits: HitResult[] = [];
      const mask = Layer.Layer1 | Layer.Layer31;
      expect(physics.raycastAll(ray, 100, mask, hits)).toBe(2);
      expect(hits.map((hit) => hit.collider)).to.have.members([nearShape, farShape]);
      expect(ray.direction).to.deep.equal(originalDirection);
      expect(physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(1);
      expect(hits[0].collider).to.be.eq(farShape);
      expect(physics.raycastAll(ray, 100, Layer.Nothing, hits)).toBe(0);
      expect(physics.raycast(ray, 100, Layer.Layer31, hit)).to.eq(true);
      expect(hit.collider).to.eq(farShape);

      nearShape.isTrigger = true;
      expect(physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(1);
      expect(hits[0].collider).to.be.eq(farShape);
      expect(
        physics.boxCast(
          ray.origin,
          new Vector3(0.1, 0.1, 0.1),
          ray.direction,
          new Quaternion(),
          100,
          Layer.Layer31,
          hit
        )
      ).to.eq(true);
      expect(hit.collider).to.eq(farShape);
      expect(physics.sphereCast(ray.origin, 0.1, ray.direction, 100, Layer.Layer31, hit)).to.eq(true);
      expect(hit.collider).to.eq(farShape);
      expect(physics.capsuleCast(ray.origin, 0.1, 0.4, ray.direction, new Quaternion(), 100, Layer.Layer31, hit)).to.eq(
        true
      );
      expect(hit.collider).to.eq(farShape);
      const center = new Vector3(2, 0, 0);
      {
        const overlap = physics.overlapBoxAll(center, new Vector3(5, 5, 5), new Quaternion(), Layer.Layer31);
        expect(overlap).to.have.length(1);
        expect(overlap[0]).to.be.eq(farShape);
      }
      {
        const overlap = physics.overlapSphereAll(center, 5, Layer.Layer31);
        expect(overlap).to.have.length(1);
        expect(overlap[0]).to.be.eq(farShape);
      }
      {
        const overlap = physics.overlapCapsuleAll(center, 5, 11, new Quaternion(), Layer.Layer31);
        expect(overlap).to.have.length(1);
        expect(overlap[0]).to.be.eq(farShape);
      }
      nearShape.collisionLayer = Layer.Layer31;
      expect(physics.raycastAll(ray, 100, Layer.Layer1, hits)).toBe(0);
      expect(physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(2);
      const addedShape = near.addComponent(SphereCollider);
      addedShape.collisionLayer = Layer.Layer31;
      expect(physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(3);
      const cloneEntity = near.clone();
      root.addChild(cloneEntity);
      const clone = cloneEntity.getComponent(BoxCollider);
      expect(clone.collisionLayer).to.eq(Layer.Layer31);
      const count = physics.raycastAll(ray, 100, Layer.Layer31, hits);
      expect(hits.slice(0, count).map((hit) => hit.collider)).to.include(clone);
      root.destroy();
    });

    it("character-controller collisionLayer survives native recreation", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const root = scene.createRootEntity("controller-query-settings");
      const entity = root.createChild("controller");
      const controller = entity.addComponent(CharacterController);
      controller.collisionLayer = Layer.Layer31;
      const ray = new Ray(new Vector3(-3, 0, 0), new Vector3(1, 0, 0));
      const hits: HitResult[] = [];
      expect(scene.physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(1);
      expect(hits[0].collider).to.be.eq(controller);
      expect(scene.physics.raycastAll(ray, 100, Layer.Layer0, hits)).toBe(0);
      controller.enabled = false;
      expect(scene.physics.raycastAll(ray, hits)).toBe(0);
      controller.enabled = true;
      expect(scene.physics.raycastAll(ray, 100, Layer.Layer31, hits)).toBe(1);
      expect(hits[0].collider).to.be.eq(controller);
      expect(scene.physics.raycastAll(ray, 100, Layer.Layer0, hits)).toBe(0);
      root.destroy();
    });

    it("retains usable native joint factories for Engine joint types", () => {
      const backend = physicsBackend;
      const api = backend._physX;
      const actor = api._pxCreateDynamic(0, 0, 0, 0, 0, 0, 1);
      try {
        for (const create of [api._pxCreateFixedJoint, api._pxCreateRevoluteJoint, api._pxCreateDistanceJoint]) {
          const joint = create(actor, 0);
          expect(joint).not.toBe(0);
          api._pxJointRelease(joint);
        }
      } finally {
        api._pxActorRelease(actor);
      }
    });

    it("releases only the static actors that still belong to the destroyed scene", () => {
      const source = new Scene(enginePhysX);
      const target = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(source);
      enginePhysX.sceneManager.addScene(target);
      const create = vi.spyOn(physicsBackend, "createStaticActor");
      const ray = new Ray(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
      try {
        const entity = source.createRootEntity();
        const sphere = entity.addComponent(SphereCollider);
        expect(source.physics.raycast(ray)).toBe(true);
        const destroyMoved = vi.spyOn(sphere._staticActor!, "destroy");
        const clone = entity.clone();
        clone.transform.position.x = 4;
        source.addRootEntity(clone);
        ray.origin.x = 4;
        expect(source.physics.raycast(ray)).toBe(true);
        const destroyClone = vi.spyOn(clone.getComponent(SphereCollider)!._staticActor!, "destroy");

        target.addRootEntity(entity);
        ray.origin.x = 0;
        expect(source.physics.raycast(ray)).toBe(false);
        source.destroy();
        expect(destroyClone).toHaveBeenCalledOnce();
        expect(destroyMoved).not.toHaveBeenCalled();
        expect(target.physics.raycast(ray)).toBe(true);
        expect(create).toHaveBeenCalledTimes(2);
        target.destroy();
        expect(destroyMoved).toHaveBeenCalledOnce();
      } finally {
        create.mockRestore();
        source.destroy();
        target.destroy();
      }
    });

    it("native hit buffers preserve all bits of shape IDs", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const native = (scene.physics as any)._nativePhysicsScene as IPhysicsScene;
      const backend = physicsBackend;
      const material = backend.createPhysicsMaterial({
        staticFriction: 0,
        dynamicFriction: 0,
        bounciness: 0,
        frictionCombine: 0,
        bounceCombine: 0
      });
      const id = 0xffffffff;
      const nativeShape = backend.createBoxShape(id, new Vector3(0.5, 0.5, 0.5), material);
      const nativeActor = backend.createStaticActor(new Vector3(0, 3, 0), new Quaternion());
      nativeActor.addShape(nativeShape);
      nativeShape.setCollisionLayer(0);
      native.addActor(nativeActor);
      const origin = new Vector3(-3, 3, 0);
      const direction = new Vector3(1, 0, 0);
      const hits = native.raycastAll(origin, direction, 100, Layer.Everything)!;
      expect(hits.length).toBe(8);
      expect(hits.values).toBe(backend._physX.HEAPF64);
      expect(hits.values[hits.offset]).toBe(id);
      expect(native.raycastAll(origin, direction, 100, Layer.Everything)).toBe(hits);
      expect(native.raycast(origin, direction, 1, Layer.Everything)).toBeUndefined();

      const ids = native.overlapSphereAll(new Vector3(0, 3, 0), 1, Layer.Everything)!;
      expect(ids.length).toBe(1);
      expect(ids.values).toBe(backend._physX.HEAPU32);
      expect(ids.values[ids.offset]).toBe(id);
      expect(native.overlapSphereAll(new Vector3(0, 30, 0), 1, Layer.Everything)).toBeUndefined();
      native.removeActor(nativeActor);
      nativeActor.removeShape(nativeShape);
      nativeShape.destroy();
      nativeActor.destroy();
      material.destroy();
    });

    it("exposes raycastAll hit records for synchronous consumption across queries and gc", () => {
      const nativeScene = physicsBackend.createPhysicsScene();
      const material = physicsBackend.createPhysicsMaterial({
        staticFriction: 0.5,
        dynamicFriction: 0.5,
        bounciness: 0,
        frictionCombine: 0,
        bounceCombine: 0
      });
      const rotation = new Quaternion();
      const halfExtents = new Vector3(0.5, 0.5, 0.5);
      const bodies = [1, 2, 3, 4, 5, 6].map((id) => {
        const y = id <= 3 ? 0 : 4;
        const x = (id <= 3 ? id : id - 3) * 2;
        const actor = physicsBackend.createStaticActor(new Vector3(x, y, 0), rotation);
        const shape = physicsBackend.createBoxShape(id, halfExtents, material);
        actor.addShape(shape);
        nativeScene.addActor(actor);
        return { actor, shape };
      });

      try {
        const direction = new Vector3(1, 0, 0);
        const outerOrigin = new Vector3(0, 0, 0);
        const innerOrigin = new Vector3(0, 4, 0);

        const read = (origin: Vector3): number[][] => {
          const { values, offset, length } = nativeScene.raycastAll(origin, direction, 10, Layer.Everything)!;
          const records: number[][] = [];
          for (let i = offset; i < offset + length; i += 8) {
            records.push(Array.from({ length: 8 }, (_, lane) => values[i + lane]));
          }
          return records.sort((a, b) => a[0] - b[0]);
        };
        const outer = read(outerOrigin);
        const inner = read(innerOrigin);
        expect(outer.map((hit) => hit[0])).to.deep.equal([1, 2, 3]);
        expect(inner.map((hit) => hit[0])).to.deep.equal([4, 5, 6]);
        expect(outer.map((hit) => hit[1])).to.deep.equal([1.5, 3.5, 5.5]);
        expect(outer.map((hit) => hit.slice(2, 8))).to.deep.equal([
          [1.5, 0, 0, -1, 0, 0],
          [3.5, 0, 0, -1, 0, 0],
          [5.5, 0, 0, -1, 0, 0]
        ]);
        const hits = nativeScene.raycastAll(outerOrigin, direction, 10, Layer.Everything)!;
        const wasm = physicsBackend._physX;
        const buffer = wasm.HEAPF64.buffer;
        const allocation = wasm._malloc(buffer.byteLength);
        try {
          expect(allocation).toBeGreaterThan(0);
          expect(wasm.HEAPF64.buffer === buffer).toBe(false);
          expect(hits.values).toBe(wasm.HEAPF64);
          expect(hits.length).toBe(24);
          expect([1, 2, 3]).toContain(hits.values[hits.offset]);
          nativeScene.gc();
          expect(read(outerOrigin)).to.deep.equal(outer);
        } finally {
          wasm._free(allocation);
        }
      } finally {
        for (const { actor, shape } of bodies) {
          nativeScene.removeActor(actor);
          actor.removeShape(shape);
          shape.destroy();
          actor.destroy();
        }
        nativeScene.destroy();
        material.destroy();
      }
    });

    it("raycastAll returns every hit beyond the native touch chunk", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("raycast_all_many_root");
      const expectedShapes = new Set<Collider>();
      const expectedEntities = new Set<Entity>();
      const hitCount = 257;

      for (let i = 0; i < hitCount; i++) {
        const entity = root.createChild(`hit-${i}`);
        entity.transform.position = new Vector3(i * 2, 0, 0);
        const shape = entity.addComponent(BoxCollider);
        shape.size = new Vector3(1, 1, 1);
        expectedEntities.add(entity);
        expectedShapes.add(shape);
      }

      const ray = new Ray(new Vector3(-1, 0, 0), new Vector3(1, 0, 0));

      const results = physicsScene.raycastAll(ray);
      const resultShapes = new Set(results.map((result) => result.collider));
      const resultEntities = new Set(results.map((result) => result.entity));
      expect(results).to.have.length(hitCount);
      expect(resultShapes.size).to.eq(hitCount);
      expect(resultEntities.size).to.eq(hitCount);
      for (const shape of expectedShapes) {
        expect(resultShapes.has(shape)).to.eq(true);
      }
      for (const entity of expectedEntities) {
        expect(resultEntities.has(entity)).to.eq(true);
      }

      const previousHits = results.slice();
      const previousPoints = results.map((hit) => hit.point);
      const previousNormals = results.map((hit) => hit.normal);
      expect(physicsScene.raycastAll(ray, results)).toBe(hitCount);
      expect(results.every((hit, index) => hit === previousHits[index])).to.eq(true);
      expect(results.every((hit, index) => hit.point === previousPoints[index])).to.eq(true);
      expect(results.every((hit, index) => hit.normal === previousNormals[index])).to.eq(true);

      // A ray starting inside the first box must skip it even when the touch buffer overflows.
      const count = physicsScene.raycastAll(new Ray(new Vector3(), ray.direction), results);
      expect(count).toBe(hitCount - 1);
      expect(results.slice(0, count).every((hit) => hit.distance > 0)).toBe(true);

      expect(physicsScene.raycastAll(ray, 2, results)).toBe(1);
      expect(results).toHaveLength(hitCount);
      expect(results.slice(1).every((hit) => hit.entity === null && hit.collider === null)).toBe(true);

      root.destroy();
    });

    it("raycast skips initial overlap when ray origin is inside a collider", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");

      // Box at origin, encompassing the ray origin
      const insideBox = root.createChild("inside_box");
      insideBox.transform.position = new Vector3(0, 0, 0);
      const insideShape = insideBox.addComponent(BoxCollider);
      insideShape.size = new Vector3(2, 2, 2);

      // Box further along the ray direction
      const farBox = root.createChild("far_box");
      farBox.transform.position = new Vector3(5, 0, 0);
      const farShape = farBox.addComponent(BoxCollider);
      farShape.size = new Vector3(2, 2, 2);

      // Cast ray from origin (inside `insideBox`) outward
      const hit = new HitResult();
      const ray = new Ray(new Vector3(0, 0, 0), new Vector3(1, 0, 0));
      const ok = physicsScene.raycast(ray, 100, hit);

      expect(ok).to.eq(true);
      // Should hit the far box, NOT the box at origin (initial overlap is skipped)
      expect(hit.entity).to.eq(farBox);
      expect(hit.distance).to.be.greaterThan(0);

      root.destroy();
    });

    it("boxCast skips initial overlap and hits far collider beyond", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("boxcast_initial_overlap_root");

      const insideBox = root.createChild("inside_box");
      insideBox.transform.position = new Vector3(0, 0, 0);
      const insideShape = insideBox.addComponent(BoxCollider);
      insideShape.size = new Vector3(2, 2, 2);

      const farBox = root.createChild("far_box");
      farBox.transform.position = new Vector3(5, 0, 0);
      const farShape = farBox.addComponent(BoxCollider);
      farShape.size = new Vector3(2, 2, 2);

      const halfExtents = new Vector3(0.5, 0.5, 0.5);
      const direction = new Vector3(1, 0, 0);
      const hit = new HitResult();
      // Sweep origin (0,0,0) is inside insideBox; should skip and hit farBox
      const ok = physicsScene.boxCast(new Vector3(0, 0, 0), halfExtents, direction, 100, hit);

      expect(ok).to.eq(true);
      expect(hit.entity).to.eq(farBox);
      expect(hit.distance).to.be.greaterThan(0);

      root.destroy();
    });

    it("sphereCast skips initial overlap and hits far collider beyond", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("spherecast_initial_overlap_root");

      const insideBox = root.createChild("inside_box");
      insideBox.transform.position = new Vector3(0, 0, 0);
      const insideShape = insideBox.addComponent(BoxCollider);
      insideShape.size = new Vector3(2, 2, 2);

      const farBox = root.createChild("far_box");
      farBox.transform.position = new Vector3(5, 0, 0);
      const farShape = farBox.addComponent(BoxCollider);
      farShape.size = new Vector3(2, 2, 2);

      const direction = new Vector3(1, 0, 0);
      const hit = new HitResult();
      const ok = physicsScene.sphereCast(new Vector3(0, 0, 0), 0.4, direction, 100, hit);

      expect(ok).to.eq(true);
      expect(hit.entity).to.eq(farBox);
      expect(hit.distance).to.be.greaterThan(0);

      root.destroy();
    });

    it("capsuleCast skips initial overlap and hits far collider beyond", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("capsulecast_initial_overlap_root");

      const insideBox = root.createChild("inside_box");
      insideBox.transform.position = new Vector3(0, 0, 0);
      const insideShape = insideBox.addComponent(BoxCollider);
      insideShape.size = new Vector3(2, 2, 2);

      const farBox = root.createChild("far_box");
      farBox.transform.position = new Vector3(5, 0, 0);
      const farShape = farBox.addComponent(BoxCollider);
      farShape.size = new Vector3(2, 2, 2);

      const direction = new Vector3(1, 0, 0);
      const hit = new HitResult();
      const ok = physicsScene.capsuleCast(new Vector3(0, 0, 0), 0.3, 1.1, direction, 100, hit);

      expect(ok).to.eq(true);
      expect(hit.entity).to.eq(farBox);
      expect(hit.distance).to.be.greaterThan(0);

      root.destroy();
    });

    it("boxCast", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test boxCast with no hit
      const center = new Vector3(3, 3, 3);
      const halfExtents = new Vector3(0.5, 0.5, 0.5);
      const direction = new Vector3(0, 1, 0);
      class SweepRotation extends Quaternion {}
      const orientation = new SweepRotation();
      expect(
        physicsScene.boxCast(center, halfExtents, direction, orientation, Number.MAX_VALUE, Layer.Everything)
      ).to.eq(false);

      // Test boxCast with hit
      direction.set(-1, -1, -1);
      direction.normalize();
      const outHitResult = new HitResult();
      expect(
        physicsScene.boxCast(
          center,
          halfExtents,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test boxCast with layer mask
      expect(
        physicsScene.boxCast(center, halfExtents, direction, orientation, Number.MAX_VALUE, Layer.Layer1, outHitResult)
      ).to.eq(false);

      // Test boxCast with distance limit
      expect(
        physicsScene.boxCast(center, halfExtents, direction, orientation, 0.1, Layer.Everything, outHitResult)
      ).to.eq(false);

      // The starting volume overlaps the box, so it must be ignored by the sweep.
      center.set(0, 0, 0);
      expect(
        physicsScene.boxCast(
          center,
          halfExtents,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(false);

      // Test boxCast with rotation
      Quaternion.rotationEuler(0, Math.PI / 4, 0, orientation);
      center.set(2, 0, 0);
      direction.set(-1, 0, 0);
      expect(
        physicsScene.boxCast(
          center,
          halfExtents,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);

      // Test boxCast with multiple colliders
      const boxShape2 = sweepTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(3, 0, 0);
      direction.set(-1, 0, 0);
      expect(
        physicsScene.boxCast(
          center,
          halfExtents,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(0.79, 0.1);

      // Test boxCast with parallel direction
      center.set(0, 2, 0);
      direction.set(0, 1, 0);
      expect(
        physicsScene.boxCast(
          center,
          halfExtents,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(false);

      root.destroy();
    });

    it("boxCast - New Overloads", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      const center = new Vector3(3, 3, 3);
      const halfExtents = new Vector3(0.5, 0.5, 0.5);
      const direction = new Vector3(-1, -1, -1).normalize();
      class SweepHit extends HitResult {}
      const outHitResult = new SweepHit();

      // Test boxCast(center, halfExtents, direction, outHitResult) - direct HitResult
      expect(physicsScene.boxCast(center, halfExtents, direction, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test boxCast(center, halfExtents, direction, distance) - distance only
      expect(physicsScene.boxCast(center, halfExtents, direction, 0.1)).to.eq(false);
      expect(physicsScene.boxCast(center, halfExtents, direction, Number.MAX_VALUE)).to.eq(true);

      // Test boxCast(center, halfExtents, direction, distance, outHitResult) - distance + result
      outHitResult.distance = 0;
      expect(physicsScene.boxCast(center, halfExtents, direction, Number.MAX_VALUE, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.distance).to.be.greaterThan(0);

      // Test distance limit with result
      expect(physicsScene.boxCast(center, halfExtents, direction, 0.1, outHitResult)).to.eq(false);

      // Test distance + layerMask overloads without orientation
      boxShape.collisionLayer = Layer.Layer5;
      expect(physicsScene.boxCast(center, halfExtents, direction, 10, Layer.Layer1)).to.eq(false);
      expect(physicsScene.boxCast(center, halfExtents, direction, 10, Layer.Layer5)).to.eq(true);
      expect(physicsScene.boxCast(center, halfExtents, direction, 10, Layer.Layer1, outHitResult)).to.eq(false);
      expect(physicsScene.boxCast(center, halfExtents, direction, 10, Layer.Layer5, outHitResult)).to.eq(true);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test orientation overloads without layerMask
      const rotation = new Quaternion();
      Quaternion.rotationEuler(0, Math.PI / 4, 0, rotation);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation)).to.eq(true);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation, outHitResult)).to.eq(true);
      expect(outHitResult.collider).to.be.eq(boxShape);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation, 0.1)).to.eq(false);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation, 10)).to.eq(true);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation, 0.1, outHitResult)).to.eq(false);
      expect(physicsScene.boxCast(center, halfExtents, direction, rotation, 10, outHitResult)).to.eq(true);

      root.destroy();
    });

    it("sphereCast", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test sphereCast with no hit
      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      const direction = new Vector3(0, 1, 0);
      expect(physicsScene.sphereCast(center, radius, direction)).to.eq(false);

      // Test sphereCast with hit
      direction.set(-1, -1, -1);
      direction.normalize();
      const outHitResult = new HitResult();
      expect(
        physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, Layer.Everything, outHitResult)
      ).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test sphereCast with layer mask
      expect(physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, Layer.Layer1, outHitResult)).to.eq(
        false
      );

      // Test sphereCast with distance limit
      expect(physicsScene.sphereCast(center, radius, direction, 0.1, Layer.Everything, outHitResult)).to.eq(false);

      // Start inside the box to exercise initial-overlap filtering.
      center.set(0, 0, 0);
      expect(
        physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, Layer.Everything, outHitResult)
      ).to.eq(false);

      // Test sphereCast with multiple colliders
      const boxShape2 = sweepTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(3, 0, 0);
      direction.set(-1, 0, 0);
      expect(
        physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, Layer.Everything, outHitResult)
      ).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(1.0, 0.1);

      // Test sphereCast with parallel direction
      center.set(0, 2, 0);
      direction.set(0, 1, 0);
      expect(
        physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, Layer.Everything, outHitResult)
      ).to.eq(false);

      root.destroy();
    });

    it("sphereCast - New Overloads", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      const direction = new Vector3(-1, -1, -1).normalize();
      const outHitResult = new HitResult();

      // Test sphereCast(center, radius, direction, outHitResult) - direct HitResult
      expect(physicsScene.sphereCast(center, radius, direction, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test sphereCast(center, radius, direction, distance) - distance only
      expect(physicsScene.sphereCast(center, radius, direction, 0.1)).to.eq(false);
      expect(physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE)).to.eq(true);

      // Test sphereCast(center, radius, direction, distance, outHitResult) - distance + result
      outHitResult.distance = 0;
      expect(physicsScene.sphereCast(center, radius, direction, Number.MAX_VALUE, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.distance).to.be.greaterThan(0);

      // Test distance limit with result
      expect(physicsScene.sphereCast(center, radius, direction, 0.1, outHitResult)).to.eq(false);

      root.destroy();
    });

    it("capsuleCast", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test capsuleCast with no hit
      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      const height = 2;
      const direction = new Vector3(0, 1, 0);
      const orientation = new Quaternion();
      expect(
        physicsScene.capsuleCast(center, radius, height, direction, orientation, Number.MAX_VALUE, Layer.Everything)
      ).to.eq(false);

      // Test capsuleCast with hit
      direction.set(-1, -1, -1);
      direction.normalize();
      const outHitResult = new HitResult();
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);
      expect(outHitResult.distance).to.be.closeTo(3.717, 0.1);

      // Test capsuleCast with layer mask
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Layer1,
          outHitResult
        )
      ).to.eq(false);

      // Test capsuleCast with distance limit
      expect(
        physicsScene.capsuleCast(center, radius, height, direction, orientation, 0.1, Layer.Everything, outHitResult)
      ).to.eq(false);

      // Start inside the box to exercise initial-overlap filtering.
      center.set(0, 0, 0);
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(false);

      // Test capsuleCast with rotation
      Quaternion.rotationEuler(0, Math.PI / 4, 0, orientation);
      center.set(2, 0, 0);
      direction.set(-1, 0, 0);
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);

      // Test capsuleCast with multiple colliders
      orientation.set(0, 0, 0, 1);
      const boxShape2 = sweepTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(3, 0, 0);
      direction.set(-1, 0, 0);
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(true);
      expect(outHitResult.distance).to.be.eq(1);
      expect(outHitResult.collider).to.be.eq(boxShape2);

      // Test capsuleCast with parallel direction
      center.set(0, 2, 0);
      direction.set(0, 1, 0);
      expect(
        physicsScene.capsuleCast(
          center,
          radius,
          height,
          direction,
          orientation,
          Number.MAX_VALUE,
          Layer.Everything,
          outHitResult
        )
      ).to.eq(false);

      root.destroy();
    });

    it("uses the total height and Y-axis default orientation in capsule sweeps and overlaps", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physics = scene.physics;
      const root = scene.createRootEntity();
      const target = root.addComponent(BoxCollider);
      target.size.set(1, 1, 1);

      const radius = 0.5;
      const height = 2;
      const center = new Vector3(0, -5, 0);
      const hit = new HitResult();
      expect(physics.capsuleCast(center, radius, height, new Vector3(0, 1, 0), 10, hit)).toBe(true);
      expect(hit.collider).toBe(target);
      expect(hit.distance).toBeCloseTo(3.5, 4);

      expect(physics.overlapCapsuleAll(new Vector3(0, -1.75, 0), radius, height)).toEqual([]);
      expect(physics.overlapCapsuleAll(new Vector3(0, -1.25, 0), radius, height)).toEqual([target]);

      // Perpendicular X extent is the radius (0.5) unless orientation aligns the capsule with X.
      expect(physics.overlapCapsuleAll(new Vector3(-1.25, 0, 0), radius, height)).toEqual([]);
      expect(physics.overlapCapsuleAll(new Vector3(-0.75, 0, 0), radius, height)).toEqual([target]);
      const alignedX = new Quaternion();
      Quaternion.rotationEuler(0, 0, Math.PI / 2, alignedX);
      expect(physics.overlapCapsuleAll(new Vector3(-1.25, 0, 0), radius, height, alignedX)).toEqual([target]);

      root.destroy();
    });

    it("capsuleCast - New Overloads", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const sweepTestRoot = root.createChild("root");

      const boxShape = sweepTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      const height = 2;
      const direction = new Vector3(-1, -1, -1).normalize();
      const outHitResult: HitResult = { ...new HitResult() };

      // Test capsuleCast(center, radius, height, direction, outHitResult) - direct HitResult
      expect(physicsScene.capsuleCast(center, radius, height, direction, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test capsuleCast(center, radius, height, direction, distance) - distance only
      expect(physicsScene.capsuleCast(center, radius, height, direction, 0.1)).to.eq(false);
      expect(physicsScene.capsuleCast(center, radius, height, direction, Number.MAX_VALUE)).to.eq(true);

      // Test capsuleCast(center, radius, height, direction, distance, outHitResult) - distance + result
      outHitResult.distance = 0;
      expect(physicsScene.capsuleCast(center, radius, height, direction, Number.MAX_VALUE, outHitResult)).to.eq(true);
      expect(outHitResult.entity).to.be.eq(sweepTestRoot);
      expect(outHitResult.distance).to.be.greaterThan(0);

      // Test distance limit with result
      expect(physicsScene.capsuleCast(center, radius, height, direction, 0.1, outHitResult)).to.eq(false);

      // Test distance + layerMask overloads without orientation
      boxShape.collisionLayer = Layer.Layer5;
      expect(physicsScene.capsuleCast(center, radius, height, direction, 10, Layer.Layer1)).to.eq(false);
      expect(physicsScene.capsuleCast(center, radius, height, direction, 10, Layer.Layer5)).to.eq(true);
      expect(physicsScene.capsuleCast(center, radius, height, direction, 10, Layer.Layer1, outHitResult)).to.eq(false);
      expect(physicsScene.capsuleCast(center, radius, height, direction, 10, Layer.Layer5, outHitResult)).to.eq(true);
      expect(outHitResult.collider).to.be.eq(boxShape);

      // Test orientation overloads without layerMask
      const rotation = new Quaternion();
      Quaternion.rotationEuler(0, Math.PI / 4, 0, rotation);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation)).to.eq(true);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation, outHitResult)).to.eq(true);
      expect(outHitResult.collider).to.be.eq(boxShape);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation, 0.1)).to.eq(false);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation, 10)).to.eq(true);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation, 0.1, outHitResult)).to.eq(false);
      expect(physicsScene.capsuleCast(center, radius, height, direction, rotation, 10, outHitResult)).toBe(true);

      root.destroy();
    });

    it("overlapBoxAll", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("root");
      const overlapTestRoot = root.createChild("root");

      const boxShape = overlapTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test overlapBox with no overlap
      const center = new Vector3(3, 3, 3);
      const halfExtents = new Vector3(0.5, 0.5, 0.5);
      const orientation = new Quaternion();
      expect(physicsScene.overlapBoxAll(center, halfExtents, orientation)).to.have.length(0);

      // Test overlapBox with overlap
      center.set(0.5, 0.5, 0.5);
      const shapes1 = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything);
      expect(shapes1).to.have.length(1);
      expect(shapes1[0]).to.be.eq(boxShape);

      // Test overlapBox with layer mask
      const shapesMask = enginePhysX.sceneManager.scenes[0].physics.overlapBoxAll(
        center,
        halfExtents,
        orientation,
        Layer.Layer1
      );
      expect(shapesMask).to.have.length(0);

      center.set(0, 0, 0);
      halfExtents.set(2, 2, 2);
      const shapesContain = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything);
      expect(shapesContain).to.have.length(1);
      expect(shapesContain[0]).to.eq(boxShape);

      // Test overlapBox with rotation
      Quaternion.rotationEuler(0, Math.PI / 4, 0, orientation);
      center.set(0.5, 0, 0);
      const shapesRot = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything);
      expect(shapesRot).to.include(boxShape);

      // Test overlapBox with multiple colliders
      const boxShape2 = overlapTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(0.5, 0, 0);
      const shapesMulti = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything);
      expect(shapesMulti).to.have.length(2);
      expect(shapesMulti).to.include.members([boxShape, boxShape2]);

      // Test overlapBox with edge contact
      center.set(0.5, 0.5, 0.5);
      halfExtents.set(0.5, 0.5, 0.5);
      const shapesEdge = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything);
      expect(shapesEdge).to.have.length(2);
      expect(shapesEdge).to.include.members([boxShape, boxShape2]);

      // Test overlapBox with custom array parameter
      const customArray: Collider[] = [];
      const shapesCustom = physicsScene.overlapBoxAll(center, halfExtents, orientation, Layer.Everything, customArray);
      expect(shapesCustom).to.be.eq(customArray);
      expect(shapesCustom).to.have.length(2);
      expect(shapesCustom).to.include.members([boxShape, boxShape2]);

      root.destroy();
    });

    it("overlapBoxAll does not reuse previous rotation for degenerate quaternions", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physics = scene.physics;
      const root = scene.createRootEntity("overlap-box-zero-quaternion");
      const target = root.createChild("target");
      target.transform.setPosition(0, 1.5, 0);
      const targetCollider = target.addComponent(BoxCollider);

      try {
        const center = new Vector3(0, 0, 0);
        const halfExtents = new Vector3(2, 0.3, 0.3);
        const identity = new Quaternion();
        const vertical = new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2);
        const zero = new Quaternion(0, 0, 0, 0);
        const nearZero = new Quaternion(0, 0, 0, 1e-8);

        expect(physics.overlapBoxAll(center, halfExtents, identity)).to.have.length(0);
        expect(physics.overlapBoxAll(center, halfExtents, zero)).to.have.length(0);
        expect(physics.overlapBoxAll(center, halfExtents, nearZero)).to.have.length(0);

        expect(physics.overlapBoxAll(center, halfExtents, vertical)).to.deep.equal([targetCollider]);

        expect(physics.overlapBoxAll(center, halfExtents, zero)).to.have.length(0);
        expect(physics.overlapBoxAll(center, halfExtents, nearZero)).to.have.length(0);
      } finally {
        root.destroy();
      }
    });

    it("overlapAll preserves every shape beyond the native touch chunk", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const physicsScene = scene.physics;
      const root = scene.createRootEntity("overlap_all_many_root");
      const expectedShapes = new Set<Collider>();
      const hitCount = 257;

      for (let i = 0; i < hitCount; i++) {
        const shape = root.addComponent(BoxCollider);
        shape.size = new Vector3(1, 1, 1);
        expectedShapes.add(shape);
      }

      const center = new Vector3(0, 0, 0);
      const orientation = new Quaternion();
      const results = [
        physicsScene.overlapBoxAll(center, new Vector3(1, 1, 1), orientation),
        physicsScene.overlapSphereAll(center, 2),
        physicsScene.overlapCapsuleAll(center, 2, 8, orientation)
      ];

      for (const shapes of results) {
        expect(shapes).to.have.length(hitCount);
        expect(new Set(shapes).size).to.eq(hitCount);
        for (const shape of expectedShapes) {
          expect(shapes).to.include(shape);
        }
      }

      root.destroy();
    });

    it("overlapSphereAll", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const root = scene.createRootEntity("root");
      const overlapTestRoot = root.createChild("root");

      const boxShape = overlapTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test overlapSphere with no overlap
      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      expect(enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(center, radius)).to.have.length(0);

      // Test overlapSphere with overlap
      center.set(0.5, 0.5, 0.5);
      const s1 = enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(center, radius, Layer.Everything);
      expect(s1).to.have.length(1);
      expect(s1[0]).to.eq(boxShape);

      // Test overlapSphere with layer mask
      expect(enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(center, radius, Layer.Layer1)).to.have.length(
        0
      );

      center.set(0, 0, 0);
      let sphereRadius = 2;
      const sContain = enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(
        center,
        sphereRadius,
        Layer.Everything
      );
      expect(sContain).to.have.length(1);
      expect(sContain[0]).to.eq(boxShape);

      // Test overlapSphere with multiple colliders
      const boxShape2 = overlapTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(0.5, 0, 0);
      const sMulti = enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(
        center,
        sphereRadius,
        Layer.Everything
      );
      expect(sMulti).to.have.length(2);
      expect(sMulti).to.include.members([boxShape, boxShape2]);

      // Test overlapSphere with edge contact
      center.set(0.5, 0.5, 0.5);
      sphereRadius = 0.5;
      const sEdge = enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(center, sphereRadius, Layer.Everything);
      expect(sEdge).to.have.length(2);
      expect(sEdge).to.include.members([boxShape, boxShape2]);

      // Test overlapSphere with custom array parameter
      const customSphereArray: Collider[] = [];
      const sCustom = enginePhysX.sceneManager.scenes[0].physics.overlapSphereAll(
        center,
        sphereRadius,
        Layer.Everything,
        customSphereArray
      );
      expect(sCustom).to.be.eq(customSphereArray);
      expect(sCustom).to.have.length(2);
      expect(sCustom).to.include.members([boxShape, boxShape2]);

      root.destroy();
    });

    it("overlapCapsuleAll", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const root = scene.createRootEntity("root");
      const overlapTestRoot = root.createChild("root");

      const boxShape = overlapTestRoot.addComponent(BoxCollider);
      boxShape.size = new Vector3(1, 1, 1);

      // Test overlapCapsule with no overlap
      const center = new Vector3(3, 3, 3);
      const radius = 0.5;
      const height = 2;
      const orientation = new Quaternion();
      expect(
        enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(center, radius, height, orientation)
      ).to.have.length(0);

      // Test overlapCapsule with overlap
      center.set(0.5, 0.5, 0.5);
      const c1 = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        radius,
        height,
        orientation,
        Layer.Everything
      );
      expect(c1).to.have.length(1);
      expect(c1[0]).to.eq(boxShape);

      // Test overlapCapsule with layer mask
      expect(
        enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(center, radius, height, orientation, Layer.Layer1)
      ).to.have.length(0);

      center.set(0, 0, 0);
      let capsuleRadius = 2;
      let capsuleHeight = 8;
      const cContain = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        capsuleRadius,
        capsuleHeight,
        orientation,
        Layer.Everything
      );
      expect(cContain).to.have.length(1);
      expect(cContain[0]).to.eq(boxShape);

      // Test overlapCapsule with rotation
      Quaternion.rotationEuler(0, Math.PI / 4, 0, orientation);
      center.set(2, 0, 0);
      const cRot = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        capsuleRadius,
        capsuleHeight,
        orientation,
        Layer.Everything
      );
      expect(cRot).to.include(boxShape);

      // Test overlapCapsule with multiple colliders
      const boxShape2 = overlapTestRoot.addComponent(BoxCollider);
      boxShape2.size = new Vector3(1, 1, 1);
      boxShape2.center = new Vector3(1, 0, 0);
      center.set(0.5, 0, 0);
      const cMulti = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        capsuleRadius,
        capsuleHeight,
        orientation,
        Layer.Everything
      );
      expect(cMulti).to.have.length(2);
      expect(cMulti).to.include.members([boxShape, boxShape2]);

      // Test overlapCapsule with edge contact
      center.set(0.5, 0.5, 0.5);
      capsuleRadius = 0.5;
      capsuleHeight = 2;
      const cEdge = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        capsuleRadius,
        capsuleHeight,
        orientation,
        Layer.Everything
      );
      expect(cEdge).to.have.length(2);
      expect(cEdge).to.include.members([boxShape, boxShape2]);

      // Test overlapCapsule with custom array parameter
      const customCapsuleArray: Collider[] = [];
      const cCustom = enginePhysX.sceneManager.scenes[0].physics.overlapCapsuleAll(
        center,
        capsuleRadius,
        capsuleHeight,
        orientation,
        Layer.Everything,
        customCapsuleArray
      );
      expect(cCustom).to.be.eq(customCapsuleArray);
      expect(cCustom).to.have.length(2);
      expect(cCustom).to.include.members([boxShape, boxShape2]);

      root.destroy();
    });

    describe("Collision Group Tests", () => {
      it("should set and get collision group settings correctly", () => {
        physicsScene.setColliderLayerCollision(Layer.Layer0, Layer.Layer1, true);
        expect(physicsScene.getColliderLayerCollision(Layer.Layer0, Layer.Layer1)).to.eq(true);
        physicsScene.setColliderLayerCollision(Layer.Layer0, Layer.Layer2, false);
        expect(physicsScene.getColliderLayerCollision(Layer.Layer0, Layer.Layer2)).to.eq(false);
        physicsScene.setColliderLayerCollision(Layer.Layer1, Layer.Layer2, true);
        expect(physicsScene.getColliderLayerCollision(Layer.Layer1, Layer.Layer2)).to.eq(true);
      });

      it("should handle edge cases in collision group matrix", () => {
        const maxGroup = Layer.Layer31;

        physicsScene.setColliderLayerCollision(maxGroup, Layer.Layer0, false);
        expect(physicsScene.getColliderLayerCollision(maxGroup, Layer.Layer0)).to.eq(false);
        physicsScene.setColliderLayerCollision(maxGroup, Layer.Layer0, true);
        expect(physicsScene.getColliderLayerCollision(maxGroup, Layer.Layer0)).to.eq(true);
      });

      it("should handle invalid collision groups correctly", () => {
        const invalidGroup = -1;
        // @ts-ignore
        expect(() => physicsScene.setColliderLayerCollision(invalidGroup, Layer.Layer0, false)).to.throw();
        // @ts-ignore
        expect(() => physicsScene.setColliderLayerCollision(invalidGroup, Layer.Layer0, true)).to.throw();
      });
    });

    describe("Collision Test", () => {
      it.each([
        ["static", "static", false],
        ["dynamic", "dynamic", true],
        ["static", "dynamic", true],
        ["kinematic", "static", true],
        ["kinematic", "dynamic", true],
        ["kinematic", "kinematic", true]
      ] as const)("reports trigger overlaps for %s and %s when eligible", (first, second, emits) => {
        const root = enginePhysX.sceneManager.activeScene.createRootEntity("trigger-pair");
        root.transform.setPosition(0, 1000, 0);
        const a = root.createChild("first");
        const b = root.createChild("second");
        const enter = vi.fn();
        const stay = vi.fn();
        const exit = vi.fn();
        const collision = vi.fn();
        a.addComponent(
          class extends Script {
            onTriggerEnter = enter;
            onTriggerStay = stay;
            onTriggerExit = exit;
            onCollisionEnter = collision;
          }
        );
        setColliderProps(a, first !== "static", true, first === "kinematic");
        setColliderProps(b, second !== "static", true, second === "kinematic");

        try {
          physicsScene._update(physicsScene.fixedTimeStep);
          physicsScene._update(physicsScene.fixedTimeStep);
          b.transform.setPosition(5, 0, 0);
          physicsScene._update(physicsScene.fixedTimeStep);

          expect(enter).toHaveBeenCalledTimes(Number(emits));
          expect(stay).toHaveBeenCalledTimes(Number(emits));
          expect(exit).toHaveBeenCalledTimes(Number(emits));
          expect(collision).not.toHaveBeenCalled();
        } finally {
          root.destroy();
        }
      });

      it("starts a fresh overlap on compound ownership transfer without Stay listeners", () => {
        const root = enginePhysX.sceneManager.activeScene.createRootEntity("trigger-ownership");
        root.transform.setPosition(0, 1600, 0);
        const sensor = root.createChild("sensor");
        const trigger = sensor.addComponent(BoxCollider);
        trigger.isTrigger = true;
        const oldOwner = root.createChild("old-owner");
        const newOwner = root.createChild("new-owner");
        oldOwner.addComponent(RigidBody).isKinematic = true;
        newOwner.addComponent(RigidBody).isKinematic = true;
        const child = oldOwner.createChild("shape");
        const collider = child.addComponent(BoxCollider);
        const sensorEnter = vi.fn();
        const sensorExit = vi.fn();
        const oldExit = vi.fn();
        const newEnter = vi.fn();
        const newExit = vi.fn();
        sensor.addComponent(
          class extends Script {
            onTriggerEnter = sensorEnter;
            onTriggerExit = sensorExit;
          }
        );
        oldOwner.addComponent(
          class extends Script {
            onTriggerExit = oldExit;
          }
        );
        newOwner.addComponent(
          class extends Script {
            onTriggerEnter = newEnter;
            onTriggerExit = newExit;
          }
        );

        const step = () => physicsScene._update(physicsScene.fixedTimeStep);
        try {
          step();
          expect(sensorEnter).toHaveBeenCalledExactlyOnceWith(collider, trigger);
          newOwner.addChild(child);
          step();
          expect(oldExit).not.toHaveBeenCalled();
          expect(newEnter).toHaveBeenCalledExactlyOnceWith(trigger, collider);
          expect(sensorEnter).toHaveBeenCalledTimes(2);
          expect(sensorEnter).toHaveBeenNthCalledWith(2, collider, trigger);
          expect(sensorExit).not.toHaveBeenCalled();

          newOwner.transform.setPosition(5, 0, 0);
          step();
          expect(sensorExit).toHaveBeenCalledExactlyOnceWith(collider, trigger);
          expect(newExit).toHaveBeenCalledExactlyOnceWith(trigger, collider);
        } finally {
          root.destroy();
        }
      });

      it("Dynamic vs Dynamic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision not works, both A,B are dynamic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, false, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Static Trigger vs Static Trigger", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, both A,B are static and trigger.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, true, false);
        setColliderProps(entity2, false, true, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Static vs Static", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision not works, both A,B are static.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, false, false);
        setColliderProps(entity2, false, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Static vs Dynamic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is static and B is dynamic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, false, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Static Trigger vs Dynamic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is static and trigger, B is dynamic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, true, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).toHaveBeenCalled();
      });

      it("Static vs Dynamic Trigger", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is static, B is dynamic and trigger.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, false, false);
        setColliderProps(entity2, true, true, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).toHaveBeenCalled();
      });

      it("Dynamic Trigger vs Dynamic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is dynamic and trigger, B is dynamic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, true, false);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).toHaveBeenCalled();
      });

      it("Static Trigger vs Static", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is static and trigger, B is static.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, true, false);
        setColliderProps(entity2, false, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Dynamic Kinematic vs Static", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is dynamic and kinematic, B is static.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, false, true);
        setColliderProps(entity2, false, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Dynamic Kinematic vs Dynamic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is dynamic, and kinematic, B is dynamic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, false, true);
        setColliderProps(entity2, true, false, false);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });

      it("Static Trigger vs Dynamic Kinematic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is static and trigger, B is dynamic and kinematic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, false, true, false);
        setColliderProps(entity2, true, false, true);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).toHaveBeenCalled();
      });

      it("Dynamic Trigger vs Dynamic Kinematic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, A is dynamic and trigger, B is dynamic and kinematic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, true, false);
        setColliderProps(entity2, true, false, true);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).toHaveBeenCalled();
      });

      it("Dynamic Kinematic vs Dynamic Kinematic", () => {
        const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;

        const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
        const raycastTestRoot = root.createChild("root_collisionTest");
        const entity1 = raycastTestRoot.createChild("entity1");
        const entity2 = raycastTestRoot.createChild("entity2");
        const collisionTestScript = entity1.addComponent(CollisionTestScript);

        // Test that collision works correctly, both A,B are dynamic, kinematic.
        watchCollisionCallbacks(collisionTestScript);
        setColliderProps(entity1, true, false, true);
        setColliderProps(entity2, true, false, true);
        updatePhysics(physicsMgr);

        expect(collisionTestScript.onCollisionEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onCollisionExit).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerEnter).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerStay).not.toHaveBeenCalled();
        expect(collisionTestScript.onTriggerExit).not.toHaveBeenCalled();
      });
    });

    it("destroy with characterController", () => {
      const newScene = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(newScene);
      const root = newScene.createRootEntity("root");
      const characterController = root.addComponent(CharacterController);
      newScene.physics._update(newScene.physics.fixedTimeStep);
      newScene.destroy();
      expect(characterController.destroyed).eq(true);
      expect(newScene.destroyed).eq(true);
    });

    it("create and destroy physics objects in onCollisionEnter should work correctly", () => {
      const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");

      // Zero gravity so objects don't fall
      physicsMgr.gravity = new Vector3(0, 0, 0);

      // Create two dynamic boxes at distance, will be pushed together
      const entityA = root.createChild("boxA");
      entityA.transform.setPosition(-3, 0, 0);
      const colliderA = entityA.addComponent(RigidBody);
      entityA.addComponent(BoxCollider);

      const entityB = root.createChild("boxB");
      entityB.transform.setPosition(0, 0, 0);
      entityB.addComponent(RigidBody);
      entityB.addComponent(BoxCollider);

      let newEntity: Entity = null;
      const onCollisionEnter = vi.fn(() => {
        // Create a new physics object at the collision point (like 2048 game merge)
        newEntity = root.createChild("newBox");
        newEntity.transform.setPosition(0, 5, 0);
        newEntity.addComponent(RigidBody);
        newEntity.addComponent(BoxCollider);

        // Destroy the colliding objects
        entityA.destroy();
        entityB.destroy();
      });

      entityA.addComponent(
        class extends Script {
          onCollisionEnter(): void {
            if (!entityA.pendingDestroy) {
              onCollisionEnter();
            }
          }
        }
      );

      // Push A toward B
      colliderA.applyForce(new Vector3(1000, 0, 0));

      expect(() => updateEnginePhysics(enginePhysX)).not.toThrow();

      expect(onCollisionEnter).toHaveBeenCalled();
      expect(newEntity).not.toBeNull();
      expect(entityA.destroyed).eq(true);
      expect(entityB.destroyed).eq(true);
    });

    it("new entity created in onCollisionEnter should preserve correct position", () => {
      const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");

      physicsMgr.gravity = new Vector3(0, 0, 0);

      const entityA = root.createChild("boxA");
      entityA.transform.setPosition(-3, 0, 0);
      const colliderA = entityA.addComponent(RigidBody);
      entityA.addComponent(BoxCollider);

      const entityB = root.createChild("boxB");
      entityB.transform.setPosition(0, 0, 0);
      entityB.addComponent(RigidBody);
      entityB.addComponent(BoxCollider);

      const targetPos = new Vector3(0, 5, 0);
      let newEntity: Entity = null;

      entityA.addComponent(
        class extends Script {
          onCollisionEnter(): void {
            if (!entityA.pendingDestroy) {
              newEntity = root.createChild("newBox");
              newEntity.transform.position = targetPos.clone();
              newEntity.addComponent(RigidBody);
              newEntity.addComponent(BoxCollider);
              entityA.destroy();
              entityB.destroy();
            }
          }
        }
      );

      colliderA.applyForce(new Vector3(1000, 0, 0));

      updateEnginePhysics(enginePhysX);

      // The new body's first sync must preserve the position assigned in the callback.
      expect(newEntity).not.toBeNull();
      const pos = newEntity.transform.position;
      expect(pos.x).closeTo(targetPos.x, 0.01);
      expect(pos.y).closeTo(targetPos.y, 0.01);
      expect(pos.z).closeTo(targetPos.z, 0.01);
    });

    it("destroy entity in onCollisionEnter should not crash", () => {
      const physicsMgr = enginePhysX.sceneManager.scenes[0].physics;
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");

      physicsMgr.gravity = new Vector3(0, 0, 0);

      const entityA = root.createChild("boxA");
      entityA.transform.setPosition(-3, 0, 0);
      const colliderA = entityA.addComponent(RigidBody);
      entityA.addComponent(BoxCollider);

      const entityB = root.createChild("boxB");
      entityB.transform.setPosition(0, 0, 0);
      entityB.addComponent(RigidBody);
      entityB.addComponent(BoxCollider);

      const onCollisionEnter = vi.fn(() => {
        entityA.destroy();
        entityB.destroy();
      });

      entityA.addComponent(
        class extends Script {
          onCollisionEnter(): void {
            if (!entityA.pendingDestroy) {
              onCollisionEnter();
            }
          }
        }
      );

      colliderA.applyForce(new Vector3(1000, 0, 0));

      expect(() => updateEnginePhysics(enginePhysX)).not.toThrow();

      expect(onCollisionEnter).toHaveBeenCalled();
      expect(entityA.destroyed).eq(true);
      expect(entityB.destroyed).eq(true);
    });

    // @see https://github.com/galacean/engine/issues/2877
    it("destroy entity in onTriggerEnter should not crash", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("root");
      const entity1 = root.createChild("triggerA");
      const entity2 = root.createChild("triggerB");

      // Both at origin to guarantee overlap
      setColliderProps(entity1, false, true, false);
      setColliderProps(entity2, true, false, false);

      const onTriggerEnter = vi.fn((other: Collider) => {
        entity2.destroy();
        expect(entity2.pendingDestroy).toBe(true);
        expect(entity2.destroyed).toBe(false);
      });
      const onTriggerEnterB = vi.fn((other: Collider, self: Collider) => {
        expect(other.entity).toBe(entity1);
        expect(self.entity).toBe(entity2);
      });

      entity1.addComponent(
        class extends Script {
          onTriggerEnter(other: Collider): void {
            onTriggerEnter(other);
          }
        }
      );
      entity2.addComponent(
        class extends Script {
          onTriggerEnter(other: Collider, self: Collider): void {
            onTriggerEnterB(other, self);
          }
        }
      );

      expect(() => updateEnginePhysics(enginePhysX)).not.toThrow();

      expect(onTriggerEnter).toHaveBeenCalledTimes(1);
      expect(onTriggerEnterB).toHaveBeenCalledTimes(1);
      expect(entity2.destroyed).eq(true);
    });

    it("destroying a Collider on an active entity prevents resurrection and raycast crashes", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("destroyed-collider");
      const collider = root.addComponent(BoxCollider);
      collider.destroy();
      expect(collider.destroyed).toBe(true);

      collider.center = new Vector3(1, 0, 0);
      collider.size = new Vector3(2, 2, 2);

      const hit = new HitResult();
      expect(physicsScene.raycast(new Ray(new Vector3(-5, 0, 0), new Vector3(1, 0, 0)), hit)).toBe(false);
      expect(physicsScene.raycast(new Ray(new Vector3(1, 5, 0), new Vector3(0, -1, 0)), hit)).toBe(false);
    });

    it("normalizes non-unit query and kinematic move quaternions", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("non-unit-quat");
      const target = root.createChild("target");
      const targetCollider = target.addComponent(BoxCollider);

      const nonUnitQuat = new Quaternion(0, 2, 0, 2);
      const hit = new HitResult();
      expect(
        physicsScene.boxCast(
          new Vector3(-5, 0, 0),
          new Vector3(0.5, 0.5, 0.5),
          new Vector3(1, 0, 0),
          nonUnitQuat,
          20,
          Layer.Everything,
          hit
        )
      ).toBe(true);
      expect(hit.collider === targetCollider).toBe(true);
      expect(physicsScene.overlapBoxAll(new Vector3(0, 0, 0), new Vector3(1, 1, 1), nonUnitQuat)).toContain(
        targetCollider
      );
      expect(physicsScene.overlapCapsuleAll(new Vector3(0, 0, 0), 0.5, 2, nonUnitQuat)).toContain(targetCollider);

      const mover = root.createChild("mover");
      mover.transform.setPosition(0, 5, 0);
      mover.addComponent(BoxCollider);
      const body = mover.addComponent(RigidBody);
      body.isKinematic = true;
      body.move(new Vector3(0, 5, 0), nonUnitQuat);
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(mover.transform.rotationQuaternion.length()).toBeCloseTo(1, 4);
    });

    it("rejects non-positive or non-finite query geometry and distances without hits or inverted normals", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("invalid-query-dims");
      const target = root.createChild("target");
      const targetCollider = target.addComponent(BoxCollider);
      targetCollider.size = new Vector3(2, 2, 2);

      const hit = new HitResult();
      const dirtyHit = () => {
        hit.collider = targetCollider;
        hit.entity = target;
        hit.distance = 99;
      };
      const origin = new Vector3(-5, 0, 0);
      const dir = new Vector3(1, 0, 0);
      const idQ = new Quaternion();

      dirtyHit();
      expect(physicsScene.raycast(new Ray(origin, dir), 0, hit)).toBe(false);
      expect(hit.collider).toBeNull();
      expect(hit.distance).toBe(0);
      expect(physicsScene.raycast(new Ray(origin, dir), -5, hit)).toBe(false);
      expect(physicsScene.raycast(new Ray(origin, dir), NaN, hit)).toBe(false);

      dirtyHit();
      expect(physicsScene.boxCast(origin, new Vector3(0, 1, 1), dir, 20, hit)).toBe(false);
      expect(hit.collider).toBeNull();
      expect(hit.distance).toBe(0);
      expect(physicsScene.boxCast(origin, new Vector3(-1, 1, 1), dir, 20, hit)).toBe(false);
      expect(physicsScene.boxCast(origin, new Vector3(1, 1, 1), dir, 0, hit)).toBe(false);
      dirtyHit();
      expect(physicsScene.sphereCast(origin, 0, dir, 20, hit)).toBe(false);
      expect(hit.collider).toBeNull();
      expect(hit.distance).toBe(0);
      expect(physicsScene.sphereCast(origin, -1, dir, 20, hit)).toBe(false);
      expect(physicsScene.sphereCast(origin, NaN, dir, 20, hit)).toBe(false);
      expect(physicsScene.sphereCast(origin, 0.5, dir, -1, hit)).toBe(false);
      dirtyHit();
      expect(physicsScene.capsuleCast(origin, 0, 1, dir, 20, hit)).toBe(false);
      expect(hit.collider).toBeNull();
      expect(hit.distance).toBe(0);
      expect(physicsScene.capsuleCast(origin, -0.5, 1, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 0.5, -1, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 0.5, NaN, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 0.5, 0, dir, 20, hit)).toBe(true);
      expect(hit.distance).toBeCloseTo(3.5, 4);
      expect(hit.normal.x).toBeCloseTo(-1, 4);
      expect(physicsScene.capsuleCast(origin, 0.5, 0.5, dir, 20, hit)).toBe(true);
      expect(physicsScene.capsuleCast(origin, 0.5, 1, dir, 20, hit)).toBe(true);
      expect(physicsScene.capsuleCast(origin, 0.5, 2, dir, 20, hit)).toBe(true);
      expect(hit.normal.x).toBeCloseTo(-1, 4);
      // Degenerate sphere extent does not extend past radius 0.5 regardless of capsule height <= 2 * radius
      expect(physicsScene.capsuleCast(new Vector3(-5, 1.75, 0), 0.5, 1, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(new Vector3(-5, 1.75, 0), 0.5, 2, dir, 20, hit)).toBe(true);

      const existing = [targetCollider];
      expect(physicsScene.overlapBoxAll(new Vector3(), new Vector3(0, 1, 1), idQ, Layer.Everything, existing)).toEqual(
        []
      );
      expect(physicsScene.overlapBoxAll(new Vector3(), new Vector3(-1, 1, 1))).toEqual([]);
      existing.push(targetCollider);
      expect(physicsScene.overlapSphereAll(new Vector3(), 0, Layer.Everything, existing)).toEqual([]);
      expect(physicsScene.overlapSphereAll(new Vector3(), -1)).toEqual([]);
      existing.push(targetCollider);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0, 1, idQ, Layer.Everything, existing)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, -1)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, NaN)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, 0)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, 0.5)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, 1)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 0.5, 2)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(0, 1.75, 0), 0.5, 1)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(0, 1.25, 0), 0.5, 0.5)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(0, 1.75, 0), 0.5, 2)).toHaveLength(1);

      // Exercise values that are positive in JS but invalid after Float32 conversion.
      expect(physicsScene.boxCast(origin, new Vector3(1e-40, 1, 1), dir, 20, hit)).toBe(false);
      expect(physicsScene.boxCast(origin, new Vector3(1e40, 1, 1), dir, 20, hit)).toBe(false);
      expect(physicsScene.sphereCast(origin, 1e-40, dir, 20, hit)).toBe(false);
      expect(physicsScene.sphereCast(origin, 1e40, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 1e-40, 1, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 1e40, 1, dir, 20, hit)).toBe(false);
      expect(physicsScene.capsuleCast(origin, 1, 1e-40, dir, 20, hit)).toBe(true);
      expect(physicsScene.capsuleCast(origin, 1, 1e40, dir, 20, hit)).toBe(false);
      expect(physicsScene.overlapBoxAll(new Vector3(), new Vector3(1e-40, 1, 1))).toEqual([]);
      expect(physicsScene.overlapBoxAll(new Vector3(), new Vector3(1e40, 1, 1))).toEqual([]);
      expect(physicsScene.overlapSphereAll(new Vector3(), 1e-40)).toEqual([]);
      expect(physicsScene.overlapSphereAll(new Vector3(), 1e40)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 1e-40, 1)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 1e40, 1)).toEqual([]);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 1, 1e-40)).toHaveLength(1);
      expect(physicsScene.overlapCapsuleAll(new Vector3(), 1, 1e40)).toEqual([]);
    });

    it("stops remaining physics substeps when an onPhysicsUpdate callback deactivates the scene", () => {
      const scene = new Scene(enginePhysX);
      enginePhysX.sceneManager.addScene(scene);
      const root = scene.createRootEntity("deactivate-in-substep");
      let armed = false;
      let calls = 0;
      root.addComponent(
        class extends Script {
          override onPhysicsUpdate(): void {
            if (!armed) return;
            calls++;
            scene.isActive = false;
          }
        }
      );
      try {
        enginePhysX.update();
        armed = true;
        scene.physics._update(scene.physics.fixedTimeStep * 3);
        expect(calls).toBe(1);
      } finally {
        scene.destroy();
      }
    });

    it("defers mass and inertia recomputation across queries until simulation or mass-dependent RigidBody APIs", () => {
      const scene = enginePhysX.sceneManager.activeScene;
      const root = scene.createRootEntity("deferred-mass");
      const bodyEntity = root.createChild("body");
      const body = bodyEntity.addComponent(RigidBody);
      body.useGravity = false;
      const child = bodyEntity.createChild("box");
      const box = child.addComponent(BoxCollider);
      box.size = new Vector3(2, 2, 2);

      const controllerEntity = root.createChild("controller");
      controllerEntity.transform.setPosition(50, 0, 0);
      const controller = controllerEntity.addComponent(CharacterController);

      physicsScene._update(physicsScene.fixedTimeStep);
      const actor = body._nativeActor!;
      const updateMass = vi.spyOn(actor, "updateMassAndInertia");
      const setMassProps = vi.spyOn(actor, "setMassProperties");

      body.mass = 8;
      child.transform.setPosition(4, 0, 0);
      box.size = new Vector3(1, 2, 2);

      const hit = new HitResult();
      expect(physicsScene.raycast(new Ray(new Vector3(0, 0, 0), new Vector3(1, 0, 0)), 20, hit)).toBe(true);
      expect(hit.collider).toBe(box);
      expect(hit.distance).toBeCloseTo(3.5, 4);
      expect(physicsScene.overlapSphereAll(new Vector3(4, 0, 0), 0.1)).toEqual([box]);
      expect(box.getClosestPoint(new Vector3(3, 0, 0), new Vector3())).toBeCloseTo(0.5, 4);
      controller.move(new Vector3(0, 0, 0.1), 0.001, physicsScene.fixedTimeStep);
      expect(updateMass).not.toHaveBeenCalled();
      expect(setMassProps).not.toHaveBeenCalled();

      expect(body.centerOfMass.x).toBeCloseTo(4, 5);
      expect(updateMass).toHaveBeenCalledExactlyOnceWith(8, null, null);

      body.mass = 12;
      expect(physicsScene.raycast(new Ray(new Vector3(0, 0, 0), new Vector3(1, 0, 0)), 20, hit)).toBe(true);
      expect(updateMass).toHaveBeenCalledTimes(1);

      physicsScene._update(physicsScene.fixedTimeStep);
      expect(updateMass).toHaveBeenCalledTimes(2);
      expect(updateMass).toHaveBeenLastCalledWith(12, null, null);
    });

    it("restarts every trigger pair after a compound body leaves and re-enters simulation", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("compound-triggers");
      root.transform.setPosition(0, 1900, 0);
      const zone = root.addComponent(BoxCollider);
      zone.size.set(40, 2, 2);
      zone.isTrigger = true;
      const entered = new Set<Collider>();
      root.addComponent(
        class extends Script {
          override onTriggerEnter(other: Collider): void {
            entered.add(other);
          }
        }
      );
      const group = root.createChild();
      const body = group.addComponent(RigidBody);
      body.useGravity = false;
      const shapes = new Set<Collider>();
      for (let i = 0; i < 17; i++) {
        const child = group.createChild();
        child.transform.position.x = i * 2 - 16;
        shapes.add(child.addComponent(BoxCollider));
      }
      try {
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(entered).toEqual(shapes);
        entered.clear();
        body.enabled = false;
        physicsScene._update(physicsScene.fixedTimeStep);
        body.enabled = true;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(entered).toEqual(shapes);
      } finally {
        root.destroy();
      }
    });

    it("retires trigger pairs when colliding shape IDs wrap past the last slot", () => {
      const scene = physicsBackend.createPhysicsScene();
      const material = physicsBackend.createPhysicsMaterial({
        staticFriction: 0,
        dynamicFriction: 0,
        bounciness: 0,
        frictionCombine: 0,
        bounceCombine: 0
      });
      const position = new Vector3();
      const rotation = new Quaternion();
      const zone = physicsBackend.createStaticActor(position, rotation);
      const body = physicsBackend.createDynamicActor({ ...dynamicActorOptions(position, rotation), isKinematic: true });
      const size = new Vector3(1, 1, 1);
      const trigger = physicsBackend.createBoxShape(0xffffffff, size, material);
      // IDs 15 and 32 both start at slot 15 in a 16-slot table. ID 32 wraps to slot 0.
      const shapes = [15, 32, 0].map((id) => physicsBackend.createBoxShape(id, size, material));
      try {
        trigger.setIsTrigger(true);
        zone.addShape(trigger);
        scene.addActor(zone);
        scene.addActor(body);
        for (let i = 0; i < shapes.length; i++) {
          body.addShape(shapes[i]);
          expect(scene.update(1 / 60).triggerEvents).toHaveLength(i + 1);
        }
        body.removeShape(shapes[0]);
        body.removeShape(shapes[1]);
        expect(scene.update(1 / 60).triggerEvents).toMatchObject([{ shape0Id: 0, shape1Id: 0xffffffff }]);
        body.removeShape(shapes[2]);
        expect(scene.update(1 / 60).triggerEvents).toHaveLength(0);
      } finally {
        scene.removeActor(body);
        scene.removeActor(zone);
        body.destroy();
        zone.destroy();
        for (let i = 0; i < shapes.length; i++) shapes[i].destroy();
        trigger.destroy();
        material.destroy();
        scene.destroy();
      }
    });

    it("keeps surviving trigger pairs through gc after a crowd leaves", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("crowd");
      root.transform.position.y = 1850;
      const zone = root.createChild("zone");
      zone.addComponent(RigidBody).isKinematic = true;
      zone.addComponent(BoxCollider).isTrigger = true;
      const stays: Collider[] = [];
      const exits: Collider[] = [];
      zone.addComponent(
        class extends Script {
          override onTriggerStay(other: Collider): void {
            stays.push(other);
          }
          override onTriggerExit(other: Collider): void {
            exits.push(other);
          }
        }
      );
      try {
        const crowd = Array.from({ length: 65 }, () => root.createChild().addComponent(BoxCollider));
        physicsScene._update(physicsScene.fixedTimeStep);
        const survivors = crowd.slice(-5);
        for (let i = 0; i < crowd.length - survivors.length; i++) crowd[i].enabled = false;
        enginePhysX.resourceManager.gc();
        // Removing one more collider needs the rebuilt counts. Moving the zone needs the rebuilt pairs.
        survivors.pop()!.enabled = false;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(stays).toHaveLength(survivors.length);
        expect(new Set(stays)).toEqual(new Set(survivors));

        zone.transform.position.x = 10;
        physicsScene._update(physicsScene.fixedTimeStep);
        expect(exits).toHaveLength(survivors.length);
        expect(new Set(exits)).toEqual(new Set(survivors));
      } finally {
        root.destroy();
      }
    });

    it("retires trigger pairs on unregister, restarts them on re-enable and trims pools on gc", () => {
      enginePhysX.resourceManager.gc();
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("trigger-prune-and-pool");
      root.transform.setPosition(0, 1800, 0);

      const zone = root.createChild("zone");
      zone.addComponent(RigidBody).isKinematic = true;
      const zoneCollider = zone.addComponent(BoxCollider);
      zoneCollider.isTrigger = true;
      zoneCollider.size.set(4, 4, 4);

      const stays: Collider[] = [];
      const enters: Collider[] = [];
      const exits: Collider[] = [];
      zone.addComponent(
        class extends Script {
          override onTriggerEnter(other: Collider): void {
            enters.push(other);
          }
          override onTriggerStay(other: Collider): void {
            stays.push(other);
          }
          override onTriggerExit(other: Collider): void {
            exits.push(other);
          }
        }
      );

      const persistent = root.createChild("persistent").addComponent(BoxCollider);
      const transient = root.createChild("transient").addComponent(BoxCollider);

      physicsScene._update(physicsScene.fixedTimeStep);
      expect(enters).toHaveLength(2);
      const native = physicsScene._nativePhysicsScene as unknown as {
        _triggerEventPool: ITriggerEvent[];
      };
      const triggerPool = native._triggerEventPool;

      const dispatchPool = (physicsScene as any)._dispatchReceivers as (RigidBody | Collider | null)[];
      expect(dispatchPool.length).toBeGreaterThanOrEqual(8);
      expect(dispatchPool.every((slot) => slot === null)).toBe(true);

      // Silently retire one pair while the other stays active.
      transient.enabled = false;
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(exits).toHaveLength(0);
      expect(stays).toEqual([persistent]);
      expect(triggerPool).toHaveLength(1);

      // Re-enabling must emit a fresh Enter using the retired pair slot.
      enters.length = 0;
      transient.enabled = true;
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(enters).toEqual([transient]);
      expect(triggerPool).toHaveLength(0);

      // Retiring the remaining pairs when no triggers remain active returns entries to the pool too.
      persistent.enabled = false;
      transient.enabled = false;
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(triggerPool).toHaveLength(2);

      enginePhysX.resourceManager.gc();
      expect(dispatchPool).toHaveLength(0);
      expect(triggerPool).toHaveLength(0);

      enters.length = 0;
      transient.enabled = true;
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(enters).toEqual([transient]);
      enters.length = 0;
      transient.enabled = false;
      expect(triggerPool).toHaveLength(1);
      transient.enabled = true;
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(enters).toEqual([transient]);
      expect(exits).toHaveLength(0);
      transient.destroy();
      expect(triggerPool).toHaveLength(1);
    });

    it("dispatches all trigger events before collision events within a step even with silent trigger stays", () => {
      const root = enginePhysX.sceneManager.activeScene.createRootEntity("event-order");
      const order: string[] = [];

      const silentA = root.createChild("silent-a");
      silentA.transform.setPosition(0, 1900, 0);
      silentA.addComponent(BoxCollider).isTrigger = true;
      const silentB = root.createChild("silent-b");
      silentB.transform.setPosition(0, 1900, 0);
      silentB.addComponent(RigidBody).isKinematic = true;
      silentB.addComponent(BoxCollider);

      const solid = root.createChild("solid");
      solid.transform.setPosition(0, 2000, 0);
      solid.addComponent(BoxCollider).size.set(2, 2, 2);
      solid.addComponent(RigidBody).useGravity = false;

      const zone = root.createChild("zone");
      zone.transform.setPosition(0, 2000, 0);
      const trigger = zone.addComponent(BoxCollider);
      trigger.size.set(2, 2, 2);
      trigger.isTrigger = true;

      const probe = root.createChild("probe");
      probe.transform.setPosition(-5, 2000, 0);
      probe.addComponent(BoxCollider).size.set(1, 1, 1);
      const body = probe.addComponent(RigidBody);
      body.isKinematic = true;
      probe.addComponent(
        class extends Script {
          override onTriggerEnter(): void {
            order.push("triggerEnter");
          }
          override onTriggerStay(): void {
            order.push("triggerStay");
          }
          override onTriggerExit(): void {
            order.push("triggerExit");
          }
          override onCollisionEnter(): void {
            order.push("collisionEnter");
          }
          override onCollisionStay(): void {
            order.push("collisionStay");
          }
          override onCollisionExit(): void {
            order.push("collisionExit");
          }
        }
      );

      // Prime the silent trigger pair into Stay while the probe is still separated.
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(order).toEqual([]);

      // Move into overlap with both trigger and solid colliders in the same step.
      probe.transform.setPosition(-0.2, 2000, 0);
      body.move(new Vector3(0, 2000, 0));
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(order).toEqual(["triggerEnter", "collisionEnter"]);

      order.length = 0;
      body.move(new Vector3(0.2, 2000, 0));
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(order).toEqual(["triggerStay", "collisionStay"]);

      order.length = 0;
      probe.transform.setPosition(5, 2000, 0);
      body.move(new Vector3(5.1, 2000, 0));
      physicsScene._update(physicsScene.fixedTimeStep);
      expect(order).toEqual(["triggerExit", "collisionExit"]);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      for (const root of enginePhysX.sceneManager.activeScene.rootEntities.slice()) {
        root.destroy();
      }
      for (const scene of enginePhysX.sceneManager.scenes.slice(1)) {
        scene.destroy();
      }
      physicsScene.setColliderLayerCollision(Layer.Layer0, Layer.Layer2, true);
    });
  });
});
