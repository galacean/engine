import { EditPreparationError } from "@galacean/engine-project/edit-transaction.ts";
import { describe, expect, it, vi } from "vitest";
import { executeAgentEdit } from "../src/ai-chat/agent-edit-execution";
import { JavaScriptAgentScriptRuntime } from "../src/ai-chat/agent-script-runtime";
import { AgentJavaScriptChecker } from "../src/ai-chat/agent-script-checker";
import { agentTypecheckLibraries } from "../src/script-checking/typecheck-libraries";
import type { AgentEditTransaction, AgentScriptCall, AgentScriptToolBinding } from "../src/ai-chat/agent-types";

const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
const checkerAdapter = { check: async (source: string, declarations: Parameters<typeof checker.check>[1]) => checker.check(source, declarations) };
const declarations = [{ id: "tools.d.ts", imports: [], source: `declare const tools: {
  create(input: { name: string }): Promise<{ id: number }>;
  list(): Promise<string[]>;
  fail(): Promise<never>;
};` }];

function harness(body: string, overrides: Partial<AgentScriptCall> = {}) {
  const state = { names: [] as string[] };
  let draft: string[] = [];
  let active = false;
  const calls: string[] = [];
  const bindings: AgentScriptToolBinding[] = [
    { name: "create", effect: "edit", invoke: async input => {
      if (!active) throw new Error("Draft closed");
      calls.push("create"); draft.push((input as { name: string }).name);
      return { ok: true, value: { id: draft.length } };
    } },
    { name: "list", effect: "read", invoke: async () => ({ ok: true, value: [...draft] }) },
    { name: "fail", effect: "edit", invoke: async () => ({ ok: false, error: { code: "INVALID_EDIT", message: "Cannot create component" } }) }
  ];
  const transaction: AgentEditTransaction = {
    tools: [], hasChanges: () => JSON.stringify(draft) !== JSON.stringify(state.names), prepare: vi.fn(),
    commit: vi.fn(() => { state.names = [...draft]; active = false; return { transactionId: "tx-1", revision: 1 }; }),
    discard: vi.fn(() => { active = false; draft = []; })
  };
  const open = vi.fn(() => { active = true; draft = [...state.names]; return { transaction, toolBindings: bindings }; });
  const controller = new AbortController();
  const call: AgentScriptCall = { id: "execute-1", source: `\n${body}\n`, toolBindings: bindings,
    signal: controller.signal, maxToolCalls: 10, timeoutMs: 2_000, ...overrides };
  return { state, transaction, bindings, calls, open, controller, call,
    run: () => executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, declarations, open) };
}

describe("execute preflight and draft lifecycle", () => {
  it.each([false, true])("checks direct bodies and explicitly called helpers exactly once (helper=%s)", async explicitMain => {
    const body = 'const item = await tools.create({name:"cube"});\nconsole.log(item.id);\nreturn item;';
    const test = harness(body, {source: explicitMain ? `async function main() {\n${body}\n}\nreturn await main();` : body});
    expect(await test.run()).toMatchObject({ok:true,output:{id:1},console:[{level:"log",args:[1]}],receipt:{status:"committed"}});
    expect(test.calls).toEqual(["create"]);
    expect(test.transaction.commit).toHaveBeenCalledOnce();
  });

  it("does not implicitly invoke a declared function named main", async () => {
    const test = harness("", { source: 'async function main() { await tools.create({name:"unexpected"}); }' });
    expect(await test.run()).toMatchObject({ ok: true, returnValuePresent: false, receipt: { status: "completed" } });
    expect(test.calls).toEqual([]);
    expect(test.transaction.commit).not.toHaveBeenCalled();
  });

  it("rejects async-body type errors before any tool call, with original source coordinates", async () => {
    const test = harness('', {source:'console.log("start");\nawait tools.create({name:42});'});
    expect(await test.run()).toMatchObject({ok:false,error:{code:"SCRIPT_CHECK_FAILED",location:{line:2},details:{diagnostics:[{line:2}]}},receipt:{status:"rejected"}});
    expect(test.open).not.toHaveBeenCalled();
    expect(test.calls).toEqual([]);
  });

  it("rolls back async-body edits and preserves logs and the original throw line", async () => {
    const test = harness('', {source:'await tools.create({name:"cube"});\nconsole.log("created draft");\nthrow new Error("broken");'});
    expect(await test.run()).toMatchObject({
      ok: false,
      error: {
        location: { line: 3 },
        execution: {
          status: "draft_rolled_back",
          successfulToolCalls: [],
          successfulToolCallsTruncated: false,
          failedToolMayHaveExecuted: false
        }
      },
      console: [{ args: ["created draft"] }],
      receipt: { status: "aborted" }
    });
    expect(test.state.names).toEqual([]);
    expect(test.transaction.commit).not.toHaveBeenCalled();
    expect(test.transaction.discard).toHaveBeenCalledOnce();
  });

  it("marks rolled-back draft mutations as draft_rolled_back when a subsequent read throws", async () => {
    const test = harness('await tools.create({ name: "cube" });\nawait tools.list();');
    test.bindings[1].invoke = async () => ({
      ok: false,
      error: { code: "TOOL_EXECUTION_FAILED", message: "Unknown entity", executed: false }
    });
    const outcome = await test.run();
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: "TOOL_EXECUTION_FAILED",
        tool: "list",
        execution: {
          status: "draft_rolled_back",
          successfulToolCalls: [],
          successfulToolCallsTruncated: false,
          failedToolMayHaveExecuted: false
        }
      },
      receipt: { status: "aborted", draftRolledBack: true }
    });
    expect(test.state.names).toEqual([]);
    expect(test.transaction.discard).toHaveBeenCalledOnce();
  });

  it("marks aborted executions without draft mutations as draftRolledBack: false", async () => {
    const readFailed = harness('await tools.list();\nthrow new Error("read failed");');
    const outcome = await readFailed.run();
    expect(outcome).toMatchObject({
      ok: false,
      error: { execution: { status: "tool_calls_completed_before_failure" } },
      receipt: { status: "aborted", draftRolledBack: false }
    });
    expect(readFailed.transaction.discard).toHaveBeenCalledOnce();
  });

  it.each(["return await tools.list();", "return 42;"])("does not publish or activate an unchanged draft: %s", async body => {
    const test = harness(body);
    test.transaction.commit = vi.fn(() => { throw new Error("stale storage revision"); });
    test.transaction.activate = vi.fn();
    expect(await test.run()).toMatchObject({ok:true,receipt:{status:"completed"}});
    expect(test.transaction.prepare).not.toHaveBeenCalled();
    expect(test.transaction.commit).not.toHaveBeenCalled();
    expect(test.transaction.activate).not.toHaveBeenCalled();
    expect(test.transaction.discard).toHaveBeenCalledTimes(body.includes("tools.") ? 1 : 0);
  });

  it("consults the transaction state instead of inferring changes from a tool effect", async () => {
    const test = harness('return await tools.create({name:"already exists"});');
    test.bindings[0].invoke = async () => ({ok:true,value:{id:1}});
    expect(await test.run()).toMatchObject({ok:true,receipt:{status:"completed"}});
    expect(test.transaction.commit).not.toHaveBeenCalled();
  });

  it.each(["check", "build"] as const)("returns asset %s diagnostics and discards without publication", async phase => {
    const test = harness('await tools.create({name:"cube"}); return null;');
    const message = phase === "check" ? "assets/Bad.ts(1,2): error TS2322: Invalid type" : "Could not resolve './missing' in assets/Bad.ts";
    test.transaction.prepare = () => {throw new EditPreparationError(phase === "check" ? "ASSET_SCRIPT_CHECK_FAILED" : "ASSET_SCRIPT_BUILD_FAILED", phase,message);};
    expect(await test.run()).toMatchObject({ok:false,error:{phase,message,code:phase === "check" ? "ASSET_SCRIPT_CHECK_FAILED" : "ASSET_SCRIPT_BUILD_FAILED"},receipt:{status:"aborted"}});
    expect(test.transaction.commit).not.toHaveBeenCalled();
    expect(test.transaction.discard).toHaveBeenCalledOnce();
    expect(test.state.names).toEqual([]);
  });
  it("rejects JS syntax and typed API errors before opening a draft", async () => {
    for (const code of ['return {;', 'await tools.create({name: 42}); return null;', 'await tools.missing(); return null;']) {
      const test = harness(code);
      expect(await test.run()).toMatchObject({ ok: false, error: { code: "SCRIPT_CHECK_FAILED", phase: "check" }, receipt: { status: "rejected" } });
      expect(test.open).not.toHaveBeenCalled();
      expect(test.calls).toEqual([]);
    }
  });

  it("checks ordinary JS promises, arrays and inferred API return types", async () => {
    const test = harness('const a = await tools.create({ name: "cube" }); return { id: a.id, names: (await tools.list()).map(n => n.toUpperCase()) };');
    expect(await test.run()).toMatchObject({ ok: true, output: { id: 1, names: ["CUBE"] }, receipt: { executionId: "execute-1", status: "committed", transactionId: "tx-1" } });
    expect(test.state.names).toEqual(["cube"]);
    expect(test.transaction.commit).toHaveBeenCalledOnce();
  });

  it("rejects a JavaScript module before opening a function-body execution draft", async () => {
    const test = harness('', { source: 'export async function main() { return null; }' });
    expect(await test.run()).toMatchObject({ ok: false, error: { phase: "check" }, receipt: { status: "rejected" } });
    expect(test.open).not.toHaveBeenCalled();
  });

  it("does not publish edits when execution or final output fails", async () => {
    for (const tail of ['throw new Error("broken");', 'return () => 1;']) {
      const test = harness(`await tools.create({ name: "cube" }); ${tail}`);
      expect(await test.run()).toMatchObject({ ok: false, receipt: { status: "aborted" } });
      expect(test.state.names).toEqual([]);
      expect(test.transaction.commit).not.toHaveBeenCalled();
      expect(test.transaction.discard).toHaveBeenCalledOnce();
    }
  });

  it("a caught editing failure still poisons the entire transaction", async () => {
    const test = harness('await tools.create({ name: "cube" }); try { await tools.fail(); } catch {} return { done: true };');
    expect(await test.run()).toMatchObject({ ok: false, error: { code: "INVALID_EDIT" }, receipt: { status: "aborted" } });
    expect(test.state.names).toEqual([]);
    expect(test.transaction.commit).not.toHaveBeenCalled();
  });

  it("settles an accepted call even when generated code omitted await", async () => {
    const test = harness('tools.create({ name: "cube" }); return null;');
    let release!: () => void;
    const entered = Promise.withResolvers<void>();
    const original = test.bindings[0].invoke;
    test.bindings[0].invoke = async (input, signal) => {
      entered.resolve();
      await new Promise<void>(resolve => { release = resolve; });
      return original(input, signal);
    };
    const result = test.run();
    await entered.promise;
    expect(test.transaction.commit).not.toHaveBeenCalled();
    expect(test.state.names).toEqual([]);
    release();
    expect(await result).toMatchObject({ ok: true, receipt: { status: "committed" } });
    expect(test.state.names).toEqual(["cube"]);
  });

  it("cancels preparation and revokes the draft before late completion", async () => {
    const test = harness('await tools.create({ name: "cube" }); return null;');
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    test.transaction.prepare = () => { preparing.resolve(); return prepared.promise; };
    const result = test.run();
    await preparing.promise;
    test.controller.abort();
    expect(await result).toMatchObject({ ok: false, error: { code: "SCRIPT_CANCELLED" }, receipt: { status: "aborted" } });
    prepared.resolve();
    await Promise.resolve();
    expect(test.transaction.commit).not.toHaveBeenCalled();
    expect(test.state.names).toEqual([]);
  });

  it("keeps the committed outcome when cancellation arrives after publication begins", async () => {
    const test = harness('await tools.create({name: "cube"}); return null;', { onTrace: () => { throw new Error("Trace unavailable"); } });
    test.transaction.commit = async () => { test.controller.abort(); return { transactionId: "tx-1" }; };
    expect(await test.run()).toMatchObject({ ok: true, receipt: { status: "committed" } });
    expect(test.transaction.discard).not.toHaveBeenCalled();
  });

  it("does not label an unknown publication failure as safely aborted", async () => {
    const test = harness('await tools.create({name: "cube"}); return null;');
    test.transaction.commit = () => { throw new Error("Publisher failed"); };
    expect(await test.run()).toMatchObject({ ok: false, error: { code: "EDIT_PUBLICATION_FAILED", retryable: false }, receipt: { status: "publication_failed" } });
  });

  it("returns checker infrastructure failures before creating a transaction", async () => {
    const test = harness('return null;');
    const result = await executeAgentEdit(new JavaScriptAgentScriptRuntime(), {
      check: async () => { throw new Error("Checker unavailable"); }
    }, test.call, declarations, test.open);
    expect(result).toMatchObject({ ok: false, error: { code: "SCRIPT_CHECK_UNAVAILABLE" }, receipt: { status: "rejected" } });
    expect(test.open).not.toHaveBeenCalled();
  });

  it("discards a failed omitted-await edit and rejects calls chained after main returns", async () => {
    const failed = harness('tools.fail(); return null;');
    expect(await failed.run()).toMatchObject({ ok: false, error: { code: "INVALID_EDIT" }, receipt: { status: "aborted" } });
    const test = harness('tools.list().then(() => tools.create({name: "late"})).catch(() => {}); return null;');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    test.bindings[1].invoke = async () => { entered.resolve(); await release.promise; return { ok: true, value: [] }; };
    const running = test.run();
    await entered.promise;
    // Allow main() to resolve and close admission before completing the read.
    await new Promise(resolve => setTimeout(resolve, 0));
    release.resolve();
    expect(await running).toMatchObject({ ok: false, receipt: { status: "aborted" } });
    expect(test.calls).toEqual([]);
    expect(test.transaction.commit).not.toHaveBeenCalled();
  });

  it("revokes late tools that ignored cancellation", async () => {
    const test = harness('await tools.create({name: "late"}); return null;');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = test.bindings[0].invoke;
    test.bindings[0].invoke = async (input, signal) => { entered.resolve(); await release.promise; return original(input, signal); };
    const running = test.run();
    await entered.promise;
    test.controller.abort();
    expect(await running).toMatchObject({ ok: false, receipt: { status: "aborted" } });
    release.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(test.calls).toEqual([]);
    expect(test.state.names).toEqual([]);
  });

  it("cancels a stuck postcommit activation without changing the committed outcome", async () => {
    const test = harness('await tools.create({name: "cube"}); return null;');
    const activated = Promise.withResolvers<AbortSignal>();
    test.transaction.activate = signal => { activated.resolve(signal); return new Promise(() => {}); };
    const running = test.run();
    const signal = await activated.promise;
    test.controller.abort();
    expect(await running).toMatchObject({ ok: true, receipt: { status: "committed", runtimeErrors: ["Committed edit activation cancelled"] } });
    expect(signal.aborted).toBe(true);
    expect(test.state.names).toEqual(["cube"]);
    expect(test.transaction.discard).not.toHaveBeenCalled();
  });

  it("yields one animation frame between commit and activate when publish work exceeds 5ms in a visible tab, with 24ms timeout fallback", async () => {
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCaf = globalThis.cancelAnimationFrame;
    const originalDoc = (globalThis as { document?: unknown }).document;
    try {
      const rafCallbacks: FrameRequestCallback[] = [];
      let resolveRafScheduled = () => {};
      let rafScheduledPromise = new Promise<void>((resolve) => {
        resolveRafScheduled = resolve;
      });
      globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        resolveRafScheduled();
        return rafCallbacks.length;
      });
      globalThis.cancelAnimationFrame = vi.fn();
      (globalThis as { document?: { visibilityState: string } }).document = { visibilityState: "visible" };

      let now = 100;
      const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
      const events: string[] = [];

      // Case 1: prepare + commit takes 8ms (>= 5ms) -> yields one rAF before activate.
      const slow = harness('await tools.create({name: "lake"}); return null;');
      slow.transaction.prepare = vi.fn(async () => {
        events.push("prepare");
        now += 6;
      });
      slow.transaction.commit = vi.fn(() => {
        events.push("commit");
        now += 2;
        slow.state.names = ["lake"];
        return { transactionId: "tx-raf", revision: 1 };
      });
      slow.transaction.activate = vi.fn(async () => {
        events.push("activate");
      });

      const slowRun = slow.run();
      await rafScheduledPromise;
      expect(events).toEqual(["prepare", "commit"]);
      expect(rafCallbacks).toHaveLength(1);
      expect(slow.transaction.activate).not.toHaveBeenCalled();
      rafCallbacks.shift()!(now);
      expect(await slowRun).toMatchObject({ ok: true, receipt: { status: "committed", transactionId: "tx-raf" } });
      expect(events).toEqual(["prepare", "commit", "activate"]);

      // Case 2: rAF never fires (throttled frame) -> 24ms setTimeout fallback unblocks activate without hanging.
      rafScheduledPromise = new Promise<void>((resolve) => {
        resolveRafScheduled = resolve;
      });
      events.length = 0;
      const throttled = harness('await tools.create({name: "forest"}); return null;');
      throttled.transaction.prepare = vi.fn(async () => {
        now += 8;
      });
      throttled.transaction.commit = vi.fn(() => {
        throttled.state.names = ["forest"];
        return { transactionId: "tx-fallback", revision: 2 };
      });
      throttled.transaction.activate = vi.fn(async () => {
        events.push("activate-fallback");
      });
      expect(await throttled.run()).toMatchObject({
        ok: true,
        receipt: { status: "committed", transactionId: "tx-fallback" }
      });
      expect(events).toEqual(["activate-fallback"]);
      expect(globalThis.cancelAnimationFrame).toHaveBeenCalled();

      // Case 3: fast publish (< 5ms) does NOT insert an extra frame boundary.
      const rafCountBeforeFast = vi.mocked(globalThis.requestAnimationFrame).mock.calls.length;
      const fast = harness('await tools.create({name: "fast"}); return null;');
      fast.transaction.prepare = vi.fn(async () => {
        now += 2;
      });
      fast.transaction.activate = vi.fn(async () => {});
      expect(await fast.run()).toMatchObject({ ok: true, receipt: { status: "committed" } });
      expect(vi.mocked(globalThis.requestAnimationFrame).mock.calls.length).toBe(rafCountBeforeFast);

      nowSpy.mockRestore();
    } finally {
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCaf;
      if (originalDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = originalDoc;
    }
  });
});

describe("declaration cache", () => {
  it("resolves imported declarations and invalidates changed and removed modules", () => {
    const modules = [
      { id: "common/Thing.d.ts", source: "export interface Thing { name: string }" },
      { id: "tools/create.d.ts", source: 'import type { Thing } from "../common/Thing"; declare global { const tools: { create(input: Thing): Promise<Thing> }; }' }
    ];
    const source = ' return await tools.create({name: "cube"}); ';
    expect(checker.check(source, modules)).toBeUndefined();
    modules[0].source = "export interface Thing { name: number }";
    expect(checker.check(source, modules)?.code).toBe("SCRIPT_CHECK_FAILED");
    expect(checker.check(source, [])?.message).toContain("tools");
  });
});

it("treats nested script source as data while rejecting executable import and eval", async () => {
  const content = "export const lazy = () => import('./B'); // eval('data')";
  const test = harness(`await tools.create({name: ${JSON.stringify(content)}}); return null;`);
  expect(await test.run()).toMatchObject({ok: true});
  expect(test.state.names).toEqual([content]);
  for (const body of ["return import /* comment */ ('./B');", "return `${import('./B')}`;", "return eval /* comment */ ('1');"]) {
    const call = harness(body).call;
    expect(await new JavaScriptAgentScriptRuntime().execute(call)).toMatchObject({ok: false, error: {code: "SCRIPT_UNSUPPORTED"}});
  }
});

describe("independent command execution", () => {
  const modules = [{ id: "command.d.ts", imports: [], source: "declare const tools: { command(input: { fail?: boolean }): Promise<{ revision: number }> };" }];
  function commandCall(body: string, invoke: AgentScriptToolBinding["invoke"], timeoutMs = 2000): AgentScriptCall {
    return { id: "commands", source: `${body}`, signal: new AbortController().signal,
      maxToolCalls: 10, timeoutMs, toolBindings: [{ name: "command", effect: "command", describeCommand: (_input, result) => result?.ok ? result.value as {revision:number} : {}, invoke }] };
  }
  it("allows catching a rejected command and making a new independent commit", async () => {
    let revision = 0;
    const call = commandCall('try{await tools.command({fail:true});}catch{} return await tools.command({});', async input =>
      (input as { fail?: boolean }).fail ? {ok:false,error:{code:"CONFLICT",message:"stale"}} : {ok:true,value:{revision:++revision}});
    expect(await executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, modules)).toMatchObject({
      ok:true, output:{revision:1}, receipt:{status:"completed",commands:[{status:"settled",ok:false,errorCode:"CONFLICT"},{status:"settled",ok:true,revision:1}]}
    });
    expect(revision).toBe(1);
  });
  it("retains all committed outcomes when later script execution fails", async () => {
    let revision = 0;
    const call = commandCall('await tools.command({}); await tools.command({}); throw new Error("stop");', async () => ({ok:true,value:{revision:++revision}}));
    expect(await executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, modules)).toMatchObject({
      ok:false, receipt:{status:"interrupted",commands:[{revision:1,ok:true},{revision:2,ok:true}]}
    });
    expect(revision).toBe(2);
  });
  it("runs an independent command beside an unused draft without publishing that draft", async () => {
    const invoke = vi.fn(async () => ({ok:true as const,value:null}));
    const transaction = {tools:[],hasChanges:()=>false,prepare:vi.fn(),commit:vi.fn(),discard:vi.fn()};
    const open = vi.fn(() => ({transaction,toolBindings:[]}));
    const call = commandCall('await tools.command({}); return null;', invoke);
    expect(await executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, modules, open))
      .toMatchObject({ok:true,receipt:{status:"completed",commands:[{ok:true}]}});
    expect(invoke).toHaveBeenCalledOnce();
    expect(transaction.prepare).not.toHaveBeenCalled();
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(transaction.discard).toHaveBeenCalledOnce();
  });
  it("does not publish a world draft for a multiplexed command query", async () => {
    const transaction = {tools:[],hasChanges:()=>false,prepare:vi.fn(),commit:vi.fn(),discard:vi.fn()};
    const call = commandCall('return await tools.command({});', async () => ({ok:true,value:{revision:0}}));
    call.toolBindings[0].describeCommand = () => null;
    const result = await executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, modules,
      () => ({transaction,toolBindings:[]}));
    expect(result).toMatchObject({ok:true,receipt:{status:"completed"}});
    expect(result.receipt?.commands).toBeUndefined();
    expect(transaction.prepare).not.toHaveBeenCalled();
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(transaction.discard).toHaveBeenCalledOnce();
  });
  it("keeps an in-flight command outcome unknown on timeout", async () => {
    const call = commandCall('return await tools.command({});', () => new Promise(() => {}), 10);
    expect(await executeAgentEdit(new JavaScriptAgentScriptRuntime(), checkerAdapter, call, modules)).toMatchObject({ok:false,error:{code:"SCRIPT_TIMEOUT"},receipt:{status:"interrupted",commands:[{status:"unknown"}]}});
  });
});

describe("independent command admission and compact facts", () => {
  const unchecked = { check: async () => undefined };
  function run(source: string, bindings: AgentScriptToolBinding[], onTrace?: AgentScriptCall["onTrace"], maxToolCalls = 200) {
    return executeAgentEdit(new JavaScriptAgentScriptRuntime(), unchecked, {
      id: "bounded", source: `${source}`, toolBindings: bindings,
      signal: new AbortController().signal, timeoutMs: 2000, maxToolCalls, onTrace
    }, []);
  }
  it.each([false, true])("blocks caught ambiguous writes and permits multiplexed verification (host throws: %s)", async throws => {
    let writes = 0, reads = 0;
    const binding: AgentScriptToolBinding = {
      name: "command", effect: "command", describeCommand: input =>
        (input as {read?:boolean}).read ? null : {commandId:"attempt",scopeId:"scope"},
      invoke: async input => {
        if ((input as {read?:boolean}).read) { reads++; return {ok:true,value:{writes}}; }
        writes++;
        if (throws) throw new Error("after commit");
        return {ok:false,error:{code:"HOST_FAILURE",message:"after commit",executed:true}};
      }
    };
    const outcome = await run('try{await tools.command({});}catch{} const verified=await tools.command({read:true}); try{await tools.command({});}catch{} return verified;', [binding]);
    expect(outcome).toMatchObject({ok:false,error:{code:"COMMAND_OUTCOME_UNKNOWN",retryable:false},receipt:{status:"interrupted",commands:[{status:"unknown",commandId:"attempt"}]}});
    expect(outcome.receipt?.commands).toHaveLength(1);
    expect({writes,reads}).toEqual({writes:1,reads:1});
  });
  it("admits independent parallel writes while their outcomes are still pending", async () => {
    const release = Promise.withResolvers<void>();
    let writes = 0;
    const pending = run('return await Promise.all([tools.command({}),tools.command({})]);', [{name:"command",effect:"command",invoke:async()=>{
      writes++; if(writes===2) release.resolve(); await release.promise; return {ok:true,value:null};
    }}]);
    expect(await pending).toMatchObject({ok:true,receipt:{commands:[{status:"settled",ok:true},{status:"settled",ok:true}]}});
    expect(writes).toBe(2);
  });
  it("keeps raw query/command data and diagnostic stacks in Trace only", async () => {
    const marker = "RAW_TRACE_ONLY";
    let trace: Parameters<NonNullable<AgentScriptCall["onTrace"]>>[0] | undefined;
    const outcome = await run('const rows=await tools.command({read:true}); try{await tools.command({});}catch{} return {count:rows.length};', [{
      name:"command",effect:"command",describeCommand:input=>(input as {read?:boolean}).read?null:{commandId:"known-rejection"},
      invoke:async input=>(input as {read?:boolean}).read?{ok:true,value:Array.from({length:400},()=>({detail:marker.repeat(8)}))}:
        {ok:false,error:{code:"CONFLICT",message:marker,executed:false,stack:marker,details:{raw:marker}}}
    }], value=>{trace=value;});
    expect(outcome).toMatchObject({ok:true,output:{count:400},receipt:{commands:[{ok:false,errorCode:"CONFLICT",commandId:"known-rejection"}]}});
    expect(JSON.stringify(outcome)).not.toContain(marker);
    expect(JSON.stringify(trace?.toolCalls)).toContain(marker);
  });
  it("reserves receipt capacity before writes and preserves every earlier commit", async () => {
    const {MAX_COMMAND_RECEIPT_BYTES} = await import("../src/ai-chat/agent-command-receipts");
    let writes=0;
    const outcome=await run('for(let i=0;i<200;i++) await tools.command({}); return null;', [{
      name:"command",effect:"command",describeCommand:()=>({commandId:"x".repeat(128),scopeId:"y".repeat(128)}),
      invoke:async()=>({ok:true,value:{revision:++writes}})
    }]);
    expect(outcome).toMatchObject({ok:false,error:{code:"COMMAND_RECEIPT_LIMIT"},receipt:{status:"interrupted"}});
    expect(writes).toBeGreaterThan(1);
    expect(outcome.receipt?.commands).toHaveLength(writes);
    expect(outcome.receipt?.commands?.every(c=>c.status==="settled"&&c.ok)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(outcome.receipt?.commands)).length).toBeLessThanOrEqual(MAX_COMMAND_RECEIPT_BYTES);
  });
});

it("rejects invalid receipt identity before host invocation without poisoning a subsequent valid command", async () => {
  let writes=0;
  const outcome=await executeAgentEdit(new JavaScriptAgentScriptRuntime(),{check:async()=>undefined},{
    id:"identity",source:'try{await tools.command({invalid:true});}catch{} return await tools.command({});',
    signal:new AbortController().signal,maxToolCalls:5,timeoutMs:2000,toolBindings:[{
      name:"command",effect:"command",describeCommand:input=>({commandId:(input as {invalid?:boolean}).invalid?"x".repeat(129):"valid"}),
      invoke:async()=>({ok:true,value:{revision:++writes}})
    }]
  },[]);
  expect(outcome).toMatchObject({ok:true,receipt:{status:"completed",commands:[{commandId:"valid",ok:true,status:"settled"}]}});
  expect(outcome.receipt?.commands).toHaveLength(1);
  expect(writes).toBe(1);
});


describe("coexisting draft and independent capabilities", () => {
  it("uses live reads outside draft ownership without publishing an unused draft",async()=>{
    const test=harness('return await tools.observe({});');
    const observe:AgentScriptToolBinding={name:"observe",effect:"read",invoke:async()=>({ok:true,value:{count:3}})};
    test.call.toolBindings=[...test.bindings,observe];
    const result=await executeAgentEdit(new JavaScriptAgentScriptRuntime(),checkerAdapter,test.call,
      [{id:"observe.d.ts",imports:[],source:'declare const tools:{observe(input:{}):Promise<{count:number}>};'}],test.open);
    expect(result).toMatchObject({ok:true,output:{count:3},receipt:{status:"completed"}});
    expect(test.transaction.commit).not.toHaveBeenCalled();expect(test.transaction.discard).toHaveBeenCalledOnce();
  });
  it("still binds authoring reads to their draft instead of the live tool with the same name",async()=>{
    const test=harness('await tools.create({name:"new"}); return await tools.list();');
    const live=vi.fn(async()=>({ok:true as const,value:["old"]}));
    test.call.toolBindings=test.call.toolBindings.map(binding=>binding.name==="list"?{...binding,invoke:live}:binding);
    expect(await test.run()).toMatchObject({ok:true,output:["new"],receipt:{status:"committed"}});
    expect(live).not.toHaveBeenCalled();
  });
  function mixed(body: string) {
    const test = harness(body);
    let revision = 0;
    const command: AgentScriptToolBinding = {
      name:"command", effect:"command",
      describeCommand: input => (input as {read?: boolean}).read ? null : {commandId:"plant"},
      invoke:vi.fn(async input => ({ok:true as const,value:{revision:(input as {read?: boolean}).read ? revision : ++revision}}))
    };
    test.call.toolBindings = [...test.bindings,command];
    const modules = [{id: "mixed.d.ts", imports: [], source: `declare const tools: {
      create(input: { name: string }): Promise<{ id: number }>;
      list(): Promise<string[]>;
      fail(): Promise<never>;
      command(input: { read?: boolean }): Promise<{ revision: number }>;
    };`}];
    return {...test,command,revision:()=>revision,
      run:()=>executeAgentEdit(new JavaScriptAgentScriptRuntime(),checkerAdapter,test.call,modules,test.open)};
  }
  it("commits edits with an unused command registered and reads its draft", async () => {
    const test = mixed('await tools.create({name:"cube"}); return await tools.list();');
    const result = await test.run();
    expect(result).toMatchObject({ok:true,output:["cube"],receipt:{status:"committed"}});
    expect(result.receipt?.commands).toBeUndefined();
    expect(test.state.names).toEqual(["cube"]);
    expect(test.command.invoke).not.toHaveBeenCalled();
  });
  it.each([false,true])("supports both write modes in one script (command first: %s)", async commandFirst => {
    const calls = ['await tools.create({name:"cube"});','await tools.command({});'];
    if (commandFirst) calls.reverse();
    const test = mixed(`${calls.join(" ")} return await tools.list();`);
    expect(await test.run()).toMatchObject({ok:true,output:["cube"],receipt:{status:"committed",commands:[{ok:true,commandId:"plant"}]}});
    expect(test.state.names).toEqual(["cube"]);
    expect(test.revision()).toBe(1);
  });
  it("allows multiplexed command queries without creating command receipts", async () => {
    const test = mixed('await tools.command({read:true}); await tools.create({name:"cube"}); return await tools.command({read:true});');
    const result = await test.run();
    expect(result).toMatchObject({ok:true,output:{revision:0},receipt:{status:"committed"}});
    expect(result.receipt?.commands).toBeUndefined();
  });
  it.each(['throw new Error("stop");','try{await tools.fail();}catch{} return null;'])("retains committed commands while discarding failed draft work: %s", async tail => {
    const test = mixed(`await tools.create({name:"cube"}); await tools.command({}); ${tail}`);
    expect(await test.run()).toMatchObject({ok:false,receipt:{status:"interrupted",commands:[{ok:true,commandId:"plant"}]}});
    expect(test.revision()).toBe(1);
    expect(test.state.names).toEqual([]);
    expect(test.transaction.discard).toHaveBeenCalledOnce();
  });
  it("blocks later draft writes after an ambiguous command but still permits verification", async () => {
    const test = mixed('try{await tools.command({});}catch{} await tools.command({read:true}); try{await tools.create({name:"blocked"});}catch{} return null;');
    test.command.invoke = async input => {
      if ((input as {read?:boolean}).read) return {ok:true,value:{revision:1}};
      throw new Error("commit outcome unavailable");
    };
    expect(await test.run()).toMatchObject({ok:false,error:{code:"COMMAND_OUTCOME_UNKNOWN",retryable:false},receipt:{status:"interrupted",commands:[{status:"unknown"}]}});
    expect(test.calls).toEqual([]);
    expect(test.transaction.commit).not.toHaveBeenCalled();
  });
  it("permits a caught nonexecuted command refusal while still committing the world draft", async () => {
    const test = mixed('await tools.create({name:"cube"}); try{await tools.command({});}catch{} return null;');
    test.command.invoke = async () => ({ok:false,error:{code:"VERSION_CONFLICT",message:"stale",executed:false}});
    expect(await test.run()).toMatchObject({ok:true,receipt:{status:"committed",commands:[{ok:false,errorCode:"VERSION_CONFLICT"}]}});
    expect(test.state.names).toEqual(["cube"]);
  });
  it("retains committed command facts when cancellation discards the world draft", async () => {
    const test = mixed('await tools.create({name:"cube"}); await tools.command({}); return null;');
    test.transaction.prepare = () => {test.controller.abort();};
    expect(await test.run()).toMatchObject({ok:false,error:{code:"SCRIPT_CANCELLED"},receipt:{status:"interrupted",commands:[{ok:true}]}});
    expect(test.revision()).toBe(1);
    expect(test.state.names).toEqual([]);
  });
  it("preserves command receipts when draft publication fails", async () => {
    const test = mixed('await tools.create({name:"cube"}); await tools.command({}); return null;');
    test.transaction.commit = () => {throw new Error("storage unavailable");};
    expect(await test.run()).toMatchObject({ok:false,error:{code:"EDIT_PUBLICATION_FAILED"},receipt:{status:"publication_failed",commands:[{ok:true}]}});
    expect(test.revision()).toBe(1);
  });
});

it.each(["success", "cancel-commit", "activation-failure", "prepare-failure"])("ends resource ownership independently of the outcome: %s",async outcome=>{
 const t=harness('await tools.create({name:"cube"});');
 const complete=vi.fn();t.transaction.complete=complete;
 if(outcome==="cancel-commit") {const commit=t.transaction.commit;t.transaction.commit=async()=>{const result=await commit();t.controller.abort();return result;};}
 if(outcome==="activation-failure")t.transaction.activate=()=>{throw Error("preview failed");};
 if(outcome==="prepare-failure")t.transaction.prepare=()=>{throw Error("invalid draft");};
 const result=await t.run();expect(complete).toHaveBeenCalledOnce();
 if(outcome==="prepare-failure"){expect(t.state.names).toEqual([]);expect(result.ok).toBe(false);}
 else{expect(t.state.names).toEqual(["cube"]);expect(result.receipt?.status).toBe("committed");expect(t.transaction.discard).not.toHaveBeenCalled();}
});
it("reports completion failures without erasing an accepted author edit",async()=>{
 const t=harness('await tools.create({name:"cube"});');t.transaction.complete=()=>{throw Error("release failed");};
 const result=await t.run();expect(result).toMatchObject({ok:true,receipt:{status:"committed",runtimeErrors:["Edit resource cleanup failed: release failed"]}});expect(t.state.names).toEqual(["cube"]);
});

describe("erasable TypeScript checking, stripping and execution", () => {
  const compileAdapter = {
    check: async (source: string, modules: Parameters<typeof checker.check>[1]) => checker.check(source, modules),
    checkAndCompile: async (source: string, modules: Parameters<typeof checker.compile>[1]) =>
      checker.compile(source, modules)
  };
  const tsDeclarations = [
    {
      id: "ts-tools.d.ts",
      imports: [],
      source: `
        type Anchor = { kind: "point"; x: number; y: number; z: number } | { kind: "viewer" };
        type Target = { anchor: Anchor; placement: { snapTo: "ground" | "water" } };
        type AssetRead = { path: string } & (
          | { kind: "text"; content: string }
          | { kind: "structured"; data: unknown }
        );
        declare const tools: {
          readMat(input: { path: string }): Promise<AssetRead>;
          place(input: { target: Target; coords: [number, number, number] }): Promise<{ ok: boolean; label: string }>;
        };
      `
    }
  ];

  it("typechecks, erases and executes erasable TypeScript syntax end-to-end while keeping trace.source intact", async () => {
    const source = [
      'type ShaderEntry = { name: string; value: number };',
      'interface MatPayload { shaderData: ShaderEntry[]; }',
      'function firstOrThrow<T>(items: T[]): T {',
      '  return items[0]!;',
      '}',
      'function format(x: number): string;',
      'function format(x: string): string;',
      'function format(x: number | string): string { return String(x); }',
      'interface Labeler { label(): string; }',
      'class PointHelper implements Labeler {',
      '  declare ghost?: string;',
      '  private readonly prefix: string;',
      '  constructor(prefix: string) { this.prefix = prefix; }',
      '  public label(this: PointHelper, suffix?: string): string { return `${this.prefix}:${suffix ?? "ok"}`; }',
      '}',
      'const mat = await tools.readMat({ path: "a.mat" });',
      'if (mat.kind !== "structured") throw new Error("not structured");',
      'const payload = mat.data as MatPayload;',
      'const entry = firstOrThrow<ShaderEntry>(payload.shaderData);',
      'const coords: [number, number, number] = [1, entry.value, 3];',
      'const target = {',
      '  anchor: { kind: "point", x: 1, y: 2, z: 3 },',
      '  placement: { snapTo: "ground" }',
      '} as const satisfies { anchor: { kind: "point"; x: number; y: number; z: number }; placement: { snapTo: "ground" } };',
      'const res = await tools.place({ target, coords });',
      'const helper = new PointHelper("p");',
      'const angle = entry.value as number;',
      'const rawCount = 1',
      'type AsiGuard = { x: number }',
      '(rawCount as number).toFixed(0);',
      'return { label: `${res.label}:${helper.label(format(angle))}` };'
    ].join("\n");
    let capturedTrace: Parameters<NonNullable<AgentScriptCall["onTrace"]>>[0] | undefined;
    const result = await executeAgentEdit(
      new JavaScriptAgentScriptRuntime(),
      compileAdapter,
      {
        id: "ts-e2e",
        source,
        signal: new AbortController().signal,
        maxToolCalls: 10,
        timeoutMs: 2_000,
        onTrace: (t) => {
          capturedTrace = t;
        },
        toolBindings: [
          {
            name: "readMat",
            effect: "read",
            invoke: async () => ({
              ok: true,
              value: { path: "a.mat", kind: "structured", data: { shaderData: [{ name: "u_depth", value: 7 }] } }
            })
          },
          {
            name: "place",
            effect: "read",
            invoke: async (input) => ({
              ok: true,
              value: { ok: true, label: JSON.stringify(input) }
            })
          }
        ]
      },
      tsDeclarations
    );
    expect(result).toMatchObject({ ok: true, receipt: { status: "completed" } });
    expect((result as { ok: true; output: { label: string } }).output.label).toContain('"snapTo":"ground"');
    expect((result as { ok: true; output: { label: string } }).output.label).toContain("p:7");
    expect(capturedTrace?.source).toBe(source);
  });

  it("maps a runtime throw to the submitted TypeScript line and column", async () => {
    const source = [
      "interface MultiLine {",
      "  a: number;",
      "  b: string;",
      "}",
      "const v: MultiLine = {",
      "  a: 1,",
      '  b: "x"',
      "} as const;",
      'const offset: number = 0;              throw new Error(`boom:${v.a}`);'
    ].join("\n");
    const result = await executeAgentEdit(
      new JavaScriptAgentScriptRuntime(),
      compileAdapter,
      {
        id: "ts-line",
        source,
        signal: new AbortController().signal,
        maxToolCalls: 10,
        timeoutMs: 2_000,
        toolBindings: []
      },
      []
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "SCRIPT_RUNTIME_ERROR",
        location: { source: "execute.code", line: 9, column: source.split("\n")[8].indexOf("new Error") + 1 }
      }
    });
  });

  it.each([1, 3])("uses a custom checker's submitted-source map for line %i", async (line) => {
    const ts = await import("typescript");
    const source = "\n".repeat(line - 1) + 'const n: number = 1; throw new Error("sample");';
    const result = await executeAgentEdit(new JavaScriptAgentScriptRuntime(), {
      ...checkerAdapter,
      checkAndCompile: async (body) => {
        const emitted = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2023, sourceMap: true } });
        return { executableSource: emitted.outputText, executableSourceMap: emitted.sourceMapText };
      }
    }, { id: "custom-map", source, signal: new AbortController().signal, timeoutMs: 2000, maxToolCalls: 1, toolBindings: [] }, []);
    expect(result).toMatchObject({ ok: false, error: { location: { source: "execute.code", line, column: 28 } } });
  });

  it.each(["tools", "assets"])("checks %s member access with ordinary JS and TS diagnostics", (name) => {
    const modules = [{ id: "host.d.ts", source: `declare const ${name}: { read(): number };` }];
    const indexed = `const alias = ${name}; return alias["missing"];`;
    expect(checker.check(indexed, modules)).toBeUndefined();
    expect(checker.check("type Marker = number;\n" + indexed, modules)?.details).toMatchObject({ diagnostics: [{ code: 7053 }] });
    expect(checker.check(`return ${name}.missing;`, modules)?.details).toMatchObject({ diagnostics: [{ code: 2339 }] });
    expect(checker.check(`function pick(${name}: { brush: number }) { return ${name}.brush; } return pick({ brush: 7 });`, modules)).toBeUndefined();
  });

  it("keeps legacy JavaScript inference for unannotated helpers and dynamic dictionaries", () => {
    const code = [
      "const results = [];",
      "const byType = {};",
      "let committed = null;",
      'for (let i = 0; i < 2; i++) {',
      '  committed = { id: i, kind: i === 0 ? "a" : "b" };',
      '  byType[committed.kind] = (byType[committed.kind] || 0) + 1;',
      '  results.push({ ok: true, id: committed.id });',
      "}",
      "function add(a, b) { return a + b; }",
      "return { results, byType, sum: add(1, 2) };"
    ].join("\n");
    const compiled = checker.compile(code, []);
    expect(compiled.error).toBeUndefined();
    expect(compiled.executableSource).toBeDefined();
  });

  it.each([
    ["enum", "enum Color { Red = 1 }\nreturn Color.Red;"],
    ["namespace", "namespace Foo { export const x = 1; }\nreturn Foo.x;"],
    ["parameter property", "class A { constructor(public x: number) {} }\nreturn new A(1).x;"],
    ["decorator", "function dec(target: unknown) {}\n@dec\nclass A {}\nreturn new A();"],
    ["angle-bracket assertion", "const x: unknown = 1;\nreturn <number>\n  x;"],
    ["auto-accessor", "class A { accessor x: number = 1; }\nreturn new A().x;"]
  ])("rejects non-erasable TypeScript syntax (%s) with SCRIPT_UNSUPPORTED", (_label, source) => {
    const compiled = checker.compile(source, []);
    expect(compiled.error).toMatchObject({
      code: "SCRIPT_UNSUPPORTED",
      phase: "check",
      location: { source: "execute.code", line: expect.any(Number) }
    });
    expect(compiled.executableSource).toBeUndefined();
  });

  it.each([
    ["single-line generic arrow", "function make() {return <T,>(x: T) => x;} return typeof make();", "function"],
    ["typed arrow", "const f = (x: number): number => x + 1; return f(4);", 5],
    ["multiline generic arrow after return", "function make() {\n  return <\n    T,\n  >(x: T) => x;\n}\nreturn typeof make();", "function"],
    ["multiline async generic arrow", "const f = async <\n  T,\n>(x: T) => x;\nreturn await f(1);", 1],
    ["multiline arrow return type before =>", "const f = (x: number):\n  number => x;\nreturn f(1);", 1],
    ["U+2028 generic arrow after return", "function make() { return <\u2028T,\u2028>(x: T) => x; }\nreturn typeof make();", "function"],
    ["U+2029 arrow return type before =>", "const f = (x: number):\u2029 number => x;\nreturn f(1);", 1],
  ] as const)("executes %s with TypeScript semantics", async (_name, source, expected) => {
    const result = await executeAgentEdit(
      new JavaScriptAgentScriptRuntime(),
      compileAdapter,
      {
        id: "ts-arrow",
        source,
        signal: new AbortController().signal,
        maxToolCalls: 10,
        timeoutMs: 2_000,
        toolBindings: []
      },
      []
    );
    expect(result).toMatchObject({ ok: true, output: expected, receipt: { status: "completed" } });
  });

  it("preserves legacy JS semantics, expando objects, recursive helpers, and JSDoc @type checks", async () => {
    const runJs = (id: string, source: string) =>
      executeAgentEdit(
        new JavaScriptAgentScriptRuntime(),
        compileAdapter,
        {
          id,
          source,
          signal: new AbortController().signal,
          maxToolCalls: 10,
          timeoutMs: 2_000,
          toolBindings: []
        },
        []
      );

    // Ambiguous `< ... >` stays relational comparison in JS-first mode, returning false (not [0]).
    expect(await runJs("js-ambiguous", "function cmp(c) {\n  return Array.of < Object > (c);\n}\nreturn cmp(0);")).toMatchObject({
      ok: true,
      output: false,
      receipt: { status: "completed" }
    });

    // Plain JS expando object property assignment stays valid under checkJs.
    expect(await runJs("js-expando", "const r = {}; r.count = 1; return r.count;")).toMatchObject({
      ok: true,
      output: 1,
      receipt: { status: "completed" }
    });

    // Recursive untyped JS function keeps base noImplicitAny=false behavior (no TS7023).
    expect(
      await runJs("js-recursive", "function count(n) { return n ? 1 + count(n - 1) : 0; }\nreturn count(3);")
    ).toMatchObject({
      ok: true,
      output: 3,
      receipt: { status: "completed" }
    });

    // JSDoc @type annotations remain enforced in JS mode.
    expect(await runJs("js-jsdoc", '/** @type {number} */\nconst count = "one"; return count;')).toMatchObject({
      ok: false,
      error: { code: "SCRIPT_CHECK_FAILED", message: expect.stringContaining("TS2322") },
      receipt: { status: "rejected" }
    });
  });

  it("preserves ASI statement boundaries after erasing trailing as, satisfies, or type annotations", async () => {
    const runTs = (id: string, source: string) =>
      executeAgentEdit(
        new JavaScriptAgentScriptRuntime(),
        compileAdapter,
        {
          id,
          source,
          signal: new AbortController().signal,
          maxToolCalls: 10,
          timeoutMs: 2_000,
          toolBindings: []
        },
        []
      );

    expect(
      await runTs(
        "asi-as-call",
        "let calls = 0;\nconst f = () => ++calls;\nconst callback = f as typeof f\n(1);\nreturn calls;"
      )
    ).toMatchObject({ ok: true, output: 0, receipt: { status: "completed" } });

    expect(
      await runTs(
        "asi-satisfies-call",
        "let calls = 0;\nconst f = () => ++calls;\nconst callback = f satisfies typeof f\n(1);\nreturn calls;"
      )
    ).toMatchObject({ ok: true, output: 0, receipt: { status: "completed" } });

    expect(
      await runTs(
        "asi-as-expr-stmt",
        "let calls = 0;\nconst f = () => ++calls;\nf as typeof f\n(1);\nreturn calls;"
      )
    ).toMatchObject({ ok: true, output: 0, receipt: { status: "completed" } });

    expect(
      await runTs(
        "asi-as-multiline-and-bracket",
        "let calls = 0;\nconst f = () => ++calls;\nconst callback = f as\n  typeof f\n[0];\nreturn typeof callback === 'function' ? calls : -1;"
      )
    ).toMatchObject({ ok: true, output: 0, receipt: { status: "completed" } });

    expect(
      await runTs(
        "asi-class-property",
        "const key = 'other';\nconst f = { other: 99 };\nclass Box {\n  value = f as typeof f\n  [key] = 1\n}\nconst box = new Box();\nreturn [box.value.other, box.other];"
      )
    ).toMatchObject({ ok: true, output: [99, 1], receipt: { status: "completed" } });

    // TypeScript itself parses `f!\\n(1)` as a single CallExpression `(f!)(1)`,
    // so erased execution must match TS semantics (1 call when callable, rejected on arity mismatch).
    expect(
      await runTs(
        "asi-nonnull-matches-ts-call",
        "let calls = 0;\nconst f: ((x?: number) => number) | null = () => ++calls;\nconst callback = f!\n(1);\nreturn [calls, callback];"
      )
    ).toMatchObject({ ok: true, output: [1, 1], receipt: { status: "completed" } });
  });

  it("invalidates re-added API declarations across bidirectional JS and TS service switches", () => {
    const isolated = new AgentJavaScriptChecker(agentTypecheckLibraries);
    const oldDecl = [{ id: "tools/api.d.ts", source: "declare const api: { old(): number };" }];
    const currentDecl = [{ id: "tools/api.d.ts", source: "declare const api: { current(): number };" }];
    try {
      // JS -> TS (removed) -> JS (re-added with same module id, new content)
      expect(isolated.check("return api.old();", oldDecl)).toBeUndefined();
      expect(isolated.check("const x: number = 1; return x;", [])).toBeUndefined();
      expect(isolated.check("return api.current();", currentDecl)).toBeUndefined();
      expect(isolated.check("return api.old();", currentDecl)).toMatchObject({
        code: "SCRIPT_CHECK_FAILED",
        message: expect.stringContaining("TS2339")
      });

      // TS -> JS (removed) -> TS (re-added with same module id, new content)
      expect(isolated.check("const v: number = api.old(); return v;", oldDecl)).toBeUndefined();
      expect(isolated.check("return 1;", [])).toBeUndefined();
      expect(isolated.check("const v: number = api.current(); return v;", currentDecl)).toBeUndefined();
      expect(isolated.check("const v: number = api.old(); return v;", currentDecl)).toMatchObject({
        code: "SCRIPT_CHECK_FAILED",
        message: expect.stringContaining("TS2339")
      });
    } finally {
      isolated.dispose();
    }
  });
});

describe("checker repair hints for union records, nullish expressions, and TS7006", () => {
  const sourceValueModules = [
    {
      id: "source-value.d.ts",
      source: `
        interface AssetRef { $ref: string; }
        interface EntityRef { $entity: string; }
        interface ComponentRef { $component: string; }
        type SourceValueRecord = { [key: string]: SourceValue };
        type SourceValue = null | string | number | boolean | AssetRef | EntityRef | ComponentRef | SourceValue[] | SourceValueRecord;
        declare const editor: {
          read(): Promise<{ props?: SourceValueRecord; children?: Array<{ name?: string }> }>;
        };
      `
    }
  ];

  it("gives a working narrowing hint for record + $-tagged ref unions instead of only excluding $ref", () => {
    const failed = checker.check('const rec = await editor.read(); const def = rec.props?.definition; console.log(def?.shared);', sourceValueModules);
    expect(failed?.code).toBe("SCRIPT_CHECK_FAILED");
    const firstDiag = (failed?.details as { diagnostics: Array<{ hint?: string }> }).diagnostics[0]!;
    expect(firstDiag.hint).toContain('"shared" in v');
    expect(firstDiag.hint).not.toContain('!("$ref" in v)');
    expect(
      checker.check(
        'const rec = await editor.read(); const def = rec.props?.definition; if (typeof def === "object" && def !== null && !Array.isArray(def) && "shared" in def) console.log(def.shared);',
        sourceValueModules
      )
    ).toBeUndefined();
    expect(
      checker.check(
        'const rec = await editor.read(); const def = rec.props?.definition; if (typeof def === "object" && def !== null && !Array.isArray(def)) console.log(def["shared"]);',
        sourceValueModules
      )
    ).toBeUndefined();
  });

  it("distinguishes direct nullish guards from callback-scoped nullish guards and explains TS7006", () => {
    const direct = checker.check('const rec = await editor.read(); console.log(rec.children.length);', sourceValueModules);
    const directDiag = (direct?.details as { diagnostics: Array<{ expression?: string; hint?: string }> }).diagnostics[0]!;
    expect(directDiag.expression).toBe("rec.children");
    expect(directDiag.hint).toContain("same scope");
    expect(directDiag.hint).not.toContain("callback");

    const inCb = checker.check('const rec = await editor.read(); (rec.children ?? []).map(c => c.name.toUpperCase());', sourceValueModules);
    const cbDiag = (inCb?.details as { diagnostics: Array<{ expression?: string; hint?: string }> }).diagnostics[0]!;
    expect(cbDiag.expression).toBe("c.name");
    expect(cbDiag.hint).toContain("callback");

    const ts7006 = checker.check('const fn = (x): number => x + 1; return fn(1);', sourceValueModules);
    const ts7006Diag = (ts7006?.details as { diagnostics: Array<{ code: number; hint?: string }> }).diagnostics[0]!;
    expect(ts7006Diag.code).toBe(7006);
    expect(ts7006Diag.hint).toContain("noImplicitAny");
  });

  it("offers a union-key guard that passes strict TypeScript checking", () => {
    const prefix = "const rec = await editor.read(); const def: SourceValue | undefined = rec.props?.definition;";
    const diagnostics = (checker.check(prefix + " console.log(def?.shared);", sourceValueModules)?.details as {
      diagnostics: Array<{ code: number; hint?: string }>;
    }).diagnostics;
    expect(diagnostics.find((entry) => entry.code === 2339)?.hint).toContain('"shared" in v');
    expect(diagnostics.find((entry) => entry.code === 2339)?.hint).not.toContain("bracket access");
    const bracket = checker.check(
      prefix + ' if (typeof def === "object" && def !== null && !Array.isArray(def)) console.log(def["shared"]);',
      sourceValueModules
    );
    expect(bracket?.details).toMatchObject({ diagnostics: expect.arrayContaining([expect.objectContaining({ code: 7053 })]) });
    expect(checker.check(
      prefix + ' if (typeof def === "object" && def !== null && !Array.isArray(def) && "shared" in def) console.log(def.shared);',
      sourceValueModules
    )).toBeUndefined();
  });
});
