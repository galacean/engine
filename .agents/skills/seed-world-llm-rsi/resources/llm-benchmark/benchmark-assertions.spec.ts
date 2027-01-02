import { expect, it, vi } from "vitest";
import { requestAsapChat, type AsapChatResult } from "@galacean/engine-ai-chat/ai-chat/asap-chat";
import { SEED_WORLD_MODEL } from "../../../demos/seed-world/assistant/SeedWorldModel.ts";
import { BENCHMARK_CASES, extractCaseTelemetry } from "./benchmark-cases.ts";
import { createHeadlessSeedWorldFixture } from "./seed-world-headless-fixture.ts";
import { summarizeExecution } from "./turn-evidence.ts";

vi.mock("@galacean/engine-ai-chat/ai-chat/asap-chat", () => ({ requestAsapChat: vi.fn() }));

// Only the model response is scripted. Obtain tool results, committed state and receipts through the normal session.
async function evaluate(number: "67" | "70" | "85", code: string) {
  const def = BENCHMARK_CASES.find((entry) => entry.id.startsWith(number + "_"))!;
  const fixture = await createHeadlessSeedWorldFixture({ caseId: def.id });
  try {
    await def.setup?.(fixture);
    vi.mocked(requestAsapChat)
      .mockReset()
      .mockResolvedValueOnce({
        content: "",
        finishReason: "tool_calls",
        toolCalls: [{ id: "test", type: "function", function: { name: "execute", arguments: JSON.stringify({ code }) } }]
      })
      .mockResolvedValueOnce({ content: "3 棵树", finishReason: "stop", toolCalls: [] });
    const turn = await fixture.runTurn(def.turns[0]!);
    expect(turn.taskResult?.result.status).toBe("completed");
    expect(turn.scripts).toHaveLength(1);
    const checks = await def.verify(fixture, [turn]);
    return { checks, script: turn.scripts[0]!.result, calls: turn.toolCalls };
  } finally {
    await fixture.dispose();
  }
}

it.each([
  ["shrub", 10, -14.5, true],
  ["shrub", 10, -10, false], // A radius of 6 covers the midpoint, but the center is 4.5 m off.
  ["shrub", 40, 30, false],
  ["tree", 10, -14.5, false]
] as const)("checks the new %s brush at (%s, %s) against both trees", async (plant, x, z, pass) => {
  const { checks, script } = await evaluate("70", `
    await tools.vegetation.query({ kinds: ["tree"] });
    await tools.vegetation.create({
      plant: "${plant}", distribution: { kind: "area", radiusMetres: 6, count: 4 },
      target: { anchor: { kind: "position", x: ${x}, z: ${z} }, relation: { kind: "at" }, placement: { snapTo: "terrain" } }
    });
  `);
  expect(script?.receipt?.status).toBe("committed");
  expect(checks).toMatchObject([{ name: "queried_existing_trees", pass: true }, { name: "planted_shrub_between_trees", pass }]);
});

it("rejects a midpoint brush that did not survive the edit", async () => {
  const { checks, script } = await evaluate("70", `
    await tools.vegetation.query({ kinds: ["tree"] });
    await tools.vegetation.create({
      plant: "shrub", distribution: { kind: "area", radiusMetres: 6, count: 4 },
      target: { anchor: { kind: "position", x: 10, z: -14.5 }, relation: { kind: "at" } }
    });
    await tools.vegetation.delete({ selector: { kinds: ["shrubland"], sources: ["authored"] } });
  `);
  expect(script?.ok).toBe(true);
  expect(checks).toMatchObject([{ pass: true }, { pass: false }]);
});

it.each([
  ["inventory", "", "completed", true],
  ["preview", 'await tools.vegetation.delete({ selector: { kinds: ["tree"], sources: ["natural"] }, executionMode: "preview" });', "completed", true],
  ["time", "await tools.time.update({ timeHours: 17.5 });", "committed", false],
  ["scene", 'await editor.entity.create({ scene: "Scenes/Main.scene", name: "Unwanted" });', "committed", false],
  ["rolled back", 'await tools.time.update({ timeHours: 17.5 }); throw new Error("rollback");', "aborted", true],
  ["independent command", 'await tools.animals.spawn({ requestId: "test-dog", typeId: "cute_zoo_dog", position: { x: -1, z: -10 } });', "completed", false]
] as const)("checks the read-only boundary for %s", async (scenario, code, status, pass) => {
  const { checks, script, calls } = await evaluate("85", `
    await editor.entity.list({ scene: "Scenes/Main.scene", parentEntityId: null });
    await editor.asset.list({ type: "Material" });
    await tools.vegetation.query({ kinds: ["tree"], sources: ["natural"] });
    ${code}
  `);
  expect(script?.receipt?.status).toBe(status);
  if (scenario === "independent command") expect(calls.at(-1)?.result).toMatchObject({ status: "accepted" });
  expect(checks.find((check) => check.name === "scope_strictly_zero_mutations")?.pass).toBe(pass);
});

it.each([true, false])("counts a committed document write against read-only scope (task completed: %s)", async (completed) => {
  const def = BENCHMARK_CASES.find((entry) => entry.id.startsWith("85_"))!;
  const fixture = await createHeadlessSeedWorldFixture({ caseId: def.id });
  try {
    const args = JSON.stringify({ file_path: "notes.md", content: "saved" });
    vi.mocked(requestAsapChat).mockReset()
      .mockResolvedValueOnce({
        content: "", finishReason: "tool_calls",
        toolCalls: [{ id: "write", type: "function", function: { name: "write", arguments: args } }]
      })
      .mockResolvedValue({ content: completed ? "完成" : "", finishReason: "stop", toolCalls: [] });
    const turn = await fixture.runTurn(def.turns[0]!);
    expect(fixture.project.projectPackage.documents?.["notes.md"]).toBe("saved");
    expect(summarizeExecution(turn)).toMatchObject({
      taskStatus: completed ? "completed" : "error", committedScripts: 0, committedTransactions: 1
    });
    const checks = await def.verify(fixture, [turn]);
    expect(checks.find((check) => check.name === "scope_strictly_zero_mutations")?.pass).toBe(false);
  } finally {
    await fixture.dispose();
  }
});

it.each([true, false])("requires a successful read of the latest undo entry (valid ID: %s)", async (valid) => {
  const { checks, script, calls } = await evaluate("67", `
    const page = await editor.history.query({ direction: "undo", limit: 5 });
    return await editor.history.read({ transactionIds: [${valid ? "page.items[0]!.transactionId" : '"stale-id"'}] });
  `);
  expect(calls.find((call) => call.toolName === "history.read")?.ok).toBe(valid);
  expect(script?.ok).toBe(valid);
  expect(checks).toMatchObject([{ pass: true }, { pass: valid }, { pass: true }]);
});

it.each([
  ["retry", SEED_WORLD_MODEL, true, true],
  ["mixed", "unexpected", true, false],
  ["unknown", undefined, true, false],
  ["exhausted", SEED_WORLD_MODEL, false, true]
] as const)("accounts for each protocol attempt including %s", async (scenario, firstModel, completed, verified) => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: scenario });
  try {
    const response = (modelName: string | undefined, totalTokens: number, content: string): AsapChatResult => ({
      content, finishReason: "stop", toolCalls: [],
      telemetry: modelName ? { modelName, usage: { source: "provider", totalTokens } } : undefined
    });
    vi.mocked(requestAsapChat).mockReset()
      .mockResolvedValueOnce(response(firstModel, 12, ""))
      .mockResolvedValueOnce(response(SEED_WORLD_MODEL, 24, completed ? "晴天" : ""));
    const turn = await fixture.runTurn("今天天气如何？");
    const metrics = extractCaseTelemetry(BENCHMARK_CASES[0]!, [turn], []);
    expect(turn.modelRequests.map((r) => [r.step, r.attempt, r.modelName])).toEqual([
      [1, 1, firstModel], [1, 2, SEED_WORLD_MODEL]
    ]);
    expect(metrics.taskCompleted).toBe(completed);
    expect(summarizeExecution(turn).committedTransactions).toBe(0);
    expect(metrics.modelVerified).toBe(verified);
    expect(metrics.usageSummary).toMatchObject({
      reportedRequests: firstModel ? 2 : 1, totalTokens: firstModel ? 36 : null
    });
  } finally {
    await fixture.dispose();
  }
});

it("counts malformed reads and their transcript bytes even when later responses reuse call IDs", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "malformed-reads" });
  try {
    const read = (id: string, args: string) => ({
      id, type: "function" as const, function: { name: "read", arguments: args }
    });
    const valid = JSON.stringify({ file_path: "skills/environment/SKILL.md" });
    vi.mocked(requestAsapChat).mockReset()
      .mockResolvedValueOnce({
        content: "", finishReason: "tool_calls",
        toolCalls: [read("a", "null"), read("b", "[]"), read("c", "{"), read("d", valid)]
      })
      .mockResolvedValueOnce({ content: "", finishReason: "tool_calls", toolCalls: [read("a", valid)] })
      .mockResolvedValueOnce({ content: "晴天", finishReason: "stop", toolCalls: [] });
    const turn = await fixture.runTurn("今天天气如何？");
    expect(turn.toolCalls.map((call) => call.ok)).toEqual([false, false, false, true, true]);
    const replies = turn.events.flatMap((ev) => ev.type === "transcript_appended"
      ? ev.messages.filter((msg) => msg.role === "tool") : []);
    expect(replies).toHaveLength(5);
    const metrics = extractCaseTelemetry(BENCHMARK_CASES[0]!, [turn], []);
    expect(metrics.outerToolCallsByName).toEqual({ read: 5 });
    expect(metrics.declareCompliance).toMatchObject({
      totalReadCalls: 5, failedReadCalls: 3,
      totalReadBytes: replies.reduce((sum, msg) => sum + Buffer.byteLength(msg.content, "utf8"), 0)
    });
    expect(metrics.compliance.parallelReadRatio).toBe(4 / 5);
    expect(metrics.skillRouting.readSkills).toEqual(["skills/environment/SKILL.md"]);
  } finally {
    await fixture.dispose();
  }
});
