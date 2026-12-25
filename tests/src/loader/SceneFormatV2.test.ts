import "@galacean/engine-loader";
import {
  AssetPromise,
  AssetType,
  AudioSource,
  BackgroundTextureFillMode,
  BackgroundMode,
  BloomEffect,
  Camera,
  DataObject,
  DiffuseMode,
  Entity,
  FogMode,
  JSONAsset,
  Loader,
  MeshRenderer,
  ParticleCurve,
  ParticleCurveMode,
  ParticleRenderer,
  PointerEventData,
  PostProcess,
  Scene,
  Script,
  ShadowCascadesMode,
  ShadowResolution,
  Signal,
  Transform
} from "@galacean/engine-core";
import { PrefabResource } from "../../../packages/loader/src/prefab/PrefabResource";
import type { SceneFile } from "../../../packages/loader/src/schema/SceneSchema";
import { applySceneData } from "../../../packages/loader/src/SceneLoader";
import {
  ParserContext,
  ParserType
} from "../../../packages/loader/src/resource-deserialize/resources/parser/ParserContext";
import { ReflectionParser } from "../../../packages/loader/src/resource-deserialize/resources/parser/ReflectionParser";
import { SceneParser } from "../../../packages/loader/src/resource-deserialize/resources/scene/SceneParser";
import { WebGLEngine } from "@galacean/engine";
import { Button, ScaleTransition, registerGUI } from "@galacean/engine-ui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

registerGUI();
Loader.registerClass("Transform", Transform);
Loader.registerClass("Camera", Camera);
Loader.registerClass("PostProcess", PostProcess);
Loader.registerClass("BloomEffect", BloomEffect);

class TestValueType extends DataObject {
  x = 0;
  y = 0;
}
Loader.registerClass("TestValueType", TestValueType);

class ConstructorValueType extends DataObject {
  label = "";

  constructor(
    readonly seed: unknown,
    readonly child: TestValueType
  ) {
    super();
  }
}
Loader.registerClass("ConstructorValueType", ConstructorValueType);

class EventReceiver extends Script {
  receive = vi.fn();
}
Loader.registerClass("EventReceiver", EventReceiver);

let engine: WebGLEngine;

beforeAll(async function () {
  const canvasDOM = document.createElement("canvas");
  canvasDOM.width = 100;
  canvasDOM.height = 100;
  engine = await WebGLEngine.create({ canvas: canvasDOM });
});

afterAll(() => {
  engine?.destroy();
});

// ---------------------------------------------------------------------------
// ReflectionParser — $ prefix props resolution
// ---------------------------------------------------------------------------

describe("ReflectionParser v2 props resolution", () => {
  it("should resolve primitive values directly", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      name: "test",
      value: 42,
      flag: true
    });
    expect(target.name).to.equal("test");
    expect(target.value).to.equal(42);
    expect(target.flag).to.equal(true);
  });

  it("rejects a protected property before applying sibling assignments", async () => {
    const parser = new ReflectionParser(new ParserContext(engine, ParserType.Scene, new Scene(engine)), []);
    const target = { enabled: true, update() {} };
    await expect(parser.parseProps(target, { enabled: false, update: 1 })).rejects.toThrow(
      "Protected serialized property"
    );
    expect(target.enabled).toBe(true);
    await expect(parser.parseProps(target, { update: { $class: "Camera" } })).rejects.toThrow(
      "Protected serialized property"
    );
  });

  it("only overwrites class fields that still refer to an allowed registered class", async () => {
    class Original extends Script {}
    class Replacement extends Script {}
    Loader.registerClass("ReplacedScript", Original);
    Loader.registerClass("ReplacedScript", Replacement);
    const scene = new Scene(engine);
    const parser = new ReflectionParser(new ParserContext(engine, ParserType.Scene, scene), []);
    try {
      for (const type of [Original, Loader.getClass("Engine")]) {
        await expect(parser.parseProps({ type }, { type: null })).rejects.toThrow(
          "Protected serialized property: type"
        );
      }
    } finally {
      scene.destroy();
    }
  });

  it("should resolve nested plain objects recursively", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      nested: { a: 1, b: { c: 2 } }
    });
    expect(target.nested).to.deep.equal({ a: 1, b: { c: 2 } });
  });

  it("should modify existing object properties in place", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const original = { x: 0, y: 0, z: 0 };
    const target: any = { position: original };
    await parser.parseProps(target, {
      position: { x: 1, y: 2, z: 3 }
    });
    // Should modify in place, not replace
    expect(target.position).to.equal(original);
    expect(target.position.x).to.equal(1);
    expect(target.position.y).to.equal(2);
    expect(target.position.z).to.equal(3);
  });

  it("should resolve arrays recursively", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      items: [1, "two", { key: 3 }]
    });
    expect(target.items).to.deep.equal([1, "two", { key: 3 }]);
  });

  it("should resolve $entity by flat index", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity0 = new Entity(engine, "entity0");
    const entity1 = new Entity(engine, "entity1");
    context.entityInstances[0] = entity0;
    context.entityInstances[1] = entity1;

    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      target: { $entity: [1] }
    });
    expect(target.target).to.equal(entity1);
  });

  it("should resolve missing $entity to null", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      target: { $entity: [999] }
    });
    expect(target.target).to.be.null;
  });

  it("should resolve $entity deep child by path", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const root = new Entity(engine, "root");
    const child = new Entity(engine, "child");
    const grandchild = new Entity(engine, "grandchild");
    root.addChild(child);
    child.addChild(grandchild);
    context.entityInstances[0] = root;

    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      a: { $entity: [0] },
      b: { $entity: [0, 0] },
      c: { $entity: [0, 0, 0] }
    });
    expect(target.a).to.equal(root);
    expect(target.b).to.equal(child);
    expect(target.c).to.equal(grandchild);
  });

  it("should resolve $entity with out-of-range path element to null", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const root = new Entity(engine, "root");
    context.entityInstances[0] = root;

    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      target: { $entity: [0, 5] }
    });
    expect(target.target).to.be.null;
  });

  it("should throw a clear error when $ref index is out of range", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};

    await expect(
      parser.parseProps(target, {
        asset: { $ref: 0 }
      })
    ).rejects.toThrow("ReflectionParser: invalid ref index 0 for $ref");
  });

  it("should resolve $component by entity index + type + index", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = new Entity(engine, "test");
    context.entityInstances[0] = entity;

    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      comp: { $component: { entity: [0], type: "Transform", index: 0 } }
    });
    expect(target.comp).to.equal(entity.transform);
  });
});

// ---------------------------------------------------------------------------
// ReflectionParser — calls execution
// ---------------------------------------------------------------------------

describe("ReflectionParser calls resolution", () => {
  it("should resolve $class call args as constructors for factory-style methods", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const entity = new Entity(engine, "post-process");
    const postProcess = entity.addComponent(PostProcess);

    await parser.parseCalls(postProcess, [
      {
        method: "addEffect",
        args: [{ $class: "BloomEffect" }],
        result: {
          props: {
            threshold: { value: 0.9 },
            scatter: { value: 0.6 },
            intensity: { value: 1.5 }
          }
        }
      }
    ]);

    const effect = postProcess.getEffect(BloomEffect);
    expect(effect).to.be.instanceOf(BloomEffect);
    expect(effect.threshold.value).to.equal(0.9);
    expect(effect.scatter.value).to.equal(0.6);
    expect(effect.intensity.value).to.equal(1.5);
  });

  it("applies deferred props before ordered renderer calls", async () => {
    const scene = new Scene(engine);
    const renderer = scene.createRootEntity().addComponent(MeshRenderer);
    const parser = new ReflectionParser(new ParserContext(engine, ParserType.Scene, scene), [{ url: "enabled" }]);
    let finish!: (value: boolean) => void;
    const delayed = new Promise<boolean>((resolve) => (finish = resolve));
    const load = vi.spyOn(engine.resourceManager, "getResourceByRef").mockReturnValue(delayed as any);
    const order: string[] = [];
    const set = vi.spyOn(renderer, "setMaterial").mockImplementation(async () => {
      order.push(renderer.enabled ? "enabled" : "disabled");
      await Promise.resolve();
      order.push("first done");
    });
    vi.spyOn(renderer, "setMaterials").mockImplementation(() => {
      order.push("second");
    });
    try {
      const parsing = parser.parseMutationBlock(renderer, {
        props: { enabled: { $ref: 0 } },
        calls: [
          { method: "setMaterial", args: [null] },
          { method: "setMaterials", args: [[]] }
        ]
      });
      await Promise.resolve();
      expect(set).not.toHaveBeenCalled();
      finish(false);
      await parsing;
      expect(order).toEqual(["disabled", "first done", "second"]);
    } finally {
      load.mockRestore();
      scene.destroy();
    }
  });

  it("keeps component references assignable without making them nested mutation targets", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = scene.createRootEntity();
    const renderer = entity.addComponent(MeshRenderer);
    context.entityInstances.push(entity);
    const parser = new ReflectionParser(context, []);
    const target = { renderer: null as MeshRenderer | null };
    await parser.parseProps(target, { renderer: { $component: { entity: [0], type: "MeshRenderer", index: 0 } } });
    expect(target.renderer).toBe(renderer);
    await expect(parser.parseProps(target, { renderer: { enabled: false } })).rejects.toThrow("own mutation block");
    await expect(
      parser.parseCalls(target, [{ target: ["renderer"], method: "setMaterial", args: [null] }])
    ).rejects.toThrow("own mutation block");
    expect(renderer.enabled).toBe(true);
    await parser.parseProps(target, { renderer: null });
    expect(target.renderer).toBeNull();
    scene.destroy();
  });

  it("distinguishes constructors, component references and configuration calls", async () => {
    const scene = new Scene(engine);
    const parser = new ReflectionParser(new ParserContext(engine, ParserType.Scene, scene), []);
    const entity = scene.createRootEntity();
    const script = entity.addComponent(EventReceiver);
    await expect(parser.parseProps(script, { value: { $type: "Camera" } })).rejects.toThrow("$type");
    await expect(parser.parseCalls(script, [{ method: "receive" }])).rejects.toThrow("Disallowed");
    await expect(
      parser.parseCalls(entity.addComponent(PostProcess), [{ method: "addEffect", args: [{ $class: "Camera" }] }])
    ).rejects.toThrow("PostProcessEffect");
    expect(script.receive).not.toHaveBeenCalled();
    scene.destroy();
  });

  it("initializes a Button transition through the registered UI component", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const button = scene.createRootEntity().addComponent(Button);
    await parser.parseCalls(button, [{ method: "addTransition", args: [{ $type: "ScaleTransition" }] }]);
    expect(button.transitions[0]).toBeInstanceOf(ScaleTransition);
    scene.destroy();
  });

  it("passes a component reference to a sub-emitter and configures the returned slot", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const renderer = scene.createRootEntity().addComponent(ParticleRenderer);
    const child = scene.createRootEntity().addComponent(ParticleRenderer);
    context.entityInstances.push(child.entity);
    const target = ["generator", "subEmitters"];
    await parser.parseCalls(renderer, [
      { target, method: "clear" },
      {
        target,
        method: "addSubEmitter",
        args: [{ $component: { entity: [0], type: "ParticleRenderer", index: 0 } }, 0],
        result: { props: { emitProbability: 0.5 } }
      }
    ]);
    const slot = renderer.generator.subEmitters.subEmitters[0];
    expect(slot.emitter).toBe(child);
    expect(slot.emitProbability).toBe(0.5);
    scene.destroy();
  });

  it("should restore particle curves and bursts through existing public APIs", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const entity = new Entity(engine, "particle");
    const renderer = entity.addComponent(ParticleRenderer);

    await parser.parseMutationBlock(renderer, {
      props: {
        generator: {
          main: {
            startDelay: {
              mode: ParticleCurveMode.Curve,
              curveMax: {
                $type: "ParticleCurve",
                $args: [
                  { $type: "CurveKey", $args: [0, 1] },
                  { $type: "CurveKey", $args: [1, 2] }
                ]
              }
            }
          }
        }
      },
      calls: [
        { target: ["generator", "emission"], method: "clearBurst" },
        {
          target: ["generator", "emission"],
          method: "addBurst",
          args: [
            {
              $type: "Burst",
              $args: [0.5, { $type: "ParticleCompositeCurve", $args: [8] }, { $number: "Infinity" }, 0.1]
            }
          ]
        }
      ]
    });

    const curve = renderer.generator.main.startDelay.curve;
    expect(curve).to.be.instanceOf(ParticleCurve);
    expect(curve.keys.map(({ time, value }) => [time, value])).to.deep.equal([
      [0, 1],
      [1, 2]
    ]);
    expect(renderer.generator.emission.bursts).to.have.length(1);
    expect(renderer.generator.emission.bursts[0].time).to.equal(0.5);
    expect(renderer.generator.emission.bursts[0].count.constant).to.equal(8);
    expect(renderer.generator.emission.bursts[0].cycles).to.equal(Infinity);
    entity.destroy();
  });
});

// ---------------------------------------------------------------------------
// SceneParser — v2 entity tree construction
// ---------------------------------------------------------------------------

describe("SceneParser v2 entity tree", () => {
  function createSceneData(
    entities: SceneFile["entities"],
    components: SceneFile["components"],
    rootEntities: number[],
    refs: SceneFile["refs"] = []
  ): SceneFile {
    return {
      version: "2.0",
      refs,
      entities,
      components,
      scene: {
        rootEntities,
        background: {
          mode: 0,
          color: [0.25, 0.25, 0.25, 1]
        },
        ambient: {
          diffuseMode: 0,
          diffuseIntensity: 1,
          specularIntensity: 1
        }
      }
    };
  }

  it("should reject scene data without the v2 version marker", () => {
    const data = {
      entities: [{ name: "Entity" }],
      components: [],
      scene: {
        rootEntities: [0],
        background: {
          mode: BackgroundMode.SolidColor,
          color: [0.25, 0.25, 0.25, 1]
        }
      }
    } as any;

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);

    expect(() => new SceneParser(data, context, scene)).toThrow(
      'Unsupported scene format version "undefined". Expected "2.0".'
    );
  });

  it("should build single-root entity tree from flat array", async () => {
    const data = createSceneData([{ name: "Root", children: [1, 2] }, { name: "Camera" }, { name: "Light" }], [], [0]);

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    expect(scene.rootEntitiesCount).to.equal(1);
    const root = scene.rootEntities[0];
    expect(root.name).to.equal("Root");
    expect(root.childCount).to.equal(2);
    expect(root.children[0].name).to.equal("Camera");
    expect(root.children[1].name).to.equal("Light");
  });

  it("should build multi-root entity tree", async () => {
    const data = createSceneData([{ name: "Root1", children: [2] }, { name: "Root2" }, { name: "Child" }], [], [0, 1]);

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    expect(scene.rootEntitiesCount).to.equal(2);
    expect(scene.rootEntities[0].name).to.equal("Root1");
    expect(scene.rootEntities[1].name).to.equal("Root2");
    expect(scene.rootEntities[0].childCount).to.equal(1);
    expect(scene.rootEntities[0].children[0].name).to.equal("Child");
  });

  it("notifies the parser when a nested prefab entity is created", async () => {
    const data = createSceneData(
      [{ name: "Root" }, { instance: { asset: 0 } }],
      [],
      [0, 1],
      [{ url: "nested.prefab" }]
    );
    const scene = new Scene(engine);
    const prefab = new PrefabResource(engine, "nested.prefab");
    prefab._root = new Entity(engine, "Nested");
    const load = vi
      .spyOn(engine.resourceManager, "getResourceByRef")
      .mockReturnValueOnce(new AssetPromise((resolve) => resolve(prefab)));
    const created: string[] = [];
    class ObservingSceneParser extends SceneParser {
      protected override _onEntityCreated(entity: Entity): void {
        created.push(entity.name);
      }
    }

    try {
      const parser = new ObservingSceneParser(data, new ParserContext(engine, ParserType.Scene, scene), scene);
      parser.start();
      await parser.promise;
      expect(created).to.deep.equal(["Root", "Nested"]);
    } finally {
      load.mockRestore();
      scene.destroy();
      prefab.destroy();
    }
  });

  it("should apply entity transforms from Vec3Tuple", async () => {
    const data = createSceneData(
      [
        {
          name: "Entity",
          position: [1, 2, 3],
          rotation: [45, 90, 0],
          scale: [2, 2, 2]
        }
      ],
      [],
      [0]
    );

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const entity = scene.rootEntities[0];
    expect(entity.transform.position.x).to.equal(1);
    expect(entity.transform.position.y).to.equal(2);
    expect(entity.transform.position.z).to.equal(3);
    expect(entity.transform.rotation.x).to.equal(45);
    expect(entity.transform.rotation.y).to.equal(90);
    expect(entity.transform.rotation.z).to.equal(0);
    expect(entity.transform.scale.x).to.equal(2);
    expect(entity.transform.scale.y).to.equal(2);
    expect(entity.transform.scale.z).to.equal(2);
  });

  it("should set entity isActive and layer", async () => {
    const data = createSceneData([{ name: "Inactive", isActive: false, layer: 3 }], [], [0]);

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const entity = scene.rootEntities[0];
    expect(entity.isActive).to.equal(false);
    expect(entity.layer).to.equal(3);
  });

  it("should handle deep entity nesting", async () => {
    const data = createSceneData(
      [{ name: "A", children: [1] }, { name: "B", children: [2] }, { name: "C", children: [3] }, { name: "D" }],
      [],
      [0]
    );

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const a = scene.rootEntities[0];
    expect(a.name).to.equal("A");
    expect(a.children[0].name).to.equal("B");
    expect(a.children[0].children[0].name).to.equal("C");
    expect(a.children[0].children[0].children[0].name).to.equal("D");
  });

  it("should default missing transform to identity", async () => {
    const data = createSceneData([{ name: "Default" }], [], [0]);

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const entity = scene.rootEntities[0];
    expect(entity.transform.position.x).to.equal(0);
    expect(entity.transform.position.y).to.equal(0);
    expect(entity.transform.position.z).to.equal(0);
    expect(entity.transform.scale.x).to.equal(1);
    expect(entity.transform.scale.y).to.equal(1);
    expect(entity.transform.scale.z).to.equal(1);
  });

  it("should add components and apply props (Stage 3-4)", async () => {
    const data = createSceneData(
      [{ name: "CamEntity", components: [0] }],
      [{ type: "Camera", props: { nearClipPlane: 0.5, farClipPlane: 500 } }],
      [0]
    );

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const entity = scene.rootEntities[0];
    const camera = entity.getComponent(Camera);
    expect(camera).to.not.be.null;
    expect(camera.nearClipPlane).to.equal(0.5);
    expect(camera.farClipPlane).to.equal(500);
  });

  it("should apply component calls with $class args through scene parsing", async () => {
    const data = createSceneData(
      [{ name: "PostProcessEntity", components: [0] }],
      [
        {
          type: "PostProcess",
          props: { isGlobal: true, priority: 2 },
          calls: [
            {
              method: "addEffect",
              args: [{ $class: "BloomEffect" }],
              result: {
                props: {
                  threshold: { value: 0.85 },
                  intensity: { value: 1.25 }
                }
              }
            }
          ]
        } as any
      ],
      [0]
    );

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await parser.promise;

    const postProcess = scene.rootEntities[0].getComponent(PostProcess);
    const effect = postProcess.getEffect(BloomEffect);
    expect(postProcess.priority).to.equal(2);
    expect(effect).to.be.instanceOf(BloomEffect);
    expect(effect.threshold.value).to.equal(0.85);
    expect(effect.intensity.value).to.equal(1.25);
  });

  it("binds a button to a handler initialized during onAwake", async () => {
    class AwakeReceiver extends Script {
      receive!: (event: PointerEventData) => void;

      override onAwake(): void {
        this.receive = vi.fn();
      }
    }
    Loader.registerClass("AwakeReceiver", AwakeReceiver);
    const listener = {
      target: { $component: { entity: [1], type: "AwakeReceiver", index: 0 } },
      methodName: "receive"
    };
    const data = createSceneData(
      [{ components: [0] }, { components: [1] }],
      [{ type: "Button", props: { onClick: { $signal: [listener] } } }, { type: "AwakeReceiver" }],
      [0, 1]
    );
    const scene = new Scene(engine);
    try {
      const parser = new SceneParser(data, new ParserContext(engine, ParserType.Scene, scene), scene);
      parser.start();
      await parser.promise;
      const receiver = scene.rootEntities[1].getComponent(AwakeReceiver)!;
      expect(receiver.receive).toBeUndefined();
      engine.sceneManager.addScene(scene);
      const event = new PointerEventData();
      scene.rootEntities[0].getComponent(Button)!.onClick.invoke(event);
      expect(receiver.receive).toHaveBeenCalledExactlyOnceWith(event);
    } finally {
      scene.destroy();
    }
  });

  it("should throw a clear error when component type is not registered", async () => {
    const data = createSceneData([{ name: "Entity", components: [0] }], [{ type: "UnregisteredComponent999" }], [0]);

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new SceneParser(data, context, scene);
    parser.start();
    await expect(parser.promise).rejects.toThrow("UnregisteredComponent999");
  });

  it("should collect dependent assets from refs array", () => {
    const data: SceneFile = {
      version: "2.0",
      refs: [
        { url: "nested.prefab" },
        { url: "component-call.mat" },
        { url: "override-call.mat" },
        { url: "texture.png", key: "mipmap" }
      ],
      entities: [{ name: "Root", components: [0] }],
      components: [{ type: "Camera" }],
      scene: {
        rootEntities: [0],
        background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
        ambient: {
          diffuseMode: DiffuseMode.SolidColor,
          diffuseIntensity: 1,
          specularIntensity: 1
        }
      }
    };

    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    context._setTaskCompleteProgress = () => {};
    const parser = new SceneParser(data, context, scene);
    const getResourceByRef = vi
      .spyOn(engine.resourceManager as any, "getResourceByRef")
      .mockResolvedValue({ _addReferCount() {} } as any);

    let collectedRefs: Array<{ url: string; key?: string }>;
    try {
      parser._collectDependentAssets(data);
      collectedRefs = getResourceByRef.mock.calls.map((args) => args[0] as any);
    } finally {
      getResourceByRef.mockRestore();
    }
    expect(collectedRefs).to.have.length(4);
    expect(collectedRefs.map((r) => r.url)).to.deep.equal([
      "nested.prefab",
      "component-call.mat",
      "override-call.mat",
      "texture.png"
    ]);
    expect(collectedRefs[3].key).to.equal("mipmap");
  });
});

// ---------------------------------------------------------------------------
// ReflectionParser — $signal binding
// ---------------------------------------------------------------------------

describe("ReflectionParser $signal resolution", () => {
  it("binds a script signal with resolved arguments and rejects invalid handler names", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = scene.createRootEntity();
    const receiver = entity.addComponent(EventReceiver);
    context.entityInstances.push(entity);
    const parser = new ReflectionParser(context, [{ url: "item" }]);
    const target = { onClick: new Signal() };
    const listener = {
      target: { $component: { entity: [0], type: "EventReceiver", index: 0 } },
      methodName: "receive"
    };
    const asset = { name: "asset" };
    const load = vi.spyOn(engine.resourceManager, "getResourceByRef").mockResolvedValue(asset as any);
    try {
      for (const methodName of ["", "onUpdate", "_private"]) {
        await expect(
          parser.parseProps(target, { onClick: { $signal: [{ ...listener, methodName }] } })
        ).rejects.toThrow(/signal|handler/);
      }
      await parser.parseProps(target, {
        onClick: {
          $signal: [
            {
              ...listener,
              args: [
                { $ref: 0 },
                { $type: "TestValueType", x: 3, y: 4 },
                { $entity: [0] },
                { $component: { entity: [0], type: "Transform", index: 0 } }
              ]
            }
          ]
        }
      });
      target.onClick.invoke();
      expect(receiver.receive).toHaveBeenCalledOnce();
      const [resource, value, owner, transform] = receiver.receive.mock.calls[0];
      expect(resource).toBe(asset);
      expect(value).toBeInstanceOf(TestValueType);
      expect(value).toMatchObject({ x: 3, y: 4 });
      expect(owner).toBe(entity);
      expect(transform).toBe(entity.transform);
    } finally {
      load.mockRestore();
      scene.destroy();
    }
  });

  it("invokes a built-in component handler only when the button is clicked", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = scene.createRootEntity();
    const audio = entity.addComponent(AudioSource);
    const button = scene.createRootEntity().addComponent(Button);
    context.entityInstances.push(entity);
    const play = vi.spyOn(audio, "play").mockImplementation(() => {});
    const parser = new ReflectionParser(context, []);
    await parser.parseProps(button, {
      onClick: {
        $signal: [{ target: { $component: { entity: [0], type: "AudioSource", index: 0 } }, methodName: "play" }]
      }
    });
    expect(play).not.toHaveBeenCalled();
    button.onClick.invoke(new PointerEventData());
    expect(play).toHaveBeenCalledOnce();
    scene.destroy();
  });

  it("binds an uncached asset, nested props and a cached asset in declaration order", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = scene.createRootEntity();
    const receiver = entity.addComponent(EventReceiver);
    context.entityInstances.push(entity);
    const refs = [{ url: "cold.json" }, { url: "warm.json" }];
    const parser = new ReflectionParser(context, refs);
    const listener = {
      target: { $component: { entity: [0], type: "EventReceiver", index: 0 } },
      methodName: "receive"
    };
    const resources = refs.map(({ url }) => ({
      virtualPath: url,
      path: URL.createObjectURL(new Blob(["{}"], { type: "application/json" })),
      type: AssetType.JSON
    }));
    const manager = engine.resourceManager;
    manager.registerVirtualResources(resources);
    const signal = new Signal();
    const target = { onClick: signal };
    try {
      // Only the last listener's resource is cached. It can resolve before both earlier arguments.
      const warm = await manager.load<JSONAsset>("warm.json");
      await parser.parseProps(target, {
        onClick: {
          $signal: [
            { ...listener, args: [{ $ref: 0 }] },
            { ...listener, args: [{ mode: "hard" }] },
            { ...listener, target: { $component: { entity: [1], type: "EventReceiver", index: 0 } } },
            { ...listener, args: [{ $ref: 1 }] }
          ]
        }
      });
      expect(target.onClick).toBe(signal);
      signal.invoke();
      expect(receiver.receive).toHaveBeenCalledTimes(3);
      expect(receiver.receive.mock.calls[0][0]).toBe(manager.getFromCache("cold.json"));
      expect(receiver.receive).toHaveBeenNthCalledWith(2, { mode: "hard" });
      expect(receiver.receive.mock.calls[2][0]).toBe(warm);
    } finally {
      for (const { virtualPath, path } of resources) {
        manager.getFromCache<JSONAsset>(virtualPath)?.destroy();
        URL.revokeObjectURL(path);
      }
      manager.unregisterVirtualResources(refs.map(({ url }) => url));
      scene.destroy();
    }
  });

  it("requires an initialized Signal even if the property has an on method", async () => {
    const scene = new Scene(engine);
    const parser = new ReflectionParser(new ParserContext(engine, ParserType.Scene, scene), []);
    for (const onClick of [undefined, { on: vi.fn() }]) {
      await expect(parser.parseProps({ onClick }, { onClick: { $signal: [] } })).rejects.toThrow("$signal");
    }
    scene.destroy();
  });

  it("should return null when $component references an unregistered type", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const entity = new Entity(engine, "test");
    context.entityInstances[0] = entity;

    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      comp: { $component: { entity: [0], type: "NonExistentType999", index: 0 } }
    });
    expect(target.comp).to.be.null;
  });
});

// ---------------------------------------------------------------------------
// ReflectionParser — $type polymorphic resolution
// ---------------------------------------------------------------------------

describe("ReflectionParser $type resolution", () => {
  it("should construct $type instance and apply remaining props", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      value: { $type: "TestValueType", x: 10, y: 20 }
    });
    expect(target.value).to.be.instanceOf(TestValueType);
    expect(target.value.x).to.equal(10);
    expect(target.value.y).to.equal(20);
  });

  it("should construct $type instance without props", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      value: { $type: "TestValueType" }
    });
    expect(target.value).to.be.instanceOf(TestValueType);
    expect(target.value.x).to.equal(0);
    expect(target.value.y).to.equal(0);
  });

  it("should recursively resolve $args before construction and then apply props", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      value: {
        $type: "ConstructorValueType",
        $args: [{ $number: "Infinity" }, { $type: "TestValueType", x: 3, y: 4 }],
        label: "ready"
      }
    });
    expect(target.value).to.be.instanceOf(ConstructorValueType);
    expect(target.value.seed).to.equal(Infinity);
    expect(target.value.child).to.be.instanceOf(TestValueType);
    expect(target.value.child).to.deep.include({ x: 3, y: 4 });
    expect(target.value.label).to.equal("ready");
  });

  it("should reject $args without an array-valued $type constructor contract", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};

    await expect(
      parser.parseProps(target, {
        value: { $type: "TestValueType", $args: "invalid" } as any
      })
    ).rejects.toThrow("$args must be an array when used with $type");
    await expect(parser.parseProps(target, { value: { $args: [] } })).rejects.toThrow("$args requires $type");
    await expect(parser.parseProps(target, { value: { $class: "TestValueType", $args: [] } })).rejects.toThrow(
      "$args requires $type"
    );
    await expect(parser.parseProps(target, { value: { $number: "NaN" } })).rejects.toThrow(
      '$number must be exactly "Infinity"'
    );
  });

  it("should throw a clear error when $type references an unregistered class", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await expect(
      parser.parseProps(target, {
        value: { $type: "NonExistentClass123" }
      })
    ).rejects.toThrow("NonExistentClass123");
  });

  it("should throw a clear error when $type is not a non-empty string", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await expect(
      parser.parseProps(target, {
        value: { $type: 123 } as any
      })
    ).rejects.toThrow("$type must be a non-empty registered class name string");
  });
});

describe("ReflectionParser $class resolution", () => {
  it("should resolve $class as the registered constructor through parseProps", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await parser.parseProps(target, {
      value: { $class: "TestValueType" }
    });
    expect(target.value).to.equal(TestValueType);
  });

  it("should throw a clear error when $class is an empty string", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await expect(
      parser.parseProps(target, {
        value: { $class: "" }
      })
    ).rejects.toThrow("$class must be a non-empty registered class name string");
  });

  it("should throw a clear error when $class is not a string", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await expect(
      parser.parseProps(target, {
        value: { $class: 123 } as any
      })
    ).rejects.toThrow("$class must be a non-empty registered class name string");
  });

  it("should throw a clear error when $class references an unregistered class", async () => {
    const scene = new Scene(engine);
    const context = new ParserContext(engine, ParserType.Scene, scene);
    const parser = new ReflectionParser(context, []);
    const target: any = {};
    await expect(
      parser.parseProps(target, {
        value: { $class: "NonExistentClass123" }
      })
    ).rejects.toThrow("NonExistentClass123");
  });
});

// ---------------------------------------------------------------------------
// applySceneData — scene property parsing (shadow / fog / AO / background)
// ---------------------------------------------------------------------------
// Tests call the same applySceneData function that SceneLoader.load() uses,
// so any change to the parsing logic is automatically covered.

describe("applySceneData scene property parsing", () => {
  it("should resolve unified ambientLight for specular and spherical harmonics", async () => {
    const scene = new Scene(engine);
    const noop = () => {};
    const ambientTexture = { name: "ambient-specular-texture", _addReferCount: noop };
    const diffuseSphericalHarmonics = { name: "ambient-sh", coefficients: new Float32Array(27) };
    const getResourceByRef = vi
      .spyOn(engine.resourceManager as any, "getResourceByRef")
      .mockImplementation((ref: any) => {
        if (ref.url === "ambient-light") {
          return Promise.resolve({
            specularTexture: ambientTexture,
            diffuseSphericalHarmonics
          }) as any;
        }
        return Promise.resolve(null) as any;
      });

    const refs = [{ url: "ambient-light" }];
    try {
      await applySceneData(
        scene,
        {
          rootEntities: [0],
          background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
          ambient: {
            diffuseMode: DiffuseMode.SphericalHarmonics,
            diffuseIntensity: 1,
            specularIntensity: 1,
            ambientLight: 0
          }
        },
        engine.resourceManager,
        refs
      );
    } finally {
      getResourceByRef.mockRestore();
    }

    expect(scene.ambientLight.specularTexture).to.equal(ambientTexture);
    expect(scene.ambientLight.diffuseSphericalHarmonics).to.equal(diffuseSphericalHarmonics);
  });

  it("should apply unified ambientLight specular without overwriting SH in SolidColor diffuse mode", async () => {
    const scene = new Scene(engine);
    const noop = () => {};
    const ambientTexture = { name: "ambient-specular-texture", _addReferCount: noop };
    const diffuseSphericalHarmonics = { name: "ambient-sh", coefficients: new Float32Array(27) };
    const initialSH = scene.ambientLight.diffuseSphericalHarmonics;
    const getResourceByRef = vi
      .spyOn(engine.resourceManager as any, "getResourceByRef")
      .mockResolvedValue({ specularTexture: ambientTexture, diffuseSphericalHarmonics } as any);

    try {
      await applySceneData(
        scene,
        {
          rootEntities: [0],
          background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
          ambient: {
            diffuseMode: DiffuseMode.SolidColor,
            diffuseIntensity: 1,
            specularIntensity: 1,
            ambientLight: 0
          }
        },
        engine.resourceManager,
        [{ url: "ambient-light" }]
      );
    } finally {
      getResourceByRef.mockRestore();
    }

    expect(scene.ambientLight.specularTexture).to.equal(ambientTexture);
    expect(scene.ambientLight.diffuseSphericalHarmonics).to.equal(initialSH);
  });

  it("should apply sky background resources", async () => {
    const scene = new Scene(engine);
    const noop = () => {};
    const skyMesh = { name: "sky-mesh", _addReferCount: noop };
    const skyMaterial = { name: "sky-material", _addReferCount: noop };
    const getResourceByRef = vi
      .spyOn(engine.resourceManager as any, "getResourceByRef")
      .mockImplementation((ref: any) => {
        switch (ref.url) {
          case "sky-mesh":
            return Promise.resolve(skyMesh) as any;
          case "sky-material":
            return Promise.resolve(skyMaterial) as any;
          default:
            return Promise.resolve(null) as any;
        }
      });

    const refs = [{ url: "sky-mesh" }, { url: "sky-material" }];
    try {
      await applySceneData(
        scene,
        {
          rootEntities: [0],
          background: {
            mode: BackgroundMode.Sky,
            color: [0, 0, 0, 1],
            skyMesh: 0,
            skyMaterial: 1
          }
        },
        engine.resourceManager,
        refs
      );
    } finally {
      getResourceByRef.mockRestore();
    }

    expect(scene.background.sky.mesh).to.equal(skyMesh);
    expect(scene.background.sky.material).to.equal(skyMaterial);
  });

  it("should apply texture background resources and fill mode", async () => {
    const scene = new Scene(engine);
    const backgroundTexture = { name: "background-texture", _addReferCount: () => {} };
    const getResourceByRef = vi
      .spyOn(engine.resourceManager as any, "getResourceByRef")
      .mockImplementation((ref: any) => {
        if (ref.url === "background-texture") {
          return Promise.resolve(backgroundTexture) as any;
        }
        return Promise.resolve(null) as any;
      });

    const refs = [{ url: "background-texture" }];
    try {
      await applySceneData(
        scene,
        {
          rootEntities: [0],
          background: {
            mode: BackgroundMode.Texture,
            color: [0, 0, 0, 1],
            texture: 0,
            textureFillMode: BackgroundTextureFillMode.Fill
          }
        },
        engine.resourceManager,
        refs
      );
    } finally {
      getResourceByRef.mockRestore();
    }

    expect(scene.background.texture).to.equal(backgroundTexture);
    expect(scene.background.textureFillMode).to.equal(BackgroundTextureFillMode.Fill);
  });

  it("should throw a clear error when scene ref index is out of range", async () => {
    const scene = new Scene(engine);

    await expect(
      applySceneData(
        scene,
        {
          rootEntities: [0],
          background: {
            mode: BackgroundMode.Texture,
            color: [0, 0, 0, 1],
            texture: 0
          }
        },
        engine.resourceManager,
        []
      )
    ).rejects.toThrow("SceneLoader: invalid ref index 0 for scene.background.texture");
  });

  it("should apply shadow properties to scene", async () => {
    const scene = new Scene(engine);
    await applySceneData(
      scene,
      {
        rootEntities: [0],
        background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
        shadow: {
          castShadows: false,
          enableTransparentShadow: true,
          shadowResolution: ShadowResolution.High,
          shadowDistance: 100,
          shadowCascades: ShadowCascadesMode.FourCascades,
          shadowTwoCascadeSplits: 0.5,
          shadowFourCascadeSplits: [0.1, 0.3, 0.7],
          shadowFadeBorder: 0.2
        }
      },
      engine.resourceManager,
      []
    );

    expect(scene.castShadows).to.equal(false);
    expect(scene.enableTransparentShadow).to.equal(true);
    expect(scene.shadowResolution).to.equal(ShadowResolution.High);
    expect(scene.shadowDistance).to.equal(100);
    expect(scene.shadowCascades).to.equal(ShadowCascadesMode.FourCascades);
    expect(scene.shadowTwoCascadeSplits).to.equal(0.5);
    expect(scene.shadowFourCascadeSplits.x).to.be.closeTo(0.1, 0.001);
    expect(scene.shadowFourCascadeSplits.y).to.be.closeTo(0.3, 0.001);
    expect(scene.shadowFourCascadeSplits.z).to.be.closeTo(0.7, 0.001);
    expect(scene.shadowFadeBorder).to.equal(0.2);
  });

  it("should apply fog properties to scene", async () => {
    const scene = new Scene(engine);
    await applySceneData(
      scene,
      {
        rootEntities: [0],
        background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
        fog: {
          fogMode: FogMode.ExponentialSquared,
          fogStart: 10,
          fogEnd: 200,
          fogDensity: 0.05,
          fogColor: [1, 0, 0, 1]
        }
      },
      engine.resourceManager,
      []
    );

    expect(scene.fogMode).to.equal(FogMode.ExponentialSquared);
    expect(scene.fogStart).to.equal(10);
    expect(scene.fogEnd).to.equal(200);
    expect(scene.fogDensity).to.equal(0.05);
    expect(scene.fogColor.r).to.equal(1);
    expect(scene.fogColor.g).to.equal(0);
    expect(scene.fogColor.b).to.equal(0);
    expect(scene.fogColor.a).to.equal(1);
  });

  it("should apply ambient occlusion properties to scene", async () => {
    const scene = new Scene(engine);
    await applySceneData(
      scene,
      {
        rootEntities: [0],
        background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] },
        ambientOcclusion: {
          enabledAmbientOcclusion: true,
          intensity: 0.8,
          radius: 0.5,
          bias: 0.02,
          power: 3,
          quality: 2,
          bilateralThreshold: 0.1,
          minHorizonAngle: 0.04
        }
      },
      engine.resourceManager,
      []
    );

    const ao = scene.ambientOcclusion;
    expect(ao.enabled).to.equal(true);
    expect(ao.intensity).to.equal(0.8);
    expect(ao.radius).to.equal(0.5);
    expect(ao.bias).to.equal(0.02);
    expect(ao.power).to.equal(3);
    expect(ao.quality).to.equal(2);
    expect(ao.bilateralThreshold).to.equal(0.1);
    expect(ao.minHorizonAngle).to.equal(0.04);
  });

  it("should apply SolidColor background from Vec4Tuple", async () => {
    const scene = new Scene(engine);
    await applySceneData(
      scene,
      {
        rootEntities: [0],
        background: {
          mode: BackgroundMode.SolidColor,
          color: [0.5, 0.6, 0.7, 1]
        }
      },
      engine.resourceManager,
      []
    );

    expect(scene.background.mode).to.equal(BackgroundMode.SolidColor);
    expect(scene.background.solidColor.r).to.be.closeTo(0.5, 0.001);
    expect(scene.background.solidColor.g).to.be.closeTo(0.6, 0.001);
    expect(scene.background.solidColor.b).to.be.closeTo(0.7, 0.001);
    expect(scene.background.solidColor.a).to.equal(1);
  });

  it("should preserve defaults when shadow/fog/AO sections are absent", async () => {
    const scene = new Scene(engine);
    await applySceneData(
      scene,
      {
        rootEntities: [0],
        background: { mode: BackgroundMode.SolidColor, color: [0, 0, 0, 1] }
      },
      engine.resourceManager,
      []
    );

    expect(scene.castShadows).to.equal(true);
    expect(scene.fogMode).to.equal(FogMode.None);
    expect(scene.ambientOcclusion.enabled).to.equal(false);
  });
});
