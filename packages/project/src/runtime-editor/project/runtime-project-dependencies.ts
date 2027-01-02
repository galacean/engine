import { sameRuntimeProjectContent, snapshotRuntimeProjectContent } from "./runtime-project-content";
import { projectScriptInputs } from "../scripts/runtime-script-inputs";
import type { RuntimeAssetFormat } from "./runtime-project-edit";
import type { RuntimeProjectManifest, RuntimeProjectPackage } from "./runtime-project";

type AssetFile = RuntimeProjectManifest["files"][number];

/** Invalidate resource consumers transitively; the VFS stores only direct edges.
 * Iteration also handles legal cyclic script dependencies without recursion. */
export function affectedProjectAssets(files: readonly AssetFile[], changed: Iterable<string>): Set<string> {
  const consumers = new Map<string, string[]>();
  for (const file of files)
    for (const dependency of file.dependencies ?? []) {
      const list = consumers.get(dependency) ?? [];
      list.push(file.virtualPath);
      consumers.set(dependency, list);
    }
  const affected = new Set(changed),
    pending = [...affected];
  for (let i = 0; i < pending.length; i++)
    for (const path of consumers.get(pending[i]) ?? []) {
      if (!affected.has(path)) {
        affected.add(path);
        pending.push(path);
      }
    }
  return affected;
}

/** Unknown is deliberately different from an inspected, empty dependency list. */
export function extractAssetDependencies(
  file: AssetFile,
  content: RuntimeProjectPackage["contents"][string] | undefined,
  format: RuntimeAssetFormat | undefined
): string[] | undefined {
  if (!format) return undefined;
  if (format.referenceTypes?.length === 0) return [];
  if (content === undefined) return undefined;
  if (content instanceof Uint8Array && format.contentEncoding === "utf8")
    content = new TextDecoder("utf-8", { fatal: true }).decode(content);
  return [...new Set(format.references(content, file))].sort();
}

/** Derived indexes only. The manifest owns direct edges; no transitive edges are persisted. */
export class RuntimeProjectDependencies {
  private readonly outgoing = new Map<string, readonly string[]>();
  private readonly incoming = new Map<string, Set<string>>();
  private readonly unknown = new Set<string>();

  constructor(files: readonly AssetFile[]) {
    for (const file of files) this.set(file);
  }

  set(file: AssetFile): void {
    const current = this.outgoing.get(file.virtualPath);
    if (
      file.dependencies === undefined
        ? this.unknown.has(file.virtualPath)
        : current?.length === file.dependencies.length && current.every((path, i) => path === file.dependencies![i])
    )
      return;
    this.remove(file.virtualPath);
    if (file.dependencies === undefined) {
      this.unknown.add(file.virtualPath);
      return;
    }
    this.outgoing.set(file.virtualPath, [...file.dependencies]);
    for (const target of file.dependencies) {
      let callers = this.incoming.get(target);
      if (!callers) this.incoming.set(target, (callers = new Set()));
      callers.add(file.virtualPath);
    }
  }

  remove(path: string): void {
    for (const target of this.outgoing.get(path) ?? []) {
      const callers = this.incoming.get(target)!;
      callers.delete(path);
      if (!callers.size) this.incoming.delete(target);
    }
    this.outgoing.delete(path);
    this.unknown.delete(path);
  }

  references(path: string): string[] {
    const unknown = [...this.unknown];
    if (unknown.length)
      throw new Error(
        `Dependency information unavailable for: ${unknown.join(", ")}; prepare asset dependencies before reference inspection`
      );
    return [...(this.incoming.get(path) ?? [])].sort();
  }
}

type Content = RuntimeProjectPackage["contents"][string];

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Lazy previews and preparation caches retain descriptor identities across draft revisions.
function withDependencies(file: AssetFile, dependencies: readonly string[] | undefined): AssetFile {
  if (sameStringArray(file.dependencies, dependencies)) return file;
  const next = { ...file };
  if (dependencies === undefined) delete next.dependencies;
  else next.dependencies = dependencies.slice();
  return next;
}

function sameAssetParams(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameAssetIdentity(a: AssetFile, b: AssetFile): boolean {
  return (
    a === b ||
    (a.virtualPath === b.virtualPath && a.type === b.type && a.path === b.path && sameAssetParams(a.params, b.params))
  );
}

type CachedFileIdentity = {
  readonly virtualPath: string;
  readonly type: string;
  readonly path: string;
  readonly paramsKey: string | undefined;
};

function captureFileIdentity(file: AssetFile): CachedFileIdentity {
  return {
    virtualPath: file.virtualPath,
    type: file.type,
    path: file.path,
    paramsKey: file.params === undefined ? undefined : JSON.stringify(file.params)
  };
}

function matchesFileIdentity(cached: CachedFileIdentity, file: AssetFile): boolean {
  return (
    cached.virtualPath === file.virtualPath &&
    cached.type === file.type &&
    cached.path === file.path &&
    (file.params === undefined ? cached.paramsKey === undefined : cached.paramsKey === JSON.stringify(file.params))
  );
}

function scriptEnvironmentKey(pack: RuntimeProjectPackage): string {
  const environment = projectScriptInputs(pack);
  return JSON.stringify(environment.declarations);
}
type ScriptSnapshot = {
  environment: string;
  files: Map<string, { identity: CachedFileIdentity; content: Content | undefined; dependencies: string[] }>;
};

/** Called only at a write boundary. Hydrating bytes through read() never invalidates metadata. */
export function invalidateChangedDependencies(
  previous: RuntimeProjectPackage,
  candidate: RuntimeProjectPackage,
  formats: ReadonlyMap<string, RuntimeAssetFormat>
): void {
  const files = new Map(previous.project.files.map((file) => [file.virtualPath, file]));
  for (const file of candidate.project.files) {
    if (formats.get(file.type)?.referenceTypes?.length === 0) {
      file.dependencies = [];
      continue;
    }
    const old = files.get(file.virtualPath);
    if (
      !old ||
      !sameAssetIdentity(old, file) ||
      !sameRuntimeProjectContent(previous.contents[file.virtualPath], candidate.contents[file.virtualPath])
    )
      delete file.dependencies;
  }
}

/** One calculation owner shared by drafts and final merged publications. Cache entries
 * describe inputs, never acceptance: a failed save cannot publish project state. */
export class RuntimeDependencyMaintenance {
  private readonly assets = new Map<
    string,
    {
      identity: CachedFileIdentity;
      content: Content | undefined;
      format: RuntimeAssetFormat | undefined;
      dependencies: string[];
    }
  >();
  private scripts?: ScriptSnapshot;
  private acceptedScripts?: ScriptSnapshot;

  constructor(
    pack: RuntimeProjectPackage,
    private readonly formats: ReadonlyMap<string, RuntimeAssetFormat>
  ) {
    for (const file of pack.project.files)
      if (file.dependencies !== undefined && file.type !== "script") {
        if (formats.get(file.type)?.referenceTypes?.length !== 0) this.remember(pack, file, file.dependencies);
      }
    if (pack.project.files.filter((f) => f.type === "script").every((f) => f.dependencies !== undefined))
      this.accept(pack);
  }

  private remember(pack: RuntimeProjectPackage, file: AssetFile, dependencies: readonly string[]): void {
    this.assets.set(file.virtualPath, {
      identity: captureFileIdentity(file),
      content: snapshotRuntimeProjectContent(pack.contents[file.virtualPath]),
      format: this.formats.get(file.type),
      dependencies: [...dependencies]
    });
  }

  /** Record a validated non-script runtime content fast commit in maintenance cache. */
  rememberAcceptedAsset(pack: RuntimeProjectPackage, file: AssetFile, dependencies: readonly string[]): void {
    if (file.type === "script") return;
    if (this.formats.get(file.type)?.referenceTypes?.length === 0) {
      this.assets.delete(file.virtualPath);
    } else {
      this.remember(pack, file, dependencies);
    }
  }

  private rememberScripts(pack: RuntimeProjectPackage): void {
    this.scripts = {
      environment: scriptEnvironmentKey(pack),
      files: new Map(
        pack.project.files
          .filter((f) => f.type === "script")
          .map((file) => [
            file.virtualPath,
            {
              identity: captureFileIdentity(file),
              content: snapshotRuntimeProjectContent(pack.contents[file.virtualPath]),
              dependencies: [...file.dependencies!]
            }
          ])
      )
    };
  }

  /** Keep the accepted graph available when an unrelated detached draft fails or is discarded. */
  accept(pack: RuntimeProjectPackage): void {
    this.rememberScripts(pack);
    this.acceptedScripts = this.scripts;
    const acceptedPaths = new Set(pack.project.files.map((file) => file.virtualPath));
    for (const path of this.assets.keys()) {
      if (!acceptedPaths.has(path)) this.assets.delete(path);
    }
    for (const file of pack.project.files) {
      if (file.type === "script") continue;
      if (this.formats.get(file.type)?.referenceTypes?.length === 0) {
        this.assets.delete(file.virtualPath);
      } else if (pack.contents[file.virtualPath] === undefined && file.dependencies !== undefined) {
        this.remember(pack, file, file.dependencies);
      }
    }
  }

  private matchingScripts(pack: RuntimeProjectPackage): ScriptSnapshot | undefined {
    const files = pack.project.files.filter((f) => f.type === "script"),
      environment = scriptEnvironmentKey(pack);
    return [this.scripts, this.acceptedScripts].find(
      (previous) =>
        previous &&
        previous.environment === environment &&
        previous.files.size === files.length &&
        files.every((file) => {
          const cached = previous.files.get(file.virtualPath),
            content = pack.contents[file.virtualPath];
          if (!cached || !matchesFileIdentity(cached.identity, file)) return false;
          if (
            sameRuntimeProjectContent(cached.content, content) &&
            (content !== undefined || file.dependencies !== undefined)
          )
            return true;
          // A complete cold record can be hydrated by read(). Writes clear its metadata first.
          return (
            (cached.content === undefined || content === undefined) &&
            sameStringArray(file.dependencies, cached.dependencies)
          );
        })
    );
  }

  needsScriptAnalysis(pack: RuntimeProjectPackage): boolean {
    return pack.project.files.some((f) => f.type === "script") && !this.matchingScripts(pack);
  }

  /** Called after analysis, or before a query/commit. Missing content is never fetched here. */
  refresh(pack: RuntimeProjectPackage, analyzedScripts?: Readonly<Record<string, readonly string[]>>): void {
    const files = pack.project.files;
    const scripts = analyzedScripts ? undefined : this.matchingScripts(pack);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.type !== "script") continue;
      if (analyzedScripts) {
        const refs = analyzedScripts[file.virtualPath];
        if (!refs) throw new Error(`Missing analyzed Script dependencies: '${file.virtualPath}'`);
        files[i] = withDependencies(file, [...new Set(refs)]);
      } else if (scripts) {
        files[i] = withDependencies(file, scripts.files.get(file.virtualPath)!.dependencies);
      } else {
        // Direct draft users can supply an analyzer-backed Script format.
        const refs = extractAssetDependencies(file, pack.contents[file.virtualPath], this.formats.get(file.type));
        if (refs === undefined) throw new Error(`Analyze script imports before inspecting '${file.virtualPath}'`);
        files[i] = withDependencies(file, refs);
      }
    }
    this.rememberScripts(pack);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.type === "script") continue;
      const cached = this.assets.get(file.virtualPath),
        content = pack.contents[file.virtualPath],
        format = this.formats.get(file.type);
      if (format?.referenceTypes?.length === 0) {
        files[i] = withDependencies(file, []);
        this.assets.delete(file.virtualPath);
        continue;
      }
      const hydrated =
        cached?.content === undefined &&
        content !== undefined &&
        sameStringArray(file.dependencies, cached?.dependencies);
      if (
        cached &&
        matchesFileIdentity(cached.identity, file) &&
        cached.format === format &&
        ((sameRuntimeProjectContent(cached.content, content) &&
          (content !== undefined || file.dependencies !== undefined)) ||
          hydrated)
      ) {
        files[i] = withDependencies(file, cached.dependencies);
        if (hydrated) this.remember(pack, file, cached.dependencies);
        // Exact equality is already established. Adopt the current immutable string
        // so subsequent checks of this draft do not scan a detached equal string again.
        else if (typeof content === "string") cached.content = content;
      } else {
        const refs = extractAssetDependencies(file, content, format);
        if (refs !== undefined) {
          files[i] = withDependencies(file, refs);
          this.remember(pack, file, refs);
        } else if (content !== undefined) files[i] = withDependencies(file, undefined);
      }
    }
  }
}

/** Verify complete direct edges using a prebuilt set of registered virtual paths. */
export function validateProjectDependenciesWithPaths(pack: RuntimeProjectPackage, paths: ReadonlySet<string>): void {
  const files = pack.project.files;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const deps = file.dependencies;
    if (deps === undefined) throw new Error(`Dependency information unavailable for: ${file.virtualPath}`);
    for (let j = 0; j < deps.length; j++) {
      if (!paths.has(deps[j])) {
        throw new Error(`Asset '${file.virtualPath}' references missing asset '${deps[j]}'`);
      }
    }
  }
}

/** Accepted projects have complete direct edges. Drafts can be temporarily incomplete. */
export function validateProjectDependencies(pack: RuntimeProjectPackage): void {
  const files = pack.project.files;
  const paths = new Set<string>();
  for (let i = 0; i < files.length; i++) paths.add(files[i].virtualPath);
  validateProjectDependenciesWithPaths(pack, paths);
}
