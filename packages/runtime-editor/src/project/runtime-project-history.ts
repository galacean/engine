import { sameRuntimeProjectContent } from "@galacean/engine-project/runtime-editor/project/runtime-project-content";
import type {
  RuntimeProjectManifest,
  RuntimeProjectPackage
} from "@galacean/engine-project/runtime-editor/project/runtime-project";
import type {
  RuntimeProjectUndo,
  RuntimeSceneChangeSet,
  RuntimeSceneMutation
} from "@galacean/engine-project/runtime-editor/project/runtime-project-edit";
import { queryPage, type QueryPageOptions } from "../runtime-editor/query-page.ts";

export type HistoryDirection = "undo" | "redo";
export interface ProjectHistoryEntry {
  transactionId: string;
  paths: string[];
  runtime: "pending" | "applied" | "failed";
  runtimeErrors: string[];
}
interface RecordEntry extends ProjectHistoryEntry {
  before: RuntimeProjectUndo;
  after: RuntimeProjectUndo;
  mutations: Record<string, RuntimeSceneMutation>;
}
export interface HistoryMove {
  direction: HistoryDirection;
  transactionIds: readonly string[];
}
export interface RuntimeProjectHistoryOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

const DEFAULT_MAX_HISTORY_ENTRIES = 50;
const DEFAULT_MAX_HISTORY_BYTES = 16 * 1024 * 1024;

function cloneProjectContent(content: string | Uint8Array | undefined): string | Uint8Array | undefined {
  if (content === undefined || typeof content === "string") return content;
  return content.slice();
}

function cloneUndoItem(item: RuntimeProjectUndo[number], stripGuards = false): RuntimeProjectUndo[number] {
  if ("directories" in item) {
    return { directories: item.directories?.slice() };
  }
  if ("document" in item && item.document !== undefined) {
    return { document: item.document, content: item.content };
  }
  const clonedFile = item.file && structuredClone(item.file);
  const clonedContent = cloneProjectContent(item.content);
  if (stripGuards || !item.sceneChanges) {
    return {
      path: item.path,
      file: clonedFile,
      content: clonedContent
    };
  }
  return {
    path: item.path,
    file: clonedFile,
    content: clonedContent,
    sceneChanges: {
      fromContent: item.sceneChanges.fromContent,
      entities: item.sceneChanges.entities?.slice(),
      components: item.sceneChanges.components?.slice(),
      roots: item.sceneChanges.roots
    }
  };
}

function cloneUndoPatch(patch: RuntimeProjectUndo, stripGuards = false): RuntimeProjectUndo {
  return patch.map((item) => cloneUndoItem(item, stripGuards));
}

function measureHistoryBytes(entries: readonly RecordEntry[]): number {
  let bytes = 0;
  const seenStrings = new Set<string>();
  const addContent = (content: string | Uint8Array | undefined): void => {
    if (content === undefined) return;
    if (typeof content === "string") {
      if (seenStrings.has(content)) return;
      seenStrings.add(content);
      // UTF-16 worst-case V8 TwoByteString footprint (matches Scene JSON containing non-ASCII names).
      bytes += content.length * 2;
      return;
    }
    bytes += content.byteLength;
  };
  for (const entry of entries) {
    for (const item of entry.before) {
      if ("content" in item) addContent(item.content);
    }
    for (const item of entry.after) {
      if ("content" in item) addContent(item.content);
    }
  }
  return bytes;
}

/** Session authoring history. Simulation writes and resource-cache fills are not edits. */
export class RuntimeProjectHistory {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private undo: RecordEntry[] = [];
  private redo: RecordEntry[] = [];

  constructor(options: RuntimeProjectHistoryOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_HISTORY_BYTES;
  }
  query() {
    const view = (entries: RecordEntry[]) =>
      entries
        .slice()
        .reverse()
        .map(({ before, after, mutations, ...entry }) => structuredClone(entry));
    return { undo: view(this.undo), redo: view(this.redo) };
  }
  page(options: QueryPageOptions & { direction?: HistoryDirection } = {}) {
    const direction = options.direction ?? "undo";
    const rows = this[direction]
      .slice()
      .reverse()
      .map((entry) => ({
        transactionId: entry.transactionId,
        paths: entry.paths.slice(0, 3).map((path) => path.slice(0, 256)),
        pathCount: entry.paths.length,
        pathsTruncated: entry.paths.length > 3 || entry.paths.some((path) => path.length > 256),
        runtime: entry.runtime,
        errorCount: entry.runtimeErrors.length
      }));
    return queryPage(rows, direction, options);
  }
  read(transactionId: string): ProjectHistoryEntry {
    const entry = [...this.undo, ...this.redo].find((entry) => entry.transactionId === transactionId);
    if (!entry) throw new Error(`Unknown history transaction '${transactionId}'`);
    const { before, after, mutations, ...details } = entry;
    return structuredClone(details);
  }
  patch(move: HistoryMove): RuntimeProjectUndo {
    const stack = this[move.direction];
    if (
      !move.transactionIds.length ||
      move.transactionIds.some((id, i) => stack[stack.length - 1 - i]?.transactionId !== id)
    )
      throw new Error(
        `History ${move.direction} requires the contiguous next transaction IDs in execution order; query history first`
      );
    return cloneUndoPatch(
      compact(
        move.transactionIds.flatMap((_, i) => {
          const entry = stack[stack.length - 1 - i]!;
          const target = move.direction === "undo" ? entry.before : entry.after;
          const from = new Map(
            (move.direction === "undo" ? entry.after : entry.before).flatMap((item) =>
              "path" in item ? [[item.path, item.content] as const] : []
            )
          );
          return target.map((item) => {
            if (!("path" in item)) return item;
            const mutation = entry.mutations[item.path],
              fromContent = from.get(item.path);
            return mutation && typeof fromContent === "string"
              ? {
                  ...item,
                  sceneChanges: { ...mutation, fromContent }
                }
              : item;
          });
        })
      )
    );
  }
  async resolve(
    move: HistoryMove,
    load: (file: RuntimeProjectManifest["files"][number]) => Promise<string | Uint8Array>
  ): Promise<RuntimeProjectUndo> {
    this.patch(move);
    const entries = move.transactionIds.map((_, i) => this[move.direction][this[move.direction].length - 1 - i]!);
    for (const item of compact(
      entries.flatMap((entry) => (move.direction === "undo" ? entry.before : entry.after)),
      false
    )) {
      // Unloaded sources retain their original immutable VFS location. Resolve
      // only when needed; replacing a source must not wait for its obsolete load.
      if ("path" in item && item.file && item.content === undefined) item.content = await load(item.file);
    }
    return this.patch(move);
  }
  accept(transactionId: string, before: RuntimeProjectUndo, after: RuntimeProjectUndo, move?: HistoryMove): void {
    if (move) {
      this.patch(move);
      const from = this[move.direction],
        to = this[move.direction === "undo" ? "redo" : "undo"];
      for (const _ of move.transactionIds) to.push(from.pop()!);
    } else if (before.length) {
      if ([...this.undo, ...this.redo].some((entry) => entry.transactionId === transactionId))
        throw new Error(`Duplicate history transaction '${transactionId}'`);
      const mutations: Record<string, RuntimeSceneMutation> = {};
      const afterAssets = new Map(after.flatMap((item) => ("path" in item ? [[item.path, item] as const] : [])));
      for (const item of before) {
        if (!("path" in item) || !item.sceneChanges) continue;
        const counterpart = afterAssets.get(item.path);
        if (
          counterpart?.content === item.sceneChanges.fromContent &&
          counterpart.sceneChanges?.fromContent === item.content
        ) {
          const { fromContent, ...mutation } = item.sceneChanges;
          mutations[item.path] = mutation;
        }
      }
      // The paired snapshots already retain both versions. Store only IDs in
      // history; construct the source guard lazily when producing an undo patch.
      // Preserve immutable string references and deduplicate against existing
      // undo snapshots for the same path/document so sequential or oscillating
      // edits never retain duplicate multi-megabyte scene JSON allocations.
      const reuseString = (kind: "path" | "document", key: string, value: string): string => {
        for (let i = this.undo.length - 1; i >= 0; i--) {
          const entry = this.undo[i]!;
          for (const side of [entry.after, entry.before]) {
            for (const item of side) {
              if (
                kind === "path" &&
                "path" in item &&
                item.path === key &&
                typeof item.content === "string" &&
                item.content === value
              ) {
                return item.content;
              }
              if (
                kind === "document" &&
                "document" in item &&
                item.document === key &&
                typeof item.content === "string" &&
                item.content === value
              ) {
                return item.content;
              }
            }
          }
        }
        return value;
      };
      const deduplicateStrings = (patch: RuntimeProjectUndo): RuntimeProjectUndo =>
        patch.map((item) => {
          if ("path" in item && typeof item.content === "string") {
            return { ...item, content: reuseString("path", item.path, item.content) };
          }
          if ("document" in item && item.document !== undefined && typeof item.content === "string") {
            return { ...item, content: reuseString("document", item.document, item.content) };
          }
          return item;
        });
      const storedBefore = deduplicateStrings(cloneUndoPatch(before, true));
      const storedAfter = deduplicateStrings(cloneUndoPatch(after, true));
      this.undo.push({
        transactionId,
        paths: before.map((entry) =>
          "path" in entry ? entry.path : "document" in entry ? entry.document : "project.directories"
        ),
        before: storedBefore,
        after: storedAfter,
        mutations: structuredClone(mutations),
        runtime: "pending",
        runtimeErrors: []
      });
      if (this.undo.length > this.maxEntries) this.undo.splice(0, this.undo.length - this.maxEntries);
      while (this.undo.length > 1 && measureHistoryBytes(this.undo) > this.maxBytes) {
        this.undo.shift();
      }
      this.redo = [];
    }
  }
  assertNew(id: string) {
    if ([...this.undo, ...this.redo].some((entry) => entry.transactionId === id))
      throw new Error(`Duplicate history transaction '${id}'`);
  }
  activated(ids: readonly string[], errors: readonly string[]) {
    for (const entry of [...this.undo, ...this.redo])
      if (ids.includes(entry.transactionId)) {
        entry.runtime = errors.length ? "failed" : "applied";
        entry.runtimeErrors = [...errors];
      }
  }
}

type AssetFile = RuntimeProjectManifest["files"][number];

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const STANDARD_ASSET_KEYS = new Set(["virtualPath", "path", "type", "params", "dependencies"]);

function sameAssetFile(a: AssetFile | undefined, b: AssetFile | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.virtualPath !== b.virtualPath || a.type !== b.type || a.path !== b.path) return false;
  if (!sameStringArray(a.dependencies, b.dependencies)) return false;
  if (a.params !== b.params) {
    if (a.params === undefined || b.params === undefined) return false;
    if (JSON.stringify(a.params) !== JSON.stringify(b.params)) return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return JSON.stringify(a) === JSON.stringify(b);
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (key !== keysB[i] || !STANDARD_ASSET_KEYS.has(key)) return JSON.stringify(a) === JSON.stringify(b);
  }
  return true;
}

/** Build undo (`before`) and redo (`after`) patches in one symmetric pass. */
export function projectHistoryPatches(
  previous: RuntimeProjectPackage,
  candidate: RuntimeProjectPackage,
  excluded: ReadonlySet<string> = new Set(),
  authoredContentPaths: ReadonlySet<string> = new Set(),
  sceneChanges: Readonly<Record<string, RuntimeSceneChangeSet>> = {}
): { before: RuntimeProjectUndo; after: RuntimeProjectUndo } {
  const before: RuntimeProjectUndo = [];
  const after: RuntimeProjectUndo = [];
  if (!sameStringArray(candidate.project.directories, previous.project.directories)) {
    before.push({ directories: previous.project.directories?.slice() });
    after.push({ directories: candidate.project.directories?.slice() });
  }
  const previousFiles = new Map(previous.project.files.map((file) => [file.virtualPath, file]));
  const candidateFiles = new Map(candidate.project.files.map((file) => [file.virtualPath, file]));
  for (const path of new Set([...candidateFiles.keys(), ...previousFiles.keys()])) {
    if (excluded.has(path)) continue;
    const prevContent = previous.contents[path];
    const candContent = candidate.contents[path];
    const prevFile = previousFiles.get(path);
    const candFile = candidateFiles.get(path);
    const equal = sameRuntimeProjectContent(prevContent, candContent);
    if (
      sameAssetFile(candFile, prevFile) &&
      (equal || (!authoredContentPaths.has(path) && (prevContent === undefined || candContent === undefined)))
    )
      continue;
    const changes = sceneChanges[path];
    const tracked =
      changes &&
      typeof prevContent === "string" &&
      typeof candContent === "string" &&
      ((changes.before === candContent && changes.after === prevContent) ||
        (changes.after === candContent && changes.before === prevContent));
    before.push({
      ...(tracked
        ? {
            sceneChanges: {
              fromContent: candContent,
              entities: changes.entities.slice(),
              components: changes.components.slice(),
              roots: changes.roots
            }
          }
        : {}),
      path,
      file: prevFile && structuredClone(prevFile),
      content: cloneProjectContent(prevContent)
    });
    after.push({
      ...(tracked
        ? {
            sceneChanges: {
              fromContent: prevContent,
              entities: changes.entities.slice(),
              components: changes.components.slice(),
              roots: changes.roots
            }
          }
        : {}),
      path,
      file: candFile && structuredClone(candFile),
      content: cloneProjectContent(candContent)
    });
  }
  for (const document of new Set([
    ...Object.keys(candidate.documents ?? {}),
    ...Object.keys(previous.documents ?? {})
  ])) {
    if (candidate.documents?.[document] !== previous.documents?.[document]) {
      before.push({ document, content: previous.documents?.[document] });
      after.push({ document, content: candidate.documents?.[document] });
    }
  }
  return { before, after };
}

/** Compare author contents; an unloaded immutable source gaining a cache entry is unchanged. */
export function projectHistoryPatch(
  from: RuntimeProjectPackage,
  to: RuntimeProjectPackage,
  excluded: ReadonlySet<string> = new Set(),
  authoredContentPaths: ReadonlySet<string> = new Set(),
  sceneChanges: Readonly<Record<string, RuntimeSceneChangeSet>> = {}
): RuntimeProjectUndo {
  const patch: RuntimeProjectUndo = [];
  if (!sameStringArray(from.project.directories, to.project.directories))
    patch.push({ directories: to.project.directories?.slice() });
  const a = new Map(from.project.files.map((file) => [file.virtualPath, file]));
  const b = new Map(to.project.files.map((file) => [file.virtualPath, file]));
  for (const path of new Set([...a.keys(), ...b.keys()])) {
    if (excluded.has(path)) continue;
    const left = from.contents[path],
      right = to.contents[path];
    const equal = sameRuntimeProjectContent(left, right);
    if (
      sameAssetFile(a.get(path), b.get(path)) &&
      (equal || (!authoredContentPaths.has(path) && (left === undefined || right === undefined)))
    )
      continue;
    const changes = sceneChanges[path];
    const tracked =
      changes &&
      typeof left === "string" &&
      typeof right === "string" &&
      ((changes.before === left && changes.after === right) || (changes.after === left && changes.before === right));
    patch.push({
      ...(tracked
        ? {
            sceneChanges: {
              fromContent: left,
              entities: changes.entities.slice(),
              components: changes.components.slice(),
              roots: changes.roots
            }
          }
        : {}),
      path,
      file: b.get(path) && structuredClone(b.get(path)!),
      content: cloneProjectContent(right)
    });
  }
  for (const document of new Set([...Object.keys(from.documents ?? {}), ...Object.keys(to.documents ?? {})]))
    if (from.documents?.[document] !== to.documents?.[document])
      patch.push({ document, content: to.documents?.[document] });
  return patch;
}

function compact(patch: RuntimeProjectUndo, mergeChanges = true): RuntimeProjectUndo {
  const entries = new Map<string, RuntimeProjectUndo[number]>();
  for (const item of patch) {
    const key =
      "path" in item ? `asset:${item.path}` : "document" in item ? `document:${item.document}` : "directories";
    const previous = entries.get(key);
    if (mergeChanges && previous && "path" in previous && "path" in item) {
      const a = previous.sceneChanges,
        b = item.sceneChanges;
      // A contiguous history move restores several snapshots of one Scene. The
      // final snapshot needs every touched ID, not only the last history entry.
      const sceneChanges =
        a && b && b.fromContent === previous.content
          ? {
              fromContent: a.fromContent,
              entities: [...new Set([...(a.entities ?? []), ...(b.entities ?? [])])],
              components: [...new Set([...(a.components ?? []), ...(b.components ?? [])])],
              roots: !!(a.roots || b.roots)
            }
          : undefined;
      entries.set(key, { ...item, sceneChanges });
    } else entries.set(key, item);
  }
  return [...entries.values()];
}
