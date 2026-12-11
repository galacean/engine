import { expect, it, vi } from "vitest";
import { presentScriptOutput } from "../src/ai-chat/agent-output";
import { summarizeExecutionEvidence } from "../src/ai-chat/agent-script-runtime";
import type { AgentScriptResult, AgentScriptToolTrace } from "../src/ai-chat/agent-types";

it.each([false, true])("preserves explicitly repeated Console and Return data (stringified=%s)", stringified => {
  const output = { rows: Array.from({ length: 100 }, (_, id) => ({ id, name: "unique-record-marker" })) };
  const log = stringified ? JSON.stringify(output, null, 2) : output;
  const original: AgentScriptResult = { ok: true, output, returnValuePresent: true,
    console: [{ level: "log", args: ["query", log] }], receipt: { executionId: "one", status: "completed" } };
  const save = vi.fn(() => ".ai/outputs/one.json");
  const result = presentScriptOutput(original, save);
  expect(result).toEqual(original);
  expect(save).not.toHaveBeenCalled();
  expect(JSON.stringify(result).match(/unique-record-marker/g)).toHaveLength(200);
});

it("keeps nonduplicate data and preserves log level, ordering and original trace contents", () => {
  const data = { text: "x".repeat(400) };
  const original: AgentScriptResult = { ok: true, output: { text: "different" },
    console: [{ level: "warn", args: [data] }, { level: "error", args: ["again", data] }] };
  expect(presentScriptOutput(original, vi.fn()).console).toEqual(original.console);
});

it("retains full Console and Return in the artifact when display output is truncated", () => {
  const output = { text: "x".repeat(80000) };
  const original: AgentScriptResult = { ok: true, output, console: [{ level: "log", args: [output] }],
    receipt: { executionId: "committed", status: "committed", transactionId: "tx" } };
  const save = vi.fn((_content: string) => ".ai/outputs/large.json");
  const result = presentScriptOutput(original, save);
  expect(result).toMatchObject({ ok: true, receipt: original.receipt, outputFile: ".ai/outputs/large.json" });
  const stored = JSON.parse(save.mock.calls[0][0]);
  const full = stored.format === "chunked-json" ? JSON.parse(stored.chunks.join("")) : stored;
  expect(full).toMatchObject({ returnValue: output, console: original.console });
});

it("retains errors, receipts and original logs when a script fails after logging", () => {
  const data = "same diagnostic ".repeat(50);
  const original: AgentScriptResult = { ok: false, error: { code: "SCRIPT_RUNTIME_ERROR", phase: "execution", message: "failed" },
    console: [{ level: "warn", args: [data, data] }], receipt: { executionId: "one", status: "aborted" } };
  const result = presentScriptOutput(original, vi.fn());
  expect(result).toEqual(original);
});

it("bounds oversized successfulToolCalls in execution evidence to field topology while preserving small receipts", () => {
  const smallTrace: AgentScriptToolTrace = {
    call: 1,
    tool: "spatial.resolve",
    input: {},
    result: { ok: true, value: { x: 1, y: 2, z: 3 } },
    durationMilliseconds: 1
  };
  const smallEvidence = summarizeExecutionEvidence([smallTrace]);
  expect(smallEvidence?.successfulToolCalls[0]?.result).toEqual({ x: 1, y: 2, z: 3 });

  const hugeItems = Array.from({ length: 1200 }, (_, i) => ({
    id: `tree-${i}`,
    species: "pine",
    position: { x: i * 1.5, y: 12.3, z: -i * 0.7 },
    payload: "x".repeat(80)
  }));
  const hugeTrace: AgentScriptToolTrace = {
    call: 1,
    tool: "vegetation.inspect",
    input: {},
    result: { ok: true, value: { total: hugeItems.length, items: hugeItems } },
    durationMilliseconds: 5
  };
  const hugeEvidence = summarizeExecutionEvidence([hugeTrace]);
  expect(hugeEvidence?.status).toBe("tool_calls_completed_before_failure");
  const serialized = JSON.stringify(hugeEvidence);
  expect(serialized.length).toBeLessThan(2048);
  expect(hugeEvidence?.successfulToolCalls[0]?.result).toEqual({
    availableFields: "vegetation.inspect => total, items[]"
  });
});
