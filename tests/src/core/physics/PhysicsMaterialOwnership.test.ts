import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BoxCollider,
  CapsuleCollider,
  MeshCollider,
  PhysicsMaterial,
  PlaneCollider,
  Ray,
  Script,
  SphereCollider,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { createPhysics } from "../../utils/physics";

const colliderTypes = [BoxCollider, CapsuleCollider, MeshCollider, PlaneCollider, SphereCollider];

describe("PhysicsMaterial ownership", () => {
  let engine: WebGLEngine;
  const physics = createPhysics();

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
  });
  afterEach(() => {
    engine.sceneManager.activeScene.rootEntities.slice().forEach((entity) => entity.destroy());
    engine.resourceManager.gc();
    vi.restoreAllMocks();
  });
  afterAll(() => engine.destroy());

  it.each(colliderTypes)("balances shared material references through %s cloning and destruction", (Type) => {
    const entity = engine.sceneManager.activeScene.createRootEntity();
    const collider = entity.addComponent(Type);
    const createMaterial = vi.spyOn(physics, "createPhysicsMaterial");
    const material = new PhysicsMaterial(engine);
    collider.material = material;
    const nativeDestroy = vi.spyOn(createMaterial.mock.results[0].value, "destroy");
    createMaterial.mockClear();
    expect(material.engine).toBe(engine);
    expect(material.refCount).toBe(1);

    const clone = entity.clone();
    const clonedCollider = clone.getComponent(Type)!;
    expect(clonedCollider).not.toBe(collider);
    expect(clonedCollider.material).toBe(material);
    expect(material.refCount).toBe(2);
    expect(createMaterial).not.toHaveBeenCalled();
    expect(material.destroy()).toBe(false);

    entity.destroy();
    expect(material.refCount).toBe(1);
    engine.resourceManager.gc();
    expect(material.destroyed).toBe(false);
    clone.destroy();
    expect(material.refCount).toBe(0);
    expect(material.destroyed).toBe(false);
    expect(nativeDestroy).not.toHaveBeenCalled();
    engine.resourceManager.gc();
    expect(material.destroyed).toBe(true);
    expect(nativeDestroy).toHaveBeenCalledTimes(1);
    material.destroy();
    expect(nativeDestroy).toHaveBeenCalledTimes(1);
  });

  it("retains material while a Collider is disabled or outside the scene and releases replacements for GC", () => {
    const scene = engine.sceneManager.activeScene;
    const entity = scene.createRootEntity();
    const collider = entity.addComponent(BoxCollider);
    const original = new PhysicsMaterial(engine);
    collider.material = original;
    const material = new PhysicsMaterial(engine);
    collider.material = material;
    expect(original.refCount).toBe(0);
    expect(original.destroyed).toBe(false);
    expect(material.refCount).toBe(1);
    collider.material = material;
    collider.enabled = false;
    scene.removeRootEntity(entity);
    engine.resourceManager.gc();
    expect(original.destroyed).toBe(true);
    expect(material.destroyed).toBe(false);
    expect(material.refCount).toBe(1);
    scene.createRootEntity("parent").addChild(entity);
    collider.enabled = true;
    expect(material.refCount).toBe(1);
    entity.destroy();
    expect(material.refCount).toBe(0);
    expect(material.destroyed).toBe(false);
    engine.resourceManager.gc();
    expect(material.destroyed).toBe(true);
  });

  it("registers unused materials for GC and honors the ordinary GC opt-out", () => {
    const material = new PhysicsMaterial(engine);
    const retained = new PhysicsMaterial(engine);
    retained.isGCIgnored = true;
    const resources = engine.resourceManager.findResourcesByType(PhysicsMaterial);
    expect(resources.includes(material)).toBe(true);
    expect(resources.includes(retained)).toBe(true);
    engine.resourceManager.gc();
    expect(material.destroyed).toBe(true);
    expect(retained.destroyed).toBe(false);
    expect(engine.resourceManager.findResourcesByType(PhysicsMaterial).includes(material)).toBe(false);
    retained.isGCIgnored = false;
    engine.resourceManager.gc();
    expect(retained.destroyed).toBe(true);
  });

  it("destroys only the owning engine's materials even when engines share a physics backend", async () => {
    const other = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
    const material = new PhysicsMaterial(engine);
    const otherMaterial = new PhysicsMaterial(other);
    const collider = engine.sceneManager.activeScene.createRootEntity().addComponent(BoxCollider);
    collider.material = material;
    try {
      other.sceneManager.activeScene.createRootEntity().addComponent(BoxCollider).material = otherMaterial;
      other.destroy();
      expect(otherMaterial.destroyed).toBe(true);
      expect(material.destroyed).toBe(false);
      material.bounciness = 0.4;
      engine.update();
      expect(collider.material.bounciness).toBe(0.4);
    } finally {
      other.destroy();
    }
  });

  it.each(colliderTypes)(
    "rejects cross-engine assignment without changing a %s material or reference counts",
    async (Type) => {
      const other = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
      const collider = engine.sceneManager.activeScene.createRootEntity().addComponent(Type);
      const shared = new PhysicsMaterial(engine);
      const foreign = new PhysicsMaterial(other);
      const createMaterial = vi.spyOn(physics, "createPhysicsMaterial");
      try {
        expect(() => (collider.material = foreign)).toThrow(/another engine/);
        expect(collider.material).toBeNull();
        expect(foreign.refCount).toBe(0);
        collider.material = shared;
        expect(() => (collider.material = foreign)).toThrow(/another engine/);
        expect(createMaterial).not.toHaveBeenCalled();
        expect(collider.material).toBe(shared);
        expect(shared.refCount).toBe(1);
        expect(foreign.refCount).toBe(0);
      } finally {
        other.destroy();
      }
    }
  );

  it("defers forced destruction during a frame and keeps refCount non-negative after Collider teardown", () => {
    const material = new PhysicsMaterial(engine);
    const entity = engine.sceneManager.activeScene.createRootEntity();
    entity.addComponent(BoxCollider).material = material;
    let pendingDuringUpdate = false;
    class DestroyMaterial extends Script {
      override onUpdate(): void {
        material.destroy(true);
        pendingDuringUpdate = material.pendingDestroy && !material.destroyed;
        this.enabled = false;
      }
    }
    entity.addComponent(DestroyMaterial);
    engine.update();
    expect(pendingDuringUpdate).toBe(true);
    expect(material.destroyed).toBe(true);
    expect(material.refCount).toBe(0);
    entity.destroy();
    expect(material.refCount).toBe(0);
  });

  it("rejects a destroyed material without replacing the assigned one", () => {
    const scene = engine.sceneManager.activeScene;
    const assignedEntity = scene.createRootEntity();
    const box = assignedEntity.addComponent(BoxCollider);
    const validMaterial = new PhysicsMaterial(engine);
    const destroyedMaterial = new PhysicsMaterial(engine);
    expect(destroyedMaterial.destroy()).toBe(true);
    box.material = validMaterial;
    expect(() => (box.material = destroyedMaterial)).toThrow(/has been destroyed/);
    expect(box.material).toBe(validMaterial);
    expect(validMaterial.refCount).toBe(1);
  });

  it("uses the default material when a bound material is destroyed before shape creation or rebuild", () => {
    const scene = engine.sceneManager.activeScene;
    const createBoxShape = vi.spyOn(physics, "createBoxShape");
    const other = scene.createRootEntity();
    other.transform.setPosition(5, 0, 0);
    other.addComponent(BoxCollider);
    const capsule = scene.createRootEntity().addComponent(CapsuleCollider);
    const rebuiltMaterial = new PhysicsMaterial(engine);
    capsule.material = rebuiltMaterial;
    const originRay = new Ray(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    expect(scene.physics.raycast(originRay)).toBe(true);
    const defaultMaterial = createBoxShape.mock.calls[0][2];

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(rebuiltMaterial.destroy(true)).toBe(true);
    expect(() => (capsule.material = rebuiltMaterial)).toThrow(/has been destroyed/);
    capsule.height = 0.5;
    const createSphereShape = vi.spyOn(physics, "createSphereShape");
    expect(scene.physics.raycast(originRay)).toBe(true);
    expect(createSphereShape.mock.calls[0][2]).toBe(defaultMaterial);

    const preSyncEntity = scene.createRootEntity();
    preSyncEntity.transform.setPosition(10, 0, 0);
    const preSyncMaterial = new PhysicsMaterial(engine);
    preSyncEntity.addComponent(BoxCollider).material = preSyncMaterial;
    expect(preSyncMaterial.destroy(true)).toBe(true);
    expect(scene.physics.raycast(new Ray(new Vector3(10, 0, 5), new Vector3(0, 0, -1)))).toBe(true);
    expect(createBoxShape.mock.calls[1][2]).toBe(defaultMaterial);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("allows reassigning and replacing a material after resetting to the default", () => {
    const collider = engine.sceneManager.activeScene.createRootEntity().addComponent(BoxCollider);
    const original = new PhysicsMaterial(engine);
    collider.material = original;
    collider.material = null;
    expect(collider.material).toBeNull();
    expect(original.refCount).toBe(0);
    expect(original.destroyed).toBe(false);
    collider.material = original;
    expect(original.refCount).toBe(1);
    const replacement = original.clone();
    collider.material = replacement;
    expect(replacement).not.toBe(original);
    expect(replacement.engine).toBe(engine);
    expect(replacement.refCount).toBe(1);
    engine.resourceManager.gc();
    expect(original.destroyed).toBe(true);
    expect(replacement.destroyed).toBe(false);
  });

  it("clones independently in the same engine", () => {
    const material = new PhysicsMaterial(engine);
    material.bounciness = 0.7;
    const clone = material.clone();
    expect(clone.engine).toBe(engine);
    expect(clone.refCount).toBe(0);
    expect(clone).not.toBe(material);
    expect(engine.resourceManager.findResourcesByType(PhysicsMaterial).includes(clone)).toBe(true);
    expect(clone.bounciness).toBe(0.7);
    clone.bounciness = 0.2;
    expect(material.bounciness).toBe(0.7);
  });
});
