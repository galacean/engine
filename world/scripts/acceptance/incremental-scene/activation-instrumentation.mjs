import ts from "typescript";

function one(matches, name) {
  if (matches.length !== 1) throw Error(`${matches.length ? "Ambiguous" : "Missing"} timing anchor: ${name}`);
  return matches[0];
}

function nameOf(node) {
  if (!node) return;
  if (ts.isPropertyAccessExpression(node)) return nameOf(node.expression) + "." + node.name.text;
  if (ts.isIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return "this";
}

// Only inspect calls in the owning class or function. Comments, string literals, formatting
// and changes to the argument list must not select another instrumentation site.
function inspect(code, ownerName) {
  if (!code) throw Error(`Missing frozen source: ${ownerName}`);
  const file = ts.createSourceFile(ownerName + ".ts", code, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) throw Error(`Invalid frozen source: ${ownerName}`);
  const owner = one(
    file.statements.filter(
      (s) => (ts.isClassDeclaration(s) || ts.isFunctionDeclaration(s)) && s.name?.text === ownerName
    ),
    ownerName
  );
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(owner);
  return {
    calls: (...names) => calls.filter((call) => names.includes(nameOf(call.expression))),
    method: (name) => owner.members.filter((m) => ts.isMethodDeclaration(m) && m.name.getText() === name && m.body),
    rewrite(...edits) {
      let end = code.length;
      for (const [node, replacement] of edits.sort(([a], [b]) => b.getStart() - a.getStart())) {
        if (node.end > end) throw Error(`Overlapping timing anchors: ${ownerName}`);
        end = node.getStart();
        code = code.slice(0, end) + replacement + code.slice(node.end);
      }
      return code;
    }
  };
}

const inside = (node, parent) => parent && node.pos >= parent.pos && node.end <= parent.end;
const timed = (call, name, awaitManifest = false) => [
  call,
  `globalThis.__sceneBenchCall('activate.${name}', ${awaitManifest ? "async " : ""}() => ${call.getText()})`
];

// Validate the frozen pair together before Vite starts. A single *site* may
// execute more than once when a changed script set requires a second pass.
export function instrumentActivation(editor, projection, scene) {
  const host = inspect(editor, "RuntimeEditor");
  const resources = inspect(projection, "RuntimeResourceProjection");
  one(resources.method("apply"), "RuntimeResourceProjection.apply");
  const activation = one(host.method("activateWorkingProject"), "activateWorkingProject");
  const entry = one(host.calls("this.resources.apply", "this.resources.installScripts"), "activate.resources");
  const script = one(host.calls("installRuntimeProjectScripts"), "activate.installScripts");
  if (!inside(entry, activation) || !inside(script, activation)) throw Error("Unexpected activation call site");
  const editorEdits = [timed(script, "installScripts")];
  const staged = resources.method("installScripts");
  if (entry.expression.name.text === "installScripts") {
    const install = one(staged, "RuntimeResourceProjection.installScripts");
    const session = one(resources.calls("project.installScriptsWithResources"), "installScriptsWithResources");
    const apply = one(resources.calls("this.apply"), "activate.resources");
    if (!inside(session, install) || !inside(apply, session.arguments[0]) || !inside(script, entry.arguments[3])) {
      throw Error("Unexpected staged activation callbacks");
    }
    projection = resources.rewrite(timed(apply, "resources"));
  } else {
    if (staged.length) throw Error("Mismatched editor and resource projection");
    // Legacy activation includes awaiting the manifest. The next version
    // passed the project directly and needs no additional promise.
    const source = entry.arguments[1];
    const manifest =
      source &&
      ts.isAwaitExpression(source) &&
      ts.isCallExpression(source.expression) &&
      nameOf(source.expression.expression) === "this.project.resources";
    if (!manifest && nameOf(source) !== "this.project") throw Error("Unexpected activation resource source");
    editorEdits.push(timed(entry, "resources", manifest));
  }

  const view = inspect(scene, "RuntimeSceneProjection");
  const affected = view.calls("this.assetChanges.affected");
  const assetEdits = ["prepare", "apply"].map((phase) => {
    const method = one(view.method(phase), "projection." + phase);
    const call = one(
      affected.filter((node) => inside(node, method)),
      "assets." + phase
    );
    return [call, `globalThis.__sceneBenchAssets(${call.getText()}, '${phase}')`];
  });
  if (affected.length !== assetEdits.length) throw Error("Unexpected asset check outside prepare/apply");
  return [host.rewrite(...editorEdits), projection, view.rewrite(...assetEdits)];
}

// Capture the composed definition at its actual factory call. New panels
// delegate to the lazy runtime, older panels construct it during mount.
export function instrumentAgentConfiguration(code, panel) {
  const owner = inspect(code, panel ? "mountSeedWorldChatPanel" : "createSeedWorldChatAgentLoop");
  const direct = owner.calls("createSeedWorldChatAgentConfiguration");
  const deferred = panel ? owner.calls("createSeedWorldChatAgentLoop") : [];
  const factory = one([...direct, ...deferred], "Seed World configuration");
  return deferred.length
    ? code
    : owner.rewrite([factory, `(globalThis.__sceneBenchConfiguration = ${factory.getText()})`]);
}
