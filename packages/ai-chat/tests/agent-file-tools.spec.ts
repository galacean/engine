import { TestWorker } from "../../project/tests/TestRegexWorker";
import { presentScriptOutput } from "../src/ai-chat/agent-output";
import { projectTrajectory } from "../src/ai-chat/trajectory/trajectory-model";
import { AgentTraceStore } from "../src/ai-chat/agent-trace";
import { afterEach, expect, it, vi } from "vitest";
import { createTestAgentLoop } from "./AIChatTestRuntime";
import { AgentJavaScriptChecker } from "../src/ai-chat/agent-script-checker";
import { agentTypecheckLibraries } from "../src/script-checking/typecheck-libraries";
import { AgentArtifacts } from "../src/ai-chat/agent-artifacts";
import { buildAgentToolDefinitions, parseAgentToolCall } from "../src/ai-chat/agent-protocol";
vi.mock("../src/ai-chat/asap-chat", () => ({ requestAsapChat: vi.fn() }));
import { requestAsapChat } from "../src/ai-chat/asap-chat";

afterEach(() => vi.unstubAllGlobals());
const request = vi.mocked(requestAsapChat);
const definition = {
  scriptApi: {
    hostNotes: "# Host",
    entries: [],
    modules: [],
    documents: [{ path: "skills/fixture/guide.md", content: "before\nneedle\nafter" }]
  },
  toolNames: []
};
const final = { content: "done", toolCalls: [], finishReason: "stop" as const };
const execute = (body: string) => ({
  content: "",
  toolCalls: [
    {
      id: crypto.randomUUID(),
      type: "function" as const,
      function: { name: "execute", arguments: JSON.stringify({ code: `${body}` }) }
    }
  ],
  finishReason: "tool_calls" as const
});
const last = () =>
  JSON.parse(
    request.mock.calls
      .at(-1)![0]
      .messages.filter((m) => m.role === "tool")
      .at(-1)!.content
  );

const fileCall = (name: string, input: unknown, id: string = crypto.randomUUID()) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(input) }
});
it("exposes native file tools and rejects removed entrypoints", () => {
  expect(buildAgentToolDefinitions(definition).map((t) => t.function.name)).toEqual([
    "execute",
    "read",
    "write",
    "edit",
    "delete",
    "glob",
    "grep",
    "lookup_execute_api"
  ]);
  for (const name of ["read_tool", "list_tool", "search_tool"])
    expect(() => parseAgentToolCall(fileCall(name, {}))).toThrow("未注册");
});
it("returns independent file results and errors from one response without opening an edit", async () => {
  vi.stubGlobal("Worker", TestWorker);
  const open = vi.fn(() => {
    throw new Error("must not open");
  });
  request.mockReset();
  request
    .mockResolvedValueOnce({
      content: "inspect",
      finishReason: "tool_calls",
      toolCalls: [
        fileCall("read", { file_path: "skills/fixture/guide.md" }, "a"),
        fileCall("read", { file_path: "missing" }, "b"),
        fileCall("glob", { pattern: "**/*.md" }, "c"),
        fileCall("grep", { path: "skills/fixture/guide.md", pattern: "needle" }, "d"),
        { id: "e", type: "function", function: { name: "execute", arguments: '{"code":42}' } },
        fileCall("read", { file_path: "skills/fixture/guide.md" }, "f")
      ]
    })
    .mockResolvedValueOnce(final);
  const loop = createTestAgentLoop({ definition: { ...definition, beginEdit: open }, tools: [] });
  const store = new AgentTraceStore({ enabled: true });
  const id = store.begin({ input: "inspect", inputSource: "text" });
  loop.subscribe((event) => store.captureAgentEvent(event));
  await loop.run("inspect", { debugMode: true });
  store.finish(id, "completed");
  expect(open).not.toHaveBeenCalled();
  const replies = request.mock.calls[1][0].messages.filter((m) => m.role === "tool");
  expect(replies.map((m) => m.toolCallId)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(replies[0].content).toContain("2: needle");
  expect(replies[1].content).toContain("Error:");
  expect(replies[2].content).toContain("skills/fixture/guide.md");
  expect(replies[3].content).toContain("Line 2: needle");
  expect(replies[4].content).toContain("INVALID_TOOL_CALL");
  expect(replies[5].content).toContain("2: needle");
  expect(request).toHaveBeenCalledTimes(2);
  const trajectory = projectTrajectory(store.getLastTrace()!);
  expect(trajectory.cells.filter((c) => c.kind === "assistant")).toHaveLength(2);
  const cells = trajectory.cells.filter((c) => c.kind === "tool");
  expect(cells.map((c) => c.callId).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
});

it("retains separate console/return, permits no return, and preserves error diagnostics", async () => {
  request.mockReset();
  request.mockResolvedValueOnce(execute('console.warn("warning", {n:1});')).mockResolvedValueOnce(final);
  const loop = createTestAgentLoop({ definition, tools: [] });
  await loop.run("log", {});
  expect(last()).toMatchObject({
    ok: true,
    returnValuePresent: false,
    console: [{ level: "warn", args: ["warning", { n: 1 }] }]
  });
  request.mockReset();
  request
    .mockResolvedValueOnce(execute('console.log("before"); throw new Error("broken");'))
    .mockResolvedValueOnce(final);
  await loop.run("error", {});
  expect(last()).toMatchObject({
    ok: false,
    console: [{ level: "log", args: ["before"] }],
    phase: "execution",
    location: { source: "execute.code" }
  });
  expect(last().error).toContain("broken");
});

it("recovers complete Console and Return from spilled output through external read pages", async () => {
  const text = '中文😀"\\\n\u0000'.repeat(10000);
  const pages: string[] = [];
  let outputFile = "", reads = 0;
  request.mockReset();
  request.mockResolvedValueOnce(execute(`const text = ${JSON.stringify(text.slice(0, 8))}.repeat(10000); console.log(text); return {text};`))
    .mockImplementation(async ({ messages }) => {
      const reply = messages.filter(m => m.role === "tool").at(-1)!.content;
      if (!outputFile) {
        const result = JSON.parse(reply);
        expect(result).toMatchObject({ ok: true, outputFile: expect.stringMatching(/^\.ai\/outputs\//) });
        outputFile = result.outputFile;
      } else {
        expect(reply).not.toContain("line truncated");
        const rows = reply.split("\n").filter(line => /^\d+: /.test(line));
        pages.push(...rows.map(line => line.replace(/^\d+: /, "")));
        const next = /Continue with read offset=(\d+)/.exec(reply);
        if (!next) return final;
        expect(++reads).toBeLessThan(150);
        return { content: "", finishReason: "tool_calls", toolCalls: [fileCall("read", {
          file_path: outputFile, offset: Number(next[1])
        })] };
      }
      return { content: "", finishReason: "tool_calls", toolCalls: [fileCall("read", { file_path: outputFile })] };
    });
  await createTestAgentLoop({ definition, tools: [] }).run("large", {});
  expect(reads).toBeGreaterThan(1);
  const artifact = JSON.parse(pages.join("\n"));
  expect(artifact.format).toBe("chunked-json");
  expect(JSON.parse(artifact.chunks.join(""))).toEqual({
    console: [{ level: "log", args: [text] }], returnValue: { text }, returnValuePresent: true
  });
  const executed = request.mock.calls.at(-1)![0].messages.filter(m => m.role === "assistant")
    .flatMap(m => m.toolCalls ?? []).filter(call => call.function.name === "execute");
  expect(executed).toHaveLength(1);
});

it.each([
  { paths: ["a"] }, { file_path: "" }, { file_path: "../a" },
  { file_path: "a", offset: 0 }, { file_path: "a", limit: 2001 },
  { file_path: "a", column: 1 }, { file_path: "a", extra: true }
])("validates the actual external read schema: %j", async args => {
  request.mockReset();
  request.mockResolvedValueOnce({ content: "", finishReason: "tool_calls", toolCalls: [fileCall("read", args)] })
    .mockResolvedValueOnce(final);
  await createTestAgentLoop({ definition, tools: [] }).run("read", {});
  expect(request.mock.calls[1][0].messages.filter(m => m.role === "tool").at(-1)!.content).toMatch(/^Error:/);
});

it("rejects removed script file APIs with the retained simplified TSC", () => {
  const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
  expect(checker.check('return await files.read({file_path:"README.md"});', [])).toMatchObject({
    code: "SCRIPT_CHECK_FAILED",
    phase: "check"
  });
  expect(checker.check('console.log("ready"); return 1;', [])).toBeUndefined();
  checker.dispose();
});

it("keeps immutable artifacts and execution receipts when output storage fills", () => {
  const store = new AgentArtifacts(256);
  const path = store.save("first", "saved");
  const receipt = { executionId: "second", status: "committed" as const, transactionId: "tx" };
  const result = presentScriptOutput({ ok: true, output: "x".repeat(70000), receipt }, (content) =>
    store.save("second", content)
  );
  expect(result).toMatchObject({
    ok: true,
    receipt,
    output: { truncated: true, reason: expect.stringContaining("storage limit") }
  });
  expect(result.outputFile).toBeUndefined();
  expect(result.console?.at(-1)?.args[0]).toContain("could not be saved");
  expect(store.provider.read(path)).toBe("saved");
  store.clear();
  expect([...store.provider.paths()]).toEqual([]);
});

it("renders separate Console and Return blocks and keeps the existing failure detail", async () => {
  for (const body of [
    'console.log("progress"); return null;',
    'console.warn("before error"); throw new Error("broken");'
  ]) {
    request.mockReset();
    request.mockResolvedValueOnce(execute(body)).mockResolvedValueOnce(final);
    const loop = createTestAgentLoop({ definition, tools: [] });
    const store = new AgentTraceStore({ enabled: true });
    const id = store.begin({ input: "run", inputSource: "text" });
    loop.subscribe((event) => store.captureAgentEvent(event));
    await loop.run("run", { debugMode: true });
    store.finish(id, "completed");
    const tool = projectTrajectory(store.getLastTrace()!).cells.find((cell) => cell.kind === "tool")!;
    const blocks = tool.outputBlocks?.map((block) => ("content" in block ? block.content : "")) ?? [];
    expect(blocks[0]).toMatch(/^Console\n/);
    if (body.includes("throw")) {
      expect(tool.status).toBe("failed");
      expect(tool.outputDetail).toContain("SCRIPT_RUNTIME_ERROR");
      expect(tool.outputDetail).toContain("execute.code");
    } else expect(blocks).toContain("Return\nnull");
  }
});

it("preserves Console and Return contents in both model feedback and trace", async () => {
  request.mockReset();
  request.mockResolvedValueOnce(execute('const data = { text: "channel-marker".repeat(200) }; console.log(JSON.stringify(data)); return data;'))
    .mockResolvedValueOnce(final);
  const loop = createTestAgentLoop({ definition, tools: [] });
  const events: import("../src/ai-chat/agent-types").AgentEvent[] = [];
  loop.subscribe(event => events.push(event));
  await loop.run("inspect", {});
  const feedback = last();
  expect(feedback.console[0].args[0]).toBe(JSON.stringify(feedback.result));
  expect(feedback.result.text).toBe("channel-marker".repeat(200));
  const finished = events.find(event => event.type === "script_finished");
  expect(finished?.type === "script_finished" && finished.result).toMatchObject({
    ok: true, output: feedback.result, console: feedback.console
  });
});

it("settles every admitted call before applying the script repair limit", async () => {
  request.mockReset();
  request.mockResolvedValueOnce({
    content: "run",
    finishReason: "tool_calls",
    toolCalls: [
      fileCall("execute", { code: 'throw new Error("first");' }, "first"),
      fileCall("execute", { code: 'throw new Error("second");' }, "second"),
      fileCall("read", { file_path: "skills/fixture/guide.md" }, "read-after-errors")
    ]
  });
  const loop = createTestAgentLoop({ definition, tools: [], maxScriptRepairs: 2 });
  const transcript: import("../src/ai-chat/agent-types").AgentMessage[] = [];
  loop.subscribe((event) => {
    if (event.type === "transcript_appended") transcript.push(...event.messages);
  });
  await expect(loop.run("try calls", { debugMode: true })).rejects.toThrow();
  expect(transcript.filter((m) => m.role === "tool").map((m) => m.toolCallId)).toEqual([
    "first",
    "second",
    "read-after-errors"
  ]);
  expect(transcript.at(-1)?.content).toContain("needle");
});

it("returns paired not-started replies for mutations behind cancellation", async () => {
  request.mockReset();
  request.mockResolvedValueOnce({
    content: "read then write",
    finishReason: "tool_calls",
    toolCalls: [
      fileCall("read", { file_path: "skills/fixture/guide.md" }, "read"),
      fileCall("write", { file_path: "skills/fixture/new.md", content: "new" }, "write")
    ]
  });
  const loop = createTestAgentLoop({ definition, tools: [] });
  const messages: import("../src/ai-chat/agent-types").AgentMessage[] = [];
  loop.subscribe((event) => {
    if (event.type === "transcript_appended") messages.push(...event.messages);
    if (event.type === "tool_finished" && event.tool === "read") loop.cancel();
  });
  await expect(loop.run("cancel batch", { debugMode: true })).rejects.toThrow();
  const replies = messages.filter((m) => m.role === "tool");
  expect(replies.map((m) => m.toolCallId)).toEqual(["read", "write"]);
  expect(replies[0].content).toContain("needle");
  expect(replies[1].content).toContain("NOT_STARTED");
  expect(request).toHaveBeenCalledOnce();
});

it("retains long outputs across tasks but expires them on conversation reset", async()=>{
  request.mockReset();
  const loop=createTestAgentLoop({definition,tools:[]});
  request.mockResolvedValueOnce(execute('return "x".repeat(70000);')).mockResolvedValueOnce(final);
  await loop.run("produce output",{});
  const path=last().outputFile;
  expect(path).toMatch(/^\.ai\/outputs\//);
  const readCall=()=>({content:"",finishReason:"tool_calls" as const,toolCalls:[fileCall("read",{file_path:path,limit:2})]});
  request.mockResolvedValueOnce(readCall()).mockResolvedValueOnce(final);
  await loop.run("read previous output",{});
  expect(request.mock.lastCall![0].messages.at(-2)!.content).toContain(`<path>${path}</path>`);
  loop.resetKnowledge();
  request.mockResolvedValueOnce(readCall()).mockResolvedValueOnce(final);
  await loop.run("read expired output",{});
  expect(request.mock.lastCall![0].messages.at(-2)!.content).toContain("临时文件已过期");
});

it("emits repairContext for TS2353/TS2561, TS2769, TS18046 and widened literal object properties", () => {
  const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
  const modules = [
    {
      id: "tools/query.d.ts",
      imports: [],
      source: [
        "declare namespace tools {",
        "  export function find(input: { filters?: string[]; search?: string }): void;",
        "}",
        "declare namespace editor {",
        "  export function query(input: { scene: string; type?: string }): string[];",
        "  export function query(input: { scene: string; id: string }): string[];",
        "  export function paint(ref: { kind: 'tree' | 'rock'; id: string }): void;",
        "  export function inspect(): { kind: string; data: unknown };",
        "}"
      ].join("\n")
    }
  ];

  const badProp = checker.check('tools.find({ filter: ["tree"] });', modules);
  expect(badProp?.details).toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: 2561,
        allowedProperties: expect.arrayContaining([
          expect.objectContaining({ name: "filters" }),
          expect.objectContaining({ name: "search" })
        ])
      })
    ]
  });

  const extraProp = checker.check('tools.find({ fooBar: 1 });', modules);
  expect(extraProp?.details).toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: 2353,
        allowedProperties: expect.arrayContaining([
          expect.objectContaining({ name: "filters" }),
          expect.objectContaining({ name: "search" })
        ])
      })
    ]
  });

  const badOverload = checker.check('editor.query({ wrong: true });', modules);
  expect(badOverload?.details).toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: 2769,
        callee: "editor.query",
        overloads: expect.arrayContaining([expect.stringContaining("scene: string")])
      })
    ]
  });

  const unknownVal = checker.check('const item = editor.inspect(); return item.data.color;', modules);
  expect(unknownVal?.details).toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: 18046,
        hint: expect.stringContaining("unknown")
      })
    ]
  });

  const widenedRef = checker.check('const r = { kind: "tree", id: "1" }; editor.paint(r);', modules);
  expect(widenedRef?.details).toMatchObject({
    diagnostics: [
      expect.objectContaining({
        code: 2345,
        hint: expect.stringContaining("widen")
      })
    ]
  });
  checker.dispose();
});

it.each([
  { activationFails: false, interrupted: false },
  { activationFails: true, interrupted: false },
  { activationFails: false, interrupted: true }
])("grounds post-commit guidance in consecutive reads ($activationFails, $interrupted)", async ({ activationFails, interrupted }) => {
  request.mockReset();
  request.mockResolvedValueOnce({
    content: "",
    finishReason: "tool_calls",
    toolCalls: [fileCall("write", { file_path: "Notes/build.txt", content: "ok" }, "w1")]
  });
  for (let i = 0; i < (interrupted ? 5 : 3); i++) {
    if (interrupted && i === 2) {
      request.mockResolvedValueOnce({
        content: "",
        finishReason: "tool_calls",
        toolCalls: [fileCall("write", { file_path: "Notes/unavailable.txt", content: "retry" }, "w2")]
      });
    }
    request.mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [fileCall("read", { file_path: "skills/fixture/guide.md" }, `r${i}`)]
    });
  }
  request.mockResolvedValueOnce(final);

  let stored = "";
  const beginEdit = () => {
    let draft = stored;
    let changed = false;
    return {
      tools: [],
      hasChanges: () => changed,
      documents: {
        read: async (path: string) => (path === "Notes/build.txt" ? draft || undefined : undefined),
        write: async (path: string, content: string) => {
          if (path === "Notes/unavailable.txt") throw Error("write denied");
          if (path === "Notes/build.txt") {
            draft = content;
            changed = true;
          }
        },
        delete: async () => {}
      },
      prepare() {},
      commit() {
        stored = draft;
        return { transactionId: "tx1" };
      },
      activate() {
        if (activationFails) throw Error("activation failed");
      },
      discard() {}
    };
  };
  const loop = createTestAgentLoop({ definition: { ...definition, beginEdit }, tools: [] });
  await loop.run("build and check", {});

  const finalCallMessages = request.mock.lastCall![0].messages;
  const loopGuidanceIndex = finalCallMessages.findIndex(
    (m) => m.role === "user" && typeof m.content === "string" && m.content.includes('type="loop_guidance"')
  );
  expect(loopGuidanceIndex).toBeGreaterThan(0);
  const receipt = finalCallMessages.find((m) => m.role === "tool" && m.toolCallId === "w1")!.content;
  expect(typeof receipt === "string" && receipt.includes("activation failed")).toBe(activationFails);
  if (interrupted) {
    expect(request.mock.calls.some(([model]) => model.messages.some(
      (m) => m.role === "tool" && m.toolCallId === "w2" && typeof m.content === "string" && m.content.includes("write denied")
    ))).toBe(true);
  }
  expect(finalCallMessages[loopGuidanceIndex].content).toContain("工具回执");
  expect(finalCallMessages[loopGuidanceIndex].content).not.toContain("无未解决运行错误");
  expect(finalCallMessages[loopGuidanceIndex - 1]).toMatchObject({
    role: "tool",
    toolCallId: interrupted ? "r4" : "r2"
  });
});

it.each(["missing", "unchanged", "changed"] as const)("bases read-loop guidance on a %s file", async (mode) => {
  const filePath = "declare/editor/retry.d.ts";
  let source = "export interface Retry {};";
  const projectFiles = [
    {
      paths: () => (mode === "missing" ? [] : [filePath]),
      read: (path: string) => (mode !== "missing" && path === filePath ? source : undefined)
    }
  ];
  request.mockReset();
  for (const id of ["first", "repeat"]) {
    request.mockImplementationOnce(async () => {
      if (mode === "changed" && id === "repeat") source = "export interface Updated {};";
      return {
        content: "",
        finishReason: "tool_calls",
        toolCalls: [fileCall("read", { file_path: filePath }, id)]
      };
    });
  }
  request.mockResolvedValueOnce(final);
  const loop = createTestAgentLoop({ definition: { ...definition, projectFiles }, tools: [] });
  await loop.run("Inspect the declaration", {});

  const messages = request.mock.lastCall![0].messages;
  const reply = messages.find((message) => message.role === "tool" && message.toolCallId === "repeat");
  const expected = {
    missing: "Error:",
    unchanged: "Already present at the time of this read",
    changed: "export interface Updated {};"
  };
  expect(reply?.content).toContain(expected[mode]);
  expect(
    messages.some((message) => message.role === "user" && message.content.includes('type="loop_guidance"'))
  ).toBe(mode === "unchanged");
});

it.each([
  { page: "first", sourceFirst: false, offset: 1, column: 1 },
  { page: "first", sourceFirst: true, offset: 1, column: 1 },
  { page: "last", sourceFirst: false, offset: 350, column: 1 },
  { page: "last", sourceFirst: true, offset: 350, column: 1 },
  { page: "same-line continuation", sourceFirst: false, offset: 1, column: 2001 },
  { page: "same-line continuation", sourceFirst: true, offset: 1, column: 2001 }
])("reuses an inlined declaration for the $page page in the same batch (source first: $sourceFirst)", async ({
  sourceFirst,
  offset,
  column
}) => {
  const apiPath = "declare/editor/native/api.d.ts";
  const sourcePath = "declare/editor/native/source.d.ts";
  const source =
    column === 1
      ? Array.from({ length: 393 }, (_, i) => `export type L${i + 1} = ${i + 1};`).join("\n")
      : `export type Wide = "${"x".repeat(2250)}";\nexport type Tail = "done";`;
  const lastLine = column === 1 ? "393: export type L393 = 393;" : '2: export type Tail = "done";';
  const modules = [
    { id: "declare/native/source.d.ts", source, imports: [] },
    { id: "declare/native/api.d.ts", source: 'import "./source";', imports: ["declare/native/source.d.ts"] }
  ];
  const api = fileCall("read", { file_path: apiPath }, "api");
  const direct = fileCall("read", { file_path: sourcePath, offset, column }, "source");
  request.mockReset();
  request
    .mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: sourceFirst ? [direct, api] : [api, direct]
    })
    .mockResolvedValueOnce(final);
  const loop = createTestAgentLoop({
    definition: { ...definition, scriptApi: { ...definition.scriptApi, modules } },
    tools: []
  });
  await loop.run("inspect editor declarations", {});

  const replies = request.mock.calls[1][0].messages.filter((message) => message.role === "tool");
  expect(replies.map((reply) => reply.toolCallId)).toEqual(sourceFirst ? ["source", "api"] : ["api", "source"]);
  const apiReply = replies.find((reply) => reply.toolCallId === "api")!.content;
  expect(apiReply).toContain(`<dependency path="${sourcePath}">`);
  expect(apiReply).toContain(lastLine);
  const directReply = replies.find((reply) => reply.toolCallId === "source")!.content;
  expect(directReply).toContain("read this path again");
  expect(directReply).not.toContain("export type");
  expect(directReply).not.toContain("Continue with read");
});

it("does not pre-claim paginated declaration reads in parallel batches and resets postCommitReadOnlyRounds on user supplements", async () => {
  const sourceLines = Array.from({ length: 240 }, (_, i) => `export type L${i + 1} = ${i + 1};`).join("\n");
  const modules = [
    { id: "declare/native/source.d.ts", source: sourceLines, imports: [] },
    { id: "declare/native/api.d.ts", source: 'import "./source";\nexport interface Api {}', imports: ["declare/native/source.d.ts"] }
  ];
  request.mockReset();
  request
    .mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [
        fileCall("read", { file_path: "declare/editor/native/api.d.ts", offset: null, column: null, limit: null }, "a1"),
        fileCall("read", { file_path: "declare/editor/native/source.d.ts", offset: 1, column: 1, limit: 200 }, "s1")
      ]
    })
    .mockResolvedValueOnce(final);
  const declLoop = createTestAgentLoop({
    definition: { scriptApi: { hostNotes: "# Host", entries: [], modules, documents: [] }, toolNames: [] },
    tools: []
  });
  await declLoop.run("check api", {});
  const declReplies = request.mock.calls[1][0].messages
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content));
  const apiReply = declReplies.find((m) => m.includes("<path>declare/editor/native/api.d.ts</path>")) ?? "";
  expect(apiReply).toContain('<dependency path="declare/editor/native/source.d.ts">');
  expect(apiReply).toContain("L240");

  // Verify user supplement via takeInputs resets postCommitReadOnlyRounds
  request.mockReset();
  request.mockResolvedValueOnce({
    content: "",
    finishReason: "tool_calls",
    toolCalls: [fileCall("write", { file_path: "Notes/build.txt", content: "ok" }, "w1")]
  });
  for (let i = 0; i < 3; i++) {
    request.mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [fileCall("read", { file_path: "skills/fixture/guide.md" }, `r${i}`)]
    });
  }
  request.mockResolvedValueOnce(final);
  let stored = "";
  let step = 0;
  const beginEdit = () => {
    let draft = stored;
    let changed = false;
    return {
      tools: [],
      hasChanges: () => changed,
      documents: {
        read: async (path: string) => (path === "Notes/build.txt" ? draft || undefined : undefined),
        write: async (path: string, content: string) => {
          if (path === "Notes/build.txt") {
            draft = content;
            changed = true;
          }
        },
        delete: async () => {}
      },
      prepare() {},
      commit() {
        stored = draft;
        return { transactionId: "tx1" };
      },
      discard() {}
    };
  };
  const loop = createTestAgentLoop({ definition: { ...definition, beginEdit }, tools: [] });
  await loop.run("build and check", {}, [], {
    takeInputs: async () => {
      step += 1;
      if (step === 4) {
        return [{ id: "sup-1", text: "Also inspect another guide", source: "user", createdAt: new Date().toISOString() }];
      }
      return [];
    },
    hasPendingInputs: () => false,
    saveContinuation: () => {}
  });
  const finalMessages = request.mock.lastCall![0].messages;
  expect(
    finalMessages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes('type="loop_guidance"'))
  ).toBe(false);
});

it("emits union narrowing hints for TS2339, destructuring availableProperties, and tuple hints for TS2322", () => {
  const checker = new AgentJavaScriptChecker(agentTypecheckLibraries);
  try {
    const declarations = [
      {
        id: "declare/api.d.ts",
        source: `
          interface AreaInfo {
            a1: number; a2: number; a3: number; a4: number; a5: number;
            a6: number; a7: number; a8: number; a9: number; farmId: string;
          }
          type ValueUnion = string | number | { shape?: string; visible?: boolean };
          declare const api: {
            getArea(): AreaInfo;
            getProp(): ValueUnion;
            move(pos: [number, number, number]): void;
            move2d(pos: [number, number]): void;
          };
        `
      }
    ];

    const unionErr = checker.check("const p = api.getProp();\nconsole.log(p.shape);", declarations);
    expect(unionErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const unionDiag = (unionErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(unionDiag.code).toBe(2339);
    expect(String(unionDiag.hint)).toContain('typeof v === "object"');

    const destructErr = checker.check("const { id } = api.getArea();\nconsole.log(id);", declarations);
    expect(destructErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const destructDiag = (destructErr?.details as { diagnostics: { availableProperties?: { name: string }[] }[] }).diagnostics[0];
    expect(destructDiag.availableProperties?.some((p) => p.name === "farmId")).toBe(true);

    const tupleErr = checker.check("const coords = [1, 2, 3];\napi.move(coords);", declarations);
    expect(tupleErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const tupleDiag = (tupleErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(tupleDiag.code).toBe(2345);
    expect(String(tupleDiag.hint)).toContain("fixed-length tuple literal");
    expect(String(tupleDiag.hint)).toContain("[number, number, number]");

    const tuple2dErr = checker.check("const pt = [1, 2];\napi.move2d(pt);", declarations);
    expect(tuple2dErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const tuple2dDiag = (tuple2dErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(tuple2dDiag.code).toBe(2345);
    expect(String(tuple2dDiag.hint)).toContain("[number, number]");
    expect(String(tuple2dDiag.hint)).not.toContain("[number, number, number]");

    expect(String(tuple2dDiag.hint)).not.toContain("as const");
    expect(checker.check("const pt: [number, number] = [1, 2]; api.move2d(pt);", declarations)).toBeUndefined();
    expect(checker.check("api.move2d([1, 2]);", declarations)).toBeUndefined();

    const unionDeclarations = [
      {
        id: "declare/union.d.ts",
        source: `
          type AssetRead = { path: string } & ({ kind: "text"; content: string } | { kind: "structured"; data: Record<string, unknown> } | { kind: "glb"; scenes: unknown[] });
          type SourceVal = string | number | { $ref: string } | Record<string, unknown> | SourceVal[];
          declare const uapi: { readAsset(): AssetRead; readProp(): SourceVal };
        `
      }
    ];
    const discErr = checker.check("const a = uapi.readAsset();\nconsole.log(a.data);", unionDeclarations);
    expect(discErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const discDiag = (discErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(discDiag.code).toBe(2339);
    expect(String(discDiag.hint)).toContain('kind === "structured"');

    const aliasedDiscErr = checker.check("const { data: renamed } = uapi.readAsset();\nconsole.log(renamed);", unionDeclarations);
    expect(aliasedDiscErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const aliasedDiscDiag = (aliasedDiscErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(aliasedDiscDiag.code).toBe(2339);
    expect(String(aliasedDiscDiag.hint)).toContain('kind === "structured"');

    const refErr = checker.check("const v = uapi.readProp();\nconsole.log(v.material);", unionDeclarations);
    expect(refErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const refDiag = (refErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(refDiag.code).toBe(2339);
    expect(String(refDiag.hint)).toContain('"material" in v');

    const unknownNarrowDeclarations = [
      {
        id: "declare/nested.d.ts",
        source: `
          type Anchor = { kind: "point"; x: number } | { kind: "viewer" };
          type Target = { anchor: Anchor; placement: { snapTo: "ground" | "water" } };
          declare const napi: {
            readMat(): { kind: "structured"; data: unknown };
            place(input: { target: Target }): void;
          };
        `
      }
    ];
    const objErr = checker.check(
      'const d = napi.readMat().data;\nif (d && typeof d === "object") console.log(d.shaderData);',
      unknownNarrowDeclarations
    );
    expect(objErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const objDiag = (objErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(objDiag.code).toBe(2339);

    const nestedErr = checker.check(
      'const target = { anchor: { kind: "point", x: 1 }, placement: { snapTo: "ground" } };\nnapi.place({ target });',
      unknownNarrowDeclarations
    );
    expect(nestedErr?.code).toBe("SCRIPT_CHECK_FAILED");
    const nestedDiag = (nestedErr?.details as { diagnostics: Record<string, unknown>[] }).diagnostics[0];
    expect(nestedDiag.code).toBe(2322);
  } finally {
    checker.dispose();
  }
});

it("lookup_execute_api slices editor.* methods, inlines unread deps, deduplicates across turns, and integrates with read compaction", async () => {
  const nativeApiSource = [
    'import "./source";',
    "export {};",
    "declare global {",
    "  namespace editor {",
    "    const asset: AgentTools.NativeAssetApi;",
    "    const history: AgentTools.NativeHistoryApi;",
    "    const entity: {",
    '      /** Create entity */\n      "create"(input: { scene: string; name: string }): Promise<{ id: string }>;',
    '      /** Read entity */\n      "read"(input: { scene: string; ids: string[] }): Promise<{ items: GalaceanSourceEntitySchema[] }>;',
    '      /** Delete entity */\n      "delete"(input: { scene: string; id: string }): Promise<{ updated: true }>;',
    "    };",
    "    namespace component {",
    "      interface RegisteredComponentEditors {}",
    "      /** Query components */",
    "      function query<K extends string>(input: { scene: string; type: K }): Promise<{ items: Array<",
    "        K extends keyof RegisteredComponentEditors ? RegisteredComponentEditors[K] : { id: string }",
    "      > }>;",
    "      function query(input: { scene: string; type?: string }): Promise<{ items: { id: string }[] }>;",
    "      /** Remove component */",
    "      function remove(input: { scene: string; id: string }): Promise<{ updated: true }>;",
    "    }",
    "  }",
    "  namespace AgentTools {",
    "    interface NativeAsset { path: string; type: string; }",
    "    interface NativeHistoryEntry { transactionId: string; paths: string[]; }",
    "    interface NativeAssetApi {",
    "      /** Read assets */",
    "      read(input: { paths: string[] }): Promise<{ items: Array<NativeAsset & (",
    '        { kind: "text"; content: string } |',
    '        { kind: "image"; format: string; width: number; height: number }',
    "      )> }>;",
    "    }",
    "    interface NativeHistoryApi {",
    "      /** Query history */",
    "      query(input: { direction?: \"undo\" | \"redo\" }): Promise<{",
    "        items: { transactionId: string; paths: string[] }[];",
    "        total: number;",
    "      }>;",
    "      /** Undo history */",
    "      undo(input: { transactionIds: string[] }): Promise<{ transactionIds: string[] }>;",
    "    }",
    "  }",
    "}"
  ].join("\n");
  const modules = [
    { id: "declare/native/source.d.ts", source: "export type GalaceanSourceEntitySchema = { id: string; name: string };", imports: [] },
    { id: "declare/native/api.d.ts", source: nativeApiSource, imports: ["declare/native/source.d.ts"] },
    { id: "declare/world/common/Target.d.ts", source: "export type Target = { x: number; z: number };", imports: [] },
    {
      id: "declare/world/tools/vegetation.create.d.ts",
      source: 'import type { Target } from "../common/Target";\ndeclare global { namespace AgentTools { interface VegetationApi { create(input: { target: Target }): Promise<{ ok: true }>; } } }',
      imports: ["declare/world/common/Target.d.ts"]
    }
  ];
  const lookupDef: AgentApplicationDefinition = {
    scriptApi: { hostNotes: "# Host", entries: [], modules, documents: [] },
    toolNames: []
  };

  request.mockReset();
  request
    .mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [
        fileCall(
          "lookup_execute_api",
          { apis: ["tools.vegetation.create", "editor.entity.read", "editor.entity.create", "editor.component.query", "editor.asset.read", "editor.history.query", "tools.missing.api"] },
          "l1"
        )
      ]
    })
    .mockResolvedValueOnce({
      content: "",
      finishReason: "tool_calls",
      toolCalls: [
        fileCall("lookup_execute_api", { apis: ["tools.vegetation.create", "editor.entity.create", "editor.history.undo"] }, "l2")
      ]
    })
    .mockResolvedValueOnce(final);

  const loop = createTestAgentLoop({ definition: lookupDef, tools: [] });
  await loop.run("lookup test", {});

  const secondCallMessages = request.mock.calls[1][0].messages;
  const firstLookupReply = String(secondCallMessages.find((m) => m.role === "tool")?.content ?? "");
  // Batch envelope uses <lookup_execute_api apis="..."> so compaction preserves all APIs and suggests executable recovery
  expect(firstLookupReply).toMatch(/^<lookup_execute_api apis="tools\.vegetation\.create, editor\.entity\.read, editor\.entity\.create, editor\.component\.query, editor\.asset\.read, editor\.history\.query">\n<dependency path="declare\/editor\/world\/tools\/vegetation\.create\.d\.ts">/);
  // Inlines Target.d.ts and native/source.d.ts (referenced by editor.entity.read)
  expect(firstLookupReply).toContain('<dependency path="declare/editor/world/common/Target.d.ts">');
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/source.d.ts">');
  // Slices each requested editor.* method accurately without pulling unrelated methods like entity.delete or component.remove
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/api.d.ts#editor.entity.read">');
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/api.d.ts#editor.entity.create">');
  expect(firstLookupReply).toContain("const entity: {");
  expect(firstLookupReply).not.toContain("namespace entity {");
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/api.d.ts#editor.component.query">');
  expect(firstLookupReply).toContain("interface RegisteredComponentEditors {}");
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/api.d.ts#editor.asset.read">');
  expect(firstLookupReply).toContain('kind: "image"');
  expect(firstLookupReply).toContain("interface NativeAsset");
  expect(firstLookupReply).toContain('<dependency path="declare/editor/native/api.d.ts#editor.history.query">');
  expect(firstLookupReply).toContain("total: number;");
  expect(firstLookupReply).not.toContain('"delete"(input');
  expect(firstLookupReply).not.toContain("function remove(");
  expect(firstLookupReply).toContain("<lookup_notes>");
  expect(firstLookupReply).toContain("tools.missing.api");

  // Second call deduplicates vegetation.create & editor.entity.create, while still slicing new editor.history.undo
  const thirdCallToolMessages = request.mock.calls[2][0].messages
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content));
  const secondLookupReply = thirdCallToolMessages[1] ?? "";
  expect(secondLookupReply).toMatch(/^<lookup_execute_api apis="editor\.history\.undo">\n<dependency path="declare\/editor\/native\/api\.d\.ts#editor\.history\.undo">/);
  expect(secondLookupReply).toContain("Already present in context");
  expect(secondLookupReply).toContain("tools.vegetation.create");
  expect(secondLookupReply).toContain("editor.entity.create");
  expect(secondLookupReply).not.toContain('<dependency path="declare/editor/native/source.d.ts">');
});

it("lookup_execute_api rejects non-public toolNames, expands slash routes, surfaces editor extensions, enforces first-item byte cap, and emits syntactically valid TS slices", async () => {
  const ts = await import("typescript");
  const { AgentNativeFiles } = await import("../src/ai-chat/agent-native-files");
  const { createAgentProjectFiles } = await import("../src/ai-chat/agent-project-files");

  const nativeApiSource = [
    "export {};",
    "declare global {",
    "  namespace editor {",
    "    const entity: {",
    '      /** Create entity */\n      "create"(input: { scene: string; name: string }): Promise<{ id: string }>;',
    '      /** Update entity */\n      "update"(input: { scene: string; id: string }): Promise<{ updated: true }>;',
    "    };",
    "    namespace component {",
    "      interface RegisteredComponentEditors {}",
    "      function query<K extends string>(input: { scene: string; type: K }): Promise<{ items: Array<K extends keyof RegisteredComponentEditors ? RegisteredComponentEditors[K] : { id: string }> }>;",
    "    }",
    "  }",
    "}"
  ].join("\n");
  const smallExtSource =
    'declare global { namespace editor { namespace component { interface RegisteredComponentEditors { SmallExt: { ping(): Promise<void> }; } } } }\nexport {};';
  const hugeProps = Array.from({ length: 1400 }, (_, i) => `  prop_${i}: number;`).join("\n");
  const hugeExtSource = `declare global { namespace editor { namespace component { interface RegisteredComponentEditors { BigFarming: {\n${hugeProps}\n}; } } } }\nexport {};`;
  const hugeToolSource = `export interface HugeApi {\n${hugeProps}\n}\n`;

  const scriptApi = {
    hostNotes: "# Host",
    documents: [],
    entries: [
      { name: "editor.entity.create", description: "create", moduleId: "declare/native/api.d.ts" },
      { name: "editor.component.query", description: "small ext", moduleId: "ext/SmallExt.d.ts" },
      { name: "editor.component.query", description: "huge farming ext", moduleId: "farming/FarmingSystem.d.ts" },
      { name: "time.get", description: "get time", moduleId: "declare/world/tools/time.get.d.ts" },
      { name: "time.update", description: "update time", moduleId: "declare/world/tools/time.update.d.ts" },
      { name: "huge.tool", description: "huge", moduleId: "declare/world/tools/huge.tool.d.ts" }
    ],
    modules: [
      { id: "declare/native/api.d.ts", source: nativeApiSource, imports: [], toolNames: ["entity.create", "component.query"] },
      { id: "ext/SmallExt.d.ts", source: smallExtSource, imports: [], toolNames: ["editorComponents.SmallExt.ping"] },
      { id: "farming/FarmingSystem.d.ts", source: hugeExtSource, imports: [], toolNames: ["editorComponents.BigFarming.get"] },
      { id: "declare/world/tools/time.get.d.ts", source: "export type TimeGet = { hours: number };", imports: [], toolNames: ["time.get"] },
      { id: "declare/world/tools/time.update.d.ts", source: "export type TimeUpdate = { hours: number };", imports: [], toolNames: ["time.update"] },
      { id: "declare/world/tools/huge.tool.d.ts", source: hugeToolSource, imports: [], toolNames: ["huge.tool"] }
    ]
  };
  const projectFiles = createAgentProjectFiles(scriptApi, []);
  const claimed = new Set<string>();
  const nativeFiles = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi, toolNames: [] }),
    new Map(),
    () => "",
    60_000,
    () => claimed
  );
  const runLookup = (apis: string[]) =>
    nativeFiles.execute("lookup_execute_api", { apis }, "t1", new AbortController().signal);

  // 1. Reject internal/non-public prefixes (tools.entity.create, bare entity.create, editorComponents.*)
  const badNames = await runLookup(["tools.entity.create", "entity.create", "editorComponents.SmallExt.ping"]);
  expect(badNames.result.ok).toBe(true);
  expect(badNames.result.ok && (badNames.result.value as { apis: string[]; notFound?: string[] })).toMatchObject({
    apis: [],
    notFound: ["tools.entity.create", "entity.create", "editorComponents.SmallExt.ping"]
  });

  // 2. First-item oversized module (>32KB) is blocked into <omitted_dependencies> (reason: "size") and NOT claimed
  const hugeRes = await runLookup(["tools.huge.tool"]);
  expect(Buffer.byteLength(hugeRes.content, "utf8")).toBeLessThan(32_768);
  expect(hugeRes.content).toContain("<omitted_dependencies>");
  expect(hugeRes.content).toContain("declare/editor/world/tools/huge.tool.d.ts");
  expect(claimed.has("declare/editor/world/tools/huge.tool.d.ts")).toBe(false);

  // 3. Slash-merged & shared-prefix route specs expand cleanly, and editor.entity slices parse with 0 TS syntax errors
  const slashRes = await runLookup(["tools.time.get/update", "editor.entity.create/update"]);
  expect(slashRes.content).toContain('<dependency path="declare/editor/world/tools/time.get.d.ts">');
  expect(slashRes.content).toContain('<dependency path="declare/editor/world/tools/time.update.d.ts">');
  expect(slashRes.content).toContain('<dependency path="declare/editor/native/api.d.ts#editor.entity.create">');
  expect(slashRes.content).toContain('<dependency path="declare/editor/native/api.d.ts#editor.entity.update">');
  for (const match of slashRes.content.matchAll(/<dependency path="declare\/editor\/native\/api\.d\.ts#editor\.entity\.[^"]+">\n([\s\S]*?)\n<\/dependency>/g)) {
    const rawTs = match[1]!.replace(/^\d+: /gm, "");
    const sf = ts.createSourceFile("slice.d.ts", rawTs, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const parseDiagnostics = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? [];
    expect(parseDiagnostics, rawTs).toEqual([]);
  }

  // 4. editor.component.query surfaces mounted extensions: small ext inlined, huge ext listed in <omitted_dependencies> with real readable VFS path
  const compRes = await runLookup(["editor.component.query"]);
  expect(compRes.content).toContain('<dependency path="declare/editor/native/api.d.ts#editor.component.query">');
  expect(compRes.content).toContain('<dependency path="declare/editor/ext/SmallExt.d.ts">');
  expect(compRes.content).toContain("<omitted_dependencies>");
  expect(compRes.content).toContain("declare/editor/farming/FarmingSystem.d.ts");
  expect(projectFiles.kind("declare/editor/farming/FarmingSystem.d.ts")).toBe("file");
});

it("lookup_execute_api lists sibling editor.* methods, resolves common/asset types, balances batch deps round-robin, and preserves omitted_dependencies", async () => {
  const ts = await import("typescript");
  const { AgentNativeFiles } = await import("../src/ai-chat/agent-native-files");
  const { createAgentProjectFiles } = await import("../src/ai-chat/agent-project-files");

  const nativeApiSource = [
    "export {};",
    "declare global {",
    "  namespace editor {",
    "    const asset: AgentTools.NativeAssetApi;",
    "  }",
    "  namespace AgentTools {",
    "    interface NativeAssetApi {",
    "      list(input?: { search?: string }): Promise<{ items: unknown[] }>;",
    "      references(input: { paths: string[] }): Promise<{ items: unknown[] }>;",
    "      delete(input: { path: string }): Promise<{ updated: true }>;",
    "    }",
    "  }",
    "}"
  ].join("\n");

  const filler = (prefix: string, lines: number) =>
    Array.from({ length: lines }, (_, i) => `  ${prefix}_${i}: number;`).join("\n");
  const scriptApi = {
    hostNotes: "# Host",
    documents: [],
    entries: [
      { name: "editor.asset.delete", description: "delete", moduleId: "declare/native/api.d.ts" },
      { name: "vegetation.query", description: "query", moduleId: "declare/world/tools/vegetation.query.d.ts" },
      { name: "vegetation.update", description: "update", moduleId: "declare/world/tools/vegetation.update.d.ts" }
    ],
    modules: [
      { id: "declare/native/api.d.ts", source: nativeApiSource, imports: [] },
      { id: "declare/world/common/HeavyDepA.d.ts", source: `export interface HeavyDepA {\n${filler("a", 420)}\n}`, imports: [] },
      { id: "declare/world/common/HeavyDepB.d.ts", source: `export interface HeavyDepB {\n${filler("b", 420)}\n}`, imports: [] },
      { id: "declare/world/common/HeavyDepC.d.ts", source: `export interface HeavyDepC {\n${filler("c", 420)}\n}`, imports: [] },
      { id: "declare/world/common/HeavyDepD.d.ts", source: `export interface HeavyDepD {\n${filler("d", 420)}\n}`, imports: [] },
      { id: "declare/world/common/TreeShapePatch.d.ts", source: "export type TreeShapePatch = { verticalScale?: number };", imports: [] },
      {
        id: "declare/world/tools/vegetation.query.d.ts",
        source: "export interface QueryApi { query(): Promise<void>; }",
        imports: [
          "declare/world/common/HeavyDepA.d.ts",
          "declare/world/common/HeavyDepB.d.ts",
          "declare/world/common/HeavyDepC.d.ts",
          "declare/world/common/HeavyDepD.d.ts"
        ]
      },
      {
        id: "declare/world/tools/vegetation.update.d.ts",
        source: "export interface UpdateApi { update(p: TreeShapePatch): Promise<void>; }",
        imports: ["declare/world/common/TreeShapePatch.d.ts", "declare/world/common/HeavyDepD.d.ts"]
      }
    ]
  };

  const projectFiles = createAgentProjectFiles(scriptApi, []);
  const claimed = new Set<string>();
  const nativeFiles = new AgentNativeFiles(
    () => projectFiles,
    () => ({ scriptApi, toolNames: [] }),
    new Map(),
    () => "",
    60_000,
    () => claimed
  );
  const runLookup = (apis: string[]) =>
    nativeFiles.execute("lookup_execute_api", { apis }, "t1", new AbortController().signal);

  // 1. Single-method slice includes sibling methods comment and remains valid TS
  const sliceRes = await runLookup(["editor.asset.delete"]);
  expect(sliceRes.content).toContain("Other editor.asset methods: list, references");
  for (const match of sliceRes.content.matchAll(/<dependency path="declare\/editor\/native\/api\.d\.ts#editor\.asset\.delete">\n([\s\S]*?)\n<\/dependency>/g)) {
    const rawTs = match[1]!.replace(/^\d+: /gm, "");
    const sf = ts.createSourceFile("slice.d.ts", rawTs, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? []).toEqual([]);
  }

  // 2. Round-robin batch inlining prevents Entry 0's heavy deps from starving Entry 1's TreeShapePatch
  //    and preserves <omitted_dependencies> within the reserved footer budget
  const batchRes = await runLookup(["tools.vegetation.query", "tools.vegetation.update"]);
  expect(batchRes.content).toContain('<dependency path="declare/editor/world/common/TreeShapePatch.d.ts">');
  expect(batchRes.content).toContain("<omitted_dependencies>");
  expect(batchRes.content).toContain("declare/editor/world/common/HeavyDepD.d.ts");
  expect(Buffer.byteLength(batchRes.content, "utf8")).toBeLessThan(32_768);

  // 3. Omitted PascalCase common type can be looked up directly by symbol name
  const typeRes = await runLookup(["HeavyDepD"]);
  expect(typeRes.content).toContain('<dependency path="declare/editor/world/common/HeavyDepD.d.ts">');
  expect(typeRes.result.ok && (typeRes.result.value as { notFound?: string[] }).notFound).toBeUndefined();
});

it("bounds lookup replies including notes and discloses the group expansion limit", async () => {
  const { AgentNativeFiles } = await import("../src/ai-chat/agent-native-files");
  const { createAgentProjectFiles } = await import("../src/ai-chat/agent-project-files");
  const scriptApi = { entries: [], modules: [{ id: "tools/example.read.d.ts", imports: [],
    source: `/** ${"x".repeat(31_300)} */\nexport {};` }] };
  const files = createAgentProjectFiles(scriptApi);
  const makeFiles = () => new AgentNativeFiles(() => files, () => ({scriptApi, toolNames: []}), new Map(), () => "unused");
  const signal = new AbortController().signal;
  const unknown = Array.from({length: 11}, (_, i) => `${i}${"界".repeat(118)}`);
  const long = await makeFiles().execute("lookup_execute_api", {apis:["tools.example.read", ...unknown]}, "long", signal);
  expect(long.content).toContain("export {};");
  expect(long.content).toContain("Not found in execute API declarations");
  expect(Buffer.byteLength(long.content, "utf8")).toBeLessThanOrEqual(32_768);
  const many = await makeFiles().execute("lookup_execute_api", {apis:["a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y", "tools.example.read"]}, "groups", signal);
  expect(many.content).toContain("2 API names omitted after expanding groups");
});
