import { expect, beforeAll, afterAll, describe, it, vi } from "vitest";
import { WebGLEngine } from "@galacean/engine";
import {
  AssetPromise,
  assignmentClone,
  AssetType,
  AudioClip,
  AudioSource,
  Entity,
  Loader,
  MeshRenderer,
  ParticleRenderer,
  Script,
  TrailRenderer
} from "@galacean/engine-core";
import { HeadlessEngine } from "@galacean/engine-rhi-null";
import { Vector3, type Vector3Like } from "@galacean/engine-math";
import { PrefabParser } from "../../../packages/loader/src/prefab/PrefabParser";
import { PrefabResource } from "../../../packages/loader/src/prefab/PrefabResource";
import type { PrefabFile } from "../../../packages/loader/src/schema/PrefabSchema";

let engine: WebGLEngine;

class DiceScript extends Script {
  skinMesh: MeshRenderer = null;
  numMesh: MeshRenderer = null;
}

class OverrideCallScript extends Script {
  value = "";
  receivedArgs: string[] = [];

  appendSuffix(suffix: string): void {
    this.value += suffix;
  }

  captureResolvedArgs(...args: string[]): void {
    this.receivedArgs = args;
  }
}

class ReferenceScript extends Script {
  target: ReferenceScript = null;
  overrideTarget: ReferenceScript = null;
}

class FrozenSnapshotScript extends Script {
  @assignmentClone
  private _direction: Readonly<Vector3Like> = Object.freeze(new Vector3(0, 1, 0));
  @assignmentClone
  private _plain: Readonly<{ x: number; y: number }> = Object.freeze({ x: 1, y: 2 });

  get direction(): Readonly<Vector3Like> {
    return this._direction;
  }

  set direction(value: Readonly<Vector3Like>) {
    const length = Math.hypot(value.x, value.y, value.z);
    if (length > 0) {
      this._direction = Object.freeze(new Vector3(value.x / length, value.y / length, value.z / length));
    }
  }

  get plain(): Readonly<{ x: number; y: number }> {
    return this._plain;
  }

  set plain(value: Readonly<{ x: number; y: number }>) {
    this._plain = Object.freeze({ x: value.x, y: value.y });
  }
}

Loader.registerClass("MeshRenderer", MeshRenderer);
Loader.registerClass("DiceScript", DiceScript);
Loader.registerClass("OverrideCallScript", OverrideCallScript);
Loader.registerClass("ReferenceScript", ReferenceScript);
Loader.registerClass("FrozenSnapshotScript", FrozenSnapshotScript);
Loader.registerClass("Vector3", Vector3);

beforeAll(async () => {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  engine = await WebGLEngine.create({ canvas });
});

afterAll(() => {
  engine?.destroy();
});

describe("PrefabResource refCount", () => {
  it("should reject prefab data with an unsupported version", () => {
    const prefabData = {
      version: "1.0",
      refs: [],
      entities: [{ name: "root" }],
      components: [],
      root: 0
    } as any;

    const referPool = (engine.resourceManager as any)._referResourcePool;
    const beforeCount = Object.keys(referPool).length;
    expect(() => PrefabParser.parse(engine, "invalid.prefab", prefabData)).toThrow(
      'Unsupported prefab format version "1.0". Expected "2.0".'
    );
    expect(Object.keys(referPool).length).toBe(beforeCount);
  });

  it("should hide in-flight PrefabResource from findResourcesByType and protect it from gc", async () => {
    const nestedPrefab = await PrefabParser.parse(engine, "in-flight-nested.prefab", {
      version: "2.0",
      refs: [],
      entities: [{ name: "nestedRoot" }],
      components: [],
      root: 0
    });

    let resolveNested!: (res: PrefabResource) => void;
    const refSpy = vi.spyOn(engine.resourceManager, "getResourceByRef").mockImplementationOnce(
      () =>
        new AssetPromise<PrefabResource>((resolve) => {
          resolveNested = resolve;
        }) as any
    );

    try {
      const outerPromise = PrefabParser.parse(engine, "in-flight-outer.prefab", {
        version: "2.0",
        refs: [{ url: "in-flight-nested.prefab", type: "prefab" }],
        entities: [{ name: "outerRoot", children: [1] }, { instance: { asset: 0 } }],
        components: [],
        root: 0
      } as any);

      // In-flight PrefabResource must stay invisible to findResourcesByType and survive concurrent gc()
      expect(
        engine.resourceManager.findResourcesByType(PrefabResource).some((r) => r.url === "in-flight-outer.prefab")
      ).toBe(false);
      nestedPrefab.isGCIgnored = true;
      engine.resourceManager.gc();
      expect(
        engine.resourceManager.findResourcesByType(PrefabResource).some((r) => r.url === "in-flight-outer.prefab")
      ).toBe(false);

      resolveNested(nestedPrefab);
      const outerPrefab = await outerPromise;
      expect(outerPrefab.destroyed).toBe(false);
      expect(engine.resourceManager.findResourcesByType(PrefabResource)).toContain(outerPrefab);

      outerPrefab.destroy();
    } finally {
      refSpy.mockRestore();
      nestedPrefab.isGCIgnored = false;
      nestedPrefab.destroy();
    }
  });

  it("should increase and decrease with instantiated entities", async () => {
    const prefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", children: [1] }, { name: "child" }],
      components: [],
      root: 0
    };

    const prefab = await PrefabParser.parse(engine, "prefab.json", prefabData);

    expect(prefab.refCount).toBe(0);

    const instance1 = prefab.instantiate();
    const instance2 = prefab.instantiate();

    // One ref count per templated entity in each instance (root + child).
    expect(prefab.refCount).toBe(4);

    instance1.destroy();
    expect(prefab.refCount).toBe(2);

    instance2.destroy();
    expect(prefab.refCount).toBe(0);
  });

  it("should support destroy then re-instantiate cycle", async () => {
    const prefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", children: [1] }, { name: "child" }],
      components: [],
      root: 0
    };

    const prefab = await PrefabParser.parse(engine, "lifecycle.prefab", prefabData);

    // First cycle: instantiate → destroy
    const instance1 = prefab.instantiate();
    expect(instance1.name).toBe("root");
    expect(instance1.children[0].name).toBe("child");
    expect(prefab.refCount).toBe(2);

    instance1.destroy();
    expect(prefab.refCount).toBe(0);

    // Second cycle: re-instantiate from same prefab
    const instance2 = prefab.instantiate();
    expect(instance2.name).toBe("root");
    expect(instance2.children[0].name).toBe("child");
    expect(prefab.refCount).toBe(2);

    // Verify independence from destroyed instance
    expect(instance2).not.toBe(instance1);

    instance2.destroy();
    expect(prefab.refCount).toBe(0);
  });

  it("owns nested template GPU resources without pinning the source prefab", async () => {
    const engine = await HeadlessEngine.create();
    const manager = engine.resourceManager;
    const clip = new AudioClip(engine, "nested-clip");
    manager._objectPool["shared.wav"] = clip;
    const createURL = (file: PrefabFile) =>
      URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
    const innerURL = createURL({
      version: "2.0",
      refs: [{ url: "shared.wav" }],
      entities: [
        { name: "Emitter", components: [0], children: [1] },
        { name: "Trail", components: [1, 2] }
      ],
      components: [
        { type: "ParticleRenderer" },
        { type: "TrailRenderer" },
        { type: "AudioSource", props: { clip: { $ref: 0 } } }
      ],
      root: 0
    });
    const outerURL = createURL({
      version: "2.0",
      refs: [{ url: "inner.prefab" }],
      entities: [{ instance: { asset: 0 } }],
      components: [],
      root: 0
    });

    try {
      manager.registerVirtualResources([
        { virtualPath: "inner.prefab", path: innerURL, type: AssetType.Prefab },
        { virtualPath: "outer.prefab", path: outerURL, type: AssetType.Prefab }
      ]);
      const [inner, outer] = await manager.load<[PrefabResource, PrefabResource]>(["inner.prefab", "outer.prefab"]);

      function getGeometry(root: Entity) {
        const generator = root.getComponent(ParticleRenderer)!.generator as any;
        const trail = root.children[0].getComponent(TrailRenderer) as any;
        return [
          generator._primitive,
          generator._instanceVertexBufferBinding.buffer,
          trail._primitive,
          trail._vertexBuffer
        ];
      }

      const templateResources = getGeometry(outer._root);
      expect([inner.refCount, outer.refCount, clip.refCount]).toEqual([0, 0, 0]);
      expect(templateResources.map((resource) => resource.refCount)).toEqual([0, 0, 0, 0]);
      outer.isGCIgnored = true;
      manager.gc();
      expect([inner.destroyed, clip.destroyed]).toEqual([false, false]);
      outer.isGCIgnored = false;

      const instance = outer.instantiate();
      expect(instance.children[0].getComponent(AudioSource)!.clip).toBe(clip);
      expect([inner.refCount, outer.refCount, clip.refCount]).toEqual([1, 1, 1]);
      manager.gc();
      expect(templateResources.every((resource) => !resource.destroyed)).toBe(true);
      expect(getGeometry(instance).every((resource) => !resource.destroyed)).toBe(true);

      instance.destroy();
      manager.gc();
      expect([inner.destroyed, outer.destroyed, clip.destroyed]).toEqual([true, true, true]);
      expect(templateResources.every((resource) => resource.destroyed)).toBe(true);
    } finally {
      URL.revokeObjectURL(innerURL);
      URL.revokeObjectURL(outerURL);
      engine.destroy();
    }
  });

  it("should count instances when prefab root comes from a nested prefab instance", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "nestedRoot", children: [1] }, { name: "nestedChild" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-root-instance.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-root-instance.prefab"] = nestedPrefab;

    try {
      const outerPrefabData: PrefabFile = {
        version: "2.0",
        refs: [{ url: "nested-root-instance.prefab" }],
        entities: [{ instance: { asset: 0 } }],
        components: [],
        root: 0
      };

      const outerPrefab = await PrefabParser.parse(engine, "outer-root-instance.prefab", outerPrefabData);

      expect(outerPrefab.refCount).toBe(0);

      const instance1 = outerPrefab.instantiate();
      const instance2 = outerPrefab.instantiate();

      expect(outerPrefab.refCount).toBe(2);

      instance1.destroy();
      expect(outerPrefab.refCount).toBe(1);

      instance2.destroy();
      expect(outerPrefab.refCount).toBe(0);
    } finally {
      // @ts-ignore
      delete engine.resourceManager._objectPool["nested-root-instance.prefab"];
    }
  });
});

describe("$ref null guard in Prefab mode", () => {
  it("leaves the component usable when a prefab asset reference resolves to null", async () => {
    const prefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "missing-asset.png" }],
      entities: [{ name: "root", components: [0] }],
      components: [{ type: "DiceScript", props: { skinMesh: { $ref: 0 } } }],
      root: 0
    };

    const prefab = await PrefabParser.parse(engine, "test.prefab", prefabData);
    const root = prefab.instantiate();
    const script = root.getComponent(DiceScript);
    expect(script.skinMesh).toBeNull();
    root.destroy();
    expect(prefab.destroy()).toBe(true);
  });
});

describe("Prefab instance overrides", () => {
  it("should throw a clear error when prefab instance asset ref index is out of range", async () => {
    const prefabData = {
      version: "2.0",
      refs: [],
      entities: [{ name: "outerRoot", children: [1] }, { instance: { asset: 0 } }],
      components: [],
      root: 0
    } as any;

    const referPool = (engine.resourceManager as any)._referResourcePool;
    const beforeCount = Object.keys(referPool).length;
    await expect(PrefabParser.parse(engine, "invalid-ref.prefab", prefabData)).rejects.toThrow(
      "HierarchyParser: invalid ref index 0 for instance.asset"
    );
    expect(Object.keys(referPool).length).toBe(beforeCount);
  });

  it("should apply entityProps overrides to nested prefab entities", async () => {
    // Nested prefab: root → child
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "originalRoot", children: [1] }, { name: "originalChild" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested.prefab"] = nestedPrefab;

    // Outer prefab with instance overrides: rename child entity
    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              entityProps: [
                { path: [], name: "renamedRoot" },
                { path: [0], name: "renamedChild", isActive: false }
              ]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    expect(instanceEntity.name).toBe("renamedRoot");
    expect(instanceEntity.children[0].name).toBe("renamedChild");
    expect(instanceEntity.children[0].isActive).toBe(false);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested.prefab"];
  });

  it("should override component props via componentProps", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", components: [0] }],
      components: [{ type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-cp.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-cp.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-cp.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              componentProps: [{ path: [], selector: { type: "MeshRenderer", index: 0 }, props: { enabled: false } }]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-cp.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    const meshRenderer = instanceEntity.getComponent(MeshRenderer);
    expect(meshRenderer.enabled).toBe(false);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-cp.prefab"];
  });

  it("should apply component override props and calls from the same schema", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", components: [0] }],
      components: [{ type: "OverrideCallScript" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-calls.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-calls.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-calls.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              componentProps: [
                {
                  path: [],
                  selector: { type: "OverrideCallScript", index: 0 },
                  props: { value: "base" },
                  calls: [{ method: "captureResolvedArgs", args: ["override"] }]
                }
              ]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-calls.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    const overrideScript = instanceEntity.getComponent(OverrideCallScript);
    expect(overrideScript.value).toBe("base");
    expect(overrideScript.receivedArgs).toEqual(["override"]);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-calls.prefab"];
  });

  it("should add components via addedComponents", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-ac.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-ac.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-ac.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              addedComponents: [{ target: [], component: 0 }]
            }
          }
        }
      ],
      components: [
        {
          type: "OverrideCallScript",
          props: { value: "base" },
          calls: [{ method: "captureResolvedArgs", args: ["added"] }]
        }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-ac.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    const overrideScript = instanceEntity.getComponent(OverrideCallScript);
    expect(overrideScript).not.toBeNull();
    expect(overrideScript.value).toBe("base");
    expect(overrideScript.receivedArgs).toEqual(["added"]);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-ac.prefab"];
  });

  it.each([false, true])(
    "resolves forward and cyclic references to added components before removals (%s)",
    async (removeOriginal) => {
      const url = `nested-component-refs-${removeOriginal}.prefab`;
      const nested = await PrefabParser.parse(engine, url, {
        version: "2.0",
        refs: [],
        root: 0,
        entities: [{ components: [0] }],
        components: [{ type: "ReferenceScript" }]
      });
      // @ts-ignore
      engine.resourceManager._objectPool[url] = nested;
      const ref = (entity: number) => ({ $component: { entity: [entity], type: "ReferenceScript", index: 1 } });
      const selector = { type: "ReferenceScript", index: 1 };
      const instance = (component: number) => ({
        instance: {
          asset: 0,
          overrides: {
            addedComponents: [{ target: [], component }],
            componentProps: [
              { path: [], selector, props: { overrideTarget: ref(component) } },
              { path: [], selector, props: { overrideTarget: ref(component === 1 ? 2 : 1) } }
            ],
            ...(removeOriginal
              ? { removedComponents: [{ path: [], selectors: [{ type: "ReferenceScript", index: 0 }] }] }
              : {})
          }
        }
      });
      try {
        const prefab = await PrefabParser.parse(engine, "component-refs.prefab", {
          version: "2.0",
          refs: [{ url }],
          root: 0,
          entities: [{ children: [1, 2], components: [0] }, instance(1), instance(2)],
          components: [
            { type: "ReferenceScript", props: { target: ref(2) } },
            { type: "ReferenceScript", props: { target: ref(2) } },
            { type: "ReferenceScript", props: { target: ref(1) } }
          ]
        });
        const root = prefab.instantiate();
        try {
          const index = removeOriginal ? 0 : 1;
          const first = root.children[0].getComponents(ReferenceScript, [])[index];
          const second = root.children[1].getComponents(ReferenceScript, [])[index];
          expect(root.getComponent(ReferenceScript).target).toBe(second);
          expect(first.target).toBe(second);
          expect(second.target).toBe(first);
          expect(first.overrideTarget).toBe(second);
          expect(second.overrideTarget).toBe(first);
        } finally {
          root.destroy();
        }
      } finally {
        // @ts-ignore
        delete engine.resourceManager._objectPool[url];
      }
    }
  );

  it("should add entities via addedEntities", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-ae.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-ae.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-ae.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              addedEntities: [{ parent: [] as number[], entity: 2 }]
            }
          }
        },
        {
          name: "addedChild",
          position: [1, 2, 3] as [number, number, number],
          components: [0]
        }
      ],
      components: [
        {
          type: "OverrideCallScript",
          props: { value: "base" },
          calls: [{ method: "captureResolvedArgs", args: ["inline"] }]
        }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-ae.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    expect(instanceEntity.children.length).toBe(1);
    const addedChild = instanceEntity.children[0];
    expect(addedChild.name).toBe("addedChild");
    expect(addedChild.transform.position.x).toBe(1);
    expect(addedChild.transform.position.y).toBe(2);
    expect(addedChild.transform.position.z).toBe(3);
    const overrideScript = addedChild.getComponent(OverrideCallScript);
    expect(overrideScript.value).toBe("base");
    expect(overrideScript.receivedArgs).toEqual(["inline"]);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-ae.prefab"];
  });

  it("should remove entities via removedEntities", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", children: [1] }, { name: "child" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-re.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-re.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-re.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              removedEntities: [[0]]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-re.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    expect(instanceEntity.children.length).toBe(0);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-re.prefab"];
  });

  it("should remove multiple sibling entities via removedEntities", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", children: [1, 2, 3] }, { name: "A" }, { name: "B" }, { name: "C" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-re-multi.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-re-multi.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-re-multi.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              removedEntities: [[0], [2]]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-re-multi.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    expect(instanceEntity.children.length).toBe(1);
    expect(instanceEntity.children[0].name).toBe("B");

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-re-multi.prefab"];
  });

  it("should remove multiple components of same type via removedComponents", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", components: [0, 1, 2] }],
      components: [{ type: "MeshRenderer" }, { type: "MeshRenderer" }, { type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-rc-multi.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-rc-multi.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-rc-multi.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              removedComponents: [
                {
                  path: [],
                  selectors: [
                    { type: "MeshRenderer", index: 0 },
                    { type: "MeshRenderer", index: 2 }
                  ]
                }
              ]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-rc-multi.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    const buffer: MeshRenderer[] = [];
    instanceEntity.getComponents(MeshRenderer, buffer);
    expect(buffer.length).toBe(1);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-rc-multi.prefab"];
  });

  it("should remove components via removedComponents", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root", components: [0] }],
      components: [{ type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "nested-rc.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["nested-rc.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "nested-rc.prefab" }],
      entities: [
        { name: "outerRoot", children: [1] },
        {
          instance: {
            asset: 0,
            overrides: {
              removedComponents: [{ path: [], selectors: [{ type: "MeshRenderer", index: 0 }] }]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "outer-rc.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();

    const instanceEntity = root.children[0];
    const meshRenderer = instanceEntity.getComponent(MeshRenderer);
    expect(meshRenderer).toBeNull();

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["nested-rc.prefab"];
  });
});

describe("Cross-prefab $component ref", () => {
  it("should resolve component ref inside nested prefab instance", async () => {
    // 1. nested prefab (dice.prefab): single root entity with MeshRenderer
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "diceRoot", components: [0] }],
      components: [{ type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "dice.prefab", nestedPrefabData);
    // @ts-ignore — register to resourceManager so getResourceByRef can find it
    engine.resourceManager._objectPool["dice.prefab"] = nestedPrefab;

    // 2. outer prefab (DiceNode.prefab)
    //    Entity 0: DiceNode (root) — has DiceScript referencing entity 1's MeshRenderer
    //    Entity 1: dice (nested prefab instance)
    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "dice.prefab" }],
      entities: [
        { name: "DiceNode", children: [1], components: [0] },
        {
          instance: {
            asset: 0,
            overrides: { entityProps: [{ path: [], name: "dice" }] }
          }
        }
      ],
      components: [
        {
          type: "DiceScript",
          props: {
            skinMesh: { $component: { entity: [1], type: "MeshRenderer", index: 0 } }
          }
        }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "DiceNode.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();
    const script = root.getComponent(DiceScript);

    // skinMesh should point to the MeshRenderer inside nested prefab instance
    expect(script.skinMesh).not.toBeNull();
    expect(script.skinMesh).toBeInstanceOf(MeshRenderer);
    expect(script.skinMesh.entity.name).toBe("dice");

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["dice.prefab"];
  });

  it("should resolve both local and cross-prefab refs, and survive clone independently", async () => {
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "diceRoot", components: [0] }],
      components: [{ type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "dice.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["dice.prefab"] = nestedPrefab;

    // Entity 0: DiceNode (root) — DiceScript with numMesh + skinMesh
    // Entity 1: numCube — local entity with MeshRenderer
    // Entity 2: dice — nested prefab instance
    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "dice.prefab" }],
      entities: [
        { name: "DiceNode", children: [1, 2], components: [0] },
        { name: "numCube", components: [1] },
        {
          instance: {
            asset: 0,
            overrides: { entityProps: [{ path: [], name: "dice" }] }
          }
        }
      ],
      components: [
        {
          type: "DiceScript",
          props: {
            numMesh: { $component: { entity: [1], type: "MeshRenderer", index: 0 } },
            skinMesh: { $component: { entity: [2], type: "MeshRenderer", index: 0 } }
          }
        },
        { type: "MeshRenderer" }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "DiceNode.prefab", outerPrefabData);

    const instance1 = outerPrefab.instantiate();
    const instance2 = outerPrefab.instantiate();

    const script1 = instance1.getComponent(DiceScript);
    const script2 = instance2.getComponent(DiceScript);

    // instance1: numMesh -> numCube's MeshRenderer, skinMesh -> dice's MeshRenderer
    const numMesh1 = instance1.children[0].getComponent(MeshRenderer);
    const skinMesh1 = instance1.children[1].getComponent(MeshRenderer);
    expect(script1.numMesh).toBe(numMesh1);
    expect(script1.skinMesh).toBe(skinMesh1);

    // instance2: independent refs
    const numMesh2 = instance2.children[0].getComponent(MeshRenderer);
    const skinMesh2 = instance2.children[1].getComponent(MeshRenderer);
    expect(script2.numMesh).toBe(numMesh2);
    expect(script2.skinMesh).toBe(skinMesh2);

    // refs across instances are independent
    expect(script1.numMesh).not.toBe(script2.numMesh);
    expect(script1.skinMesh).not.toBe(script2.skinMesh);

    instance1.destroy();
    instance2.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["dice.prefab"];
  });

  it("should resolve $entity into prefab instance deep child", async () => {
    // nested prefab: root with a child "inner"
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "nestedRoot", children: [1] }, { name: "inner" }],
      components: [],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "deep-entity-nested.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["deep-entity-nested.prefab"] = nestedPrefab;

    // outer prefab: DiceScript.skinMesh is Entity (we reuse skinMesh field as any Entity holder via getComponent)
    // We need a script holding an Entity ref — reuse OverrideCallScript? It doesn't have an Entity field.
    // Use DiceScript but expose a targetEntity through a separate Script below.
    class EntityRefScript extends Script {
      target: Entity = null;
    }
    Loader.registerClass("EntityRefScript", EntityRefScript);

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "deep-entity-nested.prefab" }],
      entities: [{ name: "outerRoot", children: [1], components: [0] }, { instance: { asset: 0 } }],
      components: [
        {
          type: "EntityRefScript",
          props: {
            // Reference entities[1]'s child at path [0] — the "inner" entity inside the prefab instance
            target: { $entity: [1, 0] }
          }
        }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "deep-entity-outer.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();
    const script = root.getComponent(EntityRefScript);

    expect(script.target).not.toBeNull();
    expect(script.target.name).toBe("inner");
    // Confirm it's really the child inside the prefab instance
    expect(script.target.parent).toBe(root.children[0]);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["deep-entity-nested.prefab"];
  });

  it("should resolve $component into prefab instance deep child component", async () => {
    // nested prefab: root with child "inner" holding a MeshRenderer
    const nestedPrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [
        { name: "nestedRoot", children: [1] },
        { name: "inner", components: [0] }
      ],
      components: [{ type: "MeshRenderer" }],
      root: 0
    };
    const nestedPrefab = await PrefabParser.parse(engine, "deep-comp-nested.prefab", nestedPrefabData);
    // @ts-ignore
    engine.resourceManager._objectPool["deep-comp-nested.prefab"] = nestedPrefab;

    const outerPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: "deep-comp-nested.prefab" }],
      entities: [{ name: "outerRoot", children: [1], components: [0] }, { instance: { asset: 0 } }],
      components: [
        {
          type: "DiceScript",
          props: {
            // Reference the MeshRenderer on the "inner" entity inside the prefab instance
            skinMesh: { $component: { entity: [1, 0], type: "MeshRenderer", index: 0 } }
          }
        }
      ],
      root: 0
    };

    const outerPrefab = await PrefabParser.parse(engine, "deep-comp-outer.prefab", outerPrefabData);
    const root = outerPrefab.instantiate();
    const script = root.getComponent(DiceScript);

    const innerEntity = root.children[0].children[0];
    const innerMeshRenderer = innerEntity.getComponent(MeshRenderer);
    expect(script.skinMesh).toBe(innerMeshRenderer);

    root.destroy();
    // @ts-ignore
    delete engine.resourceManager._objectPool["deep-comp-nested.prefab"];
  });
});

describe("Frozen snapshot properties", () => {
  it("applies asynchronous partial overrides in declaration order and preserves frozen snapshots", async () => {
    const baseKey = "frozen-snapshot-base.prefab";
    const numberKey = "frozen-snapshot-direction.json";
    const basePrefabData: PrefabFile = {
      version: "2.0",
      refs: [],
      entities: [{ name: "base", components: [0] }],
      components: [{ type: "FrozenSnapshotScript" }],
      root: 0
    };
    engine.resourceManager.registerVirtualResources([
      {
        virtualPath: baseKey,
        path: "data:application/json," + encodeURIComponent(JSON.stringify(basePrefabData)),
        type: AssetType.Prefab
      },
      { virtualPath: numberKey, path: "data:application/json,1", type: AssetType.JSON }
    ]);
    const basePrefab = await engine.resourceManager.load<PrefabResource>(baseKey);

    const wrapperPrefabData: PrefabFile = {
      version: "2.0",
      refs: [{ url: baseKey }, { url: numberKey, key: "data" }],
      entities: [
        { name: "wrapper", children: [1, 2, 3] },
        { instance: { asset: 0 } },
        {
          instance: {
            asset: 0,
            overrides: {
              componentProps: [
                {
                  path: [],
                  selector: { type: "FrozenSnapshotScript", index: 0 },
                  props: { direction: { x: { $ref: 1 } }, plain: { y: 9 } }
                },
                {
                  path: [],
                  selector: { type: "FrozenSnapshotScript", index: 0 },
                  props: { direction: { z: 1 } }
                }
              ]
            }
          }
        },
        {
          instance: {
            asset: 0,
            overrides: {
              componentProps: [
                {
                  path: [],
                  selector: { type: "FrozenSnapshotScript", index: 0 },
                  props: { direction: { $type: "Vector3", $args: [0, 0, 2] } }
                }
              ]
            }
          }
        }
      ],
      components: [],
      root: 0
    };

    let wrapper: ReturnType<typeof basePrefab.instantiate> | null = null;
    let freshBase: ReturnType<typeof basePrefab.instantiate> | null = null;
    try {
      const wrapperPrefab = await engine.resourceManager.load<PrefabResource>({
        url: "data:application/json," + encodeURIComponent(JSON.stringify(wrapperPrefabData)),
        type: AssetType.Prefab
      });
      wrapper = wrapperPrefab.instantiate();
      freshBase = basePrefab.instantiate();

      const sibling = wrapper.children[0].getComponent(FrozenSnapshotScript);
      const partial = wrapper.children[1].getComponent(FrozenSnapshotScript);
      const replaced = wrapper.children[2].getComponent(FrozenSnapshotScript);
      const fresh = freshBase.getComponent(FrozenSnapshotScript);

      expect(sibling.direction).toMatchObject({ x: 0, y: 1, z: 0 });
      expect(sibling.plain).toEqual({ x: 1, y: 2 });
      expect(fresh.direction).toMatchObject({ x: 0, y: 1, z: 0 });
      expect(fresh.plain).toEqual({ x: 1, y: 2 });

      expect(partial.direction.x).toBeCloseTo(0.5);
      expect(partial.direction.y).toBeCloseTo(0.5);
      expect(partial.direction.z).toBeCloseTo(Math.SQRT1_2);
      expect(partial.plain).toEqual({ x: 1, y: 9 });
      expect(Object.isFrozen(partial.direction)).toBe(true);
      expect(Object.isFrozen(partial.plain)).toBe(true);

      expect(replaced.direction).toMatchObject({ x: 0, y: 0, z: 1 });
      expect(Object.isFrozen(replaced.direction)).toBe(true);
    } finally {
      wrapper?.destroy();
      freshBase?.destroy();
      engine.resourceManager.unregisterVirtualResources([baseKey, numberKey]);
    }
  });
});
