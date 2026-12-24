import { AssetType, Loader, PrefabResource, Script, WebGLEngine, request } from "@galacean/engine";
import { ShaderCompiler } from "@galacean/engine-shader-compiler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function blobUrl(data: unknown): string {
  return URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
}

describe("v2 resource deserialization & prototype security", () => {
  let engine: WebGLEngine;

  beforeAll(async () => {
    engine = await WebGLEngine.create({
      canvas: document.createElement("canvas"),
      shaderCompiler: new ShaderCompiler()
    });
  });

  afterAll(() => {
    engine?.destroy();
  });

  async function loadPrefab(component: unknown) {
    const url = blobUrl({
      version: "2.0",
      refs: [],
      root: 0,
      entities: [{ components: [0] }],
      components: [component]
    });
    try {
      return await engine.resourceManager.load({ type: AssetType.Prefab, url });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  it("rejects protected properties, methods, targets and results in Prefabs", async () => {
    class UnsafeResultScript extends Script {
      getFn() {
        return Function;
      }
      getEntity() {
        return this.entity;
      }
    }
    Loader.registerClass("UnsafeResultScript_Test", UnsafeResultScript);

    const cases = [
      [{ type: "MeshRenderer", props: { ["constructor"]: { value: 1 } } }, "Reserved serialized property"],
      [
        { type: "MeshRenderer", calls: [{ method: "constructor", args: ["globalThis.__galaceanV2RceTest()"] }] },
        "Reserved serialized method"
      ],
      [{ type: "MeshRenderer", props: { _engine: { canvas: { _webCanvas: null } } } }, "Protected serialized property"],
      [
        {
          type: "MeshRenderer",
          calls: [
            {
              target: ["_engine", "_canvas", "_webCanvas", "ownerDocument", "location"],
              method: "assign",
              args: ["javascript:globalThis.__galaceanV2RceTest()"]
            }
          ]
        },
        "not a safe object instance"
      ],
      [
        {
          type: "MeshRenderer",
          calls: [{ target: ["_engine", "resourceManager", "_assetUrlPool"], method: "hasOwnProperty", args: ["x"] }]
        },
        "Reserved serialized method: hasOwnProperty"
      ],
      [
        { type: "MeshRenderer", calls: [{ method: "__defineGetter__", args: ["evil", "x"] }] },
        "Reserved serialized method"
      ],
      [
        {
          type: "UnsafeResultScript_Test",
          calls: [{ method: "getFn", args: [], result: { props: { pollutedFn: 1 } } }]
        },
        "unsafe value"
      ],
      [
        {
          type: "UnsafeResultScript_Test",
          calls: [{ method: "getEntity", args: [], result: { props: { name: "pwned" } } }]
        },
        "unsafe value"
      ],
      [
        { type: "MeshRenderer", props: { target: { $component: { entity: [0], type: "Engine", index: 0 } } } },
        "not assignable to Component"
      ]
    ] as const;
    let executed = false;
    (globalThis as any).__galaceanV2RceTest = () => {
      executed = true;
    };
    try {
      for (const [component, reason] of cases) {
        await expect(loadPrefab(component)).rejects.toThrow(reason);
      }
      expect(executed).toBe(false);
    } finally {
      delete (globalThis as any).__galaceanV2RceTest;
    }
  });

  it("rejects invalid indices in component and entity references", async () => {
    const type = "MeshRenderer";
    for (const index of ["__proto__", "constructor", -1, 1.5]) {
      const target = { $component: { entity: [0], type, index } };
      await expect(loadPrefab({ type, props: { target } })).rejects.toThrow("non-negative integer");
    }
    for (const path of [["__proto__"], [0, "constructor"], [-1]]) {
      await expect(loadPrefab({ type, props: { target: { $entity: path } } })).rejects.toThrow("non-negative integer");
    }
  });

  it("rejects registered values that are not component classes", async () => {
    expect(Loader.getClass("request")).toBe(request);
    for (const type of ["request", "Engine", "BoxColliderShape"]) {
      await expect(loadPrefab({ type })).rejects.toThrow("not assignable to Component");
    }
  });

  it("rejects non-StateMachineScript classes in animator controllers", async () => {
    const badAnimCtrlUrl = blobUrl({
      layers: [
        {
          name: "Base",
          blendingMode: 0,
          weight: 1,
          stateMachine: {
            states: [
              {
                id: "s1",
                name: "idle",
                speed: 1,
                wrapMode: 1,
                clipStartNormalizedTime: 0,
                clipEndNormalizedTime: 1,
                scripts: ["request"]
              }
            ],
            transitions: [],
            entryTransitions: [],
            anyTransitions: []
          }
        }
      ],
      parameters: []
    });
    try {
      await expect(
        engine.resourceManager.load({ type: AssetType.AnimatorController, url: badAnimCtrlUrl })
      ).rejects.toThrow("not assignable to StateMachineScript");
    } finally {
      URL.revokeObjectURL(badAnimCtrlUrl);
    }
  });

  it("blocks reserved and disallowed ResourceManager sub-asset ?q= traversal", async () => {
    const prefabData = {
      version: "2.0",
      refs: [],
      entities: [{ name: "root" }],
      components: [],
      root: 0
    };
    const url = blobUrl(prefabData);
    try {
      await expect(
        engine.resourceManager.load({ type: AssetType.Prefab, url: url + "?q=constructor" })
      ).rejects.toThrow("Reserved sub-asset path member: constructor");
      await expect(
        engine.resourceManager.load({ type: AssetType.Prefab, url: url + "?q=%70rototype" })
      ).rejects.toThrow("Reserved sub-asset path member: prototype");
      expect(engine.resourceManager.getFromCache(url)).toBeNull();
      await engine.resourceManager.load<PrefabResource>({ type: AssetType.Prefab, url });
      expect(await engine.resourceManager.load({ type: AssetType.Prefab, url: url + "?q=url" })).toBe(url);
      for (const suffix of ["engine", "_root.engine", "destroy"]) {
        await expect(
          engine.resourceManager.load({ type: AssetType.Prefab, url: url + "?q=" + suffix })
        ).rejects.toThrow("Disallowed sub-asset path target");
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  });
});
