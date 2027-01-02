import { afterEach, expect, it, vi } from "vitest";
import { WorkerAgentScriptChecker, type AgentCheckRequest } from "../src/ai-chat/agent-worker-checker";
import { createTestAgentLoop } from "./AIChatTestRuntime";
vi.mock("../src/ai-chat/asap-chat", () => ({ requestAsapChat: vi.fn() }));
import { requestAsapChat } from "../src/ai-chat/asap-chat";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function worker() {
  return {
    onmessage: undefined as any,
    onerror: undefined as any,
    onmessageerror: undefined as any,
    postMessage: vi.fn<(request: AgentCheckRequest) => void>(),
    terminate: vi.fn()
  };
}
it.each(["prewarm", "compile", "cache hit"])("acknowledges the declarations sent before a %s reply", async (phase) => {
  const w = worker();
  const checker = new WorkerAgentScriptChecker(() => w as unknown as Worker);
  const signal = new AbortController().signal;
  const module = { id: "tools.d.ts", source: "declare const before: number;" };
  const sent: AgentCheckRequest[] = [];
  w.postMessage.mockImplementation((message) => {
    sent.push(structuredClone(message));
  });
  const acknowledge = () => {
    const request = sent[sent.length - 1]!;
    w.onmessage({ data: { id: request.id } });
    return request;
  };
  if (phase === "cache hit") {
    checker.prewarm([module]);
    acknowledge();
  }
  const pending = phase === "prewarm" ? checker.prewarm([module]) : checker.check("return before;", [module], signal);
  module.source = "declare const after: number;";
  const first = acknowledge();
  await pending;
  expect(first.declarationsCached === true).toBe(phase === "cache hit");

  const changed = checker.check("return after;", [module], signal);
  const second = acknowledge();
  await changed;
  expect(second.declarations).toEqual([module]);
  const unchanged = checker.check("return after;", [module], signal);
  expect(acknowledge()).toMatchObject({ declarations: [], declarationsCached: true });
  await unchanged;
  checker.dispose();
});
it("reuses one Worker across type checks and rejects stale responses", async () => {
  const w = worker(),
    create = vi.fn(() => w as unknown as Worker),
    checker = new WorkerAgentScriptChecker(create);
  const signal = new AbortController().signal;
  const firstCheck = checker.check("return 1;", [], signal);
  const first = w.postMessage.mock.calls[0][0];
  w.onmessage({ data: { id: first.id } });
  expect(await firstCheck).toBeUndefined();
  const check = checker.check(first.source, [{ id: "tools.d.ts", source: "declare const tools: {};" }], signal);
  const second = w.postMessage.mock.calls[1][0];
  let settled = false;
  void check.then(() => {
    settled = true;
  });
  w.onmessage({ data: { id: first.id, error: { code: "stale" } } });
  await Promise.resolve();
  expect(settled).toBe(false);
  w.onmessage({
    data: { id: second.id, error: { code: "SCRIPT_CHECK_FAILED", phase: "check", message: "type error" } }
  });
  expect(await check).toMatchObject({ code: "SCRIPT_CHECK_FAILED" });
  expect(create).toHaveBeenCalledOnce();
  checker.dispose();
});
it.each(["abort", "timeout", "dispose"] as const)(
  "terminates pending checks on %s and can retry with a fresh Worker",
  async (reason) => {
    vi.useFakeTimers();
    const workers: ReturnType<typeof worker>[] = [];
    const checker = new WorkerAgentScriptChecker(() => {
      const w = worker();
      workers.push(w);
      return w as unknown as Worker;
    });
    const controller = new AbortController();
    const pending = checker.check("return 1;", [], controller.signal);
    if (reason === "abort") controller.abort();
    else if (reason === "dispose") checker.dispose();
    else await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toMatchObject({
      code: reason === "timeout" ? "SCRIPT_CHECK_UNAVAILABLE" : "SCRIPT_CANCELLED"
    });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    const retry = checker.check("return 1;", [], new AbortController().signal);
    workers[1].onmessage({ data: { id: workers[1].postMessage.mock.calls[0][0].id } });
    expect(await retry).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    checker.dispose();
  }
);
it("honors an injected checker hook before script-start, type checking, or transaction creation", async () => {
  vi.mocked(requestAsapChat)
    .mockReset()
    .mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [
        {
          id: "execute",
          type: "function",
          function: { name: "execute", arguments: JSON.stringify({ code: "await tools.unknown.call({});" }) }
        }
      ]
    })
    .mockResolvedValueOnce({ content: "done", finishReason: "stop", toolCalls: [] });
  const check = vi.fn(async () => undefined),
    beginEdit = vi.fn(),
    events: string[] = [];
  const agent = createTestAgentLoop({
    tools: [],
    definition: { scriptApi: { entries: [], modules: [] }, toolNames: [], beginEdit },
    scriptChecker: {
      preflight: async () => ({ code: "APP_PREFLIGHT", phase: "check", message: "App rejected the script" }),
      check
    }
  });
  agent.subscribe((event) => events.push(event.type));
  const result = await agent.run("test", {});
  expect(result.stageResults[0]).toMatchObject({
    ok: false,
    error: { code: "APP_PREFLIGHT" },
    receipt: { status: "rejected" }
  });
  expect(check).not.toHaveBeenCalled();
  expect(beginEdit).not.toHaveBeenCalled();
  expect(events).not.toContain("script_started");
  agent.dispose();
});

it("does not build an unused project namespace while requesting a model-only answer", async () => {
  vi.mocked(requestAsapChat).mockReset().mockResolvedValue({ content: "done", finishReason: "stop", toolCalls: [] });
  const paths = vi.fn(() => ["assets/a"]);
  const agent = createTestAgentLoop({ tools: [], definition: { scriptApi: { entries: [], modules: [] }, toolNames: [],
    projectFiles: [{ paths, read: () => "source" }] } });
  try {
    expect((await agent.run("answer only", {})).finalMessage).toBe("done");
    expect(paths).not.toHaveBeenCalled();
  } finally { agent.dispose(); }
});

it("forwards compiled JavaScript and its map from the checker Worker", async () => {
  const w = worker();
  const workerChecker = new WorkerAgentScriptChecker(() => w as unknown as Worker);
  const pending = workerChecker.checkAndCompile("const x: number = 1; return x;", [], new AbortController().signal);
  const req = w.postMessage.mock.calls[0][0];
  const compiled = {
    executableSource: "const x = 1;\nreturn x;",
    executableSourceMap: '{"version":3,"sources":["execute.ts"],"names":[],"mappings":"AACA"}'
  };
  w.onmessage({ data: { id: req.id, ...compiled } });
  expect(await pending).toEqual(compiled);
  workerChecker.dispose();
});

it("routes independent component lookups while a script is being checked without changing the acknowledged snapshot", async () => {
  const w = Object.assign(new EventTarget(), worker());
  const checker = new WorkerAgentScriptChecker(() => w as unknown as Worker);
  const declarations = [{ id: "api.d.ts", source: "declare const current: number;" }];
  const signal = new AbortController().signal;
  const query = { components: ["Inventory"], methods: ["list"], source: "export {};", dependencies: [] };
  const check = checker.check("return current;", declarations, signal);
  const first = checker.componentDeclarations(query, signal);
  const second = checker.componentDeclarations(query, signal);
  const [checkId, firstId, secondId] = w.postMessage.mock.calls.map(([request]) => request.id);
  const reply = (id: number, projection?: unknown) => {
    const event = new MessageEvent("message", { data: { id, projection } });
    w.onmessage(event);
    w.dispatchEvent(event);
  };
  const answer = { methods: new Map(), commands: new Set(["list"]) };
  reply(secondId, answer);
  reply(checkId);
  reply(firstId);
  expect(await first).toBeUndefined();
  expect(await second).toEqual(answer);
  expect(await check).toBeUndefined();
  const next = checker.check("return current;", declarations, signal);
  const [request] = w.postMessage.mock.calls.at(-1)!;
  expect(request.declarationsCached).toBe(true);
  reply(request.id);
  expect(await next).toBeUndefined();
  checker.dispose();
});

it("releases pending component queries on cancellation and Worker shutdown", async () => {
  const w = Object.assign(new EventTarget(), worker());
  const checker = new WorkerAgentScriptChecker(() => w as unknown as Worker);
  const controller = new AbortController();
  const query = { components: ["Inventory"], methods: ["list"], source: "export {};", dependencies: [] };
  const pending = checker.componentDeclarations(query, controller.signal);
  const sibling = checker.componentDeclarations(query, new AbortController().signal);
  controller.abort();
  expect(await pending).toBeUndefined();
  expect(w.terminate).not.toHaveBeenCalled();
  checker.dispose();
  expect(await sibling).toBeUndefined();
  expect(w.terminate).toHaveBeenCalledOnce();
});
