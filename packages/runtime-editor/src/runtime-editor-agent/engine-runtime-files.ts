import { type ProjectFileProvider } from "@galacean/engine-project/project-files/virtual-project-files";
import index from "../runtime-editor/generated/engine-runtime-index.json";
import hostIndex from "../runtime-editor/generated/host-runtime-index.json";

const RUNTIME_MODULES_PATH = "skills/scripting/references/runtime-modules.md";

const runtimeModules = `# 运行时模块

这些是从当前应用使用的 Engine 源码生成的声明，描述在游戏中运行的 Script 资产可用的接口。execute Worker 使用另外声明的编辑接口。

- [包入口](declare/engine/node_modules/@galacean/engine/types/index.d.ts)
- [Script 生命周期](declare/engine/node_modules/@galacean/engine-core/types/Script.d.ts)
- [Entity 和组件访问](declare/engine/node_modules/@galacean/engine-core/types/Entity.d.ts)
- [Transform](declare/engine/node_modules/@galacean/engine-core/types/Transform.d.ts)
- [Scene](declare/engine/node_modules/@galacean/engine-core/types/Scene.d.ts)
- [Vector3](declare/engine/node_modules/@galacean/engine-math/types/Vector3.d.ts)
- [项目资产路径解析](declare/engine/node_modules/@galacean/editor-assets/index.d.ts)

沿各包内的相对导入继续读。裸导入按 declare/engine/node_modules 解析，使用各包 package.json 的 types 入口。接口注释、单位和生命周期语义都保留自 Engine 源码。
`;

/** Runtime declarations are readable project files, not execute Worker permissions. */
export function engineRuntimeFiles(environment?: {
  readonly declarations: Readonly<Record<string, string>>;
  readonly declarationPaths?: readonly string[];
  readonly loadDeclarations?: () => Promise<Readonly<Record<string, string>>>;
  readonly externals: Readonly<Record<string, unknown>>;
}): ProjectFileProvider {
  const hostModules = environment ? Object.keys(environment.externals) : ["@galacean/editor-assets", "zod"];
  const enabledHostModules = new Set(hostModules);
  const hostModuleName = (path: string) => /^declare\/engine\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1];
  const eagerHostFiles = Object.fromEntries(
    Object.entries(hostIndex.eager).filter(([path]) => {
      const name = hostModuleName(path);
      return name !== undefined && enabledHostModules.has(name);
    })
  );
  const hostFiles: Readonly<Record<string, string>> = {
    ...eagerHostFiles,
    ...environment?.declarations
  };
  const lazyBuiltinHostPaths = new Set(
    hostIndex.lazyPaths.filter((path) => {
      if (Object.hasOwn(hostFiles, path)) return false;
      const name = hostModuleName(path);
      return name !== undefined && enabledHostModules.has(name);
    })
  );
  const lazyHostPaths = new Set(
    (environment?.declarationPaths ?? []).filter(
      (path) => !Object.hasOwn(hostFiles, path) && !lazyBuiltinHostPaths.has(path)
    )
  );
  const paths = new Set([...index.paths, ...Object.keys(hostFiles), ...lazyBuiltinHostPaths, ...lazyHostPaths]);
  let contents: Record<string, string> | undefined;
  let loading: Promise<Record<string, string>> | undefined;
  let lazyBuiltinHostFiles: Readonly<Record<string, string>> | undefined;
  let loadingLazyBuiltinHost: Promise<Readonly<Record<string, string>>> | undefined;
  let lazyHostFiles: Readonly<Record<string, string>> | undefined;
  let loadingLazyHost: Promise<Readonly<Record<string, string>>> | undefined;
  const allHostDeclarationPaths = () => [...Object.keys(environment?.declarations ?? {}), ...lazyHostPaths];
  const readRuntimeModules = () =>
    runtimeModules +
    (environment
      ? "\n当前项目可用的宿主模块：\n" +
        allHostDeclarationPaths()
          .filter((path) => /node_modules\/(?:@[^/]+\/)?[^/]+\/index\.d\.ts$/.test(path))
          .map((path) => `- [${path.slice("declare/engine/node_modules/".length, -"/index.d.ts".length)}](${path})`)
          .join("\n") +
        "\n"
      : "");
  return {
    *paths() {
      yield RUNTIME_MODULES_PATH;
      yield "declare/engine/manifest.json";
      yield* paths;
    },
    read(path) {
      if (path === RUNTIME_MODULES_PATH) return readRuntimeModules();
      if (path === "declare/engine/manifest.json")
        return JSON.stringify({ ...index, paths: [...paths], hostModules }, null, 2);
      if (Object.hasOwn(hostFiles, path)) return hostFiles[path];
      if (lazyBuiltinHostPaths.has(path)) {
        if (!lazyBuiltinHostFiles) throw new Error(`Prepare runtime declaration '${path}' before reading`);
        return lazyBuiltinHostFiles[path];
      }
      if (lazyHostPaths.has(path)) {
        if (!lazyHostFiles) throw new Error(`Prepare runtime declaration '${path}' before reading`);
        return lazyHostFiles[path];
      }
      if (!paths.has(path)) return undefined;
      if (!contents) throw new Error(`Prepare runtime declaration '${path}' before reading`);
      return contents[path];
    },
    async prepare(path, signal) {
      if (!paths.has(path) || Object.hasOwn(hostFiles, path)) return;
      signal?.throwIfAborted();
      if (lazyBuiltinHostPaths.has(path)) {
        loadingLazyBuiltinHost ??= import("../runtime-editor/generated/host-runtime-files.json").then(
          (module) => module.default
        );
        try {
          lazyBuiltinHostFiles = await loadingLazyBuiltinHost;
        } catch (error) {
          loadingLazyBuiltinHost = undefined;
          throw error;
        }
        signal?.throwIfAborted();
        return;
      }
      if (lazyHostPaths.has(path) && environment?.loadDeclarations) {
        loadingLazyHost ??= environment.loadDeclarations();
        try {
          lazyHostFiles = await loadingLazyHost;
        } catch (error) {
          loadingLazyHost = undefined;
          throw error;
        }
        signal?.throwIfAborted();
        return;
      }
      loading ??= import("../runtime-editor/generated/engine-runtime-files.json").then((module) => module.default);
      try {
        contents = await loading;
      } catch (error) {
        loading = undefined;
        throw error;
      }
      signal?.throwIfAborted();
    }
  };
}
