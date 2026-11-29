import { analyzeAgentScript } from "./agent-script-syntax";
import * as ts from "typescript";
import type { AgentApiDeclarationModule, AgentScriptError, AgentValue } from "./agent-types";
import type { AgentScriptCheckResult } from "./agent-worker-checker";

const environment = `declare const console: {
  log(...values: unknown[]): void; info(...values: unknown[]): void;
  warn(...values: unknown[]): void; error(...values: unknown[]): void; debug(...values: unknown[]): void;
};`;

const EXECUTE_JS_FILE = "/execute.js";
const EXECUTE_TS_FILE = "/execute.ts";
const WRAPPER_PREFIX = "(async function () {\n";
const WRAPPER_SUFFIX = "\n});";
const WRAPPER_LINE_OFFSET = 1;
const MAX_SCRIPT_BYTES = 32 * 1024;

// Keep compiler diagnostics, but bound the additional type exploration on failures.
const MAX_REPAIR_CONTEXTS = 3;

const JS_COMPILER_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  checkJs: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strictNullChecks: true,
  noImplicitAny: false,
  skipLibCheck: true,
  types: [],
  noLib: true
};

const TS_COMPILER_OPTIONS: ts.CompilerOptions = {
  noEmit: true,
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strictNullChecks: true,
  noImplicitAny: true,
  skipLibCheck: true,
  types: [],
  noLib: true
};

const ERASED_MODIFIER_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword,
  ts.SyntaxKind.OverrideKeyword,
  ts.SyntaxKind.AbstractKeyword,
  ts.SyntaxKind.DeclareKeyword
]);

const PARAMETER_PROPERTY_MODIFIER_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword,
  ts.SyntaxKind.OverrideKeyword
]);

// Pure unannotated-binding & dynamic-index implicit-any diagnostics; suppressed
// so plain JS helpers (`function f(x)`, `let x = null`, `const a = []`,
// `const map = {}; map[k] = v`) keep JS ergonomics while `noImplicitAny: true`
// activates TypeScript's control-flow evolving types.
const SUPPRESSED_IMPLICIT_ANY_CODES = new Set<number>([7005, 7006, 7008, 7010, 7019, 7031, 7034, 7053]);

const PRIMITIVE_TYPE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Void |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Null |
  ts.TypeFlags.Never;

const LINE_TERMINATOR_RE = /[\r\n\u2028\u2029]/;
const NON_LINE_TERMINATOR_RE = /[^\r\n\u2028\u2029]/g;

/** In-memory JS-first & erasable-TypeScript checker/stripper. Owned by a dedicated Worker; never executes supplied code. */
export class AgentJavaScriptChecker {
  private files = new Map<string, { source: string; version: number }>();
  private nextFileVersion = 0;
  private projectVersion = 0;
  private readonly jsService: ts.LanguageService;
  private tsService?: ts.LanguageService;

  constructor(libraries: Readonly<Record<string, string>>) {
    for (const [name, source] of Object.entries(libraries)) this.files.set(name, { source, version: 0 });
    this.files.set("/environment.d.ts", { source: environment, version: 0 });
    this.jsService = this.createLanguageService(JS_COMPILER_OPTIONS, EXECUTE_TS_FILE);
  }

  private createLanguageService(options: ts.CompilerOptions, excludedExecuteFile: string): ts.LanguageService {
    const host: ts.LanguageServiceHost = {
      getCompilationSettings: () => options,
      getScriptFileNames: () => [...this.files.keys()].filter((name) => name !== excludedExecuteFile),
      getScriptVersion: (name) => String(this.files.get(name)?.version ?? 0),
      getProjectVersion: () => String(this.projectVersion),
      getScriptSnapshot: (name) => {
        const file = this.files.get(name);
        return file ? ts.ScriptSnapshot.fromString(file.source) : undefined;
      },
      getCurrentDirectory: () => "/",
      getDefaultLibFileName: () => "/lib.es2023.d.ts",
      fileExists: (name) => name !== excludedExecuteFile && this.files.has(name),
      readFile: (name) => (name === excludedExecuteFile ? undefined : this.files.get(name)?.source),
      directoryExists: () => true,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n"
    };
    return ts.createLanguageService(host);
  }

  private getTypeScriptService(): ts.LanguageService {
    return (this.tsService ??= this.createLanguageService(TS_COMPILER_OPTIONS, EXECUTE_JS_FILE));
  }

  /** Fast TypeScript-aware preflight that validates statically addressed `tools.*` references. */
  preflight(source: string, toolNames: readonly string[]): AgentScriptError | undefined {
    const checkedSource = `${WRAPPER_PREFIX}${source}${WRAPPER_SUFFIX}`;
    const sourceFile = ts.createSourceFile(
      EXECUTE_TS_FILE,
      checkedSource,
      ts.ScriptTarget.ES2023,
      true,
      ts.ScriptKind.TS
    );
    const knownTools = new Set(toolNames);
    const unknown = extractTypeScriptToolReferences(sourceFile).filter((name) => !knownTools.has(name));
    if (unknown.length) {
      return {
        code: "UNKNOWN_TOOL",
        phase: "parse",
        message: `Agent Script 引用了未注册的 API：${unknown.join(", ")}；脚本尚未执行`,
        tool: unknown[0]
      };
    }
    return undefined;
  }

  check(
    source: string,
    declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[]
  ): AgentScriptError | undefined {
    return this.compile(source, declarations).error;
  }

  compile(
    source: string,
    declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[]
  ): AgentScriptCheckResult {
    if (new TextEncoder().encode(source).byteLength > MAX_SCRIPT_BYTES)
      return {
        error: {
          code: "SCRIPT_UNSUPPORTED",
          phase: "check",
          message: `Agent Script exceeds ${MAX_SCRIPT_BYTES} bytes`
        }
      };
    // JS-first disambiguation: if acorn parses the input as valid ES2023 JS,
    // check it under the exact checkJs configuration without type erasure so
    // existing JS semantics (including JSDoc and ambiguous `< ... >` comparisons)
    // never change. Only scripts containing TS-only syntax enter the TS path.
    const jsSyntax = analyzeAgentScript(source);
    if (jsSyntax.error?.code === "SCRIPT_UNSUPPORTED") return { error: { ...jsSyntax.error, phase: "check" } };
    const useJavaScriptMode = !jsSyntax.error;
    const executeFileName = useJavaScriptMode ? EXECUTE_JS_FILE : EXECUTE_TS_FILE;

    // Match the runtime's async execution context. Only the checker needs a
    // synthetic declaration; all public locations still refer to the input.
    const checkedSource = `${WRAPPER_PREFIX}${source}${WRAPPER_SUFFIX}`;
    const next = new Map(declarations.map((module) => [`/api/${module.id}`, module.source]));
    for (const name of this.files.keys()) {
      if (name.startsWith("/api/") && !next.has(name)) this.files.delete(name);
    }
    next.set(executeFileName, checkedSource);
    for (const [name, text] of next) {
      const old = this.files.get(name);
      if (old?.source !== text) this.files.set(name, { source: text, version: ++this.nextFileVersion });
    }
    this.projectVersion++;

    const service = useJavaScriptMode ? this.jsService : this.getTypeScriptService();
    const program = service.getProgram()!;
    const sourceFile = program.getSourceFile(executeFileName)!;
    if (!useJavaScriptMode) {
      const unsupported = validateErasableTypeScriptAst(sourceFile);
      if (unsupported) return { error: unsupported };
    }
    const diagnostics = [
      ...service.getSyntacticDiagnostics(executeFileName),
      ...service.getSemanticDiagnostics(executeFileName)
    ].filter(
      (diagnostic) =>
        diagnostic.category === ts.DiagnosticCategory.Error &&
        (useJavaScriptMode || !SUPPRESSED_IMPLICIT_ANY_CODES.has(diagnostic.code))
    );
    if (!diagnostics.length) {
      if (useJavaScriptMode) return { executableSource: source };
      const erased = eraseTypeScriptSyntax(checkedSource, sourceFile);
      const executableSource = erased.slice(WRAPPER_PREFIX.length, erased.length - WRAPPER_SUFFIX.length);
      const syntax = analyzeAgentScript(executableSource);
      if (syntax.error) return { error: { ...syntax.error, phase: "check" } };
      return { executableSource };
    }
    const describe = (diagnostic: ts.DiagnosticRelatedInformation) => {
      const position = diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      const lineStarts = diagnostic.file?.getLineStarts();
      const lineStart = position && lineStarts ? lineStarts[position.line] : 0;
      return {
        code: diagnostic.code,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        ...(diagnostic.file ? { file: diagnostic.file.fileName } : {}),
        ...(position && diagnostic.file
          ? {
              sourceLine: diagnostic.file.text
                .slice(
                  lineStart,
                  Math.min(lineStart + 1000, lineStarts![position.line + 1] ?? diagnostic.file.text.length)
                )
                .replace(/[\r\n]+$/, "")
            }
          : {}),
        ...(position
          ? {
              line: position.line + 1 - (diagnostic.file?.fileName === executeFileName ? WRAPPER_LINE_OFFSET : 0),
              column: position.character + 1
            }
          : {})
      };
    };
    const typeChecker = program.getTypeChecker();
    const items = diagnostics.slice(0, 12).map((diagnostic, index) => ({
      ...describe(diagnostic),
      ...(index < MAX_REPAIR_CONTEXTS ? repairContext(diagnostic, typeChecker) : {}),
      ...(diagnostic.relatedInformation?.length
        ? {
            relatedInformation: diagnostic.relatedInformation.slice(0, 12).map(describe),
            relatedInformationTotal: diagnostic.relatedInformation.length,
            relatedInformationTruncated: diagnostic.relatedInformation.length > 12
          }
        : {})
    }));
    const first = items[0]!;
    const fallbackFile = executeFileName.replace(/^\//, "");
    return {
      error: {
        code: "SCRIPT_CHECK_FAILED",
        phase: "check",
        message: items
          .map(
            (item) =>
              `${(item.file ?? fallbackFile).replace(/^\//, "")}(${item.line ?? "?"},${item.column ?? "?"}): error TS${item.code}: ${item.message}`
          )
          .join("\n"),
        location: first.line
          ? { source: "execute.code", line: first.line, column: first.column! }
          : { source: "execute.code" },
        details: {
          diagnostics: items,
          totalDiagnostics: diagnostics.length,
          truncated: diagnostics.length > items.length
        }
      }
    };
  }

  dispose(): void {
    this.jsService.dispose();
    this.tsService?.dispose();
    this.tsService = undefined;
    this.files.clear();
  }
}

function isTransparentToolWrapper(
  node: ts.Node
): node is ts.ParenthesizedExpression | ts.NonNullExpression | ts.AsExpression | ts.SatisfiesExpression {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

type MemberAccessNode = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isMemberAccess(node: ts.Node): node is MemberAccessNode {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

function memberSegment(node: MemberAccessNode): string | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return ts.isIdentifier(node.name) ? node.name.text : undefined;
  }
  let arg = node.argumentExpression;
  while (isTransparentToolWrapper(arg)) arg = arg.expression;
  return ts.isStringLiteralLike(arg) ? arg.text : undefined;
}

function extractTypeScriptToolReferences(sourceFile: ts.SourceFile): readonly string[] {
  const references = new Set<string>();
  const toolPath = (node: ts.Expression): string[] | undefined => {
    let current: ts.Expression = node;
    while (isTransparentToolWrapper(current)) current = current.expression;
    if (ts.isIdentifier(current)) return current.text === "tools" ? [] : undefined;
    if (!isMemberAccess(current)) return undefined;
    const segment = memberSegment(current);
    if (!segment) return undefined;
    const parent = toolPath(current.expression);
    return parent && [...parent, segment];
  };
  const isContinuedMemberAccess = (node: MemberAccessNode): boolean => {
    let current: ts.Node = node;
    while (current.parent && isTransparentToolWrapper(current.parent) && current.parent.expression === current) {
      current = current.parent;
    }
    return Boolean(current.parent && isMemberAccess(current.parent) && current.parent.expression === current);
  };
  const visit = (node: ts.Node) => {
    if (isMemberAccess(node) && !isContinuedMemberAccess(node)) {
      const path = toolPath(node);
      if (path?.length) references.add(path.join("."));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...references];
}

function nodeLocation(sourceFile: ts.SourceFile, node: ts.Node): AgentScriptError["location"] {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const line = position.line + 1 - WRAPPER_LINE_OFFSET;
  return line >= 1 ? { source: "execute.code", line, column: position.character + 1 } : { source: "execute.code" };
}

function validateErasableTypeScriptAst(sourceFile: ts.SourceFile): AgentScriptError | undefined {
  let error: AgentScriptError | undefined;
  const reject = (node: ts.Node, message: string) => {
    error ??= {
      code: "SCRIPT_UNSUPPORTED",
      phase: "check",
      message,
      location: nodeLocation(sourceFile, node)
    };
  };
  const visit = (node: ts.Node) => {
    if (error) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      reject(node, "Agent Script cannot use dynamic import");
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") {
      reject(node, "Agent Script cannot use eval");
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      reject(
        node,
        "Agent Script only supports erasable TypeScript syntax; enum is not supported (use a const object with `as const` instead)"
      );
      return;
    }
    if (ts.isModuleDeclaration(node)) {
      reject(node, "Agent Script only supports erasable TypeScript syntax; namespace/module is not supported");
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      reject(node, "Agent Script only supports erasable TypeScript syntax; import = is not supported");
      return;
    }
    if (ts.isExportAssignment(node)) {
      reject(node, "Agent Script only supports erasable TypeScript syntax; export = is not supported");
      return;
    }
    if (ts.isDecorator(node)) {
      reject(node, "Agent Script only supports erasable TypeScript syntax; decorators are not supported");
      return;
    }
    if (ts.isTypeAssertionExpression(node)) {
      reject(
        node,
        "Agent Script only supports erasable TypeScript syntax; angle-bracket type assertions (<Type>expr) are not supported (use `expr as Type` instead)"
      );
      return;
    }
    if (ts.isAutoAccessorPropertyDeclaration(node)) {
      reject(node, "Agent Script only supports erasable TypeScript syntax; auto-accessor properties are not supported");
      return;
    }
    if (ts.isArrowFunction(node)) {
      if (node.typeParameters) {
        const openParen = node.getChildren(sourceFile).find((child) => child.kind === ts.SyntaxKind.OpenParenToken);
        if (
          openParen &&
          LINE_TERMINATOR_RE.test(sourceFile.text.slice(node.getStart(sourceFile), openParen.getStart(sourceFile)))
        ) {
          reject(
            node,
            "Agent Script cannot safely erase multiline generic type parameters on an arrow function; keep `<T>` on the same line as `(` or use a function declaration"
          );
          return;
        }
      }
      if (node.type) {
        const closeParen = node
          .getChildren(sourceFile)
          .find(
            (child) =>
              child.kind === ts.SyntaxKind.CloseParenToken &&
              child.end <= node.equalsGreaterThanToken.getStart(sourceFile)
          );
        if (
          closeParen &&
          LINE_TERMINATOR_RE.test(
            sourceFile.text.slice(closeParen.end, node.equalsGreaterThanToken.getStart(sourceFile))
          )
        ) {
          reject(
            node,
            "Agent Script cannot safely erase a multiline return type annotation before `=>`; keep the return type on the same line as `)` and `=>` or use a function declaration"
          );
          return;
        }
      }
    }
    if (
      ts.isParameter(node) &&
      ts.isConstructorDeclaration(node.parent) &&
      ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some((modifier) => PARAMETER_PROPERTY_MODIFIER_KINDS.has(modifier.kind))
    ) {
      reject(
        node,
        "Agent Script only supports erasable TypeScript syntax; constructor parameter properties are not supported"
      );
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return error;
}

type ErasureSpan = {
  start: number;
  end: number;
  /** Place a leading semicolon when erasing whole statements/class elements to prevent ASI concatenation. */
  semicolon?: boolean;
};

/**
 * Strips erasable TypeScript syntax while preserving exact byte length and 1:1
 * line/column coordinates for every remaining runtime token.
 */
function eraseTypeScriptSyntax(source: string, sourceFile: ts.SourceFile): string {
  const spans: ErasureSpan[] = [];
  // Track end positions of statements / class fields that rely on ASI (no trailing ';').
  // If an erasure span removes the trailing tokens of such a statement (e.g. `as T`,
  // `satisfies T`, `!`, type args, or `: Type`), inserting `;` at the start of that
  // trailing span preserves the exact statement boundary so a following `(`, `[`, `` ` ``
  // or unary operator on the next line cannot merge into a call or expression.
  const asiStatementEnds = new Set<number>();
  const erase = (start: number, end: number, semicolon = false) => {
    if (end > start) spans.push({ start, end, semicolon });
  };
  const eraseNode = (node: ts.Node, semicolon = false) => erase(node.getStart(sourceFile), node.end, semicolon);

  const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
    ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((m) => m.kind === kind));

  const eraseModifiers = (node: ts.Node) => {
    if (!ts.canHaveModifiers(node)) return;
    for (const modifier of ts.getModifiers(node) ?? []) {
      if (ERASED_MODIFIER_KINDS.has(modifier.kind)) eraseNode(modifier);
    }
  };

  const eraseColonType = (node: ts.Node, typeNode: ts.TypeNode | undefined) => {
    if (!typeNode) return;
    const typeStart = typeNode.getStart(sourceFile);
    let colon: ts.Node | undefined;
    for (const child of node.getChildren(sourceFile)) {
      if (child.kind === ts.SyntaxKind.ColonToken && child.end <= typeStart) colon = child;
    }
    if (colon) erase(colon.getStart(sourceFile), typeNode.end);
    else erase(typeStart, typeNode.end);
  };

  const eraseAngleList = (node: ts.Node, list: ts.NodeArray<ts.Node> | undefined) => {
    if (!list) return;
    const children = node.getChildren(sourceFile);
    const listIndex = children.findIndex((child) => child.pos === list.pos && child.end === list.end);
    if (listIndex === -1) return;
    let lt: ts.Node | undefined;
    for (let i = listIndex - 1; i >= 0; i--) {
      if (children[i].kind === ts.SyntaxKind.LessThanToken) {
        lt = children[i];
        break;
      }
    }
    let gt: ts.Node | undefined;
    for (let i = listIndex + 1; i < children.length; i++) {
      if (children[i].kind === ts.SyntaxKind.GreaterThanToken) {
        gt = children[i];
        break;
      }
    }
    if (lt && gt) erase(lt.getStart(sourceFile), gt.end);
  };

  const eraseTrailingCommaInList = (parent: ts.Node, item: ts.Node) => {
    for (const child of parent.getChildren(sourceFile)) {
      if (child.kind !== ts.SyntaxKind.SyntaxList) continue;
      const listChildren = child.getChildren(sourceFile);
      const idx = listChildren.indexOf(item);
      if (idx === -1) continue;
      const next = listChildren[idx + 1];
      if (next && next.kind === ts.SyntaxKind.CommaToken) eraseNode(next);
      return;
    }
  };

  const visit = (node: ts.Node) => {
    if (
      (ts.isVariableStatement(node) ||
        ts.isExpressionStatement(node) ||
        ts.isReturnStatement(node) ||
        ts.isThrowStatement(node) ||
        ts.isPropertyDeclaration(node)) &&
      source[node.end - 1] !== ";"
    ) {
      asiStatementEnds.add(node.end);
    }
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isIndexSignatureDeclaration(node)) {
      eraseNode(node, true);
      return;
    }
    if (
      (ts.isVariableStatement(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      hasModifier(node, ts.SyntaxKind.DeclareKeyword)
    ) {
      eraseNode(node, true);
      return;
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
      !node.body
    ) {
      eraseNode(node, true);
      return;
    }
    if (ts.isPropertyDeclaration(node)) {
      if (hasModifier(node, ts.SyntaxKind.DeclareKeyword) || hasModifier(node, ts.SyntaxKind.AbstractKeyword)) {
        eraseNode(node, true);
        return;
      }
      eraseModifiers(node);
      if (node.questionToken) eraseNode(node.questionToken);
      if (node.exclamationToken) eraseNode(node.exclamationToken);
      eraseColonType(node, node.type);
      if (ts.isComputedPropertyName(node.name)) visit(node.name);
      if (node.initializer) visit(node.initializer);
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      if (node.exclamationToken) eraseNode(node.exclamationToken);
      eraseColonType(node, node.type);
      visit(node.name);
      if (node.initializer) visit(node.initializer);
      return;
    }
    if (ts.isParameter(node)) {
      if (ts.isIdentifier(node.name) && node.name.text === "this") {
        eraseNode(node);
        eraseTrailingCommaInList(node.parent, node);
        return;
      }
      eraseModifiers(node);
      if (node.questionToken) eraseNode(node.questionToken);
      eraseColonType(node, node.type);
      visit(node.name);
      if (node.initializer) visit(node.initializer);
      return;
    }
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      eraseModifiers(node);
      if (ts.isMethodDeclaration(node) && node.questionToken) eraseNode(node.questionToken);
      if ("typeParameters" in node) eraseAngleList(node, node.typeParameters);
      if ("type" in node) eraseColonType(node, node.type);
      if ("name" in node && node.name && ts.isComputedPropertyName(node.name)) visit(node.name);
      for (const param of node.parameters) visit(param);
      if (node.body) visit(node.body);
      return;
    }
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      eraseModifiers(node);
      eraseAngleList(node, node.typeParameters);
      for (const clause of node.heritageClauses ?? []) {
        if (clause.token === ts.SyntaxKind.ImplementsKeyword) eraseNode(clause);
        else visit(clause);
      }
      for (const member of node.members) visit(member);
      return;
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
      erase(node.expression.end, node.end);
      visit(node.expression);
      return;
    }
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isExpressionWithTypeArguments(node)
    ) {
      eraseAngleList(node, node.typeArguments);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  if (!spans.length) return source;

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: ErasureSpan[] = [];
  for (const span of spans) {
    const prev = merged.at(-1);
    if (!prev || span.start >= prev.end) {
      merged.push({ ...span });
    } else {
      if (span.end > prev.end) prev.end = span.end;
      if (span.semicolon) prev.semicolon = true;
    }
  }
  for (const span of merged) {
    if (asiStatementEnds.has(span.end)) span.semicolon = true;
  }

  const out: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) out.push(source.slice(cursor, span.start));
    const slice = source.slice(span.start, span.end);
    let blanked = slice.replace(NON_LINE_TERMINATOR_RE, " ");
    if (span.semicolon) {
      const firstNonTerminator = blanked.search(NON_LINE_TERMINATOR_RE);
      if (firstNonTerminator !== -1) {
        blanked = `${blanked.slice(0, firstNonTerminator)};${blanked.slice(firstNonTerminator + 1)}`;
      }
    }
    out.push(blanked);
    cursor = span.end;
  }
  if (cursor < source.length) out.push(source.slice(cursor));
  return out.join("");
}

/** Explain actual compiler evidence without weakening checks or inventing API names. */
function repairContext(diagnostic: ts.Diagnostic, checker: ts.TypeChecker): Record<string, AgentValue> {
  if (!diagnostic.file || diagnostic.start === undefined) return {};
  if (
    ![2322, 2345, 2339, 2551, 2353, 2561, 2769, 18046, 18047, 18048, 18049, 2531, 2532, 2533].includes(diagnostic.code)
  )
    return {};
  let node: ts.Node = diagnostic.file;
  const position = diagnostic.start;
  const descend = (parent: ts.Node) => {
    ts.forEachChild(parent, (child) => {
      if (child.getStart(diagnostic.file) <= position && child.end > position) {
        node = child;
        descend(child);
      }
    });
  };
  descend(node);
  const typeText = (type: ts.Type) => checker.typeToString(type, node, ts.TypeFormatFlags.InTypeAlias).slice(0, 400);
  if (diagnostic.code === 2339 || diagnostic.code === 2551) {
    let receiverNode: ts.Node | undefined;
    if (ts.isPropertyAccessExpression(node.parent)) {
      receiverNode = node.parent.expression;
    } else if (ts.isBindingElement(node.parent) && ts.isObjectBindingPattern(node.parent.parent)) {
      receiverNode = node.parent.parent;
    }
    if (receiverNode) {
      const receiverType = checker.getTypeAtLocation(receiverNode);
      const properties = checker.getPropertiesOfType(receiverType);
      const accessedName = ts.isPropertyAccessExpression(node.parent)
        ? node.parent.name.text
        : ts.isBindingElement(node.parent)
          ? node.parent.propertyName
            ? ts.isIdentifier(node.parent.propertyName) || ts.isStringLiteral(node.parent.propertyName)
              ? node.parent.propertyName.text
              : undefined
            : ts.isIdentifier(node.parent.name)
              ? node.parent.name.text
              : undefined
          : undefined;
      const isUnionWithNonMatchingMembers =
        receiverType.isUnion() &&
        (properties.length === 0 ||
          receiverType.types.some((m) =>
            Boolean(
              m.flags &
                (ts.TypeFlags.StringLike |
                  ts.TypeFlags.NumberLike |
                  ts.TypeFlags.BooleanLike |
                  ts.TypeFlags.Null |
                  ts.TypeFlags.Undefined)
            )
          ) ||
          (accessedName !== undefined &&
            receiverType.types.some((m) => Boolean(checker.getPropertyOfType(m, accessedName)))));
      if (isUnionWithNonMatchingMembers) {
        const memberProps: ts.Symbol[] = [];
        const seen = new Set<string>();
        const discriminantHints: string[] = [];
        let hasRefMember = false;
        let hasArrayMember = false;
        for (const member of receiverType.types) {
          if (member.flags & PRIMITIVE_TYPE_FLAGS) continue;
          if (checker.isArrayType(member)) {
            hasArrayMember = true;
            continue;
          }
          if (checker.getPropertyOfType(member, "$ref")) hasRefMember = true;
          if (accessedName && checker.getPropertyOfType(member, accessedName)) {
            for (const discKey of ["kind", "type", "status"] as const) {
              const discSym = checker.getPropertyOfType(member, discKey);
              if (!discSym) continue;
              const discType = checker.getTypeOfSymbolAtLocation(discSym, receiverNode);
              if (discType.isStringLiteral()) {
                discriminantHints.push(`${discKey} === ${JSON.stringify(discType.value)}`);
                break;
              }
            }
          }
          for (const prop of checker.getPropertiesOfType(member)) {
            if (!seen.has(prop.name)) {
              seen.add(prop.name);
              memberProps.push(prop);
            }
          }
        }
        const uniqueDiscs = [...new Set(discriminantHints)];
        const hint = uniqueDiscs.length
          ? `Receiver is a discriminated union. Narrow it first with ${uniqueDiscs.map((d) => `v.${d}`).join(" or ")} before accessing '${accessedName}'.`
          : hasRefMember
            ? `Receiver is a union including primitives${hasArrayMember ? ", arrays" : ""} and {$ref} asset refs. Narrow it first with typeof v === "object" && v !== null && !Array.isArray(v) && !("$ref" in v)${accessedName ? ` (or "${accessedName}" in v)` : ""} before reading properties.`
            : 'Receiver is a union type (e.g. primitive | record | array). Narrow it first with typeof v === "object" && v !== null && !Array.isArray(v) (and key/discriminant checks like "prop" in v) before reading properties.';
        return {
          receiver: receiverNode.getText().slice(0, 300),
          receiverType: typeText(receiverType),
          ...(memberProps.length
            ? {
                availableProperties: memberProps.slice(0, 16).map((property) => ({
                  name: property.name,
                  type: typeText(checker.getTypeOfSymbolAtLocation(property, receiverNode!))
                })),
                totalProperties: memberProps.length
              }
            : { availableProperties: [], totalProperties: 0 }),
          hint
        };
      }
      const isEmptyGenericObject =
        properties.length === 0 &&
        Boolean(receiverType.flags & (ts.TypeFlags.NonPrimitive | ts.TypeFlags.Object)) &&
        !checker.isArrayType(receiverType);
      return {
        receiver: receiverNode.getText().slice(0, 300),
        receiverType: typeText(receiverType),
        availableProperties: properties.slice(0, 20).map((property) => ({
          name: property.name,
          type: typeText(checker.getTypeOfSymbolAtLocation(property, receiverNode!))
        })),
        totalProperties: properties.length,
        ...(isEmptyGenericObject
          ? {
              hint: 'Receiver is typed as a generic object without known properties (often after narrowing unknown). Narrow with property checks ("prop" in v) or assert its shape (e.g. v as Record<string, any> or a typed interface) before accessing properties.'
            }
          : {})
      };
    }
  }
  if (diagnostic.code === 2353 || diagnostic.code === 2561) {
    let literal: ts.Node | undefined = node;
    while (literal && !ts.isObjectLiteralExpression(literal)) literal = literal.parent;
    if (!literal || !ts.isObjectLiteralExpression(literal)) return {};
    const expected = checker.getContextualType(literal);
    if (!expected) return {};
    const seen = new Set<string>();
    const propertySymbols: ts.Symbol[] = [];
    const members = expected.isUnion() ? expected.types : [expected];
    for (const member of members) {
      if (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
      for (const property of checker.getPropertiesOfType(member)) {
        if (!seen.has(property.name)) {
          seen.add(property.name);
          propertySymbols.push(property);
        }
      }
    }
    return {
      invalidProperty: node.getText().slice(0, 100),
      allowedProperties: propertySymbols.slice(0, 16).map((property) => ({
        name: property.name,
        optional: Boolean(property.flags & ts.SymbolFlags.Optional),
        type: typeText(checker.getTypeOfSymbolAtLocation(property, literal))
      })),
      totalProperties: propertySymbols.length
    };
  }
  if (diagnostic.code === 2769) {
    let call: ts.Node | undefined = node;
    while (call && !ts.isCallExpression(call)) call = call.parent;
    if (!call || !ts.isCallExpression(call)) return {};
    const signatures = checker.getSignaturesOfType(checker.getTypeAtLocation(call.expression), ts.SignatureKind.Call);
    return {
      callee: call.expression.getText().slice(0, 200),
      overloads: signatures
        .slice(0, 4)
        .map((signature) => checker.signatureToString(signature, call, ts.TypeFormatFlags.InTypeAlias).slice(0, 300)),
      totalOverloads: signatures.length
    };
  }
  if (diagnostic.code === 18046)
    return {
      hint: 'Value is typed as unknown. Narrow it first (e.g. kind === "structured" && typeof data === "object" && data !== null) or assert its shape (e.g. data as Record<string, any> or a typed interface) before accessing properties.'
    };
  if ([18047, 18048, 18049, 2531, 2532, 2533].includes(diagnostic.code))
    return {
      hint: "Check this value for null/undefined in the callback where it is used. Filtering another array does not necessarily narrow an object's nullable properties."
    };
  // An object-property diagnostic points at its name; its initializer has the contextual API type.
  const value = ts.isPropertyAssignment(node.parent) && node.parent.name === node ? node.parent.initializer : node;
  if (!ts.isExpression(value)) return {};
  const expected = checker.getContextualType(value);
  if (!expected) return {};
  const actual = checker.getTypeAtLocation(value);
  const literalType = checker.isArrayType(expected) ? (expected.getNumberIndexType() ?? expected) : expected;
  const isStringLiteralUnion = (type: ts.Type) =>
    type.isUnion() && type.types.every((member) => Boolean(member.flags & ts.TypeFlags.StringLiteral));
  const isStringLiteralOrUnion = (type: ts.Type) =>
    Boolean(type.flags & ts.TypeFlags.StringLiteral) || isStringLiteralUnion(type);
  const literalUnion = isStringLiteralUnion(literalType);
  const hasWidenedStringLiteralProperty = (
    expectedType: ts.Type,
    actualType: ts.Type,
    depth = 0,
    seen = new Set<string>(),
    budget = { remaining: 64 }
  ): boolean => {
    if (depth > 4 || budget.remaining <= 0) return false;
    budget.remaining--;
    const exp = checker.getNonNullableType(expectedType);
    const act = checker.getNonNullableType(actualType);
    if (exp.isUnion()) {
      return exp.types.some((member) => hasWidenedStringLiteralProperty(member, act, depth, seen, budget));
    }
    if (act.isUnion()) {
      return act.types.some((member) => hasWidenedStringLiteralProperty(exp, member, depth, seen, budget));
    }
    if (checker.isArrayType(exp) && checker.isArrayType(act)) {
      const expEl = exp.getNumberIndexType();
      const actEl = act.getNumberIndexType();
      return Boolean(expEl && actEl && hasWidenedStringLiteralProperty(expEl, actEl, depth + 1, seen, budget));
    }
    if (exp.flags & PRIMITIVE_TYPE_FLAGS || act.flags & PRIMITIVE_TYPE_FLAGS) return false;
    const key = `${typeText(exp)}::${typeText(act)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    for (const expectedProp of checker.getPropertiesOfType(exp)) {
      if (budget.remaining <= 0) return false;
      const actualProp = checker.getPropertyOfType(act, expectedProp.name);
      if (!actualProp) continue;
      const expectedPropType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(expectedProp, value));
      const actualPropType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(actualProp, value));
      if (isStringLiteralOrUnion(expectedPropType) && Boolean(actualPropType.flags & ts.TypeFlags.String)) {
        return true;
      }
      if (hasWidenedStringLiteralProperty(expectedPropType, actualPropType, depth + 1, seen, budget)) {
        return true;
      }
    }
    return false;
  };
  const widenedObjectLiteralProperty = !literalUnion && hasWidenedStringLiteralProperty(expected, actual);
  const nonNullableExpected = checker.getNonNullableType(expected);
  const isTupleMismatch =
    checker.isTupleType(nonNullableExpected) && checker.isArrayType(actual) && !checker.isTupleType(actual);
  const expectedObjProps =
    !literalUnion &&
    !isTupleMismatch &&
    !checker.isArrayType(nonNullableExpected) &&
    !(nonNullableExpected.flags & PRIMITIVE_TYPE_FLAGS)
      ? checker.getPropertiesOfType(nonNullableExpected)
      : [];
  return {
    actualType: typeText(actual),
    expectedType: typeText(expected),
    ...(expectedObjProps.length
      ? {
          expectedProperties: expectedObjProps.slice(0, 16).map((property) => ({
            name: property.name,
            optional: Boolean(property.flags & ts.SymbolFlags.Optional),
            type: typeText(checker.getTypeOfSymbolAtLocation(property, value))
          })),
          totalExpectedProperties: expectedObjProps.length
        }
      : {}),
    ...(isTupleMismatch
      ? {
          hint: `Array variables widen to ${typeText(actual)}. Pass a fixed-length tuple literal matching ${typeText(nonNullableExpected)} directly inline, add a type annotation (e.g. const v: ${typeText(nonNullableExpected)} = ...), or use \`as const\`.`
        }
      : literalUnion
        ? {
            hint: "Use one of the declared string literals. If a variable or array widened to string, annotate its type with the declared literal union or use `as const`."
          }
        : widenedObjectLiteralProperty
          ? {
              hint: "String properties in object variables widen to string and fail literal union checks. Reuse returned item.ref objects directly, inline the literal object in the API call, add a type annotation, or use `as const`."
            }
          : {})
  };
}
