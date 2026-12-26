import { dependentComponents, DependentMode, Entity, MeshRenderer, Script } from "@galacean/engine-core";
import { WebGLEngine } from "@galacean/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

@dependentComponents(MeshRenderer)
class CustomScriptA extends Script {}

class CustomScriptB extends CustomScriptA {}

describe("Component dependencies", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
  });

  afterAll(() => engine.destroy());

  it("checks inherited dependencies when adding a component", () => {
    const entity = new Entity(engine);
    expect(() => entity.addComponent(CustomScriptB)).toThrow("Should add MeshRenderer before adding CustomScriptA");
    entity.destroy();
  });

  it("leaves a required component intact so removal can be retried", () => {
    const entity = new Entity(engine);
    const renderer = entity.addComponent(MeshRenderer);
    const script = entity.addComponent(CustomScriptB);
    expect(() => renderer.destroy()).toThrow("Should remove CustomScriptA before remove MeshRenderer");
    expect(renderer.destroyed).toBe(false);
    expect(entity.getComponent(MeshRenderer)).toBe(renderer);

    script.destroy();
    renderer.destroy();
    expect(entity.getComponent(MeshRenderer)).toBeNull();
    entity.destroy();
  });

  it.each([DependentMode.CheckOnly, DependentMode.AutoAdd])(
    "preserves component order and references after replacing a dependency (mode %i)",
    (mode) => {
      const removed: string[] = [];
      class Provider extends Script {}
      class Replacement extends Provider {
        onDestroy(): void {
          removed.push("replacement");
        }
      }
      @dependentComponents(Provider, mode)
      class Consumer extends Script {
        target: Provider;
        onDestroy(): void {
          removed.push("consumer");
        }
      }

      const source = new Entity(engine);
      const first = source.addComponent(Provider);
      const consumer = source.addComponent(Consumer);
      consumer.target = source.addComponent(Replacement);
      first.destroy();

      const clone = source.clone();
      const scripts = clone.getComponents(Script, []);
      expect(scripts).toHaveLength(2);
      expect(scripts[0]).toBeInstanceOf(Consumer);
      expect(scripts[1]).toBeInstanceOf(Replacement);
      expect((scripts[0] as Consumer).target).toBe(scripts[1]);
      expect(scripts[1]).not.toBe(consumer.target);
      source.destroy();
      expect(removed).toEqual(["consumer", "replacement"]);
      clone.destroy();
    }
  );

  it("keeps the captured dependency when a constructor adds a component during cloning", () => {
    class Extra extends Script {}
    class Provider extends Script {}
    @dependentComponents(Provider)
    class Consumer extends Script {
      provider: Provider;
      extra: Extra;

      constructor(owner: Entity) {
        super(owner);
        this.provider = owner.getComponent(Provider);
        this.extra = owner.addComponent(Extra);
      }
    }

    const source = new Entity(engine);
    const first = source.addComponent(Provider);
    const consumer = source.addComponent(Consumer);
    consumer.provider = source.addComponent(Provider);
    first.destroy();
    const clone = source.clone();
    const cloned = clone.getComponent(Consumer);
    expect(cloned.provider).toBe(clone.getComponent(Provider));
    expect(cloned.extra).toBe(clone.getComponent(Extra));
    const scripts = clone.getComponents(Script, []);
    expect(new Set(scripts).size).toBe(scripts.length);
    source.destroy();
    clone.destroy();
  });

  it("allows a destruction callback to remove another component", () => {
    const entity = new Entity(engine);
    const first = entity.addComponent(Script);
    class Cleanup extends Script {
      onDestroy(): void {
        first.destroy();
      }
    }
    entity.addComponent(Cleanup);
    entity.destroy();
    expect(first.destroyed).toBe(true);
    expect(entity.transform.destroyed).toBe(true);
  });

  it("rejects only the removal that would leave a dependency cycle", () => {
    class Provider extends Script {}
    @dependentComponents(Provider)
    class Consumer extends Script {}
    @dependentComponents(Consumer)
    class DependentProvider extends Provider {}

    const entity = new Entity(engine);
    const first = entity.addComponent(Provider);
    entity.addComponent(Consumer);
    entity.addComponent(DependentProvider);
    const last = entity.addComponent(Provider);
    first.destroy();
    expect(() => last.destroy()).toThrow(/dependency cycle/);
    expect(last.destroyed).toBe(false);
    entity.clone().destroy();
    entity.destroy();
  });

  it("keeps a queued component pending when a nested removal fails", () => {
    const root = engine.sceneManager.activeScene.createRootEntity();
    const renderer = root.addComponent(MeshRenderer);
    const consumer = root.addComponent(CustomScriptB);

    class Driver extends Script {
      onUpdate(): void {
        this.destroy();
        consumer.destroy();
        renderer.destroy();
      }

      onDestroy(): void {
        expect(() => renderer.destroy()).toThrow("Should remove CustomScriptA");
        expect(renderer.pendingDestroy).toBe(true);
      }
    }
    root.addComponent(Driver);

    engine.update();
    expect(renderer.destroyed).toBe(true);
    root.destroy();
  });

  it("checks dependencies at frame end and keeps later requests queued after a rejection", () => {
    const root = engine.sceneManager.activeScene.createRootEntity();
    const renderer = root.addComponent(MeshRenderer);
    const sibling = root.createChild();
    let consumer: CustomScriptB;
    let deferred: boolean;

    class Driver extends Script {
      onUpdate(): void {
        if (!consumer) {
          renderer.destroy();
          consumer = root.addComponent(CustomScriptB);
          sibling.destroy();
        } else {
          consumer.destroy();
          renderer.destroy();
          deferred = renderer.pendingDestroy;
        }
      }
    }
    root.addComponent(Driver);

    expect(() => engine.update()).toThrow("Should remove CustomScriptA");
    expect(renderer.destroyed).toBe(false);
    expect(renderer.pendingDestroy).toBe(false);
    expect(sibling.pendingDestroy).toBe(true);
    engine.update();
    expect(deferred).toBe(true);
    expect(sibling.destroyed).toBe(true);
    expect(renderer.destroyed).toBe(true);
    root.destroy();
  });
});
