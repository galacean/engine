import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import { rollup } from "rollup";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

const root = resolve(__dirname, "../..");
const temp = join(root, "tmp");
mkdirSync(temp, { recursive: true });
const consumer = mkdtempSync(join(temp, "cloth-consumer-"));
const scope = join(consumer, "node_modules/@galacean");
const packed = join(scope, "engine-cloth");
const req = createRequire(join(consumer, "app.cjs"));
const peer = createRequire(__filename)("@galacean/engine");
const { HeadlessEngine } = createRequire(__filename)("@galacean/engine-rhi-null");
type ClothPackage = typeof import("@galacean/engine-cloth");
let manifest: { main: string; module: string; types: string };

beforeAll(() => {
  mkdirSync(packed, { recursive: true });
  const result = execFileSync("pnpm", ["pack", "--pack-destination", consumer], {
    cwd: join(root, "packages/cloth"),
    encoding: "utf8"
  });
  const tarball = result.trim().split("\n").pop()!;
  execFileSync("tar", ["-xf", resolve(consumer, tarball), "-C", packed, "--strip-components=1"]);
  symlinkSync(join(root, "packages/galacean"), join(scope, "engine"), "dir");
  manifest = JSON.parse(readFileSync(join(packed, "package.json"), "utf8"));
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(consumer, { recursive: true, force: true }));

function freshPackage(): ClothPackage {
  delete req.cache[req.resolve("@galacean/engine-cloth")];
  return req("@galacean/engine-cloth");
}
function bytes(name: string) {
  return readFileSync(join(packed, "libs", name));
}
async function exercise(pkg: ClothPackage) {
  const engine = await HeadlessEngine.create();
  try {
    const root = engine.sceneManager.activeScene.createRootEntity();
    root.transform.position.x = 5;
    const r = root.addComponent(peer.MeshRenderer);
    r.mesh = peer.PrimitiveMesh.createPlane(engine, 2, 2);
    const c = root.addComponent(pkg.Cloth);
    c.gravity.set(0, 0, 0);
    c.setPins([{ vertex: 0 }]);
    engine.update();
    expect(c.renderer).toBe(r);
    expect(r["_overridePrimitive"].vertexBufferBindings.length).toBeGreaterThan(r.mesh.vertexBufferBindings.length);
    expect(r.bounds.min.x).toBeCloseTo(4, 5);
    const position = new peer.Vector3();
    expect(c.readVertex(0, position)).toBe(true);
    const x = position.x;
    root.transform.position.x += 3;
    c.teleport();
    expect(c.readVertex(0, position)).toBe(true);
    expect(position.x).toBeCloseTo(x + 3, 5);
    expect(r.bounds.min.x).toBeCloseTo(7, 5);
  } finally {
    engine.destroy();
  }
}

it("packs only cloth.wasm and cloth.simd.wasm with clean ABI v2 exports and lightweight JS bundles", () => {
  expect(readFileSync(join(packed, manifest.types), "utf8")).toContain("ClothRuntimeOptions");
  expect(readdirSync(join(packed, "libs")).sort()).toEqual(["cloth.simd.wasm", "cloth.wasm"]);
  expect(statSync(join(packed, manifest.module)).size).toBeLessThan(220 * 1024);
  expect(statSync(join(packed, "dist/browser.min.js")).size).toBeLessThan(100 * 1024);

  const expectedExports = [
    "cloth_apply_impulse",
    "cloth_clear_inertia",
    "cloth_create_from_fabric",
    "cloth_create_v2",
    "cloth_destroy",
    "cloth_fabric_cook",
    "cloth_fabric_create",
    "cloth_fabric_destroy",
    "cloth_fabric_set_shear_split",
    "cloth_inter_collide",
    "cloth_is_sleeping",
    "cloth_reserve",
    "cloth_reserve_planes",
    "cloth_reserve_slot",
    "cloth_reset",
    "cloth_set_particle",
    "cloth_set_shear_split",
    "cloth_set_simulation_frame",
    "cloth_step",
    "cloth_transport",
    "memory"
  ];
  for (const name of ["cloth.wasm", "cloth.simd.wasm"]) {
    const actual = WebAssembly.Module.exports(new WebAssembly.Module(bytes(name)))
      .map((entry) => entry.name)
      .sort();
    expect(actual).toEqual(expectedExports);
  }
});

it("uses the packed CJS entry, shares initialization and loads packaged external WASM by default", async () => {
  const pkg = freshPackage();
  const instantiate = vi.spyOn(WebAssembly, "instantiate");
  const first = pkg.ClothRuntime.initialize();
  expect(pkg.ClothRuntime.initialize()).toBe(first);
  await first;
  expect(instantiate).toHaveBeenCalledTimes(1);
  const compiled = instantiate.mock.calls[0][0] as Uint8Array;
  expect(
    Buffer.from(compiled).equals(bytes(peer.SystemInfo._detectSIMDSupported() ? "cloth.simd.wasm" : "cloth.wasm"))
  ).toBe(true);
  await exercise(pkg);
});

it("retries a rejected initialization and accepts an explicit binary view with a byte offset", async () => {
  const pkg = freshPackage();
  await expect(pkg.ClothRuntime.initialize({ wasmBinary: Uint8Array.of(1) })).rejects.toThrow();
  const standard = bytes("cloth.wasm");
  const padded = Buffer.concat([Buffer.alloc(7), standard, Buffer.alloc(5)]);
  await pkg.ClothRuntime.initialize({ wasmBinary: padded.subarray(7, 7 + standard.length) });
  await exercise(pkg);
});

it("rejects a kernel with the previous v2 export list before creating a cloth", async () => {
  const stale = bytes("cloth.wasm");
  const start = stale.indexOf("cloth_transport");
  expect(start).toBeGreaterThan(0);
  stale.write("cloth_transporx", start);
  expect(WebAssembly.validate(stale)).toBe(true);
  await expect(freshPackage().ClothRuntime.initialize({ wasmBinary: stale })).rejects.toThrow(
    "Missing cloth v2 WASM export: cloth_transport"
  );
});

it("loads a standard-only URL and selects the supplied SIMD URL on a capable host", async () => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const file = request.url!.slice(1);
    hits.push(file);
    response.writeHead(200, { "Content-Type": "application/wasm" });
    response.end(bytes(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const wasmUrl = base + "cloth.wasm",
      wasmSIMDUrl = base + "cloth.simd.wasm";
    await freshPackage().ClothRuntime.initialize({ wasmUrl });
    await freshPackage().ClothRuntime.initialize({ wasmUrl, wasmSIMDUrl });
    expect(hits).toEqual(["cloth.wasm", peer.SystemInfo._detectSIMDSupported() ? "cloth.simd.wasm" : "cloth.wasm"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("runs packed ESM directly and through an ESM consumer's bundler", async () => {
  const direct = join(consumer, "direct.mjs");
  writeFileSync(
    direct,
    `import { ClothRuntime, Cloth } from "./node_modules/@galacean/engine-cloth/dist/module.js";
    import { Component } from "@galacean/engine";
    await ClothRuntime.initialize();
    if (!(Cloth.prototype instanceof Component)) throw Error("engine peer identity");
    console.log("cloth esm ready");`
  );
  expect(execFileSync(process.execPath, [direct], { cwd: consumer, encoding: "utf8" })).toContain("cloth esm ready");

  const entry = join(consumer, "app.mjs");
  writeFileSync(
    entry,
    `import { ClothRuntime, Cloth } from "@galacean/engine-cloth";
    import { Component } from "@galacean/engine";
    await ClothRuntime.initialize({
      wasmUrl: new URL("./node_modules/@galacean/engine-cloth/libs/cloth.wasm", import.meta.url).href,
      wasmSIMDUrl: new URL("./node_modules/@galacean/engine-cloth/libs/cloth.simd.wasm", import.meta.url).href
    });
    if (!(Cloth.prototype instanceof Component)) throw Error("engine peer identity");
    console.log("cloth ready");`
  );
  const bundle = await rollup({
    input: entry,
    external: ["@galacean/engine"],
    plugins: [nodeResolve({ mainFields: ["module", "main"] })]
  });
  try {
    expect(bundle.watchFiles).toContain(join(packed, manifest.module));
    const file = join(consumer, "consumer.mjs");
    await bundle.write({ file, format: "es" });
    expect(execFileSync(process.execPath, [file], { cwd: consumer, encoding: "utf8" })).toContain("cloth ready");
  } finally {
    await bundle.close();
  }
});

it("runs the packed UMD global with the host engine and loads external WASM from its script URL", async () => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const file = request.url!.replace(/^\/libs\//, "");
    hits.push(request.url!);
    response.writeHead(200, { "Content-Type": "application/wasm" });
    response.end(bytes(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const scriptUrl = `${base}dist/browser.min.js`;
    const context = {
      Galacean: { ...peer },
      WebAssembly,
      URL,
      fetch,
      document: {
        baseURI: base,
        currentScript: {
          tagName: "SCRIPT",
          src: scriptUrl,
          getAttribute: (name: string) => (name === "src" ? scriptUrl : null)
        }
      }
    };
    runInNewContext(readFileSync(join(packed, "dist/browser.min.js"), "utf8"), context);
    const pkg = context.Galacean.Cloth as ClothPackage;
    await pkg.ClothRuntime.initialize();
    expect(hits).toEqual([`/libs/${peer.SystemInfo._detectSIMDSupported() ? "cloth.simd.wasm" : "cloth.wasm"}`]);
    await exercise(pkg);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
