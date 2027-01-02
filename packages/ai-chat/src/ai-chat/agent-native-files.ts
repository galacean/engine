import { linkAbortSignals } from "@galacean/engine-project/async/link-abort-signals";
import { completeAgentEdit } from "./agent-edit-completion";
import { activateCommittedEdit } from "./agent-edit-activation";
import type { ComponentDeclarationQuery, ComponentDeclarations } from "./agent-component-declarations";
import type { AgentScriptChecker } from "./agent-worker-checker";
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
    private readonly activeReadContents?: () => ReadonlyMap<string, string>,
    private readonly checker?: Pick<AgentScriptChecker, "componentDeclarations">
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
        return await this.executeLookupExecuteApi(input.apis as string[], signal);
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
        failure = error;
        const hadChanges = !publishing && transaction.hasChanges();
        let discarded = false;
        if (!publishing) {
          try {
            await transaction.discard();
            discarded = true;
          } catch (discardError) {
            failure = new Error(`${message(error)}; Edit discard failed: ${message(discardError)}`);
          }
        }
        receipt ??=
          publishing || (hadChanges && !discarded)
            ? { executionId: id, status: "publication_failed" }
            : { executionId: id, status: "aborted", draftRolledBack: hadChanges };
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
    options: {
      paginated?: boolean;
      rootSourceFallback?: string;
      claimRoot?: boolean;
      maxResponseBytes?: number;
      sourceOf?: (module: AgentApiDeclarationModule) => string;
    } = {}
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
      // An unchanged import may itself depend on a modified or evicted declaration.
      if (activeBody !== undefined && activeBody === numbered) return true;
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
        const source = options.sourceOf?.(depModule) ?? readDeclarationText(snapshot, depPath) ?? depModule.source;
        const traversable = pushDependency(depPath, source);
        if (traversable && !isBarrelDeclarationPath(depPath) && visitedIds.size < MAX_DEPENDENCY_SCAN) {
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
      const traversable = pushDependency(depPath, depSource);
      if (traversable && !isBarrelDeclarationPath(depPath) && visitedPaths.size < MAX_DEPENDENCY_SCAN) {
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

  private async componentDeclarations(input: ComponentDeclarationQuery, signal: AbortSignal) {
    try {
      // Headless hosts run in Node. Browser builds keep the entire TS implementation off the UI thread.
      if (import.meta.env.SSR) {
        // Keep this Node-only import out of the browser module graph. Vite 4 emits even
        // unreachable literal imports as separate chunks, duplicating the compiler.
        const modulePath = "./agent-component-declarations";
        const declarations: typeof import("./agent-component-declarations") = await import(
          /* @vite-ignore */ modulePath
        );
        return declarations.projectComponentDeclarations(input);
      }
      return await this.checker?.componentDeclarations?.(input, signal);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }

  private async executeLookupExecuteApi(rawApis: readonly string[], signal: AbortSignal): Promise<NativeFileOutcome> {
    const files = this.files();
    const snapshot = files.snapshot();
    const { scriptApi, editorComponents = [], toolNames } = this.definition();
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
    const expandedApis = [...new Set(rawApis.flatMap(expandLookupApiSpec))];
    const requested = expandedApis.slice(0, MAX_LOOKUP_EXPANDED_APIS);
    const projections = new Map<string, ComponentDeclarations>();
    // The VFS providers stay live across reads. Use the same source for binding,
    // context comparison and delivery within one lookup, including after Worker awaits.
    const sources = new Map<string, string>();
    const sourceOf = (module: AgentApiDeclarationModule) => {
      const path = pathById.get(module.id)!;
      const source = sources.get(path) ?? readDeclarationText(snapshot, path) ?? module.source;
      sources.set(path, source);
      return source;
    };
    // Binding and full-module reuse must inspect the same graph. A missing edge or
    // scan cutoff cannot certify an exact slice. Barrels are read as leaves, not expanded.
    const closures = new Map<string, { dependencies: AgentApiDeclarationModule[]; complete: boolean }>();
    const declarationClosure = (root: AgentApiDeclarationModule) => {
      const prior = closures.get(root.id);
      if (prior) return prior;
      const modules = new Set([root]);
      let complete = true;
      scan: for (const mod of modules) {
        if (mod !== root && isBarrelDeclarationPath(pathById.get(mod.id)!)) continue;
        for (const id of mod.imports) {
          const dep = byId.get(id);
          if (dep && modules.has(dep)) continue;
          if (!dep || modules.size >= MAX_DEPENDENCY_SCAN) {
            complete = false;
            break scan;
          }
          modules.add(dep);
        }
      }
      const closure = { dependencies: [...modules].slice(1), complete };
      closures.set(root.id, closure);
      return closure;
    };

    const overview = requested.includes("editor.component") || requested.includes("editor.component.query");
    const bindings = new Map(editorComponents.map((binding) => [binding.type, binding]));
    const componentKeys = new Map<string, { type: string; method?: string; owner?: string }>();
    const methods = new Set<string>();
    for (const api of requested) {
      const match = /^([A-Za-z]\w*)(?:\.([a-zA-Z_]\w*))?$/.exec(api);
      if (!match) continue;
      const [, type, method] = match;
      const binding = bindings.get(type) ?? bindings.get(type.replace(/Editor$/, ""));
      // Keep PascalCase discovery for declaration-only hosts. Registered lower-case names
      // extend the lookup space without taking over an existing independent tool or native key.
      if (!/^[A-Z]/.test(type)) {
        if (!binding || type === "editor") continue;
        if (byLookupKey.get(api)?.every((mod) => !mod.toolNames?.includes(binding.queryTool))) continue;
      }
      componentKeys.set(api, { type, method, owner: binding?.queryTool });
      if (method) methods.add(method);
    }
    if (overview || componentKeys.size) {
      const extensions = new Set([...editorExtensionsByKey.values()].flat());
      const published = new Set([...extensions].flatMap((mod) => mod.toolNames ?? []));
      const requestedOwners = [...componentKeys.values()].map(({ owner }) => owner);
      for (const extMod of extensions) {
        if (
          !overview &&
          requestedOwners.every((tool) => tool && published.has(tool) && !extMod.toolNames?.includes(tool))
        )
          continue;
        const path = pathById.get(extMod.id)!;
        const owners = editorComponents.filter((binding) => extMod.toolNames?.includes(binding.queryTool));
        // Cover declarative overloads as well as registered runtime bindings. The
        // Worker reads the registry and proxy types from the same TypeScript AST.
        const components = owners.map((binding) => binding.type);
        const { dependencies, complete } = declarationClosure(extMod);
        const incomplete =
          !complete || dependencies.some((dep) => dep.imports.length && isBarrelDeclarationPath(pathById.get(dep.id)!));
        const result = await this.componentDeclarations(
          {
            source: sourceOf(extMod),
            dependencies: incomplete ? [] : dependencies.map(sourceOf),
            incomplete,
            components,
            methods: [...methods]
          },
          signal
        );
        signal.throwIfAborted();
        if (result) projections.set(path, result);
        for (const type of result?.components ?? components) {
          const binding = bindings.get(type);
          if (binding && !owners.includes(binding) && published.has(binding.queryTool)) continue;
          if (!componentExtensionsByType.has(type)) componentExtensionsByType.set(type, extMod);
          if (!byLookupKey.has(type)) addModuleToMap(byLookupKey, type, extMod);
        }
      }
    }
    const nativeApiPath = nativeApiModule ? pathById.get(nativeApiModule.id) : undefined;
    const nativeApiSource = nativeApiModule && sourceOf(nativeApiModule);

    const claimed = this.claimedDeclarations?.() ?? this.#defaultClaimed;
    const activeContents = this.activeReadContents?.();
    const retained = new Map<string, Map<string, string>>();
    for (const [path, body] of activeContents ?? []) {
      const modulePath = path.slice(0, path.lastIndexOf("#"));
      if (!projections.has(modulePath) || !body.startsWith("1: // Exact slice: ")) continue;
      const parts = retained.get(modulePath) ?? new Map<string, string>();
      parts.set(path, "\n\n" + body.replace(/^\d+: /gm, "") + "\n\n");
      retained.set(modulePath, parts);
    }
    const covered = (path: string, source: string) =>
      claimed.has(path) || (activeContents?.has(path) && activeContents.get(path) === formatNumberedFile(source));
    const moduleCovered = (root: AgentApiDeclarationModule) => {
      if (claimed.has(pathById.get(root.id)!)) return true;
      if (!covered(pathById.get(root.id)!, sourceOf(root))) return false;
      const { dependencies, complete } = declarationClosure(root);
      return complete && dependencies.every((mod) => covered(pathById.get(mod.id)!, sourceOf(mod)));
    };
    const encoder = new TextEncoder();
    // Reserve the wrapper even for a single result so an oversized slice never suggests retrying.
    const maxBytes = MAX_READ_RESULT_BYTES - 1024 - LOOKUP_HEADER.length - LOOKUP_END.length;
    let totalBytes = 0;

    type EmittedEntry = {
      api: string;
      path: string;
      numbered: string;
      source: string;
      isNativeSlice: boolean;
      componentSliceOf?: string;
    };
    const emitted: EmittedEntry[] = [];
    const alreadyPresent: string[] = [];
    const notFound: string[] = [];
    const budgetOmittedApis: string[] = [];
    const headerDependentApis: string[] = [];
    const omitted: OmittedDependency[] = [];
    const pendingOmissions: Array<() => void> = [];
    const blockBytes = (path: string, numbered: string) => encoder.encode(declarationBlock(path, numbered)).byteLength;
    const emit = (
      entry: Omit<EmittedEntry, "numbered">,
      primary: boolean,
      retrySlice?: () => { source: string; withSiblingHeader?: () => string },
      replaces: EmittedEntry[] = []
    ): boolean => {
      const { api, path, source, isNativeSlice } = entry;
      const numbered = formatNumberedFile(source);
      if (claimed.has(path) || (isNativeSlice && activeContents?.get(path) === numbered)) {
        if (primary) alreadyPresent.push(api);
        return false;
      }
      const apiBytes = encoder.encode(api).byteLength;
      const payload = blockBytes(path, numbered);
      const header = emitted.some((item) => item.api === api) ? 0 : apiBytes + (emitted.length ? 2 : 0);
      // Each exact component slice owns one distinct requested API and its separator
      // from the incoming module. Only retire them once the replacement fits.
      const reclaimed = replaces.reduce(
        (bytes, item) => bytes + blockBytes(item.path, item.numbered) + encoder.encode(item.api).byteLength + 2,
        0
      );
      const nextBytes = totalBytes + header + payload - reclaimed;
      if (nextBytes > maxBytes) {
        // Only a component overview may stand in for a full module. An exact
        // type or method still needs its definitions or a path to read them.
        if (!isNativeSlice && (api.startsWith("editor.") || componentExtensionsByType.has(api))) {
          const projection = projections.get(path);
          if (projection?.summary) {
            const hints = projection.components.map((name) => `"${name}.<method>"`).join(", ");
            const overview = `// Summary slice of ${path}. Query specific method input/output & domain types via lookup_execute_api({ apis: [${hints}] }).\n\n${projection.summary}`;
            return emit({ api, path: path + "#summary", source: overview, isNativeSlice: true }, primary);
          }
        }
        // A later method may still supply the proxy header. Classify retries after the batch is complete.
        pendingOmissions.push(() => {
          const slice = retrySlice?.();
          const retry = slice?.source ?? source;
          const bytes = retry === source ? payload : blockBytes(path, formatNumberedFile(retry));
          const reason = apiBytes + bytes > maxBytes ? "size" : "budget";
          if (reason === "budget" && isNativeSlice && primary) {
            budgetOmittedApis.push(api);
          } else {
            const file = isNativeSlice ? path.split("#")[0]! : path;
            const size = encoder.encode(file === nativeApiPath ? nativeApiSource : retry).byteLength;
            omitted.push({ path: file, bytes: size, reason });
            // Sibling calls see the same pre-batch context. Only suggest a conditional retry
            // when the proxy header alone makes the difference on the next turn.
            if (reason === "size" && slice?.withSiblingHeader) {
              const shared = blockBytes(path, formatNumberedFile(slice.withSiblingHeader()));
              if (apiBytes + shared <= maxBytes) headerDependentApis.push(api);
            }
          }
        });
        return false;
      }
      for (const item of replaces) {
        emitted.splice(emitted.indexOf(item), 1);
        claimed.delete(item.path);
        alreadyPresent.push(item.api);
      }
      claimed.add(path);
      totalBytes = nextBytes;
      emitted.push({ ...entry, numbered });
      return true;
    };

    const tryEmitModule = (api: string, mod: AgentApiDeclarationModule, primary: boolean) => {
      if (moduleCovered(mod)) {
        if (primary) alreadyPresent.push(api);
        return false;
      }
      const path = pathById.get(mod.id)!;
      const source = sourceOf(mod);
      // A self-contained declaration supersedes earlier projections of the same
      // module. Imported modules may still need separate reads for dependencies.
      const replaces = mod.imports.length ? [] : emitted.filter((item) => item.componentSliceOf === path);
      return emit({ api, path, source, isNativeSlice: false }, primary, undefined, replaces);
    };

    const overflow = Math.max(0, expandedApis.length - MAX_LOOKUP_EXPANDED_APIS);
    for (const apiName of requested) {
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
        const alreadyCovered =
          covered(nativeApiPath, nativeApiSource) ||
          (method &&
            (claimed.has(nsPath) ||
              (activeContents?.has(nsPath) && covered(nsPath, extractNativeApiSlice(nativeApiSource, ns!) ?? ""))));
        if (alreadyCovered) alreadyPresent.push(apiName);
        else emit({ api: apiName, path: slicePath, source: sliced, isNativeSlice: true }, true);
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

      let mods = byLookupKey.get(apiName);
      const component = componentKeys.get(apiName);
      if (component?.method) {
        const { type, method: compMethod } = component;
        const normalizedCompType = componentExtensionsByType.has(type) ? type : type.replace(/Editor$/, "");
        const extMod = componentExtensionsByType.get(normalizedCompType);
        const binding = bindings.get(normalizedCompType);
        if (extMod && binding && !Object.hasOwn(binding.methods, compMethod)) {
          // A public type can share the component's module without being callable.
          // Hide forwarding names and unbound commands, not unrelated exact entries.
          if (mods?.includes(extMod)) {
            const forwarded = editorComponents.some(
              (item) => item.queryTool === apiName || Object.values(item.methods).includes(apiName)
            );
            if (
              forwarded ||
              (!toolNames.includes(apiName) && projections.get(pathById.get(extMod.id)!)?.commands.has(compMethod))
            ) {
              mods = mods.filter((mod) => mod !== extMod);
            }
          }
        } else if (extMod) {
          const modPath = pathById.get(extMod.id)!;
          const projection = projections.get(modPath);
          const method = projection?.methods.get(`${normalizedCompType}.${compMethod}`);
          if (method && moduleCovered(extMod)) {
            alreadyPresent.push(apiName);
            continue;
          }
          const targetSlicePath = `${modPath}#${normalizedCompType}.${compMethod}`;
          if (claimed.has(targetSlicePath)) {
            alreadyPresent.push(apiName);
            continue;
          }
          if (method === null || (method === undefined && binding)) {
            tryEmitModule(apiName, extMod, true);
            continue;
          }
          if (method) {
            // Stage the header and transitive symbols until this entire method fits in the response.
            const sharedSymbols = new Set(emittedExtensionSymbols.get(modPath));
            const headerKey = `__header__:${normalizedCompType}`;
            const extract = (symbols: Set<string>) => {
              const blocks = [`// Exact slice: ${normalizedCompType}.${compMethod}`];
              if (!symbols.has(headerKey)) blocks.push(method.header);
              symbols.add(headerKey);
              blocks.push(method.members);
              for (const [name, declaration] of method.dependencies) {
                if (!symbols.has(name)) blocks.push(declaration);
                symbols.add(name);
              }
              return blocks.join("\n\n");
            };
            // Reconstruct the current method, allowing omitted blocks only
            // when another live slice of this module still supplies them.
            const previous = activeContents?.get(targetSlicePath);
            const coveredSymbols = new Set(sharedSymbols);
            const siblings = retained.get(modPath);
            const shared = (name: string, source: string) => {
              if (!siblings) return;
              const block = "\n\n" + source.replace(/\r\n/g, "\n") + "\n\n";
              for (const [path, body] of siblings) {
                if (path !== targetSlicePath && body.includes(block)) {
                  if (name === headerKey) sharedSymbols.add(name);
                  if (!siblings.get(targetSlicePath)?.includes(block)) coveredSymbols.add(name);
                  break;
                }
              }
            };
            shared(headerKey, method.header);
            if (previous) {
              for (const [name, declaration] of method.dependencies) shared(name, declaration);
              if (previous === formatNumberedFile(extract(coveredSymbols))) {
                alreadyPresent.push(apiName);
                continue;
              }
            }
            const hasHeader = sharedSymbols.has(headerKey);
            const methodSource = extract(sharedSymbols);
            const entry = {
              api: apiName,
              path: targetSlicePath,
              source: methodSource,
              isNativeSlice: true,
              componentSliceOf: modPath
            };
            const retrySlice = () => {
              // Only the proxy header can be reused across lookup calls.
              const batch = emittedExtensionSymbols.get(modPath);
              const reuseHeader = activeContents && (hasHeader || batch?.has(headerKey));
              return {
                source: batch ? extract(new Set(reuseHeader ? [headerKey] : [])) : methodSource,
                withSiblingHeader:
                  activeContents && !reuseHeader && (!binding || Object.keys(binding.methods).length > 1)
                    ? () => extract(new Set([headerKey]))
                    : undefined
              };
            };
            if (emit(entry, true, retrySlice)) {
              emittedExtensionSymbols.set(modPath, sharedSymbols);
            }
            continue;
          }
        }
      }

      if (!mods || !mods.length) {
        notFound.push(apiName);
        continue;
      }
      for (let i = 0; i < mods.length; i++) {
        tryEmitModule(apiName, mods[i]!, i === 0);
      }
    }

    for (const classify of pendingOmissions) classify();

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
              sourceOf,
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
          sourceOf,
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
            const depSource = depModule ? sourceOf(depModule) : readDeclarationText(snapshot, depPath);
            if (depSource === undefined) continue;
            if (claimed.has(depPath)) continue;
            const activeBody = activeContents?.get(depPath);
            const numbered =
              activeBody !== undefined && depSource.length <= MAX_SINGLE_DEPENDENCY_BYTES
                ? formatNumberedFile(depSource)
                : undefined;
            const includeChildren = () => {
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
            };
            if (activeBody !== undefined && activeBody === numbered) {
              includeChildren();
              continue;
            }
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
            includeChildren();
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
    if (headerDependentApis.length) {
      notes.push(
        `If another lookup supplied the same component's editor declaration, retry each method separately with lookup_execute_api: ${headerDependentApis.join(", ")}`
      );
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
