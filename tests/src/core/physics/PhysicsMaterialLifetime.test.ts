import { createPhysics } from "../../utils/physics";
import { BoxCollider, Engine, PhysicsMaterial } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { Ray, Vector3 } from "@galacean/engine-math";
import { describe, expect, it, vi } from "vitest";

function addBox(engine: Engine): BoxCollider {
  return engine.sceneManager.activeScene.createRootEntity().addComponent(BoxCollider);
}

function hitsBox(engine: Engine): boolean {
  return engine.sceneManager.activeScene.physics.raycast(new Ray(new Vector3(0, 0, 3), new Vector3(0, 0, -1)), 10);
}

describe("PhysicsMaterial lifetime", () => {
  it("shares one lazy default material per engine and disposes it on engine.destroy without affecting sibling engines", async () => {
    const physics = createPhysics();
    const createMaterial = vi.spyOn(physics, "createPhysicsMaterial");
    const first = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
    expect(createMaterial).not.toHaveBeenCalled();

    const firstCollider = addBox(first);
    const firstClone = firstCollider.entity.clone();
    first.sceneManager.activeScene.addRootEntity(firstClone);
    expect(firstCollider.material).toBeNull();
    expect(firstClone.getComponent(BoxCollider).material).toBeNull();
    expect(hitsBox(first)).toBe(true);
    expect(createMaterial).toHaveBeenCalledTimes(1);
    expect(first.resourceManager.findResourcesByType(PhysicsMaterial)).toHaveLength(0);

    const firstMaterial = createMaterial.mock.results[0].value;
    const destroyFirstMaterial = vi.spyOn(firstMaterial, "destroy");
    let second: Engine | undefined;
    let graphicsOnly: Engine | undefined;
    try {
      graphicsOnly = await WebGLEngine.create({ canvas: document.createElement("canvas") });
      graphicsOnly.destroy();
      expect(createMaterial).toHaveBeenCalledTimes(1);

      second = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
      expect(createMaterial).toHaveBeenCalledTimes(1);
      const receiving = addBox(second);
      const clone = receiving.entity.clone();
      second.sceneManager.activeScene.addRootEntity(clone);
      expect(clone.getComponent(BoxCollider).material).toBeNull();
      expect(hitsBox(second)).toBe(true);
      expect(createMaterial).toHaveBeenCalledTimes(2);

      const secondMaterial = createMaterial.mock.results[1].value;
      expect(secondMaterial).not.toBe(firstMaterial);
      const destroySecondMaterial = vi.spyOn(secondMaterial, "destroy");

      first.resourceManager.gc();
      expect(destroyFirstMaterial).not.toHaveBeenCalled();

      first.destroy();
      expect(destroyFirstMaterial).toHaveBeenCalledTimes(1);
      expect(destroySecondMaterial).not.toHaveBeenCalled();

      second.resourceManager.gc();
      expect(destroySecondMaterial).not.toHaveBeenCalled();
      expect(hitsBox(second)).toBe(true);
      addBox(second);
      expect(hitsBox(second)).toBe(true);
      expect(createMaterial).toHaveBeenCalledTimes(2);

      second.destroy();
      expect(destroySecondMaterial).toHaveBeenCalledTimes(1);
    } finally {
      graphicsOnly?.destroy();
      first.destroy();
      second?.destroy();
      physics.destroy();
      vi.restoreAllMocks();
    }
  });

  it("creates and disposes a fresh default material for each sequential Engine on a still-running runtime", async () => {
    const physics = createPhysics();
    const createMaterial = vi.spyOn(physics, "createPhysicsMaterial");
    try {
      for (let i = 0; i < 2; i++) {
        const engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
        let destroyMaterial: ReturnType<typeof vi.spyOn> | undefined;
        try {
          addBox(engine);
          expect(hitsBox(engine)).toBe(true);
          expect(createMaterial).toHaveBeenCalledTimes(i + 1);
          destroyMaterial = vi.spyOn(createMaterial.mock.results[i].value, "destroy");
        } finally {
          engine.destroy();
        }
        expect(destroyMaterial).toHaveBeenCalledTimes(1);
      }
      expect(createMaterial.mock.results[1].value).not.toBe(createMaterial.mock.results[0].value);
    } finally {
      physics.destroy();
      vi.restoreAllMocks();
    }
  });

  it("restores the shared default on an existing Collider after resetting its assigned material", async () => {
    const physics = createPhysics();
    const createMaterial = vi.spyOn(physics, "createPhysicsMaterial");
    const engine = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics });
    const collider = addBox(engine);
    const assigned = new PhysicsMaterial(engine);
    try {
      collider.material = assigned;
      expect(hitsBox(engine)).toBe(true);
      collider.enabled = false;
      collider.material = null;
      expect(collider.material).toBeNull();
      expect(assigned.refCount).toBe(0);
      engine.resourceManager.gc();
      expect(assigned.destroyed).toBe(true);
      collider.enabled = true;
      expect(hitsBox(engine)).toBe(true);
      expect(createMaterial).toHaveBeenCalledTimes(2);
    } finally {
      engine.destroy();
      physics.destroy();
      vi.restoreAllMocks();
    }
  });

  it.each(["new backend", "same backend"])("recreates the default material after restart with the %s", async (mode) => {
    const firstPhysics = createPhysics();
    const createFirst = vi.spyOn(firstPhysics, "createPhysicsMaterial");
    const first = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: firstPhysics });
    addBox(first);
    expect(hitsBox(first)).toBe(true);
    const material = createFirst.mock.results[0].value;
    const destroyFirst = vi.spyOn(material, "destroy");
    first.destroy();
    expect(destroyFirst).toHaveBeenCalledTimes(1);
    firstPhysics.destroy();

    const secondPhysics = mode === "same backend" ? firstPhysics : createPhysics();
    createFirst.mockClear();
    const createSecond = vi.spyOn(secondPhysics, "createPhysicsMaterial");
    let second: Engine | undefined;
    try {
      second = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: secondPhysics });
      expect(createSecond).not.toHaveBeenCalled();
      const collider = addBox(second);
      expect(collider.material).toBeNull();
      expect(hitsBox(second)).toBe(true);
      expect(createSecond).toHaveBeenCalledTimes(1);
      expect(createSecond.mock.results[0].value).not.toBe(material);
    } finally {
      second?.destroy();
      secondPhysics.destroy();
      vi.restoreAllMocks();
    }
  });

  it("isolates native physics backends across concurrent Engines and rejects creation after Engine.destroy", async () => {
    const physicsA = createPhysics();
    const physicsB = createPhysics();
    const createOnA = vi.spyOn(physicsA, "createPhysicsMaterial");
    const createOnB = vi.spyOn(physicsB, "createPhysicsMaterial");
    let engineA: Engine | undefined;
    let engineB: Engine | undefined;
    try {
      engineA = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: physicsA });
      const colliderA = addBox(engineA);
      expect(hitsBox(engineA)).toBe(true);
      expect(createOnA).toHaveBeenCalledTimes(1);

      engineB = await WebGLEngine.create({ canvas: document.createElement("canvas"), physics: physicsB });
      addBox(engineB);
      expect(hitsBox(engineB)).toBe(true);
      expect(createOnB).toHaveBeenCalledTimes(1);

      const materialA = new PhysicsMaterial(engineA);
      expect(createOnA).toHaveBeenCalledTimes(2);
      expect(createOnB).toHaveBeenCalledTimes(1);
      colliderA.material = materialA;
      expect(hitsBox(engineA)).toBe(true);

      engineA.destroy();
      expect(() => new PhysicsMaterial(engineA!)).toThrow(/Physics is not initialized/);
      expect(createOnA).toHaveBeenCalledTimes(2);

      new PhysicsMaterial(engineB);
      expect(createOnB).toHaveBeenCalledTimes(2);
    } finally {
      engineA?.destroy();
      engineB?.destroy();
      physicsA.destroy();
      physicsB.destroy();
      vi.restoreAllMocks();
    }
  });
});
