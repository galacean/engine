import { sameRuntimeProjectContent as sameResourceContent } from "@galacean/engine-project/runtime-editor/project/runtime-project-content";
import { affectedProjectAssets } from "@galacean/engine-project/runtime-editor/project/runtime-project-dependencies";
import type {
  RuntimeProjectManifest,
  RuntimeProjectPackage
} from "@galacean/engine-project/runtime-editor/project/runtime-project";

type File = RuntimeProjectManifest["files"][number];
type Content = string | Uint8Array | undefined;

/** A template needs all script classes in its nested templates and resource references. */
export function scriptDependentPrefabs(files: readonly File[], scriptRoots?: ReadonlySet<string>): Set<string> {
  const scripts = files
    .filter((file) => file.type.toLowerCase() === "script" && (!scriptRoots || scriptRoots.has(file.virtualPath)))
    .map((file) => file.virtualPath);
  const prefabs = new Set<string>();
  if (scripts.length) {
    const consumers = affectedProjectAssets(files, scripts);
    for (const file of files)
      if (file.type.toLowerCase() === "prefab" && consumers.has(file.virtualPath)) prefabs.add(file.virtualPath);
  }
  return prefabs;
}

/** Dependency metadata is derived; URL, loader type and parameters identify the resource. */
export function resourceSignature(file: File | undefined): string | undefined {
  if (!file) return undefined;
  const { dependencies: _, ...resource } = file;
  return JSON.stringify(resource);
}

export { sameRuntimeProjectContent as sameResourceContent } from "@galacean/engine-project/runtime-editor/project/runtime-project-content";

/** One change definition for resource loading and Scene rebinding. Reads fill missing
 * baseline bytes; they never overwrite authored contents or count as edits. */
export class RuntimeAssetChanges {
  private files = new Map<string, File>();
  private contents: RuntimeProjectPackage["contents"] = {};
  private readonly reads = new Map<string, { signature: string; content: Exclude<Content, undefined> }>();

  constructor(pack?: RuntimeProjectPackage) {
    if (pack) this.accept(pack);
  }

  filePath(path: string): string | undefined {
    return this.files.get(path)?.path;
  }

  recordRead(file: File, content: Exclude<Content, undefined>): void {
    this.reads.set(file.virtualPath, { signature: resourceSignature(file)!, content });
  }

  private read(file: File | undefined): Content {
    if (!file) return undefined;
    const read = this.reads.get(file.virtualPath);
    return read?.signature === resourceSignature(file) ? read?.content : undefined;
  }

  private matches(
    previous: File | undefined,
    contents: RuntimeProjectPackage["contents"],
    file: File,
    pack: RuntimeProjectPackage
  ): boolean {
    return (
      (previous === file || resourceSignature(previous) === resourceSignature(file)) &&
      sameResourceContent(
        contents[file.virtualPath] ?? this.read(previous),
        pack.contents[file.virtualPath] ?? this.read(file)
      )
    );
  }

  /** Check the ordered compiler inputs without replacing the last successfully projected baseline. */
  matchesSnapshot(snapshot: RuntimeProjectPackage, current: RuntimeProjectPackage): boolean {
    const files = snapshot.project.files;
    return (
      files.length === current.project.files.length &&
      current.project.files.every((file, i) => this.matches(files[i], snapshot.contents, file, current))
    );
  }

  // Class registration can change independently of source bytes. Include
  // those roots before computing the closure so nested consumers agree.
  affected(pack: RuntimeProjectPackage, bindingChanges?: Iterable<string>): Set<string> {
    const changed = pack.project.files
      .filter((file) => !this.matches(this.files.get(file.virtualPath), this.contents, file, pack))
      .map((file) => file.virtualPath);
    if (bindingChanges) changed.push(...bindingChanges);
    return affectedProjectAssets(pack.project.files, changed);
  }

  accept(pack: RuntimeProjectPackage): void {
    this.files = new Map(pack.project.files.map((file) => [file.virtualPath, structuredClone(file)]));
    this.contents = { ...pack.contents };
    for (const path of this.reads.keys()) {
      if (this.contents[path] !== undefined || this.read(this.files.get(path)) === undefined) this.reads.delete(path);
    }
  }

  clear(): void {
    this.files.clear();
    this.contents = {};
    this.reads.clear();
  }
}
