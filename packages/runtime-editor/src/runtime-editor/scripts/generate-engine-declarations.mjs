import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Run after `pnpm --dir world prepare:engine`. Emit from source so a previous package build
// cannot leave obsolete declarations in the Script worker's virtual filesystem.
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const destination = fileURLToPath(new URL("../generated/", import.meta.url));
const prefix = "declare/engine/node_modules/";
const packages = new Map();
const paths = {};
for (const dir of ["galacean", "core", "loader", "math", "rhi-webgl", "design"]) {
  const { name, version, types } = JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));
  packages.set(dir, { name, version, types });
  paths[name] = [path.join(root, dir, "src/index.ts")];
}

// The loader imports atlas types by their published path. Shader sources are build inputs
// for the umbrella entry, but are not themselves Script modules.
const roots = [...Object.values(paths).flat(), path.join(root, "shader/src/global.d.ts")];
paths["@galacean/engine-core/types/*"] = [path.join(root, "core/src/*")];
paths["@galacean/engine-shader"] = [path.join(root, "shader/src/index.ts")];
const program = ts.createProgram(roots, {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  experimentalDecorators: true,
  strictNullChecks: true,
  skipLibCheck: true,
  types: ["webxr"],
  typeRoots: [path.join(root, "../node_modules/@types")],
  declaration: true,
  emitDeclarationOnly: true,
  noEmitOnError: true,
  newLine: ts.NewLineKind.LineFeed,
  rootDir: root,
  outDir: destination,
  paths
});
const files = {};
const result = program.emit(undefined, (file, text) => {
  const [dir, source, ...parts] = path.relative(destination, file).split(path.sep);
  const pkg = packages.get(dir);
  if (pkg && source === "src") files[prefix + path.posix.join(pkg.name, path.posix.dirname(pkg.types), ...parts)] = text;
});
if (result.emitSkipped || result.diagnostics.length) {
  const formatHost = { getCurrentDirectory: () => root, getCanonicalFileName: file => file, getNewLine: () => "\n" };
  throw new Error(ts.formatDiagnostics(result.diagnostics, formatHost));
}
for (const pkg of packages.values()) {
  if (!files[prefix + pkg.name + "/" + pkg.types]) throw new Error("Missing entry for " + pkg.name);
  files[prefix + pkg.name + "/package.json"] = JSON.stringify(pkg, null, 2) + "\n";
}

const sorted = Object.keys(files).sort();
const contents = JSON.stringify(Object.fromEntries(sorted.map(file => [file, files[file]])));
const index = {
  packages: [...packages.values()],
  digest: createHash("sha256").update(contents).digest("hex"),
  paths: sorted
};
for (const [name, text] of [["engine-runtime-files.json", contents], ["engine-runtime-index.json", JSON.stringify(index)]]) {
  const output = path.join(destination, name);
  if (process.argv.includes("--check")) {
    if (readFileSync(output, "utf8") !== text + "\n") {
      throw new Error(`${name} is stale. Run pnpm --dir packages/runtime-editor generate:engine-declarations`);
    }
  } else {
    writeFileSync(output, text + "\n");
  }
}
console.log(`Runtime Engine declarations: ${sorted.length} files`);
