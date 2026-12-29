import { linkAbortSignals } from "@galacean/engine-project/async/link-abort-signals";
import { completeAgentEdit } from "./agent-edit-completion";
import { activateCommittedEdit } from "./agent-edit-activation";
import * as z from "zod";
import {
  assertProjectPath,
  type ProjectFileSnapshot,
  type VirtualProjectFiles
} from "@galacean/engine-project/project-files/virtual-project-files";
import { compileProjectGlob } from "@galacean/engine-project/project-files/project-glob";
import { MAX_READ_RESULT_BYTES, readAgentFile } from "./agent-file-read";
import { readSystemInjection } from "./agent-protocol";
import { toAgentValue } from "./agent-values";
import type {
  AgentApiDeclarationModule,
  AgentApplicationDefinition,
  AgentExecutionReceipt,
  AgentFileToolName,
  AgentMessage,
  AgentModelToolDefinition,
  AgentToolResult
} from "./agent-types";

export const MAX_LOOKUP_EXECUTE_API_INPUTS = 12;
const MAX_LOOKUP_EXPANDED_APIS = 24;
const LOOKUP_HEADER = '<lookup_execute_api apis="">';
const LOOKUP_END = "\n</lookup_execute_api>";

const MAX_SINGLE_DEPENDENCY_BYTES = 16 * 1024;
const MAX_INLINE_DEPENDENCY_BYTES = 18 * 1024;
const OMITTED_FOOTER_RESERVE_BYTES = 1024;
const MAX_OMITTED_DEPENDENCY_LINES = 12;
const MAX_DEPENDENCY_SCAN = 48;
const READ_ALREADY_PRESENT =
  "[Already present at the time of this read. Reuse the complete copy if it is still in context. Otherwise, you can read this path again if needed.]";
const isBarrelDeclarationPath = (path: string) => path === "index.d.ts" || path.endsWith("/index.d.ts");
const declarationPath = (id: string) => `declare/editor/${id.replace(/^declare\//, "")}`;
const RELATIVE_MODULE_FROM_RE =
  /(?:^|[\n;])\s*(?:import|export)\b[^{"';\n]*(?:\{[^{}"';]*\}[^{"';\n]*)?\bfrom\s+["'](\.\.?\/[^"'\n]+)["']|(?:^|[\n;])\s*import\s+["'](\.\.?\/[^"'\n]+)["']/g;
const DYNAMIC_RELATIVE_IMPORT_RE = /\bimport\(\s*["'](\.\.?\/[^"'\n]+)["']\s*\)/g;
const declareRelativeImportCache = new WeakMap<VirtualProjectFiles, Map<string, readonly string[]>>();

type OmittedDependencyReason = "size" | "budget" | "paginated";
type OmittedDependency = { path: string; bytes: number; reason: OmittedDependencyReason };

const FULL_FILE_READ_BLOCK_RE =
  /^<path>([^<\n]+)<\/path>\n<type>file<\/type>\n<content>\n(1: [\s\S]*|)\n<\/content>(?=\n<(?:dependency|omitted_dependencies)|$)/;

export function collectActiveReadContents(messages: readonly AgentMessage[]): Map<string, string> {
  const contents = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "user" && typeof message.content === "string") {
      if (readSystemInjection(message.content)?.type === "capabilities_changed") {
        contents.clear();
      }
      continue;
    }
    if (message.role !== "tool" || typeof message.content !== "string") continue;
    if (!message.content.includes("(Continue with read offset=")) {
      const primary = message.content.match(FULL_FILE_READ_BLOCK_RE);
      if (primary) contents.set(primary[1], primary[2]);
    }
    for (const match of message.content.matchAll(/<dependency path="([^"\n]+)">\n([\s\S]*?)\n<\/dependency>/g)) {
      contents.set(match[1], match[2]);
    }
  }
  return contents;
}

export function collectActiveReadPaths(messages: readonly AgentMessage[]): Set<string> {
  return new Set(collectActiveReadContents(messages).keys());
}

const filePath = z
  .string()
  .min(1)
  .max(240)
  .transform((value) => {
    assertProjectPath(value);
    return value;
  });
const rootPath = z
  .string()
  .max(240)
  .transform((value) => {
    if (value && value !== ".") assertProjectPath(value);
    return value === "." ? "" : value;
  });
const pattern = z.string().min(1).max(240);
export const nativeFileSchemas = {
  read: z.strictObject({
    file_path: filePath,
    offset: z.number().int().positive().nullish(),
    column: z.number().int().positive().nullish(),
    limit: z.number().int().min(1).max(2000).nullish()
  }),
  write: z.strictObject({ file_path: filePath, content: z.string() }),
  edit: z.strictObject({
    file_path: filePath,
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.boolean().nullish()
  }),
  delete: z.strictObject({ file_path: filePath }),
  glob: z.strictObject({ pattern, path: rootPath.nullish() }),
  grep: z.strictObject({ pattern, path: rootPath.nullish(), include: z.string().min(1).max(120).nullish() }),
  lookup_execute_api: z.strictObject({
    apis: z
      .array(z.string().min(1).max(120))
      .min(1)
      .max(MAX_LOOKUP_EXECUTE_API_INPUTS)
      .describe("API names, e.g. ['tools.vegetation.create', 'editor.entity.create'].")
  })
};
const descriptions: Record<AgentFileToolName, string> = {
  read: [
    "Read a virtual file. file_path is relative to the project root. Use host knowledge links directly, without a directory prefix.",
    "Text results include line numbers. offset defaults to 1 and uses 1-based numbering. limit defaults to 2000. Large results report the next line offset. Page boundaries keep rows intact. Long lines return a partial line and next={offset,column}; column is a 1-based UTF-16 position. Follow next unchanged to read the remainder without losing text.",
    'Read an existing document before write/edit. Read it again if it changes. For skills/ and declare/ files, pass null for offset, column and limit to read the full document and activate automatic declaration dependency inlining. Reading a declaration under declare/editor/ automatically appends unread small imported declarations in <dependency path="..."> blocks; do not re-read declarations already present in context. Read any remaining <omitted_dependencies> or declare/engine/ files on demand as needed.',
    "Files under .ai/snapshots/ return the saved image and capture metadata. Pass null for offset, column and limit. User photos and snapshot results already include their images in context. Use read when you need to examine that image again. This returns the same image, without a new capture or more detail.",
    "Other binary files return descriptors."
  ].join("\n"),
  write:
    "Create or completely replace a project-owned plain-text file. skills/, declare/, .ai/, remote/ and project.json are read-only. Provide file_path and full content. Existing files must have been read and remain unchanged. Registered assets use editor.asset in execute. skills/, declare/, .ai/ and mounted libraries are read-only. .meta requires a registered asset target and JSON summary/optional usage. Each successful call commits independently and participates in save/undo.",
  edit: "Replace literal old_string with new_string in a project document. Defaults to one unique match; replace_all=true replaces every non-overlapping match. Empty new_string deletes matched text. Read the file first; stale or ambiguous edits fail without changing it. Same file boundaries and independent commit as write.",
  delete:
    "Delete one project-owned ordinary file and its metadata. Missing files fail. Does not recursively delete directories, registered assets, mounted libraries or host knowledge. Registered assets use editor.asset.delete in execute. Commits independently and participates in save/undo.",
  glob: 'Find files, not directories, by glob pattern. path defaults to the project root ("."). Supports *, ?, **, character classes and {a,b}; a pattern without / matches basenames at any depth. Includes hidden files except VCS metadata. Virtual files have no mtime; results use stable path order. Returns up to 100 paths and a read locator for overflow.',
  grep: 'Search file contents with a regular expression. path defaults to the project root (".") and may name a file or directory. include is one positive glob (e.g. *.ts or *.{js,ts}), not a comma-separated list or negation. Uses RE2 syntax (no lookaround/backreferences) in this browser VFS. Returns matching lines grouped by file; use read for context. Partial searches explicitly report limits/errors; no matches in a partial search does not prove absence.',
  lookup_execute_api:
    "Look up TypeScript declarations for execute APIs (tools.*, editor.<ns>.<method>, <ComponentType>.<method>, asset types). Slices large declarations, inlines unread deps, skips active ones."
};
export const isNativeFileTool = (name: string): name is AgentFileToolName => Object.hasOwn(nativeFileSchemas, name);
export const isParallelFileTool = (name: AgentFileToolName) =>
  name === "read" || name === "glob" || name === "grep" || name === "lookup_execute_api";
export function nativeFileDefinitions(): AgentModelToolDefinition[] {
  return (Object.keys(nativeFileSchemas) as AgentFileToolName[]).map((name) => {
    const parameters = z.toJSONSchema(nativeFileSchemas[name], { io: "input" });
    // ASAP accepts strict function schemas only. Nullable optional fields retain
    // their default semantics while every provider property is declared required.
    parameters.required = Object.keys(parameters.properties ?? {});
    return {
      type: "function",
      function: {
        name,
        description: descriptions[name],
        parameters,
        strict: true
      }
    };
  });
}
export type StaticReadPage = { path: string; fullBody: string; primaryLength: number };

export type NativeFileOutcome = {
  content: string;
  result: AgentToolResult;
  receipt?: AgentExecutionReceipt;
  readPage?: StaticReadPage;
};

export function omitCoveredReadPage(
  content: string,
  read: StaticReadPage,
  completeReads: ReadonlyMap<string, string>
): string {
  if (completeReads.get(read.path) !== read.fullBody) return content;
  return formatReadContent(read.path, READ_ALREADY_PRESENT) + content.slice(read.primaryLength);
}

export function nativeFileTraceInput(input: Record<string, unknown>) {
  try {
    return toAgentValue(
      Object.fromEntries(
        Object.entries(input).map(([key, value]) => [
          key,
          typeof value === "string" && value.length > 4096
            ? { preview: value.slice(0, 4096), characters: value.length, truncated: true }
            : value
        ])
      )
    );
  } catch {
    return { truncated: true, message: "Arguments exceed the trace preview budget; inspect the original tool call." };
  }
}

/** Native tools adapt DSH's model contracts to the host-owned VFS and project transactions. */
export class AgentNativeFiles {
  readonly #defaultClaimed = new Set<string>();

  constructor(
    private readonly files: () => VirtualProjectFiles,
    private readonly definition: () => AgentApplicationDefinition,
    private readonly observed: Map<string, string>,
    private readonly save: (content: string) => string,
    private readonly timeoutMs = 60_000,
    private readonly claimedDeclarations?: () => Set<string>,
    private readonly activeReadContents?: () => ReadonlyMap<string, string>
  ) {}

  async execute(
    name: AgentFileToolName,
    raw: Record<string, unknown>,
    id: string,
    callerSignal: AbortSignal
  ): Promise<NativeFileOutcome> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Error("File operation timed out")), this.timeoutMs);
    const { signal, dispose } = linkAbortSignals(callerSignal, deadline.signal);
    let receipt: AgentExecutionReceipt | undefined;
    try {
      const input = nativeFileSchemas[name].parse(raw) as Record<string, any>;
      signal.throwIfAborted();
      if (name === "read") {
        const files = this.files();
        const { result, observedContent } = await readAgentFile(
          files,
          {
            file_path: input.file_path,
            offset: input.offset ?? 1,
            column: input.column ?? 1,
            limit: input.limit ?? 2000
          },
          signal
        );
        const snapshot = files.snapshot();
        let confirmedContent: string | undefined;
        // Stream-only knowledge and binary descriptors need no edit observation.
        try {
          const text = snapshot.readContent(input.file_path);
          if (!input.file_path.startsWith(".ai/") && observedContent !== undefined && text === observedContent) {
            this.observed.set(input.file_path, observedContent);
            confirmedContent = observedContent;
          } else {
            this.observed.delete(input.file_path);
          }
        } catch {
          this.observed.delete(input.file_path);
        }
        if (!("lines" in result)) return this.success(result, JSON.stringify(result));
        // Preserve the complete cursor in the model-facing text, including a
        // same-line continuation. An offset alone would repeat a long line.
        const fromStart = (input.offset ?? 1) === 1 && (input.column ?? 1) === 1;
        const body = result.lines.map((line) => `${line.number}: ${line.text}`).join("\n");
        const complete = fromStart && !result.next;
        const isDeclare = result.path.startsWith("declare/");
        const isDeclaration = isDeclare && result.path.endsWith(".d.ts");
        let fullBody: string | undefined;
        if (isDeclaration || (fromStart && (isDeclare || result.path.startsWith("skills/")))) {
          if (complete) {
            fullBody = body;
          } else if (confirmedContent !== undefined && confirmedContent.length <= MAX_SINGLE_DEPENDENCY_BYTES) {
            // A read window, including the last page, cannot establish the file's full contents.
            fullBody = formatNumberedFile(confirmedContent);
          }
        }
        const canDeduplicatePrimary =
          fullBody !== undefined && this.activeReadContents?.().get(result.path) === fullBody;
        const continuation =
          result.next && !canDeduplicatePrimary
            ? `\n(Continue with read offset=${result.next.offset}${result.next.column === undefined ? "" : ` column=${result.next.column}`}.)`
            : "";
        const primary = formatReadContent(
          result.path,
          canDeduplicatePrimary ? READ_ALREADY_PRESENT : body + continuation
        );
        const value = canDeduplicatePrimary ? { path: result.path, deduplicated: true } : result;
        let outcome: NativeFileOutcome | undefined;
        if (fromStart && isDeclaration && result.path.startsWith("declare/editor/")) {
          const { blocks, paths, omitted } = this.collectInlineDependencies(files, snapshot, result.path, primary, {
            paginated: Boolean(result.next && !canDeduplicatePrimary),
            rootSourceFallback: result.lines.map((line) => line.text).join("\n")
          });
          if (paths.length || omitted.length) {
            const content = `${primary}${blocks.join("")}`;
            const { block: omittedBlock, paths: emittedOmitted } = formatOmittedDependencies(omitted, content);
            outcome = this.success(
              {
                ...value,
                ...(paths.length ? { inlinedDependencies: paths } : {}),
                ...(emittedOmitted.length ? { omittedDependencies: emittedOmitted } : {})
              },
              content + omittedBlock
            );
          }
        }
        outcome ??= this.success(value, primary);
        if (!complete && !canDeduplicatePrimary && fullBody !== undefined) {
          outcome.readPage = { path: result.path, fullBody, primaryLength: primary.length };
        }
        return outcome;
      }
      if (name === "glob") {
        const root = input.path ?? "";
        const snapshot = this.files().snapshot();
        if (root && snapshot.kind(root) !== "directory") throw new Error(`Not a directory: '${root}'`);
        const matches = compileProjectGlob(input.pattern);
        const paths = snapshot
          .list()
          .filter(
            (path) =>
              !/(^|\/)\.(git|hg|svn)(\/|$)/.test(path) &&
              (!root || path.startsWith(root + "/")) &&
              matches(root ? path.slice(root.length + 1) : path)
          )
          .sort();
        const content = paths.length ? paths.slice(0, 100).join("\n") : "No files found";
        return this.success({ root: root || ".", paths }, content + this.overflow(paths, 100));
      }
      if (name === "grep") {
        if (input.include) {
          compileProjectGlob(input.include);
          if (input.include.startsWith("!") || hasTopLevelComma(input.include))
            throw new Error("include must be one positive glob");
        }
        const root = input.path ?? "";
        if (root && !this.files().kind(root)) throw new Error(`Unknown search path '${root}'`);
        const include = input.include ? compileProjectGlob(input.include) : () => true;
        const result = await this.files().search(
          { path: root, query: input.pattern, mode: "regex", limit: 250 },
          signal,
          (path) =>
            !/(^|\/)\.(git|hg|svn)(\/|$)/.test(path) &&
            include(root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path)
        );
        const matches = result.matches;
        let previous = "";
        const body =
          matches
            .map((match) => {
              const heading = previous === match.path ? "" : `${match.path}\n`;
              previous = match.path;
              return `${heading}  Line ${match.line}: ${match.text}`;
            })
            .join("\n") || "No matches found";
        const partial = result.complete
          ? ""
          : `\nPartial search: ${result.stopReason ?? "unavailable files"}; unavailable=${result.unavailableFiles}. ${result.errors.map((error) => `${error.path}: ${error.message}`).join("; ")}`;
        return this.success(result, body + partial);
      }
      if (name === "lookup_execute_api") {
        return this.executeLookupExecuteApi(input.apis as string[]);
      }
      const transaction = await this.definition().beginEdit?.(id, signal);
      if (!transaction) throw new Error("Host does not support ordinary file editing");
      let publishing = false;
      let outcome: NativeFileOutcome;
      let failure: unknown;
      try {
        if (!transaction.documents) throw new Error("Host does not support ordinary file editing");
        const path = input.file_path as string;
        const before = await transaction.documents.read(path);
        if (name !== "write" && before === undefined) throw new Error(`Unknown document '${path}'`);
        if ((name === "write" || name === "edit") && before !== undefined) {
          if (!this.observed.has(path)) throw new Error(`File has not been read: '${path}'; read it before editing`);
          if (this.observed.get(path) !== before) throw new Error(`File changed since read: '${path}'; read it again`);
        }
        let after: string | undefined;
        if (name === "delete") await transaction.documents.delete(path);
        else {
          after =
            name === "write"
              ? input.content
              : replaceText(before!, input.old_string, input.new_string, input.replace_all ?? false);
          await transaction.documents.write(path, after!);
          after = await transaction.documents.read(path);
        }
        await transaction.prepare(signal);
        signal.throwIfAborted();
        // Publication owns the edit after the last cancellation check. Activation
        // has its own bounded wait, shared with execute; neither can undo a commit.
        clearTimeout(timer);
        publishing = true;
        const committed = await transaction.commit();
        receipt = { executionId: id, status: "committed", ...committed };
        if (after === undefined) this.observed.delete(path);
        else this.observed.set(path, after);
        try {
          if (transaction.activate) await activateCommittedEdit(transaction, callerSignal, this.timeoutMs);
        } catch (error) {
          receipt = { ...receipt, runtimeErrors: [message(error)] };
        }
        const value =
          name === "edit"
            ? { path, before, after }
            : name === "delete"
              ? { path, deleted: true }
              : { path, created: before === undefined };
        const content =
          name === "delete"
            ? `Deleted file: ${path}`
            : name === "edit"
              ? `Updated file: ${path}`
              : `${before === undefined ? "Created" : "Updated"} file: ${path}`;
        outcome = this.success(value, content);
      } catch (error) {
        receipt ??= publishing
          ? { executionId: id, status: "publication_failed" }
          : { executionId: id, status: "aborted", draftRolledBack: Boolean(transaction.hasChanges()) };
        failure = error;
        try {
          if (!publishing) await transaction.discard();
        } catch (discardError) {
          failure = new Error(`${message(error)}; Edit discard failed: ${message(discardError)}`);
        }
        throw failure;
      } finally {
        const cleanupError = await completeAgentEdit(transaction);
        if (cleanupError) {
          if (receipt?.status === "committed") {
            receipt = { ...receipt, runtimeErrors: [...(receipt.runtimeErrors ?? []), cleanupError] };
          } else {
            throw new Error(failure ? `${message(failure)}; ${cleanupError}` : cleanupError);
          }
        }
      }
      return { ...outcome, receipt, content: `${outcome.content}\n${JSON.stringify({ receipt })}` };
    } catch (error) {
      return {
        content: `Error: ${message(error)}${receipt ? `\n${JSON.stringify({ receipt })}` : ""}`,
        result: {
          ok: false,
          error: {
            code: callerSignal.aborted
              ? "CANCELLED"
              : deadline.signal.aborted
                ? "FILE_TIMEOUT"
                : error instanceof z.ZodError
                  ? "INVALID_ARGUMENTS"
                  : "FILE_OPERATION_FAILED",
            message: message(error)
          }
        },
        receipt
      };
    } finally {
      clearTimeout(timer);
      dispose();
    }
  }
  private success(value: unknown, content: string): NativeFileOutcome {
    try {
      return { result: { ok: true, value: toAgentValue(value) }, content };
    } catch {
      // Trace retention limits must not turn a successful file edit into a failed publication.
      try {
        const outputFile = this.save(JSON.stringify(value, null, 2));
        return {
          result: { ok: true, value: { truncated: true, outputFile } },
          content: `${content}\nFull result: ${outputFile}`
        };
      } catch (error) {
        return {
          result: { ok: true, value: { truncated: true, reason: message(error) } },
          content: `${content}\nFull result could not be retained: ${message(error)}`
        };
      }
    }
  }
  private overflow(paths: string[], limit: number): string {
    if (paths.length <= limit) return "";
    try {
      return `\n(${paths.length - limit} paths omitted; complete list: ${this.save(paths.join("\n"))}. Read with read.)`;
    } catch (error) {
      return `\n(${paths.length - limit} paths omitted; could not save complete list: ${message(error)}. Narrow the pattern.)`;
    }
  }

  private collectInlineDependencies(
    files: VirtualProjectFiles,
    snapshot: ProjectFileSnapshot,
    rootPath: string,
    primaryContent: string,
    options: { paginated?: boolean; rootSourceFallback?: string; claimRoot?: boolean; maxResponseBytes?: number } = {}
  ): { blocks: string[]; paths: string[]; omitted: OmittedDependency[] } {
    const paginated = Boolean(options.paginated);
    const claimRoot = options.claimRoot ?? true;
    const maxResponseBytes = options.maxResponseBytes ?? MAX_READ_RESULT_BYTES - 1024;
    const modules = this.definition().scriptApi.modules;
    const byId = new Map<string, AgentApiDeclarationModule>();
    const byPath = new Map<string, AgentApiDeclarationModule>();
    const pathById = new Map<string, string>();
    for (const module of modules) {
      const candidate = declarationPath(module.id);
      const resolvedPath =
        snapshot.kind(candidate) === "file" ? candidate : snapshot.kind(module.id) === "file" ? module.id : candidate;
      byId.set(module.id, module);
      byPath.set(resolvedPath, module);
      pathById.set(module.id, resolvedPath);
    }
    const rootModule = byPath.get(rootPath);
    const claimed = this.claimedDeclarations?.() ?? this.#defaultClaimed;
    const activeContents = this.activeReadContents?.();
    const encoder = new TextEncoder();
    let totalResponseBytes = encoder.encode(primaryContent).byteLength;
    let inlineBytes = 0;
    const blocks: string[] = [];
    const paths: string[] = [];
    const omitted: OmittedDependency[] = [];
    const pushDependency = (depPath: string, depSource: string): boolean => {
      if (claimed.has(depPath)) return false;
      const activeBody = activeContents?.get(depPath);
      const numbered =
        activeBody !== undefined && depSource.length <= MAX_SINGLE_DEPENDENCY_BYTES
          ? formatNumberedFile(depSource)
          : undefined;
      if (activeBody !== undefined && activeBody === numbered) return false;
      const rawBytes = encoder.encode(depSource).byteLength;
      if (paginated) {
        omitted.push({ path: depPath, bytes: rawBytes, reason: "paginated" });
        return false;
      }
      const block = `\n<dependency path="${depPath}">\n${numbered ?? formatNumberedFile(depSource)}\n</dependency>`;
      const blockBytes = encoder.encode(block).byteLength;
      if (blockBytes > MAX_SINGLE_DEPENDENCY_BYTES) {
        omitted.push({ path: depPath, bytes: rawBytes, reason: "size" });
        return false;
      }
      if (
        inlineBytes + blockBytes > MAX_INLINE_DEPENDENCY_BYTES ||
        totalResponseBytes + blockBytes > maxResponseBytes
      ) {
        omitted.push({ path: depPath, bytes: rawBytes, reason: "budget" });
        return false;
      }
      claimed.add(depPath);
      inlineBytes += blockBytes;
      totalResponseBytes += blockBytes;
      blocks.push(block);
      paths.push(depPath);
      return true;
    };

    if (rootModule) {
      if (!rootModule.imports.length) return { blocks: [], paths: [], omitted: [] };
      if (!paginated && claimRoot) claimed.add(rootPath);
      const visitedIds = new Set<string>([rootModule.id, ...rootModule.imports]);
      const queue = [...rootModule.imports];
      while (queue.length > 0) {
        const depId = queue.shift()!;
        const depModule = byId.get(depId);
        const depPath = pathById.get(depId);
        if (!depModule || !depPath) continue;
        const inlined = pushDependency(depPath, readDeclarationText(snapshot, depPath) ?? depModule.source);
        if (inlined && !isBarrelDeclarationPath(depPath) && visitedIds.size < MAX_DEPENDENCY_SCAN) {
          for (const childId of depModule.imports) {
            if (!visitedIds.has(childId)) {
              visitedIds.add(childId);
              queue.push(childId);
            }
          }
        }
      }
      return { blocks, paths, omitted };
    }

    const snapshotRootSource = readDeclarationText(snapshot, rootPath);
    const rootSource = snapshotRootSource ?? options.rootSourceFallback;
    if (!rootSource) return { blocks: [], paths: [], omitted: [] };
    const allowRootCache = !(paginated && snapshotRootSource === undefined);
    const initialImports = resolveRelativeDeclarationImports(files, snapshot, rootPath, rootSource, allowRootCache);
    if (!initialImports.length) return { blocks: [], paths: [], omitted: [] };
    if (!paginated && claimRoot) claimed.add(rootPath);
    const visitedPaths = new Set<string>([rootPath, ...initialImports]);
    const queue = [...initialImports];
    while (queue.length > 0) {
      const depPath = queue.shift()!;
      const depSource = readDeclarationText(snapshot, depPath);
      if (depSource === undefined) continue;
      const inlined = pushDependency(depPath, depSource);
      if (inlined && !isBarrelDeclarationPath(depPath) && visitedPaths.size < MAX_DEPENDENCY_SCAN) {
        for (const childPath of resolveRelativeDeclarationImports(files, snapshot, depPath, depSource)) {
          if (!visitedPaths.has(childPath)) {
            visitedPaths.add(childPath);
            queue.push(childPath);
          }
        }
      }
    }
    return { blocks, paths, omitted };
  }

  private executeLookupExecuteApi(rawApis: readonly string[]): NativeFileOutcome {
    const files = this.files();
    const snapshot = files.snapshot();
    const scriptApi = this.definition().scriptApi;
    const byId = new Map<string, AgentApiDeclarationModule>();
    const pathById = new Map<string, string>();
    const byLookupKey = new Map<string, AgentApiDeclarationModule[]>();
    const editorExtensionsByKey = new Map<string, AgentApiDeclarationModule[]>();
    let nativeApiModule: AgentApiDeclarationModule | undefined;

    const addModuleToMap = (
      map: Map<string, AgentApiDeclarationModule[]>,
      key: string,
      module: AgentApiDeclarationModule
    ) => {
      const list = map.get(key);
      if (!list) {
        map.set(key, [module]);
      } else if (!list.includes(module)) {
        list.push(module);
      }
    };

    for (const module of scriptApi.modules) {
      const candidate = declarationPath(module.id);
      const resolvedPath =
        snapshot.kind(candidate) === "file" ? candidate : snapshot.kind(module.id) === "file" ? module.id : candidate;
      byId.set(module.id, module);
      pathById.set(module.id, resolvedPath);
      if (
        !nativeApiModule &&
        (module.id === "declare/native/api.d.ts" ||
          module.id === "native/api.d.ts" ||
          module.id.endsWith("/native/api.d.ts"))
      ) {
        nativeApiModule = module;
      }
    }

    // Index strictly from public scriptApi.entries (and tools/*.d.ts filenames for entryless fixtures).
    // Also index public PascalCase common/asset type declarations (e.g. TreeShapePatch, SpatialFilter, TreeAsset)
    // so the model can look up omitted or referenced parameter/asset types directly by symbol name.
    // Never index raw internal module.toolNames, which include non-public Worker names (e.g. bare
    // "entity.create" on native/api.d.ts or "editorComponents.<Type>.<method>" on extensions).
    for (const module of scriptApi.modules) {
      if (module === nativeApiModule) continue;
      const toolPathMatch = module.id.match(/(?:^|\/)tools\/([^/]+)\.d\.ts$/);
      if (toolPathMatch) {
        const toolName = toolPathMatch[1]!;
        addModuleToMap(byLookupKey, toolName, module);
        addModuleToMap(byLookupKey, `tools.${toolName}`, module);
      }
    }
    for (const entry of scriptApi.entries) {
      const module = byId.get(entry.moduleId);
      if (!module) continue;
      if (entry.name.startsWith("editor.")) {
        if (module !== nativeApiModule) {
          addModuleToMap(editorExtensionsByKey, entry.name, module);
        }
        continue;
      }
      if (module === nativeApiModule) continue;
      addModuleToMap(byLookupKey, entry.name, module);
      if (module.id.includes("tools/")) {
        addModuleToMap(byLookupKey, `tools.${entry.name}`, module);
      }
    }
    for (const module of scriptApi.modules) {
      if (module === nativeApiModule) continue;
      const typePathMatch = module.id.match(/(?:^|\/)(?:common|assets)\/([A-Z][A-Za-z0-9_]*)\.d\.ts$/);
      if (typePathMatch) {
        const typeName = typePathMatch[1]!;
        if (!byLookupKey.has(typeName)) {
          addModuleToMap(byLookupKey, typeName, module);
        }
      }
    }
    const componentExtensionsByType = new Map<string, AgentApiDeclarationModule>();
    const emittedExtensionSymbols = new Map<string, Set<string>>();
    for (const mods of editorExtensionsByKey.values()) {
      for (const extMod of mods) {
        for (const compType of extractRegisteredComponentTypes(extMod.source)) {
          if (!componentExtensionsByType.has(compType)) {
            componentExtensionsByType.set(compType, extMod);
          }
          if (!byLookupKey.has(compType)) {
            addModuleToMap(byLookupKey, compType, extMod);
          }
        }
      }
    }

    const nativeApiPath = nativeApiModule ? pathById.get(nativeApiModule.id) : undefined;
    const nativeApiSource = nativeApiModule
      ? ((nativeApiPath ? readDeclarationText(snapshot, nativeApiPath) : undefined) ?? nativeApiModule.source)
      : undefined;

    const claimed = this.claimedDeclarations?.() ?? this.#defaultClaimed;
    const activeContents = this.activeReadContents?.();
    const encoder = new TextEncoder();
    const maxBytes = MAX_READ_RESULT_BYTES - 1024;
    let totalBytes = LOOKUP_HEADER.length + LOOKUP_END.length;

    type EmittedEntry = {
      api: string;
      path: string;
      numbered: string;
      source: string;
      isNativeSlice: boolean;
    };
    const emitted: EmittedEntry[] = [];
    const alreadyPresent: string[] = [];
    const notFound: string[] = [];
    const budgetOmittedApis: string[] = [];
    const omitted: OmittedDependency[] = [];
    const blockSize = (api: string, path: string, numbered: string) => {
      const headerSize = emitted.some((entry) => entry.api === api)
        ? 0
        : encoder.encode(api).byteLength + (emitted.length ? 2 : 0);
      return headerSize + encoder.encode(declarationBlock(path, numbered)).byteLength;
    };

    const emitSlice = (
      apiLabel: string,
      slicePath: string,
      sliceSource: string,
      trackAlreadyPresent: boolean
    ): boolean => {
      const numbered = formatNumberedFile(sliceSource);
      if (claimed.has(slicePath) || activeContents?.get(slicePath) === numbered) {
        if (trackAlreadyPresent) alreadyPresent.push(apiLabel);
        return false;
      }
      const blockBytes = blockSize(apiLabel, slicePath, numbered);
      if (blockBytes > maxBytes) {
        omitted.push({ path: slicePath.split("#")[0]!, bytes: encoder.encode(sliceSource).byteLength, reason: "size" });
        return false;
      }
      if (totalBytes + blockBytes > maxBytes) {
        if (trackAlreadyPresent) budgetOmittedApis.push(apiLabel);
        else
          omitted.push({
            path: slicePath.split("#")[0]!,
            bytes: encoder.encode(sliceSource).byteLength,
            reason: "budget"
          });
        return false;
      }
      claimed.add(slicePath);
      totalBytes += blockBytes;
      emitted.push({ api: apiLabel, path: slicePath, numbered, source: sliceSource, isNativeSlice: true });
      return true;
    };

    const tryEmitModule = (apiLabel: string, mod: AgentApiDeclarationModule, trackAlreadyPresent: boolean): boolean => {
      const modPath = pathById.get(mod.id)!;
      const modSource = readDeclarationText(snapshot, modPath) ?? mod.source;
      const numbered = formatNumberedFile(modSource);
      if (claimed.has(modPath) || activeContents?.get(modPath) === numbered) {
        if (trackAlreadyPresent) alreadyPresent.push(apiLabel);
        return false;
      }
      const rawBytes = encoder.encode(modSource).byteLength;
      const blockBytes = blockSize(apiLabel, modPath, numbered);
      if (blockBytes > maxBytes || totalBytes + blockBytes > maxBytes) {
        const summarySlice = extractComponentExtensionSlice(modSource, modPath);
        if (summarySlice) {
          return emitSlice(apiLabel, summarySlice.slicePath, summarySlice.source, trackAlreadyPresent);
        }
        omitted.push({ path: modPath, bytes: rawBytes, reason: blockBytes > maxBytes ? "size" : "budget" });
        return false;
      }
      claimed.add(modPath);
      totalBytes += blockBytes;
      emitted.push({ api: apiLabel, path: modPath, numbered, source: modSource, isNativeSlice: false });
      return true;
    };

    const expandedApis = [...new Set(rawApis.flatMap(expandLookupApiSpec))];
    const overflow = Math.max(0, expandedApis.length - MAX_LOOKUP_EXPANDED_APIS);
    for (const apiName of expandedApis.slice(0, MAX_LOOKUP_EXPANDED_APIS)) {
      const nativeMatch = apiName.match(/^editor\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\.([a-zA-Z_][a-zA-Z0-9_]*))?$/);
      if (nativeMatch) {
        const [, ns, method] = nativeMatch;
        if (!nativeApiPath || !nativeApiSource) {
          notFound.push(apiName);
          continue;
        }
        const sliced = extractNativeApiSlice(nativeApiSource, ns!, method);
        if (!sliced) {
          notFound.push(apiName);
          continue;
        }
        const slicePath = method ? `${nativeApiPath}#editor.${ns}.${method}` : `${nativeApiPath}#editor.${ns}`;
        const nsPath = `${nativeApiPath}#editor.${ns}`;
        const numbered = formatNumberedFile(sliced);
        const alreadyCovered =
          claimed.has(nativeApiPath) ||
          activeContents?.has(nativeApiPath) ||
          claimed.has(slicePath) ||
          activeContents?.get(slicePath) === numbered ||
          Boolean(method && (claimed.has(nsPath) || activeContents?.has(nsPath)));
        if (alreadyCovered) {
          alreadyPresent.push(apiName);
        } else {
          const blockBytes = blockSize(apiName, slicePath, numbered);
          if (blockBytes > maxBytes) {
            omitted.push({ path: nativeApiPath, bytes: encoder.encode(nativeApiSource).byteLength, reason: "size" });
          } else if (totalBytes + blockBytes > maxBytes) {
            budgetOmittedApis.push(apiName);
          } else {
            claimed.add(slicePath);
            totalBytes += blockBytes;
            emitted.push({ api: apiName, path: slicePath, numbered, source: sliced, isNativeSlice: true });
          }
        }
        // Attach any mounted extension modules registered under this public editor.* entrypoint
        // (e.g. FarmingComponentEditor registering farming/FarmingSystem.d.ts for editor.component.query).
        const extensionModules: AgentApiDeclarationModule[] = [];
        const exactExts = editorExtensionsByKey.get(apiName);
        if (exactExts) extensionModules.push(...exactExts);
        if (!method) {
          const nsPrefix = `editor.${ns}.`;
          for (const [key, mods] of editorExtensionsByKey) {
            if (key.startsWith(nsPrefix)) {
              for (const m of mods) {
                if (!extensionModules.includes(m)) extensionModules.push(m);
              }
            }
          }
        }
        for (const extMod of extensionModules) {
          tryEmitModule(apiName, extMod, false);
        }
        continue;
      }

      const compMethodMatch = apiName.match(/^([A-Z][A-Za-z0-9_]*)\.([a-zA-Z_][A-Za-z0-9_]*)$/);
      if (compMethodMatch) {
        const [, rawCompType, compMethod] = compMethodMatch;
        const normalizedCompType = rawCompType!.replace(/Editor$/, "");
        const extMod = componentExtensionsByType.get(rawCompType!) ?? componentExtensionsByType.get(normalizedCompType);
        if (extMod) {
          const modPath = pathById.get(extMod.id)!;
          const modSource = readDeclarationText(snapshot, modPath) ?? extMod.source;
          if (claimed.has(modPath) || activeContents?.has(modPath)) {
            alreadyPresent.push(apiName);
            continue;
          }
          const targetSlicePath = `${modPath}#${normalizedCompType}.${compMethod}`;
          if (claimed.has(targetSlicePath) || activeContents?.has(targetSlicePath)) {
            alreadyPresent.push(apiName);
            continue;
          }
          let sharedSymbols = emittedExtensionSymbols.get(modPath);
          if (!sharedSymbols) {
            sharedSymbols = new Set<string>();
            emittedExtensionSymbols.set(modPath, sharedSymbols);
          }
          const headerKey = `__header__:${normalizedCompType}`;
          if (!sharedSymbols.has(headerKey) && activeContents) {
            const slicePrefix = `${modPath}#`;
            const summaryKey = `${modPath}#summary`;
            for (const [activeKey, activeBody] of activeContents.entries()) {
              if (
                activeKey.startsWith(slicePrefix) &&
                activeKey !== summaryKey &&
                componentExtensionSliceCarriesHeader(modSource, normalizedCompType, activeBody)
              ) {
                sharedSymbols.add(headerKey);
                break;
              }
            }
          }
          const methodSlice = extractComponentExtensionSlice(
            modSource,
            modPath,
            compMethod,
            normalizedCompType,
            sharedSymbols,
            (slicePath, candidateSource) =>
              totalBytes + blockSize(apiName, slicePath, formatNumberedFile(candidateSource)) <= maxBytes
          );
          if (methodSlice) {
            emitSlice(apiName, methodSlice.slicePath, methodSlice.source, true);
            continue;
          }
        }
      }

      const mods = byLookupKey.get(apiName);
      if (!mods || !mods.length) {
        notFound.push(apiName);
        continue;
      }
      for (let i = 0; i < mods.length; i++) {
        tryEmitModule(apiName, mods[i]!, i === 0);
      }
    }

    let content = "";
    const inlinedDependencies: string[] = [];
    if (emitted.length > 0) {
      const headerApis = [...new Set(emitted.map((entry) => entry.api))];
      content = `<lookup_execute_api apis="${headerApis.join(", ")}">`;
      for (const entry of emitted) {
        content += declarationBlock(entry.path, entry.numbered);
      }
      const inlineBudgetLimit = MAX_READ_RESULT_BYTES - 1024 - OMITTED_FOOTER_RESERVE_BYTES;
      let inlinedNativeDeps = false;
      const nonNativeEntries: EmittedEntry[] = [];
      for (const entry of emitted) {
        if (entry.isNativeSlice) {
          if (
            !inlinedNativeDeps &&
            nativeApiPath &&
            nativeApiSource &&
            /\b(?:GalaceanSource\w*|GalaceanAssetRef)\b/.test(entry.source)
          ) {
            inlinedNativeDeps = true;
            const deps = this.collectInlineDependencies(files, snapshot, nativeApiPath, content, {
              rootSourceFallback: nativeApiSource,
              claimRoot: false,
              maxResponseBytes: inlineBudgetLimit
            });
            if (deps.blocks.length) {
              content += deps.blocks.join("");
              inlinedDependencies.push(...deps.paths);
            }
            omitted.push(...deps.omitted);
          }
          continue;
        }
        nonNativeEntries.push(entry);
      }
      if (nonNativeEntries.length === 1) {
        const entry = nonNativeEntries[0]!;
        const deps = this.collectInlineDependencies(files, snapshot, entry.path, content, {
          rootSourceFallback: entry.source,
          maxResponseBytes: inlineBudgetLimit
        });
        if (deps.blocks.length) {
          content += deps.blocks.join("");
          inlinedDependencies.push(...deps.paths);
        }
        omitted.push(...deps.omitted);
      } else if (nonNativeEntries.length > 1) {
        // Round-robin across batch roots so an early API's transitive graph cannot starve later APIs' direct imports.
        const byPath = new Map<string, AgentApiDeclarationModule>();
        for (const module of scriptApi.modules) {
          const resolvedPath = pathById.get(module.id);
          if (resolvedPath) byPath.set(resolvedPath, module);
        }
        let totalResponseBytes = encoder.encode(content).byteLength;
        let inlineBytes = 0;
        const batchOmittedSeen = new Set<string>();
        const visitedPaths = new Set<string>();
        const queues: Array<{ queue: string[] }> = [];
        for (const entry of nonNativeEntries) {
          visitedPaths.add(entry.path);
          const rootModule = byPath.get(entry.path);
          if (rootModule) {
            const directPaths = rootModule.imports
              .map((depId) => pathById.get(depId))
              .filter((p): p is string => Boolean(p));
            if (directPaths.length) {
              claimed.add(entry.path);
              queues.push({ queue: directPaths });
            }
          } else {
            const snapshotRootSource = readDeclarationText(snapshot, entry.path);
            const rootSource = snapshotRootSource ?? entry.source;
            const directPaths = rootSource
              ? resolveRelativeDeclarationImports(files, snapshot, entry.path, rootSource, true)
              : [];
            if (directPaths.length) {
              claimed.add(entry.path);
              queues.push({ queue: [...directPaths] });
            }
          }
        }
        let progressed = true;
        while (progressed) {
          progressed = false;
          for (const slot of queues) {
            let depPath: string | undefined;
            while (slot.queue.length > 0) {
              const candidate = slot.queue.shift()!;
              if (!visitedPaths.has(candidate)) {
                visitedPaths.add(candidate);
                depPath = candidate;
                break;
              }
            }
            if (!depPath) continue;
            progressed = true;
            const depModule = byPath.get(depPath);
            const depSource = readDeclarationText(snapshot, depPath) ?? depModule?.source;
            if (depSource === undefined) continue;
            if (claimed.has(depPath)) continue;
            const activeBody = activeContents?.get(depPath);
            const numbered =
              activeBody !== undefined && depSource.length <= MAX_SINGLE_DEPENDENCY_BYTES
                ? formatNumberedFile(depSource)
                : undefined;
            if (activeBody !== undefined && activeBody === numbered) continue;
            const rawBytes = encoder.encode(depSource).byteLength;
            const block = `\n<dependency path="${depPath}">\n${numbered ?? formatNumberedFile(depSource)}\n</dependency>`;
            const blockBytes = encoder.encode(block).byteLength;
            if (blockBytes > MAX_SINGLE_DEPENDENCY_BYTES) {
              if (!batchOmittedSeen.has(depPath)) {
                batchOmittedSeen.add(depPath);
                omitted.push({ path: depPath, bytes: rawBytes, reason: "size" });
              }
              continue;
            }
            if (
              inlineBytes + blockBytes > MAX_INLINE_DEPENDENCY_BYTES ||
              totalResponseBytes + blockBytes > inlineBudgetLimit
            ) {
              if (!batchOmittedSeen.has(depPath)) {
                batchOmittedSeen.add(depPath);
                omitted.push({ path: depPath, bytes: rawBytes, reason: "budget" });
              }
              continue;
            }
            claimed.add(depPath);
            inlineBytes += blockBytes;
            totalResponseBytes += blockBytes;
            content += block;
            inlinedDependencies.push(depPath);
            if (!isBarrelDeclarationPath(depPath) && visitedPaths.size < MAX_DEPENDENCY_SCAN) {
              const childPaths = depModule
                ? depModule.imports.map((childId) => pathById.get(childId)).filter((p): p is string => Boolean(p))
                : resolveRelativeDeclarationImports(files, snapshot, depPath, depSource);
              for (const childPath of childPaths) {
                if (!visitedPaths.has(childPath)) {
                  slot.queue.push(childPath);
                }
              }
            }
          }
        }
      }
    }

    const { block: omittedBlock, paths: emittedOmitted } = formatOmittedDependencies(omitted, content);
    if (omittedBlock) {
      content = content ? `${content}${omittedBlock}` : omittedBlock.trimStart();
    }

    if (emitted.length) content += LOOKUP_END;
    const notes: string[] = [];
    if (overflow) notes.push(`${overflow} API names omitted after expanding groups. Re-query in smaller batches.`);
    if (budgetOmittedApis.length) {
      notes.push(`Omitted due to response budget (re-query with lookup_execute_api): ${budgetOmittedApis.join(", ")}`);
    }
    if (alreadyPresent.length) {
      notes.push(`Already present in context (reuse existing copy): ${alreadyPresent.join(", ")}`);
    }
    if (notFound.length) {
      notes.push(`Not found in execute API declarations: ${notFound.join(", ")}`);
    }
    if (notes.length) {
      const start = content ? "\n<lookup_notes>\n" : "";
      const end = content ? "\n</lookup_notes>" : "";
      const remaining = MAX_READ_RESULT_BYTES - encoder.encode(content).byteLength - start.length - end.length;
      content += start + fitLookupNotes(notes.join("\n"), remaining) + end;
    }

    return this.success(
      {
        apis: [...new Set(emitted.map((entry) => entry.api))],
        paths: emitted.map((entry) => entry.path),
        ...(inlinedDependencies.length ? { inlinedDependencies } : {}),
        ...(emittedOmitted.length ? { omittedDependencies: emittedOmitted } : {}),
        ...(budgetOmittedApis.length ? { budgetOmittedApis } : {}),
        ...(alreadyPresent.length ? { alreadyPresent } : {}),
        ...(notFound.length ? { notFound } : {})
      },
      content || "No matching execute API declarations found."
    );
  }
}

function declarationBlock(path: string, numbered: string): string {
  return `\n<dependency path="${path}">\n${numbered}\n</dependency>`;
}

function fitLookupNotes(notes: string, byteLimit: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(notes).byteLength <= byteLimit) return notes;
  const suffix = "\n[Additional lookup notes omitted due to response budget.]";
  const buffer = new Uint8Array(Math.max(0, byteLimit - suffix.length));
  const { written } = encoder.encodeInto(notes, buffer);
  return new TextDecoder().decode(buffer.subarray(0, written)) + suffix;
}

function expandLookupApiSpec(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (!trimmed.includes("/")) return [trimmed];
  const parts = trimmed
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return [];
  const first = parts[0]!;
  const dotIdx = first.lastIndexOf(".");
  const sharedPrefix = dotIdx >= 0 ? first.slice(0, dotIdx + 1) : "";
  return parts.map((part, idx) => (idx === 0 || part.includes(".") || !sharedPrefix ? part : `${sharedPrefix}${part}`));
}

function extractBraceBlock(source: string, openBraceIndex: number): string | null {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(openBraceIndex, i + 1);
    }
  }
  return null;
}

function extractNamedTypeBlock(source: string, kind: "interface" | "type", name: string): string | null {
  if (kind === "type") {
    const match = source.match(new RegExp(`^[ \\t]*(?:export\\s+)?type\\s+${name}\\b[^;]*;`, "m"));
    return match ? match[0].trim() : null;
  }
  const match = source.match(
    new RegExp(`^[ \\t]*(?:export\\s+)?interface\\s+(${name}(?:<[^>]+>)?(?:\\s+extends\\s+[^{]+)?)\\s*\\{`, "m")
  );
  if (!match || match.index === undefined) return null;
  const openIdx = source.indexOf("{", match.index);
  const body = extractBraceBlock(source, openIdx);
  return body ? `interface ${match[1]!.trim()} ${body}` : null;
}

function extractRegisteredComponentTypes(source: string): string[] {
  const types = new Set<string>();
  for (const regMatch of source.matchAll(/\binterface\s+RegisteredComponentEditors\s*\{/g)) {
    if (regMatch.index === undefined) continue;
    const brace = extractBraceBlock(source, source.indexOf("{", regMatch.index));
    if (!brace) continue;
    for (const keyMatch of brace
      .slice(1, -1)
      .matchAll(/^[ \t]*(?:readonly\s+)?(?:"([A-Z][A-Za-z0-9_]*)"|([A-Z][A-Za-z0-9_]*))\s*:/gm)) {
      const name = keyMatch[1] ?? keyMatch[2];
      if (name) types.add(name);
    }
  }
  if (types.size === 0) {
    for (const m of source.matchAll(/\bfunction\s+query\s*\([^)]*\btype\s*:\s*"([A-Z][A-Za-z0-9_]*)"/g)) {
      types.add(m[1]!);
    }
  }
  return [...types];
}

function extractPropertyDeclaration(blockBody: string, propName: string): string | null {
  const lines = blockBody.split("\n");
  const propRe = new RegExp(`^(?:readonly\\s+)?(?:"${propName}"|${propName})\\??\\s*:`);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!propRe.test(trimmed)) continue;
    let docStart = i;
    if (i > 0 && lines[i - 1]!.trim().endsWith("*/")) {
      let k = i - 1;
      while (k >= 0) {
        if (lines[k]!.trim().startsWith("/**")) {
          docStart = k;
          break;
        }
        k--;
      }
    }
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let j = i;
    while (j < lines.length) {
      const line = lines[j]!;
      for (const ch of line) {
        if (ch === "{") braceDepth++;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      }
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && line.trim().endsWith(";")) break;
      j++;
    }
    return lines.slice(docStart, j + 1).join("\n");
  }
  return null;
}

function extractTopLevelDeclaration(source: string, symbolName: string): string | null {
  const iface = extractNamedTypeBlock(source, "interface", symbolName);
  if (iface) return `export ${iface}`;
  const enumMatch = source.match(new RegExp(`^[ \\t]*(?:export\\s+)?enum\\s+${symbolName}\\s*\\{`, "m"));
  if (enumMatch && enumMatch.index !== undefined) {
    const openIdx = source.indexOf("{", enumMatch.index);
    const body = extractBraceBlock(source, openIdx);
    if (body) return `export enum ${symbolName} ${body}`;
  }
  const stmtMatch = source.match(
    new RegExp(`^[ \\t]*(?:export\\s+)?(?:(?:declare\\s+)?const|type)\\s+${symbolName}\\b`, "m")
  );
  if (stmtMatch && stmtMatch.index !== undefined) {
    const lines = source.slice(stmtMatch.index).split("\n");
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    const out: string[] = [];
    for (const line of lines) {
      out.push(line);
      for (const ch of line) {
        if (ch === "{") braceDepth++;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      }
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && line.trim().endsWith(";")) break;
    }
    return out.join("\n").trim();
  }
  return null;
}

function resolveComponentProxyEditorName(source: string, compType: string, prefix: string): string {
  for (const regMatch of source.matchAll(/\binterface\s+RegisteredComponentEditors\s*\{/g)) {
    if (regMatch.index === undefined) continue;
    const brace = extractBraceBlock(source, source.indexOf("{", regMatch.index));
    if (!brace) continue;
    const mapped = brace
      .slice(1, -1)
      .match(new RegExp(`^[ \\t]*(?:readonly\\s+)?(?:"${compType}"|${compType})\\s*:\\s*([A-Z][A-Za-z0-9_]*)`, "m"));
    if (mapped?.[1]) return mapped[1];
  }
  const queryMapped = source.match(
    new RegExp(
      `\\bfunction\\s+query\\s*\\([^)]*\\btype\\s*:\\s*"${compType}"[^)]*\\)\\s*:\\s*Promise<\\s*\\{\\s*items\\s*:\\s*([A-Z][A-Za-z0-9_]*)\\[\\]`
    )
  );
  if (queryMapped?.[1]) return queryMapped[1];
  if (extractTopLevelDeclaration(source, `${compType}Editor`)) return `${compType}Editor`;
  return `${prefix}SystemEditor`;
}

function collectEditorDeclarations(source: string, proxyNames: readonly string[], prefix: string): string[] {
  const helperDecls: string[] = [];
  const proxyDecls: string[] = [];
  const seenHelpers = new Set<string>();
  const seenProxies = new Set<string>();
  for (const proxyName of proxyNames) {
    if (!proxyName || seenProxies.has(proxyName)) continue;
    seenProxies.add(proxyName);
    const decl = extractTopLevelDeclaration(source, proxyName);
    if (!decl) continue;
    proxyDecls.push(decl);
    for (const helperMatch of decl.matchAll(new RegExp(`\\b(${prefix}[A-Za-z0-9_]*Method)\\b`, "g"))) {
      const helperName = helperMatch[1]!;
      if (seenHelpers.has(helperName)) continue;
      seenHelpers.add(helperName);
      const helperDecl = extractTopLevelDeclaration(source, helperName);
      if (helperDecl) helperDecls.push(helperDecl);
    }
  }
  return [...helperDecls, ...proxyDecls];
}

function componentExtensionSliceCarriesHeader(
  source: string,
  componentLabel: string,
  activeSliceBody: string
): boolean {
  const commandsHeader = source.match(/^[ \t]*(?:export\s+)?interface\s+([A-Z][A-Za-z0-9_]*)Commands\s*\{/m);
  const prefix = commandsHeader?.[1];
  if (!prefix) return false;
  const compType = componentLabel || extractRegisteredComponentTypes(source)[0] || `${prefix}System`;
  const proxyName = resolveComponentProxyEditorName(source, compType, prefix);
  const editorType = extractTopLevelDeclaration(source, proxyName) ?? "";
  const resultType = extractTopLevelDeclaration(source, `${prefix}Result`) ?? "";
  const editorFirstLine = editorType.split("\n")[0]?.trim();
  const resultFirstLine = resultType.split("\n")[0]?.trim().split("|")[0]?.trim();
  if (editorFirstLine && !activeSliceBody.includes(editorFirstLine)) return false;
  if (resultFirstLine && !activeSliceBody.includes(resultFirstLine)) return false;
  return Boolean(editorFirstLine || resultFirstLine);
}

function extractComponentExtensionSlice(
  source: string,
  modPath: string,
  method?: string,
  componentLabel?: string,
  sharedEmittedSymbols?: Set<string>,
  fitsBudget?: (slicePath: string, candidateSource: string) => boolean
): { slicePath: string; source: string } | null {
  const commandsHeader = source.match(/^[ \t]*(?:export\s+)?interface\s+([A-Z][A-Za-z0-9_]*)Commands\s*\{/m);
  if (!commandsHeader || commandsHeader.index === undefined) return null;
  const prefix = commandsHeader[1]!;
  const commandsBrace = extractBraceBlock(source, source.indexOf("{", commandsHeader.index));
  if (!commandsBrace) return null;

  const registeredTypes = extractRegisteredComponentTypes(source);
  const compType = componentLabel ?? registeredTypes[0] ?? `${prefix}System`;
  const globalMatch = source.match(/declare\s+global\s*\{/);
  const globalBlock =
    globalMatch && globalMatch.index !== undefined
      ? `declare global ${extractBraceBlock(source, source.indexOf("{", globalMatch.index)) ?? "{}"}`
      : "";
  const writeOptionsType = extractTopLevelDeclaration(source, `${prefix}WriteOptions`) ?? "";

  if (!method) {
    const summaryTypes = registeredTypes.length > 0 ? registeredTypes : [compType];
    const proxyNames = summaryTypes.map((typeName) => resolveComponentProxyEditorName(source, typeName, prefix));
    const summaryEditors = collectEditorDeclarations(source, proxyNames, prefix).join("\n\n");
    const apiHints = summaryTypes.map((typeName) => `"${typeName}.<method>"`).join(", ");
    const parts = [
      `// Summary slice of ${modPath}. Query specific method input/output & domain types via lookup_execute_api({ apis: [${apiHints}] }).`,
      summaryEditors,
      globalBlock,
      writeOptionsType,
      `export interface ${prefix}Commands ${commandsBrace}`
    ].filter(Boolean);
    return { slicePath: `${modPath}#summary`, source: parts.join("\n\n") };
  }

  const proxyName = resolveComponentProxyEditorName(source, compType, prefix);
  const editorDecls = collectEditorDeclarations(source, [proxyName], prefix);
  const editorType = editorDecls.join("\n\n");
  if (
    editorType.startsWith("export interface ") &&
    !editorType.includes(`keyof ${prefix}Commands`) &&
    !new RegExp(`\\b${method}\\s*\\(`).test(editorType)
  ) {
    return null;
  }

  const slicePath = `${modPath}#${compType}.${method}`;
  let commandKey = method;
  let cmdProp = extractPropertyDeclaration(commandsBrace.slice(1, -1), commandKey);
  if (!cmdProp && method === "read" && /K\s+extends\s+"get"\s*\?\s*"read"\s*:\s*K/.test(editorType)) {
    commandKey = "get";
    cmdProp = extractPropertyDeclaration(commandsBrace.slice(1, -1), commandKey);
  }
  if (!cmdProp) return null;
  const outputsHeader = source.match(new RegExp(`^[ \\t]*(?:export\\s+)?interface\\s+${prefix}Outputs\\s*\\{`, "m"));
  const outputsBrace =
    outputsHeader && outputsHeader.index !== undefined
      ? extractBraceBlock(source, source.indexOf("{", outputsHeader.index))
      : null;
  const outProp = outputsBrace ? extractPropertyDeclaration(outputsBrace.slice(1, -1), commandKey) : null;
  const rawResultType = extractTopLevelDeclaration(source, `${prefix}Result`) ?? "";
  const narrowsOkTrue = new RegExp(`Extract<\\s*${prefix}Result<[^>]+>\\s*,\\s*\\{[^}]*\\bok\\s*:\\s*true\\b`).test(
    editorType
  );
  const okFalseSplitIdx = narrowsOkTrue ? rawResultType.search(/\|\s*\{\s*(?:readonly\s+)?ok\s*:\s*false\b/) : -1;
  const resultType = okFalseSplitIdx > 0 ? `${rawResultType.slice(0, okFalseSplitIdx).trimEnd()};` : rawResultType;
  const mutationType = extractTopLevelDeclaration(source, `${prefix}Mutation`) ?? "";

  const headerKey = `__header__:${compType}`;
  const headerInstalled = sharedEmittedSymbols?.has(headerKey) ?? false;
  const blocks: string[] = [
    `// Exact slice: ${compType}.${method}`,
    ...(!headerInstalled ? [editorType, mutationType, writeOptionsType, resultType] : []),
    `export interface ${prefix}Commands {\n${cmdProp}\n}`,
    ...(outProp ? [`export interface ${prefix}Outputs {\n${outProp}\n}`] : [])
  ].filter(Boolean);

  const baseSource = blocks.join("\n\n");
  if (fitsBudget && !fitsBudget(slicePath, baseSource)) {
    return { slicePath, source: baseSource };
  }
  sharedEmittedSymbols?.add(headerKey);

  const visited = new Set<string>([
    proxyName,
    `${compType}Editor`,
    `${prefix}SystemEditor`,
    `${prefix}EditorMethod`,
    `${prefix}Mutation`,
    `${prefix}WriteOptions`,
    `${prefix}Result`,
    `${prefix}Commands`,
    `${prefix}Outputs`,
    "Promise",
    "Record",
    "Readonly",
    "ReadonlyArray",
    "Array",
    "Partial",
    "Pick",
    "Omit",
    "Extract",
    "Exclude"
  ]);
  const queue: string[] = [];
  const enqueueRefs = (text: string) => {
    for (const m of text.matchAll(/\b([A-Z][A-Za-z0-9_]*)\b/g)) {
      const sym = m[1]!;
      if (!visited.has(sym)) {
        visited.add(sym);
        queue.push(sym);
      }
    }
  };
  enqueueRefs(cmdProp);
  if (outProp) enqueueRefs(outProp);
  if (!headerInstalled) {
    if (writeOptionsType) enqueueRefs(writeOptionsType);
    if (resultType) enqueueRefs(resultType);
  }

  while (queue.length > 0) {
    const sym = queue.shift()!;
    if (sharedEmittedSymbols?.has(sym)) continue;
    const decl = extractTopLevelDeclaration(source, sym);
    if (!decl) continue;
    const candidateSource = [...blocks, decl].join("\n\n");
    if (fitsBudget && !fitsBudget(slicePath, candidateSource)) continue;
    blocks.push(decl);
    sharedEmittedSymbols?.add(sym);
    enqueueRefs(decl);
  }
  return { slicePath, source: blocks.join("\n\n") };
}

function extractMethodDeclarations(blockBody: string, method: string): string[] {
  const lines = blockBody.split("\n");
  const matched: string[] = [];
  const methodRe = new RegExp(`^(?:"${method}"|function\\s+${method}|${method})\\s*(?:<|\\()`);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!methodRe.test(trimmed)) continue;

    // Collect immediately preceding JSDoc block (single-line or multi-line).
    let docStart = i;
    if (i > 0 && lines[i - 1]!.trim().endsWith("*/")) {
      let k = i - 1;
      while (k >= 0) {
        if (lines[k]!.trim().startsWith("/**")) {
          docStart = k;
          break;
        }
        k--;
      }
    }
    const docLines = lines.slice(docStart, i);
    const prevBlock = docLines.join("\n");
    if (prevBlock && matched.at(-1) !== prevBlock) {
      matched.push(prevBlock);
    }

    // Collect full signature until top-level `;`.
    let braceDepth = 0;
    let parenDepth = 0;
    let j = i;
    const sigLines: string[] = [];
    while (j < lines.length) {
      const line = lines[j]!;
      sigLines.push(line);
      for (const ch of line) {
        if (ch === "{") braceDepth++;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      }
      if (braceDepth === 0 && parenDepth === 0 && line.trim().endsWith(";")) break;
      j++;
    }
    matched.push(sigLines.join("\n"));
    i = j;
  }
  return matched;
}

function extractMethodNames(blockBody: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const lines = blockBody.split("\n");
  let braceDepth = 0;
  let parenDepth = 0;
  let inBlockComment = false;
  const nameRe =
    /^(?:"([A-Za-z_][A-Za-z0-9_]*)"|function\s+([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))\s*(?:<|\()/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      continue;
    }
    if (trimmed.startsWith("//")) continue;
    if (braceDepth === 0 && parenDepth === 0) {
      const m = trimmed.match(nameRe);
      const methodName = m?.[1] ?? m?.[2] ?? m?.[3];
      if (methodName && !seen.has(methodName)) {
        seen.add(methodName);
        names.push(methodName);
      }
    }
    for (const ch of line) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    }
  }
  return names;
}

function formatSiblingMethodsComment(ns: string, allMethods: readonly string[], method?: string): string {
  if (!method) return "";
  const siblings = allMethods.filter((name) => name !== method);
  if (!siblings.length) return "";
  return `\n// Other editor.${ns} methods: ${siblings.join(", ")} (use lookup_execute_api to inspect)`;
}

function extractNativeApiSlice(nativeApiSource: string, ns: string, method?: string): string | null {
  // 1. Inline object or namespace form: `const entity: { ... };` or `namespace component { ... }`
  const inlineConstMatch = nativeApiSource.match(new RegExp(`const\\s+${ns}\\s*:\\s*\\{`));
  const inlineNsMatch = nativeApiSource.match(new RegExp(`namespace\\s+${ns}\\s*\\{`));
  const inlineMatch = inlineConstMatch ?? inlineNsMatch;
  if (inlineMatch && inlineMatch.index !== undefined) {
    const openIdx = nativeApiSource.indexOf("{", inlineMatch.index);
    const body = extractBraceBlock(nativeApiSource, openIdx);
    if (!body) return null;
    const inner = body.slice(1, -1);
    const methods = method ? extractMethodDeclarations(inner, method) : [inner.trimEnd()];
    if (method && !methods.length) return null;
    if (ns === "component" && method === "query") methods.unshift("interface RegisteredComponentEditors {}");
    const declarations = methods.join("\n");
    const blockHeader = inlineConstMatch
      ? `const ${ns}: {\n${declarations}\n};`
      : `namespace ${ns} {\n${declarations}\n}`;
    const page = /\bQueryPage\b/.test(declarations)
      ? extractNamedTypeBlock(nativeApiSource, "interface", "QueryPage")
      : null;
    const helpers = page ? `\n${page}` : "";
    const siblingComment = method ? formatSiblingMethodsComment(ns, extractMethodNames(inner), method) : "";
    const label = method ? `// Exact slice: editor.${ns}.${method}${siblingComment}\n` : "";
    return `${label}declare global { namespace editor {\n${blockHeader}\n} }${helpers}`;
  }

  // 2. Interface-typed form: `const asset: AgentTools.NativeAssetApi;` / `const history: AgentTools.NativeHistoryApi;`
  const refMatch = nativeApiSource.match(
    new RegExp(`const\\s+${ns}\\s*:\\s*(?:AgentTools\\.)?([A-Za-z_][A-Za-z0-9_]*)\\s*;`)
  );
  if (!refMatch) return null;
  const ifaceName = refMatch[1]!;
  const ifaceBlock = extractNamedTypeBlock(nativeApiSource, "interface", ifaceName);
  if (!ifaceBlock) return null;

  let bodyText: string;
  let siblingComment = "";
  if (!method) {
    bodyText = `interface ${ifaceName} ${ifaceBlock.slice(ifaceBlock.indexOf("{"))}`;
  } else {
    const inner = ifaceBlock.slice(ifaceBlock.indexOf("{") + 1, ifaceBlock.lastIndexOf("}"));
    const methods = extractMethodDeclarations(inner, method);
    if (!methods.length) return null;
    siblingComment = formatSiblingMethodsComment(ns, extractMethodNames(inner), method);
    bodyText = `interface ${ifaceName} {\n${methods.join("\n")}\n}`;
  }

  const helpers: string[] = [];
  for (const [kind, typeName] of [
    ["type", "NativeAssetType"],
    ["interface", "NativeAsset"],
    ["interface", "NativeHistoryEntry"]
  ] as const) {
    if (new RegExp(`\\b${typeName}\\b`).test(bodyText)) {
      const helper = extractNamedTypeBlock(nativeApiSource, kind, typeName);
      if (helper) helpers.push(helper);
    }
  }
  const helperBlock = helpers.length ? `${helpers.join("\n")}\n` : "";
  const label = method ? `editor.${ns}.${method}` : `editor.${ns}`;
  return `// Exact slice: ${label}${siblingComment}\ndeclare global {\n  namespace editor { const ${ns}: AgentTools.${ifaceName}; }\n  namespace AgentTools {\n${helperBlock}${bodyText}\n  }\n}`;
}

function readDeclarationText(snapshot: ProjectFileSnapshot, path: string): string | undefined {
  try {
    const content = snapshot.readContent(path);
    return typeof content === "string" ? content : undefined;
  } catch {
    return undefined;
  }
}

function formatReadContent(path: string, body: string): string {
  return `<path>${path}</path>\n<type>file</type>\n<content>\n${body}\n</content>`;
}

function formatNumberedFile(source: string): string {
  if (!source) return "";
  return source
    .replace(/\n$/, "")
    .split("\n")
    .map((line, index) => `${index + 1}: ${line.replace(/\r$/, "")}`)
    .join("\n");
}

function formatOmittedDependencies(
  omitted: readonly OmittedDependency[],
  currentContent: string
): { block: string; paths: string[] } {
  if (!omitted.length) return { block: "", paths: [] };
  const uniqueOmitted: OmittedDependency[] = [];
  const seenPaths = new Set<string>();
  for (const item of omitted) {
    if (!seenPaths.has(item.path)) {
      seenPaths.add(item.path);
      uniqueOmitted.push(item);
    }
  }
  const encoder = new TextEncoder();
  const maxBytes = MAX_READ_RESULT_BYTES - 512;
  const currentBytes = encoder.encode(currentContent).byteLength;
  const displayed = uniqueOmitted.slice(0, MAX_OMITTED_DEPENDENCY_LINES);
  const items = displayed.map((item) => ({
    path: item.path,
    line: `- ${item.path} (${item.bytes}B, ${item.reason}; read if needed)`
  }));
  while (items.length > 0) {
    const remaining = uniqueOmitted.length - items.length;
    const lines = items.map((item) => item.line);
    if (remaining > 0) lines.push(`(+${remaining} more omitted dependencies)`);
    const block = `\n<omitted_dependencies>\n${lines.join("\n")}\n</omitted_dependencies>`;
    if (currentBytes + encoder.encode(block).byteLength <= maxBytes) {
      return { block, paths: items.map((item) => item.path) };
    }
    items.pop();
  }
  const fallbackBlock = `\n<omitted_dependencies>\n(+${uniqueOmitted.length} omitted dependencies; use lookup_execute_api or read as needed)\n</omitted_dependencies>`;
  if (currentBytes + encoder.encode(fallbackBlock).byteLength <= MAX_READ_RESULT_BYTES - 128) {
    return { block: fallbackBlock, paths: [] };
  }
  return { block: "", paths: [] };
}

function normalizePosixRelative(baseFile: string, specifier: string): string | undefined {
  const parts = baseFile.split("/").slice(0, -1);
  for (const segment of specifier.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

function resolveRelativeDeclarationImports(
  files: VirtualProjectFiles,
  snapshot: ProjectFileSnapshot,
  fromPath: string,
  source: string,
  allowCache = true
): readonly string[] {
  const cacheable = allowCache && fromPath.startsWith("declare/");
  let byPath = cacheable ? declareRelativeImportCache.get(files) : undefined;
  if (byPath?.has(fromPath)) return byPath.get(fromPath)!;

  const resolved: string[] = [];
  const seen = new Set<string>();
  const specifiers: string[] = [];
  for (const match of source.matchAll(RELATIVE_MODULE_FROM_RE)) {
    const spec = match[1] ?? match[2];
    if (spec) specifiers.push(spec);
  }
  for (const match of source.matchAll(DYNAMIC_RELATIVE_IMPORT_RE)) specifiers.push(match[1]);
  for (const specifier of specifiers) {
    const clean = specifier.split(/[?#]/, 1)[0];
    const base = normalizePosixRelative(fromPath, clean);
    if (!base) continue;
    const stripped = base.replace(/\.(?:[cm]?ts|d\.[cm]?ts|[cm]?js)$/, "");
    const candidates = [
      ...(base.endsWith(".d.ts") ? [base] : []),
      `${stripped}.d.ts`,
      `${base}.d.ts`,
      `${stripped}/index.d.ts`
    ];
    for (const candidate of candidates) {
      if (snapshot.kind(candidate) === "file") {
        if (candidate !== fromPath && !seen.has(candidate)) {
          seen.add(candidate);
          resolved.push(candidate);
        }
        break;
      }
    }
  }
  if (cacheable) {
    if (!byPath) {
      byPath = new Map();
      declareRelativeImportCache.set(files, byPath);
    }
    byPath.set(fromPath, resolved);
  }
  return resolved;
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function hasTopLevelComma(pattern: string) {
  let depth = 0;
  for (const char of pattern) {
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === "," && depth === 0) return true;
  }
  return false;
}
export function replaceText(before: string, oldString: string, newString: string, replaceAll: boolean): string {
  if (!oldString) throw new Error("old_string must be a non-empty string");
  if (oldString === newString) throw new Error("old_string and new_string must differ");
  const parts = before.split(oldString);
  if (parts.length === 1) throw new Error("old_string was not found; read the file and use exact text");
  if (parts.length > 2 && !replaceAll)
    throw new Error("old_string matches more than once; provide unique context or replace_all=true");
  return parts.join(newString);
}
