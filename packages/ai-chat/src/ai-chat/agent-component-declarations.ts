import * as ts from "typescript";
import { agentTypecheckLibraries } from "../script-checking/typecheck-libraries";

export interface ComponentDeclarationQuery {
  source: string;
  dependencies: readonly string[];
  /** A scan cutoff, missing import or unexpanded barrel prevents exact projection. */
  incomplete?: boolean;
  components: readonly string[];
  methods: readonly string[];
}

export interface ComponentMethodProjection {
  header: string;
  members: string;
  dependencies: Map<string, string>;
}

/** Plain structured-clone data. The AST and the type checker stay in the checker Worker. */
export interface ComponentDeclarations {
  components: string[];
  commands: Set<string>;
  summary?: string;
  methods: Map<string, ComponentMethodProjection | null>;
}

// Bind only the immutable lookup snapshot. This also works before warmup or after a VFS overlay
// and never replaces the active script checker's declarations with a partial project.
function declarationProgram(sources: readonly string[]): ts.Program {
  const files = new Map(
    sources.map((text, i) => {
      const name = `/${i}.d.ts`;
      return [name, ts.createSourceFile(name, text, ts.ScriptTarget.ES2023, true)];
    })
  );
  return ts.createProgram(
    [...files.keys()],
    { noLib: true, noResolve: true, types: [] },
    {
      getSourceFile: (name) => files.get(name),
      fileExists: (name) => files.has(name),
      readFile: (name) => files.get(name)?.text,
      getDefaultLibFileName: () => "",
      writeFile() {},
      getCurrentDirectory: () => "/",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n"
    }
  );
}

// Lookup programs deliberately omit the standard libraries. Discover their global symbols once
// from the same declarations as execute, so missing application types cannot masquerade as builtins.
let libraryGlobals: Set<string> | undefined;
function isLibraryGlobal(name: string) {
  if (!libraryGlobals) {
    const program = declarationProgram(["", ...Object.values(agentTypecheckLibraries)]);
    const globals = program
      .getTypeChecker()
      .getSymbolsInScope(program.getSourceFile("/0.d.ts")!, ts.SymbolFlags.Type | ts.SymbolFlags.Value);
    libraryGlobals = new Set(globals.map((symbol) => symbol.name));
  }
  return libraryGlobals.has(name);
}

function key(name: ts.Node | undefined): string | undefined {
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

function members(node: ts.InterfaceDeclaration) {
  const entries = new Map<string, ts.TypeElement>();
  for (const member of node.members) {
    const name = key(member.name);
    if (!name || entries.has(name)) return;
    entries.set(name, member);
  }
  return entries;
}

function typeName(node?: ts.TypeNode): string | undefined {
  return node && ts.isTypeReferenceNode(node) ? key(node.typeName) : undefined;
}

/** Read the declared component-to-proxy association. Some hosts use query overloads instead of a registry. */
function proxyTypes(file: ts.SourceFile): Map<string, string> {
  const proxies = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "RegisteredComponentEditors") {
      for (const member of node.members) {
        const type = key(member.name);
        const proxy = ts.isPropertySignature(member) && typeName(member.type);
        if (type) proxies.set(type, proxy || type + "Editor");
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === "query") {
      const input = node.parameters[0]?.type;
      const output = node.type && ts.isTypeReferenceNode(node.type) && node.type.typeArguments?.[0];
      if (!input || !ts.isTypeLiteralNode(input)) return;
      const type = input.members.find((m) => key(m.name) === "type");
      if (!type || !ts.isPropertySignature(type) || !type.type || !ts.isLiteralTypeNode(type.type)) return;
      const label = key(type.type.literal);
      if (!label) return;
      const items = output && ts.isTypeLiteralNode(output) && output.members.find((m) => key(m.name) === "items");
      const value = items && ts.isPropertySignature(items) && items.type;
      const proxy = value && ts.isArrayTypeNode(value) && typeName(value.elementType);
      if (proxy) proxies.set(label, proxy);
      else if (!proxies.has(label)) proxies.set(label, label + "Editor");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return proxies;
}

function okFlag(type: ts.TypeNode | undefined) {
  if (!type || !ts.isTypeLiteralNode(type)) return;
  const prop = type.members.find((member) => key(member.name) === "ok");
  if (prop && ts.isPropertySignature(prop) && !prop.questionToken && prop.type && ts.isLiteralTypeNode(prop.type))
    return prop.type.literal.kind;
}

// The result alias is shared by the header and every projected DTO. Dropping a branch is
// sound only when every bound use in the module filters that branch out with the built-in Extract.
function successBranch(checker: ts.TypeChecker, result: ts.Statement | undefined): ts.TypeNode | undefined {
  if (
    !result ||
    !ts.isTypeAliasDeclaration(result) ||
    !ts.isUnionTypeNode(result.type) ||
    result.type.types.length !== 2
  )
    return;
  const [first, second] = result.type.types;
  if (okFlag(first) !== ts.SyntaxKind.TrueKeyword || okFlag(second) !== ts.SyntaxKind.FalseKeyword) return;
  let used = false;
  const observesFailure = (node: ts.Node): boolean | undefined => {
    if (
      ts.isTypeReferenceNode(node) &&
      typeName(node) === result.name.text &&
      checker.getSymbolAtLocation(node.typeName)?.declarations?.includes(result)
    ) {
      used = true;
      const parent = node.parent;
      if (
        !ts.isTypeReferenceNode(parent) ||
        typeName(parent) !== "Extract" ||
        checker.getSymbolAtLocation(parent.typeName)?.declarations?.length ||
        parent.typeArguments?.[0] !== node ||
        okFlag(parent.typeArguments[1]) !== ts.SyntaxKind.TrueKeyword
      )
        return true;
    }
    return ts.forEachChild(node, observesFailure);
  };
  return !observesFailure(result.getSourceFile()) && used ? first : undefined;
}

interface ProxyRow {
  command: string;
  parameter?: ts.TypeParameterDeclaration;
}

/** Invert the public keys on the complete table, before removing rows changes the mapping.
 * Only a single contributing row can be projected. A collision needs the original module. */
function proxyRows(
  checker: ts.TypeChecker,
  proxy: ts.Statement,
  table: ts.InterfaceDeclaration,
  commands: ReadonlySet<string>
) {
  const rows = new Map<string, ProxyRow | null>();
  const add = (method: string, row: ProxyRow) => rows.set(method, rows.has(method) ? null : row);
  const visit = (node: ts.Node): boolean => {
    if (ts.isTypeAliasDeclaration(node) || ts.isParenthesizedTypeNode(node)) return visit(node.type);
    if (ts.isIntersectionTypeNode(node)) return node.types.every(visit);
    if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node)) {
      if (ts.isInterfaceDeclaration(node) && node.heritageClauses) return false;
      for (const member of node.members) {
        const method = key(member.name);
        if (!method) return false;
        add(method, { command: method });
      }
      return true;
    }
    if (!ts.isMappedTypeNode(node)) return false;
    const parameter = node.typeParameter;
    let domain = parameter.constraint;
    let excluded: string | undefined;
    if (domain && ts.isTypeReferenceNode(domain) && typeName(domain) === "Exclude") {
      // The lookup program omits lib.d.ts. Do not assume a local Exclude is the built-in.
      const omit = domain.typeArguments?.[1];
      if (
        checker.getSymbolAtLocation(domain.typeName)?.declarations?.length ||
        !omit ||
        !ts.isLiteralTypeNode(omit) ||
        !ts.isStringLiteral(omit.literal)
      )
        return false;
      excluded = omit.literal.text;
      domain = domain.typeArguments?.[0];
    }
    if (
      !domain ||
      !ts.isTypeOperatorNode(domain) ||
      domain.operator !== ts.SyntaxKind.KeyOfKeyword ||
      !ts.isTypeReferenceNode(domain.type) ||
      !checker.getSymbolAtLocation(domain.type.typeName)?.declarations?.includes(table)
    )
      return false;

    const isKey = (type: ts.TypeNode) =>
      ts.isTypeReferenceNode(type) && checker.getSymbolAtLocation(type.typeName)?.declarations?.includes(parameter);
    const nameOf = (type: ts.TypeNode, command: string): string | undefined => {
      if (isKey(type)) return command;
      if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) return type.literal.text;
      if (
        ts.isConditionalTypeNode(type) &&
        isKey(type.checkType) &&
        ts.isLiteralTypeNode(type.extendsType) &&
        ts.isStringLiteral(type.extendsType.literal)
      )
        return nameOf(command === type.extendsType.literal.text ? type.trueType : type.falseType, command);
    };
    for (const command of commands) {
      if (command === excluded) continue;
      const method = node.nameType ? nameOf(node.nameType, command) : command;
      if (method === undefined) return false;
      add(method, { command, parameter });
    }
    return true;
  };
  return visit(proxy) ? rows : undefined;
}

type TypeUses = Map<ts.Statement, (ts.TypeReferenceNode | ts.ExpressionWithTypeArguments)[]>;

/** Collect actual bound references. Never infer local vs imported vs shadowed names from token spelling. */
function references(
  checker: ts.TypeChecker,
  roots: readonly ts.Node[],
  declarations: Map<string, ts.Statement>,
  uses?: TypeUses
) {
  const result = new Set<string>();
  let safe = true;
  const visit = (node: ts.Node) => {
    if (!safe) return;
    // In a method slice, `this` can observe sibling rows without naming the table.
    // Summary discovery only collects names and retains the entire proxy.
    if (
      (uses && ts.isThisTypeNode(node)) ||
      ts.isQualifiedName(node) ||
      ts.isImportTypeNode(node) ||
      ts.isComputedPropertyName(node)
    ) {
      safe = false;
      return;
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (
        !symbol?.declarations?.length &&
        (ts.isTypeReferenceNode(node.parent) ||
          ts.isExpressionWithTypeArguments(node.parent) ||
          ts.isTypeQueryNode(node.parent)) &&
        !isLibraryGlobal(node.text)
      ) {
        safe = false;
        return;
      }
      for (const decl of symbol?.declarations ?? []) {
        const stmt = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
        const local = declarations.get(node.text);
        if (local && local === stmt) {
          result.add(node.text);
          if (uses && (ts.isTypeReferenceNode(node.parent) || ts.isExpressionWithTypeArguments(node.parent))) {
            const refs = uses.get(local) ?? [];
            refs.push(node.parent);
            uses.set(local, refs);
          }
        } else if (
          stmt.getSourceFile() !== node.getSourceFile() ||
          ts.isSourceFile(stmt.parent) ||
          ts.isModuleBlock(stmt.parent) ||
          ts.isImportSpecifier(stmt) ||
          ts.isImportClause(stmt) ||
          ts.isNamespaceImport(stmt)
        ) {
          safe = false;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const root of roots) visit(root);
  return safe ? result : null;
}

/**
 * Only the proxy maps over a deliberately smaller command set. A DTO can observe
 * every table key, and an indexed access can depend on an entirely different row.
 * Check those uses against the original bindings before removing any rows.
 */
function tableProjection(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  tables: Map<ts.Statement, Map<string, ts.TypeElement>>,
  uses: TypeUses,
  proxy: ts.Statement,
  row: ProxyRow
) {
  const parameterOf = (type?: ts.TypeNode) => {
    if (!type || !ts.isTypeReferenceNode(type)) return;
    const decl = checker.getSymbolAtLocation(type.typeName)?.declarations?.[0];
    return decl && ts.isTypeParameterDeclaration(decl) ? decl : undefined;
  };
  // The selected mapped parameter ranges over one row only if no reachable
  // reference inspects the proxy's full key space or sibling signatures.
  const proxyKey = (param?: ts.TypeParameterDeclaration) => !!param && param === row.parameter && !uses.has(proxy);
  const selected = (type?: ts.TypeNode) => type && ts.isLiteralTypeNode(type) && key(type.literal) === row.command;
  const scoped = (param?: ts.TypeParameterDeclaration) => {
    if (!param) return false;
    if (proxyKey(param)) return true;
    const owner = param.parent;
    if (!ts.isTypeAliasDeclaration(owner) && !ts.isInterfaceDeclaration(owner)) return false;
    // Generic helpers are safe to narrow only if every reachable use selects this same row.
    const index = owner.typeParameters!.indexOf(param);
    return uses.get(owner)?.every((ref) => {
      const argument = ref.typeArguments?.[index];
      return selected(argument) || proxyKey(parameterOf(argument));
    });
  };
  const replacements = new Map<ts.TypeOperatorNode, string>();
  for (const [table, entries] of tables) {
    for (const ref of uses.get(table) ?? []) {
      const node = ref.parent;
      if (ts.isIndexedAccessTypeNode(node) && node.objectType === ref) {
        if (selected(node.indexType) || scoped(parameterOf(node.indexType))) continue;
        return;
      }
      if (!ts.isTypeOperatorNode(node) || node.operator !== ts.SyntaxKind.KeyOfKeyword) return;
      const parameter = ts.findAncestor(node, ts.isTypeParameterDeclaration);
      if (scoped(parameter)) continue;
      // A mapped type can inherit optional and readonly modifiers from the table.
      // A union of key names cannot reproduce that relationship.
      if (parameter && ts.isMappedTypeNode(parameter.parent)) return;
      const condition = node.parent;
      if (
        ts.isConditionalTypeNode(condition) &&
        condition.extendsType === node &&
        scoped(parameterOf(condition.checkType))
      )
        continue;
      // Keeping "keyof Commands" in a value position would silently narrow the public result.
      replacements.set(node, "(" + [...entries.keys()].map((name) => JSON.stringify(name)).join(" | ") + ")");
    }
  }
  const edits = [...replacements].sort(([a], [b]) => b.pos - a.pos);
  return (node: ts.Node, start = node.getStart(file), end = node.end) => {
    let text = file.text.slice(start, end);
    for (const [target, value] of edits) {
      if (target.getStart(file) >= start && target.end <= end)
        text = text.slice(0, target.getStart(file) - start) + value + text.slice(target.end - start);
    }
    return text;
  };
}

/** Project requested methods only. A null projection instructs the caller to retain the module. */
export function projectComponentDeclarations(query: ComponentDeclarationQuery): ComponentDeclarations | undefined {
  const program = declarationProgram([query.source, ...query.dependencies]);
  const file = program.getSourceFile("/0.d.ts")!;
  const checker = program.getTypeChecker();
  const declarations = new Map<string, ts.Statement>();
  const tables: ts.InterfaceDeclaration[] = [];
  const globals: string[] = [];
  let ambiguous = program.getSyntacticDiagnostics(file).length > 0;
  for (const stmt of file.statements) {
    if (ts.isModuleDeclaration(stmt) && stmt.flags & ts.NodeFlags.GlobalAugmentation) globals.push(stmt.getText(file));
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text.endsWith("Commands")) tables.push(stmt);
    const name = ts.isVariableStatement(stmt)
      ? stmt.declarationList.declarations.length === 1 && key(stmt.declarationList.declarations[0].name)
      : (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isEnumDeclaration(stmt)) &&
        stmt.name.text;
    if (!name) continue;
    if (declarations.has(name)) ambiguous = true;
    declarations.set(name, stmt);
  }
  const proxies = proxyTypes(file);
  const components = [...new Set([...query.components, ...proxies.keys()])];
  const projection: ComponentDeclarations = { components, commands: new Set(), methods: new Map() };
  if (tables.length !== 1) return projection;
  const table = tables[0];
  const prefix = table.name.text.slice(0, -"Commands".length);
  const output = declarations.get(prefix + "Outputs");
  const commands = members(table);
  const outputs = output && ts.isInterfaceDeclaration(output) ? members(output) : undefined;
  projection.commands = new Set(commands?.keys());
  if (
    query.incomplete ||
    ambiguous ||
    !commands ||
    table.typeParameters ||
    table.heritageClauses ||
    (output && (!ts.isInterfaceDeclaration(output) || !outputs || output.typeParameters || output.heritageClauses))
  ) {
    for (const type of components) {
      for (const method of query.methods)
        if (projection.commands.has(method)) projection.methods.set(type + "." + method, null);
    }
    return projection;
  }
  // Synthetic file names cannot bind module augmentations. Still discover public method
  // names (including remapped keys), but keep the original module and its imports together.
  const hasModuleAugmentation = program
    .getSourceFiles()
    .some(
      (source) =>
        ts.isExternalModule(source) &&
        source.statements.some((stmt) => ts.isModuleDeclaration(stmt) && ts.isStringLiteral(stmt.name))
    );
  const selectedTables = new Map<ts.Statement, Map<string, ts.TypeElement>>([[table, commands]]);
  if (output && outputs) selectedTables.set(output, outputs);
  const mutation = declarations.get(prefix + "Mutation");
  const options = declarations.get(prefix + "WriteOptions");
  const result = declarations.get(prefix + "Result");
  const narrowed = successBranch(checker, result);
  const summary = new Set<string>();
  for (const type of components) {
    const proxy = declarations.get(proxies.get(type) ?? type + "Editor");
    if (!proxy) continue;
    const helper = declarations.get(prefix + "EditorMethod");
    const editors =
      helper && references(checker, [proxy], declarations)?.has(prefix + "EditorMethod") ? [helper, proxy] : [proxy];
    for (const editor of editors) summary.add(editor.getText(file));
    if (!query.methods.length) continue;
    const rows = proxyRows(checker, proxy, table, projection.commands);
    const header = [...editors, mutation, options, result].filter((node): node is ts.Statement => !!node);
    const headerRoots: ts.Node[] = [];
    for (const node of header) {
      if (node === result && narrowed && ts.isTypeAliasDeclaration(node))
        headerRoots.push(...(node.typeParameters ?? []), narrowed);
      else headerRoots.push(node);
    }
    for (const method of query.methods) {
      const row = rows?.get(method);
      // A named metadata field is not evidence of a callable command. For opaque
      // types only use the checker for discovery, never to guess a source row.
      if (rows) {
        if (row === undefined || (row && !commands.has(row.command))) continue;
      } else if (!checker.getTypeAtLocation(proxy).getProperty(method)) continue;
      const api = type + "." + method;
      projection.methods.set(api, null);
      if (!row || hasModuleAugmentation) continue;
      const input = commands.get(row.command);
      const out = outputs?.get(row.command);
      if (!input || !ts.isPropertySignature(input) || (output && (!out || !ts.isPropertySignature(out)))) continue;
      const memberNodes = out ? [input, out] : [input];
      const uses: TypeUses = new Map();
      const pending = references(checker, [...headerRoots, ...memberNodes], declarations, uses);
      if (!pending) continue;
      const dependencies = new Map<string, ts.Statement>();
      let safe = true;
      for (const name of pending) {
        const node = declarations.get(name)!;
        if (node === table || node === output || header.includes(node)) continue;
        const children = references(checker, [node], declarations, uses);
        if (!children) {
          safe = false;
          break;
        }
        dependencies.set(name, node);
        for (const child of children) pending.add(child);
      }
      if (safe) {
        const render = tableProjection(checker, file, selectedTables, uses, proxy, row);
        if (!render) continue;
        const headerText = header
          .map((node) =>
            node === result && narrowed ? render(node, node.getStart(file), narrowed.end) + ";" : render(node)
          )
          .join("\n\n");
        const body = memberNodes
          .map(
            (member) =>
              `export interface ${(member.parent as ts.InterfaceDeclaration).name.text} {\n${render(member, member.getFullStart()).replace(/^\s*\n/, "")}\n}`
          )
          .join("\n\n");
        projection.methods.set(api, {
          header: headerText,
          members: body,
          dependencies: new Map([...dependencies].map(([name, node]) => [name, render(node)]))
        });
      }
    }
  }
  if (summary.size)
    projection.summary = [...summary, ...globals, options?.getText(file), table.getText(file)]
      .filter(Boolean)
      .join("\n\n");
  return projection;
}
