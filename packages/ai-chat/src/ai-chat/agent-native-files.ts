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

const MAX_SINGLE_DEPENDENCY_BYTES = 16 * 1024;
const MAX_INLINE_DEPENDENCY_BYTES = 18 * 1024;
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
  grep: z.strictObject({ pattern, path: rootPath.nullish(), include: z.string().min(1).max(120).nullish() })
};
const descriptions: Record<AgentFileToolName, string> = {
  read: [
    "Read a virtual file. file_path is relative to the project root. Use host knowledge links directly, without a directory prefix.",
    "Text results include line numbers. offset defaults to 1 and uses 1-based numbering. limit defaults to 2000. Large results report the next line offset. Page boundaries keep rows intact. Long lines return a partial line and next={offset,column}; column is a 1-based UTF-16 position. Follow next unchanged to read the remainder without losing text.",
    'Read an existing document before write/edit. Read it again if it changes. For skills/ and declare/editor/ files, pass null for offset, column and limit to read the full document and activate automatic declaration dependency inlining. Reading a declaration under declare/editor/ automatically appends unread small imported declarations in <dependency path="..."> blocks; do not re-read declarations already present in context. Read any remaining <omitted_dependencies> or declare/engine/ files on demand as needed.',
    "Files under .ai/snapshots/ return the saved image and capture metadata. Pass null for offset, column and limit. User photos and snapshot results already include their images in context. Use read when you need to examine that image again. This returns the same image, without a new capture or more detail.",
    "Other binary files return descriptors."
  ].join("\n"),
  write:
    "Create or completely replace a project-owned plain-text file. skills/, declare/, .ai/, remote/ and project.json are read-only. Provide file_path and full content. Existing files must have been read and remain unchanged. Registered assets use editor.asset in execute. skills/, declare/, .ai/ and mounted libraries are read-only. .meta requires a registered asset target and JSON summary/optional usage. Each successful call commits independently and participates in save/undo.",
  edit: "Replace literal old_string with new_string in a project document. Defaults to one unique match; replace_all=true replaces every non-overlapping match. Empty new_string deletes matched text. Read the file first; stale or ambiguous edits fail without changing it. Same file boundaries and independent commit as write.",
  delete:
    "Delete one project-owned ordinary file and its metadata. Missing files fail. Does not recursively delete directories, registered assets, mounted libraries or host knowledge. Registered assets use editor.asset.delete in execute. Commits independently and participates in save/undo.",
  glob: 'Find files, not directories, by glob pattern. path defaults to the project root ("."). Supports *, ?, **, character classes and {a,b}; a pattern without / matches basenames at any depth. Includes hidden files except VCS metadata. Virtual files have no mtime; results use stable path order. Returns up to 100 paths and a read locator for overflow.',
  grep: 'Search file contents with a regular expression. path defaults to the project root (".") and may name a file or directory. include is one positive glob (e.g. *.ts or *.{js,ts}), not a comma-separated list or negation. Uses RE2 syntax (no lookaround/backreferences) in this browser VFS. Returns matching lines grouped by file; use read for context. Partial searches explicitly report limits/errors; no matches in a partial search does not prove absence.'
};
export const isNativeFileTool = (name: string): name is AgentFileToolName => Object.hasOwn(nativeFileSchemas, name);
export const isParallelFileTool = (name: AgentFileToolName) => name === "read" || name === "glob" || name === "grep";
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
        receipt ??= { executionId: id, status: publishing ? "publication_failed" : "aborted" };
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
    options: { paginated?: boolean; rootSourceFallback?: string } = {}
  ): { blocks: string[]; paths: string[]; omitted: OmittedDependency[] } {
    const paginated = Boolean(options.paginated);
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
        totalResponseBytes + blockBytes > MAX_READ_RESULT_BYTES - 1024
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
      if (!paginated) claimed.add(rootPath);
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
    if (!paginated) claimed.add(rootPath);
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
  const encoder = new TextEncoder();
  const maxBytes = MAX_READ_RESULT_BYTES - 1024;
  const currentBytes = encoder.encode(currentContent).byteLength;
  const displayed = omitted.slice(0, MAX_OMITTED_DEPENDENCY_LINES);
  const items = displayed.map((item) => ({
    path: item.path,
    line: `- ${item.path} (${item.bytes}B, ${item.reason}; read if needed)`
  }));
  while (items.length > 0) {
    const remaining = omitted.length - items.length;
    const lines = items.map((item) => item.line);
    if (remaining > 0) lines.push(`(+${remaining} more omitted dependencies)`);
    const block = `\n<omitted_dependencies>\n${lines.join("\n")}\n</omitted_dependencies>`;
    if (currentBytes + encoder.encode(block).byteLength <= maxBytes) {
      return { block, paths: items.map((item) => item.path) };
    }
    if (remaining > 0) {
      const compactBlock = `\n<omitted_dependencies>\n${items.map((item) => item.line).join("\n")}\n</omitted_dependencies>`;
      if (currentBytes + encoder.encode(compactBlock).byteLength <= maxBytes) {
        return { block: compactBlock, paths: items.map((item) => item.path) };
      }
    }
    items.pop();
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
