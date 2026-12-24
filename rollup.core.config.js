const fs = require("fs");
const path = require("path");

import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import { shaderCompiler } from "@galacean/engine-shader-compiler/bundler/rollup";
import replace from "@rollup/plugin-replace";
import { swc, defineRollupSwcOption } from "rollup-plugin-swc3";

process.env.GALACEAN_SHADER_COMPILER_BOOTSTRAP = "true";

const location = path.join(__dirname, "packages/core");
const pkgJson = require(path.resolve(location, "package.json"));
const dependencies = Object.assign({}, pkgJson.dependencies ?? {}, pkgJson.peerDependencies ?? {});
const external = Object.keys(dependencies);
const isExternal = (id) => external.some((dependency) => id === dependency || id.startsWith(`${dependency}/`));

const plugins = [
  resolve({ extensions: [".js", ".jsx", ".ts", ".tsx"], preferBuiltins: true }),
  swc(
    defineRollupSwcOption({
      include: /\.[mc]?[jt]sx?$/,
      jsc: { loose: true, externalHelpers: true, target: "es5" },
      sourceMaps: true
    })
  ),
  commonjs(),
  replace({ preventAssignment: true, __buildVersion: pkgJson.version })
];

export default {
  input: path.join(location, "src/index.ts"),
  external: isExternal,
  output: [
    { file: path.join(location, pkgJson.module), format: "es", sourcemap: true },
    { file: path.join(location, pkgJson.main), format: "commonjs", sourcemap: true }
  ],
  plugins
};
