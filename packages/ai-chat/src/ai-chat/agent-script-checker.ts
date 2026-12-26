import { decode, encode } from "@jridgewell/sourcemap-codec";
import { analyzeAgentScript, CHECK_WRAPPER_LINES } from "./agent-script-syntax";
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
  sourceMap: true,
  removeComments: true,
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strictNullChecks: true,
  noImplicitAny: true,
  skipLibCheck: true,
  types: [],
  noLib: true
};

const PARAMETER_PROPERTY_MODIFIER_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword,
  ts.SyntaxKind.OverrideKeyword
]);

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

/** Checks JS or compiles TypeScript in the dedicated checker Worker. */
export class AgentJavaScriptChecker {
  private files = new Map<string, { source: string; version: number }>();
  private nextFileVersion = 0;
  private projectVersion = 0;
  private readonly documentRegistry = ts.createDocumentRegistry(true);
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
    return ts.createLanguageService(host, this.documentRegistry);
  }

  private getTypeScriptService(): ts.LanguageService {
    return (this.tsService ??= this.createLanguageService(TS_COMPILER_OPTIONS, EXECUTE_JS_FILE));
  }

  private syncDeclarations(declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[]): void {
    const next = new Map(declarations.map((module) => [`/api/${module.id}`, module.source]));
    for (const name of this.files.keys()) {
      if (name.startsWith("/api/") && !next.has(name)) {
        this.files.delete(name);
        this.projectVersion++;
      }
    }
    for (const [name, text] of next) this.updateFile(name, text);
  }

  /** Pre-parses `lib.es2023.d.ts` and API declarations into the shared DocumentRegistry during LLM/ASR wait time. */
  warmup(declarations: readonly Pick<AgentApiDeclarationModule, "id" | "source">[]): void {
    this.syncDeclarations(declarations);
    this.updateFile(EXECUTE_JS_FILE, `${WRAPPER_PREFIX}return;${WRAPPER_SUFFIX}`);
    this.jsService.getProgram();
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
    this.syncDeclarations(declarations);
    const executeFileName = useJavaScriptMode ? EXECUTE_JS_FILE : EXECUTE_TS_FILE;
    this.updateFile(executeFileName, WRAPPER_PREFIX + source + WRAPPER_SUFFIX);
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
    ].filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    if (!diagnostics.length) {
      if (useJavaScriptMode) return { executableSource: source };
      return emitExecuteBody(program, sourceFile);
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
              line: position.line + 1 - (diagnostic.file?.fileName === executeFileName ? CHECK_WRAPPER_LINES : 0),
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

  private updateFile(name: string, source: string): void {
    if (this.files.get(name)?.source === source) return;
    this.files.set(name, { source, version: ++this.nextFileVersion });
    this.projectVersion++;
  }

  dispose(): void {
    this.jsService.dispose();
    this.tsService?.dispose();
    this.tsService = undefined;
    this.files.clear();
  }
}

function nodeLocation(sourceFile: ts.SourceFile, node: ts.Node): AgentScriptError["location"] {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const line = position.line + 1 - CHECK_WRAPPER_LINES;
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

/** Emit the checked tree, including TS statement boundaries, with original source ranges intact. */
function emitExecuteBody(program: ts.Program, file: ts.SourceFile): AgentScriptCheckResult {
  let unwrapped = false;
  // Transform TypeScript in its checked async-function context. At print time the
  // runtime supplies AsyncFunction, so only the compiler's JS body is needed.
  const bodyOnly: ts.TransformerFactory<ts.SourceFile> = (context) => (source) => {
    const [wrapper] = source.statements;
    const expression = wrapper && ts.isExpressionStatement(wrapper) && wrapper.expression;
    const fn = expression && ts.isParenthesizedExpression(expression) && expression.expression;
    // The synthetic closing brace is followed by ");". Reject input outside that body.
    if (
      file.statements.length !== 1 ||
      source.statements.length !== 1 ||
      !fn ||
      !ts.isFunctionExpression(fn) ||
      fn.body.end !== file.end - 2
    )
      return source;
    unwrapped = true;
    return context.factory.updateSourceFile(source, fn.body.statements);
  };
  let executableSource: string | undefined;
  let executableSourceMap: string | undefined;
  program.emit(
    file,
    (name, text) => {
      if (name.endsWith(".js.map")) {
        // This compiler alone adds a wrapper. Publish a map to the submitted body.
        const map = JSON.parse(text);
        const lines = decode(map.mappings);
        for (const segments of lines) {
          for (const [i, segment] of segments.entries()) {
            if (segment.length === 1) continue;
            if (segment[2] < CHECK_WRAPPER_LINES) segments[i] = [segment[0]];
            else segment[2] -= CHECK_WRAPPER_LINES;
          }
        }
        map.mappings = encode(lines);
        map.sources = ["execute.code"];
        executableSourceMap = JSON.stringify(map);
      }
      if (name.endsWith(".js")) executableSource = text.replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/, "");
    },
    undefined,
    false,
    { after: [bodyOnly] }
  );
  if (!unwrapped) {
    return { error: { code: "SCRIPT_SYNTAX_ERROR", phase: "check", message: "Expected an async function body" } };
  }
  if (executableSource === undefined || executableSourceMap === undefined) {
    return {
      error: {
        code: "SCRIPT_CHECK_UNAVAILABLE",
        phase: "check",
        message: "TypeScript did not emit the execute script and source map"
      }
    };
  }
  const { error } = analyzeAgentScript(executableSource);
  return error ? { error: { ...error, phase: "check" } } : { executableSource, executableSourceMap };
}

/** Explain actual compiler evidence without weakening checks or inventing API names. */
function repairContext(diagnostic: ts.Diagnostic, checker: ts.TypeChecker): Record<string, AgentValue> {
  if (!diagnostic.file || diagnostic.start === undefined) return {};
  if (
    ![2322, 2345, 2339, 2551, 2353, 2561, 2769, 7006, 18046, 18047, 18048, 18049, 2531, 2532, 2533].includes(
      diagnostic.code
    )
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
        let hasPrimitiveMember = false;
        let hasIndexSignatureObject = false;
        let hasTaggedObjectMember = false;
        let hasArrayMember = false;
        for (const member of receiverType.types) {
          if (member.flags & PRIMITIVE_TYPE_FLAGS) {
            hasPrimitiveMember = true;
            continue;
          }
          if (checker.isArrayType(member)) {
            hasArrayMember = true;
            continue;
          }
          if (member.getStringIndexType() !== undefined) hasIndexSignatureObject = true;
          if (checker.getPropertiesOfType(member).some((prop) => prop.name.startsWith("$")))
            hasTaggedObjectMember = true;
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
        const propLiteral = accessedName ? JSON.stringify(accessedName) : '"prop"';
        const unionParts = [
          ...(hasPrimitiveMember ? ["primitives"] : []),
          ...(hasArrayMember ? ["arrays"] : []),
          ...(hasTaggedObjectMember ? ["$-tagged ref/special objects"] : []),
          "record values"
        ];
        const unionSummary =
          unionParts.length <= 2
            ? unionParts.join(" and ")
            : `${unionParts.slice(0, -1).join(", ")}, and ${unionParts.at(-1)}`;
        const hint = uniqueDiscs.length
          ? `Receiver is a discriminated union. Narrow it first with ${uniqueDiscs.map((d) => `v.${d}`).join(" or ")} before accessing '${accessedName}'.`
          : hasIndexSignatureObject
            ? `Receiver is a union of ${unionSummary}. Narrow it with typeof v === "object" && v !== null && !Array.isArray(v) && ${propLiteral} in v before reading properties.`
            : `Receiver is a union type. Narrow it first with typeof v === "object" && v !== null${hasArrayMember ? " && !Array.isArray(v)" : ""} && ${propLiteral} in v before reading properties.`;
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
              hint: 'Check that the property exists (e.g. "prop" in v) or assert the known shape.'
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
  if (diagnostic.code === 7006)
    return {
      hint: "TypeScript syntax in this script enables noImplicitAny. Annotate this parameter (e.g. (x: any) => ...) or omit TypeScript-only annotations to stay in plain JS mode."
    };
  if (diagnostic.code === 18046)
    return {
      hint: "Narrow the unknown value or assert its known shape before accessing properties."
    };
  if ([18047, 18048, 18049, 2531, 2532, 2533].includes(diagnostic.code)) {
    const diagEnd = position + (diagnostic.length ?? 0);
    let targetNode: ts.Node = node;
    while (
      targetNode.parent &&
      targetNode.parent.getStart(diagnostic.file) === position &&
      targetNode.parent.end <= diagEnd
    ) {
      targetNode = targetNode.parent;
    }
    const expression = targetNode.getText().slice(0, 200);
    const actualType = typeText(checker.getTypeAtLocation(targetNode));
    let insideCallback = false;
    for (let cur: ts.Node | undefined = targetNode.parent; cur; cur = cur.parent) {
      if ((ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) && cur.parent && ts.isCallExpression(cur.parent)) {
        insideCallback = true;
        break;
      }
    }
    return {
      expression,
      actualType,
      hint: insideCallback
        ? `Check '${expression}' for null/undefined inside this callback (e.g. if (x != null), x?.prop, or x ?? fallback). Filtering an array does not narrow nullable properties inside later callbacks.`
        : `Guard '${expression}' against null/undefined in the same scope before reading it (e.g. if (x != null), x?.prop, or x ?? fallback).`
    };
  }
  // An object-property diagnostic points at its name; its initializer has the contextual API type.
  const value = ts.isPropertyAssignment(node.parent) && node.parent.name === node ? node.parent.initializer : node;
  if (!ts.isExpression(value)) return {};
  const expected = checker.getContextualType(value);
  if (!expected) return {};
  const actual = checker.getTypeAtLocation(value);
  const literalType = checker.isArrayType(expected) ? (expected.getNumberIndexType() ?? expected) : expected;
  const isStringLiteralUnion = (type: ts.Type) =>
    type.isUnion() && type.types.every((member) => Boolean(member.flags & ts.TypeFlags.StringLiteral));
  const literalUnion = isStringLiteralUnion(literalType);
  let widenedObjectLiteralProperty = false;
  if (!literalUnion) {
    for (const expectedProp of checker.getPropertiesOfType(expected)) {
      const expectedPropType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(expectedProp, value));
      if (!isStringLiteralUnion(expectedPropType)) continue;
      const actualProp = checker.getPropertyOfType(actual, expectedProp.name);
      if (actualProp && checker.getTypeOfSymbolAtLocation(actualProp, value).flags & ts.TypeFlags.String) {
        widenedObjectLiteralProperty = true;
        break;
      }
    }
  }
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
          hint: `Array variables widen to ${typeText(actual)}. Pass a fixed-length tuple literal matching ${typeText(nonNullableExpected)} directly inline or annotate the variable (e.g. const v: ${typeText(nonNullableExpected)} = ...).`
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
