import { Entity, Scene, Script, WebGLEngine } from "@galacean/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Component lifecycle during callbacks", () => {
  let engine: WebGLEngine;
  let source: Scene;
  let group: Entity;

  beforeEach(async () => {
    engine = await WebGLEngine.create({ canvas: document.createElement("canvas") });
    source = engine.sceneManager.activeScene;
    group = source.createRootEntity();
  });

  afterEach(() => engine.destroy());

  // Children are deactivated in reverse order, so this callback runs before the target's.
  function onDisableFirst(action: () => void) {
    group.createChild().addComponent(
      class extends Script {
        override onDisable() {
          action();
        }
      }
    );
  }

  it.each(["parent", "root", "inactive"])("moves pending script updates to the new scene (%s)", (mode) => {
    const destination = new Scene(engine);
    engine.sceneManager.addScene(destination);
    const receiver = destination.createRootEntity();
    const branch = group.createChild();
    const target = branch.createChild();
    const update = vi.fn();
    target.addComponent(
      class extends Script {
        override onUpdate() {
          update();
        }
      }
    );
    onDisableFirst(() => {
      if (mode === "inactive") target.isActive = false;
      if (mode === "root") destination.addRootEntity(branch);
      else receiver.addChild(branch);
    });

    group.isActive = false;
    expect(target.scene).toBe(destination);
    source.isActive = false;
    if (mode === "inactive") {
      engine.update();
      expect(update).not.toHaveBeenCalled();
      target.isActive = true;
    }
    engine.update();
    expect(update).toHaveBeenCalledOnce();
    source.isActive = true;
    engine.update();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("finishes child exits before changing scene ownership even if a component removes itself", () => {
    const destination = new Scene(engine);
    engine.sceneManager.addScene(destination);
    const parent = group.createChild("parent");
    const child = parent.createChild("child");
    const exits: string[] = [];
    class Watch extends Script {
      override _onDisableInScene() {
        if (this.scene === source && parent.scene === source && child.scene === source) exits.push(this.entity.name);
        super._onDisableInScene();
      }
    }
    parent.addComponent(Watch);
    child.addComponent(
      class extends Script {
        override _onDisableInScene() {
          super._onDisableInScene();
          this.destroy();
        }
      }
    );
    child.addComponent(Watch);
    onDisableFirst(() => destination.addRootEntity(parent));
    group.isActive = false;
    expect(exits).toEqual(["child", "parent"]);
  });

  it("keeps the registration when reparenting within the same scene", () => {
    const receiver = source.createRootEntity();
    const target = group.createChild();
    const script = target.addComponent(Script);
    const exit = vi.spyOn(script, "_onDisableInScene");
    onDisableFirst(() => receiver.addChild(target));
    group.isActive = false;
    expect(exit).not.toHaveBeenCalled();
  });

  it("pairs disable and enable when a sibling detaches the target before its turn", () => {
    const target = group.createChild();
    const script = target.addComponent(Script);
    const disable = vi.spyOn(script, "onDisable");
    const enable = vi.spyOn(script, "onEnable");
    onDisableFirst(() => group.removeChild(target));
    group.isActive = false;
    expect(disable).toHaveBeenCalledOnce();
    source.addRootEntity(target);
    expect(enable).toHaveBeenCalledOnce();
  });

  it("disables a script exactly once when a sibling destroys it", () => {
    const script = group.createChild().addComponent(Script);
    const disable = vi.spyOn(script, "onDisable");
    const destroy = vi.spyOn(script, "onDestroy");
    onDisableFirst(() => script.destroy());
    group.isActive = false;
    expect(disable).toHaveBeenCalledOnce();
    expect(disable).toHaveBeenCalledBefore(destroy);
  });

  it("never enables a script destroyed in onAwake", () => {
    const enable = vi.fn();
    group.addComponent(
      class extends Script {
        override onAwake() {
          this.destroy();
        }
        override onEnable() {
          enable();
        }
      }
    );
    expect(enable).not.toHaveBeenCalled();
  });

  it("releases the activation guard when a callback throws", () => {
    const script = group.addComponent(Script);
    vi.spyOn(script, "onDisable").mockImplementationOnce(() => {
      throw new Error("callback failed");
    });
    expect(() => {
      group.isActive = false;
    }).toThrow("callback failed");
    expect(() => {
      group.isActive = true;
    }).not.toThrow();
  });
});
