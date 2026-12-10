const fs = require("fs");
const path = require("path");

import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import { shaderCompiler } from "@galacean/engine-shader-compiler/bundler/rollup";
import serve from "rollup-plugin-serve";
import replace from "@rollup/plugin-replace";
import { swc, defineRollupSwcOption, minify } from "rollup-plugin-swc3";

const { BUILD_TYPE, NODE_ENV } = process.env;

// Root builds may start from a checkout with no parser dist. The compiler package build emits a
// repo-local self-contained precompiler specifically for this build graph; published bundler users
// continue to load the dependency-sharing release entry.
process.env.GALACEAN_SHADER_COMPILER_BOOTSTRAP = "true";

const pkgsRoot = path.join(__dirname, "packages");
const pkgs = fs
  .readdirSync(pkgsRoot)
  .map((dir) => path.join(pkgsRoot, dir))
  .filter((dir) => fs.statSync(dir).isDirectory())
  .map((location) => {
    return {
      location: location,
      pkgJson: require(path.resolve(location, "package.json"))
    };
  });

const shaderParserPkg = pkgs.find((item) => item.pkgJson.name === "@galacean/engine-shader-parser");

// toGlobalName
const extensions = [".js", ".jsx", ".ts", ".tsx"];
const mainFields = NODE_ENV === "development" ? ["debug", "module", "main"] : undefined;

const shaderCompilerPlugin = shaderCompiler({
  precompile: {
    input: path.join(__dirname, "packages/shader/src/Shaders"),
    output: path.join(__dirname, "packages/shader/compiledShaders")
  }
});

const commonPlugins = [
  resolve({ extensions, preferBuiltins: true, mainFields }),
  shaderCompilerPlugin,
  swc(
    defineRollupSwcOption({
      include: /\.[mc]?[jt]sx?$/,
      // Transpile bundled @esotericsoftware/spine-core to es5 too, so spine core packages'
      // es5 subclasses (e.g. SpineTexture extends Texture) can extend it without the
      // "Class constructor cannot be invoked without 'new'" es5-extends-es6 error.
      exclude: /node_modules\/(?!\.pnpm\/@esotericsoftware\+|@esotericsoftware\/)/,
      jsc: {
        loose: true,
        externalHelpers: true,
        target: "es5"
      },
      sourceMaps: true
    })
  ),
  commonjs(),
  NODE_ENV === "development"
    ? serve({
        contentBase: "packages",
        port: 9999
      })
    : null
];

function config({ location, pkgJson }) {
  const input = path.join(location, "src/index.ts");
  const dependencies = Object.assign({}, pkgJson.dependencies ?? {}, pkgJson.peerDependencies ?? {});
  const curPlugins = Array.from(commonPlugins);

  // Bundle the native Spine runtime with the ES5 adapter so SpineTexture can extend it.
  const external = Object.keys(dependencies).filter(
    (name) => !(pkgJson.name === "@galacean/engine-spine-core-4.2" && name === "@esotericsoftware/spine-core")
  );
  const isExternal = (id) => external.some((dependency) => id === dependency || id.startsWith(`${dependency}/`));
  curPlugins.push(
    replace({
      preventAssignment: true,
      __buildVersion: pkgJson.version
    })
  );
  return {
    umd: (compress) => {
      const umdConfig = pkgJson.umd;

      if (compress) {
        curPlugins.push(minify({ sourceMap: true, ecma: 2020 }));
      }

      const file = path.join(location, "dist", compress ? "browser.min.js" : "browser.js");

      const umdExternal = Object.keys(umdConfig.globals ?? {});

      return {
        input,
        external: umdExternal,
        output: [
          {
            file,
            name: umdConfig.name,
            format: "umd",
            sourcemap: true,
            globals: umdConfig.globals
          }
        ],
        plugins: curPlugins
      };
    },
    module: () => {
      const esFile = path.join(location, pkgJson.module);
      const mainFile = path.join(location, pkgJson.main);
      return {
        input,
        external: isExternal,
        output: [
          {
            file: esFile,
            format: "es",
            sourcemap: true
          },
          {
            file: mainFile,
            sourcemap: true,
            format: "commonjs"
          }
        ],
        plugins: curPlugins
      };
    },
    sources: () => {
      // Build the "sources" subpath entry for @galacean/engine-shader.
      // Exports raw .shader source strings (for editor use).
      const sourcesInput = path.join(location, "src", "sources.ts");
      return {
        input: sourcesInput,
        external: isExternal,
        output: [
          {
            file: path.join(location, "dist", "sources.module.js"),
            format: "es",
            sourcemap: true
          },
          {
            file: path.join(location, "dist", "sources.main.js"),
            format: "commonjs",
            sourcemap: true
          }
        ],
        plugins: curPlugins
      };
    },
    analyzerCli: () => {
      return {
        input: path.join(location, "src", "cli.ts"),
        external: (id) => isExternal(id) || id === "node:fs" || id === "node:path",
        output: {
          file: path.join(location, "dist", "cli.js"),
          format: "commonjs",
          banner: "#!/usr/bin/env node"
        },
        plugins: curPlugins
      };
    },
    bundled: (compress) => {
      // ES module format with no external dependencies (bundled)
      const bundledFile = path.join(location, "dist", compress ? "bundled.module.min.js" : "bundled.module.js");

      const bundledPlugins = Array.from(curPlugins);

      if (compress) {
        bundledPlugins.push(
          minify({
            sourceMap: true,
            module: true // Indicate this is an ES module
          })
        );
      }

      return {
        input,
        external: [], // No external dependencies - bundle everything
        output: [
          {
            file: bundledFile,
            format: "es",
            sourcemap: true
          }
        ],
        plugins: bundledPlugins
      };
    }
  };
}

function shaderParserModuleConfig() {
  const { location, pkgJson } = shaderParserPkg;
  const dependencies = Object.assign({}, pkgJson.dependencies ?? {}, pkgJson.peerDependencies ?? {});
  const external = Object.keys(dependencies);
  const isExternal = (id) => external.some((dependency) => id === dependency || id.startsWith(`${dependency}/`));
  const plugins = [
    {
      name: "clean-shader-parser-dist",
      buildStart() {
        fs.rmSync(path.join(location, "dist"), { recursive: true, force: true });
      }
    },
    ...commonPlugins
  ];
  plugins.push(
    replace({
      preventAssignment: true,
      __buildVersion: pkgJson.version
    }),
    minify({
      compress: false,
      mangle: false,
      module: true,
      sourceMap: true,
      format: { beautify: true, comments: false }
    })
  );

  const entryFileNames = (format) => (chunk) => {
    switch (chunk.name) {
      case "runtime":
        return format === "module" ? "module.js" : "main.js";
      case "analyzer":
        return format === "module" ? "module.analyzer.js" : "main.analyzer.js";
      default:
        return format === "module" ? "module.shared.js" : "main.shared.js";
    }
  };

  return {
    input: {
      runtime: path.join(location, "src/runtime.ts"),
      analyzer: path.join(location, "src/index.ts"),
      shared: path.join(location, "src/shared.ts")
    },
    external: isExternal,
    output: [
      {
        dir: path.join(location, "dist"),
        format: "es",
        sourcemap: true,
        entryFileNames: entryFileNames("module"),
        chunkFileNames: "shared/[name].module.js"
      },
      {
        dir: path.join(location, "dist"),
        format: "commonjs",
        sourcemap: true,
        entryFileNames: entryFileNames("main"),
        chunkFileNames: "shared/[name].main.js"
      }
    ],
    plugins
  };
}

function sanitizeEmscriptenGlue(code, exportVar, parse) {
  const ast = parse(code);
  const edits = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && node.init) {
      if (node.id.name === "ENVIRONMENT_IS_NODE") {
        edits.push([node.init.start, node.init.end, "false"]);
        return;
      }
      if (node.id.name === "_scriptName" || node.id.name === "_scriptDir") {
        edits.push([node.init.start, node.init.end, "undefined"]);
        return;
      }
    }
    if (node.type === "IfStatement") {
      if (node.test?.type === "Identifier" && node.test.name === "_scriptDir" && !node.alternate) {
        edits.push([node.start, node.end, ""]);
        return;
      }
      if (node.test?.type === "Identifier" && node.test.name === "ENVIRONMENT_IS_NODE") {
        edits.push([node.consequent.start, node.consequent.end, "{}"]);
        if (node.alternate) walk(node.alternate);
        return;
      }
      const text = code.slice(node.start, node.end);
      if (
        (/^if\s*\(\s*typeof\s+(exports|define)\s*===?/.test(text) && text.includes(exportVar)) ||
        (/^if\s*\(\s*typeof\s+__filename\b/.test(text) && text.includes("_scriptDir"))
      ) {
        edits.push([node.start, node.end, ""]);
        return;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (let i = 0; i < child.length; i++) walk(child[i]);
      } else if (child && typeof child.type === "string") {
        walk(child);
      }
    }
  };
  walk(ast);
  edits.sort((a, b) => b[0] - a[0]);
  let out = code;
  for (let i = 0; i < edits.length; i++) {
    const [start, end, replacement] = edits[i];
    out = out.slice(0, start) + replacement + out.slice(end);
  }
  out = out
    .replace(
      /new WebAssembly\.RuntimeError\(/g,
      'new (typeof WebAssembly!=="undefined"&&WebAssembly.RuntimeError||Error)('
    )
    .replace(
      /if\s*\(\s*typeof WebAssembly\s*!==\s*["']object["']\s*\)/g,
      'if(!Module["instantiateWasm"]&&typeof WebAssembly!=="object")'
    );
  const classic = out.replace(new RegExp(`\\bvar\\s+${exportVar}\\s*=`), `globalThis.${exportVar}=`);
  const esm = `${out}\nexport default ${exportVar};\n`;
  return { classic, esm };
}

function collectRuntimeAssetSources(location, pkgJson, type) {
  const sources = [{ location, pkgJson }];
  // UMD and bundled entries inline workspace dependencies (e.g. @galacean/engine inlining @galacean/engine-loader).
  if (type === "umd" || type === "bundled") {
    const depNames = Object.keys(pkgJson.dependencies ?? {});
    for (let i = 0; i < depNames.length; i++) {
      const depPkg = pkgs.find((item) => item.pkgJson.name === depNames[i]);
      if (depPkg && depPkg.pkgJson.assetDirectory) {
        sources.push(depPkg);
      }
    }
  }
  return sources;
}

function attachRuntimeAssets(build, { location, pkgJson, type, emitAssets }) {
  const sources = collectRuntimeAssetSources(location, pkgJson, type);
  const glueByPath = new Map();
  const assetDirs = [];

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    if (src.pkgJson.emscriptenGlue) {
      for (const [rel, exportVar] of Object.entries(src.pkgJson.emscriptenGlue)) {
        glueByPath.set(path.resolve(src.location, rel), exportVar);
      }
    }
    if (src.pkgJson.assetDirectory) {
      assetDirs.push({
        assetDirectory: src.pkgJson.assetDirectory,
        sourceDirectory: path.join(src.location, src.pkgJson.assetDirectory)
      });
    }
  }
  if (assetDirs.length === 0) return build;

  const uniqueDirNames = [...new Set(assetDirs.map((d) => d.assetDirectory))];
  const urlPatterns = uniqueDirNames.map((name) => ({
    name,
    pattern: new RegExp(`new URL\\((["'])(?:\\.\\.\\/)+${name}\\/`, "g")
  }));
  build.plugins.push({
    name: "package-asset-urls",
    transform(code) {
      let next = code;
      for (let i = 0; i < urlPatterns.length; i++) {
        const { name, pattern } = urlPatterns[i];
        if (next.includes(`${name}/`)) {
          next = next.replace(pattern, `new URL($1./${name}/`);
        }
      }
      return next === code ? null : { code: next, map: null };
    },
    renderDynamicImport({ format, targetModuleId }) {
      // Preserve native dynamic import() in Node CJS for external .mjs runtime glue.
      if (format === "cjs" && targetModuleId === null) {
        return { left: "import(", right: ")" };
      }
      return null;
    }
  });
  if (emitAssets) {
    build.plugins.push({
      name: "package-assets",
      buildStart() {
        for (let i = 0; i < assetDirs.length; i++) {
          this.addWatchFile(assetDirs[i].sourceDirectory);
          fs.rmSync(path.join(location, "dist", assetDirs[i].assetDirectory), { recursive: true, force: true });
        }
      },
      generateBundle({ format }) {
        if (format === "cjs") return;
        for (let i = 0; i < assetDirs.length; i++) {
          const { assetDirectory, sourceDirectory } = assetDirs[i];
          for (const filename of fs.readdirSync(sourceDirectory)) {
            const abs = path.resolve(sourceDirectory, filename);
            const exportVar = glueByPath.get(abs);
            if (exportVar) {
              const stem = filename.replace(/\.js$/, "");
              const { classic, esm } = sanitizeEmscriptenGlue(fs.readFileSync(abs, "utf8"), exportVar, (src) =>
                this.parse(src)
              );
              this.emitFile({ type: "asset", fileName: `${assetDirectory}/${stem}.js`, source: classic });
              this.emitFile({ type: "asset", fileName: `${assetDirectory}/${stem}.mjs`, source: esm });
            } else {
              this.emitFile({
                type: "asset",
                fileName: `${assetDirectory}/${filename}`,
                source: fs.readFileSync(abs)
              });
            }
          }
        }
      }
    });
  }
  return build;
}

function makeRollupConfig({ location, pkgJson, type, compress = true }) {
  const nodeEntryPath = path.join(location, "src/node.ts");
  const hasNodeEntry = type === "module" && fs.existsSync(nodeEntryPath);
  const emitAssets =
    type === "module" ||
    (compress && (BUILD_TYPE === "UMD" || BUILD_TYPE === "BUNDLED" || (!pkgJson.assetDirectory && type === "umd")));

  if (!hasNodeEntry) {
    const build = config({ location, pkgJson })[type](compress);
    return attachRuntimeAssets(build, { location, pkgJson, type, compress, emitAssets });
  }

  // Shared ESM build (browser `dist/module.js` + thin Node `dist/node.module.js`) + Node CJS `dist/main.js`.
  const esmBuild = config({ location, pkgJson }).module();
  const baseExternal = esmBuild.external;
  const isNodeExternal = (id, parent, isResolved) =>
    id === "node:fs/promises" ||
    id === "node:url" ||
    (typeof baseExternal === "function" ? baseExternal(id, parent, isResolved) : false);
  esmBuild.input = {
    module: path.join(location, "src/index.ts"),
    "node.module": nodeEntryPath
  };
  esmBuild.external = isNodeExternal;
  esmBuild.output = [
    {
      dir: path.join(location, "dist"),
      format: "es",
      sourcemap: true,
      entryFileNames: "[name].js",
      chunkFileNames: "[name].js"
    }
  ];
  attachRuntimeAssets(esmBuild, { location, pkgJson, type, compress, emitAssets });

  const cjsBuild = config({ location, pkgJson }).module();
  cjsBuild.input = nodeEntryPath;
  cjsBuild.external = isNodeExternal;
  cjsBuild.output = [cjsBuild.output[1]];
  attachRuntimeAssets(cjsBuild, { location, pkgJson, type, compress, emitAssets: false });

  return [esmBuild, cjsBuild];
}

function getUMD() {
  const configs = pkgs.filter((pkg) => pkg.pkgJson.umd);
  return configs
    .flatMap((config) => makeRollupConfig({ ...config, type: "umd" }))
    .concat(configs.flatMap((config) => makeRollupConfig({ ...config, type: "umd", compress: false })));
}

function getModule() {
  const configs = pkgs.filter((pkg) => pkg.pkgJson.name !== "@galacean/engine-shader-parser");
  const result = configs.flatMap((config) => makeRollupConfig({ ...config, type: "module" }));
  result.push(shaderParserModuleConfig());

  // Build shader package "sources" subpath entry (raw .shader strings for editor)
  const shaderPkg = pkgs.find((pkg) => pkg.pkgJson.name === "@galacean/engine-shader");
  if (shaderPkg) {
    result.push(...[].concat(makeRollupConfig({ ...shaderPkg, type: "sources" })));
  }

  const analyzerPkg = pkgs.find((pkg) => pkg.pkgJson.name === "@galacean/engine-shader-analyzer");
  if (analyzerPkg) {
    result.push(...[].concat(makeRollupConfig({ ...analyzerPkg, type: "analyzerCli" })));
  }

  return result;
}

function getBundled() {
  // Only build bundled version for @galacean/engine package
  const galaceanConfig = pkgs.find((pkg) => pkg.pkgJson.name === "@galacean/engine");
  if (galaceanConfig) {
    return [
      makeRollupConfig({ ...galaceanConfig, type: "bundled", compress: false }),
      makeRollupConfig({ ...galaceanConfig, type: "bundled", compress: true })
    ];
  }
  return [];
}

function getBuildConfigs() {
  switch (BUILD_TYPE) {
    case "UMD":
      return getUMD();
    case "MODULE":
      return getModule();
    case "BUNDLED":
      return getBundled();
    case "ALL":
      return [...getModule(), ...getUMD(), ...getBundled()];
    default:
      return [];
  }
}

export default getBuildConfigs();
