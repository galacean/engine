import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
const require = createRequire(import.meta.url);
const { ShaderPrecompiler } = require(path.join(root, "packages/shader-compiler/dist/precompile.main.js"));
function includes(directory: string, prefix = "", result: Record<string, string> = {}) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name),
      key = prefix + entry.name;
    if (entry.isDirectory()) includes(file, key + "/", result);
    else if (entry.name.endsWith(".glsl")) result[key] = fs.readFileSync(file, "utf8");
  }
  return result;
}

describe("Common Surface rock integration", () => {
  it("precompiles Surface with UV, world projection, terrain coverage, instancing and shadow branches", () => {
    const library = includes(path.join(root, "packages/shader/src/ShaderLibrary"), "ShaderLibrary/");
    includes(path.join(root, "packages/terrain/src/shaders"), "", library);
    const compiler = new ShaderPrecompiler();
    compiler.setIncludeMap(library);
    const result = compiler.precompile(
      fs.readFileSync(path.join(root, "packages/terrain/src/shaders/Surface.shader"), "utf8"),
      0
    );
    expect(result.name).toBe("Terrain/Surface");
    expect(result.subShaders[0].passes.map((pass: { name: string }) => pass.name)).toEqual([
      "Forward",
      "ShadowCaster",
      "DepthOnly"
    ]);
    expect(result.subShaders[0].passes[0].tags).toEqual({
      pipelineStage: "Forward",
      runtimeMeshPick: "native"
    });
    const shipped = JSON.parse(
      fs.readFileSync(path.join(root, "packages/terrain/src/data/seed-world/public/Shader/Surface.shaderc"), "utf8")
    );
    expect(shipped.subShaders[0].passes[0].tags).toEqual({
      pipelineStage: "Forward",
      runtimeMeshPick: "native"
    });
  }, 60000);



});
