import { expect, it } from "vitest";
import { BENCHMARK_CASES, extractCaseTelemetry } from "./benchmark-cases.ts";
import type { TurnExecutionRecord } from "./seed-world-headless-fixture.ts";
import { summarizeExecution, verifiedModelTurn } from "./turn-evidence.ts";

function turn(fields: Partial<TurnExecutionRecord>): TurnExecutionRecord {
  return {
    turnIndex: 0, prompt: "", startedAt: "", finishedAt: "", durationMs: 0,
    events: [], scripts: [], toolCalls: [], modelRequests: [], modelsSeen: [], ...fields
  };
}

const measure = (t: TurnExecutionRecord) => extractCaseTelemetry(BENCHMARK_CASES[0]!, [t], []);

it("counts read batches by model response and takes cursors from structured results", () => {
  const reads = [1, 1, 3].map((modelStep, index) => ({
    modelStep, step: index + 1, toolCallId: "read" + index, attempts: [],
    decision: { type: "file", name: "read", input: { file_path: "declare/" + index + ".d.ts", limit: 20 } } as const
  }));
  const result = measure(turn({
    events: reads.map((step) => ({ type: "model_finished", taskId: "task", step })),
    toolCalls: reads.map((step) => ({
      callId: step.toolCallId, step: step.step, turnIndex: 0, toolName: "read", durationMs: 0,
      input: step.decision.input, ok: true, result: { path: step.decision.input.file_path, lines: [], next: step.step === 2 ? { offset: 21 } : null }
    }))
  }));
  expect(result.compliance.parallelReadRatio).toBeCloseTo(2 / 3);
  expect(result.declareCompliance.paginatedDeclareReads).toEqual(["declare/1.d.ts"]);
  expect(result.declareCompliance.explicitLimitOnDeclareReads).toHaveLength(3);
  expect(result.detourFlags).not.toContain("explicit_limit_broke_batch_dedup");
  expect(measure(turn({})).compliance.parallelReadRatio).toBeNull();
});

it("counts rejected reads and their cost without crediting paths or polluting later successful reads", () => {
  const skill = "skills/environment/SKILL.md";
  const declare = "declare/test.d.ts";
  const inputs: Record<string, string | number | null>[] = [
    {}, { file_path: null }, { file_path: 5 }, { file_path: skill, offset: -1 },
    { file_path: declare, limit: 0 }, { file_path: declare, limit: 0 }, { file_path: declare }
  ];
  const reads = inputs.map((input, index) => ({
    modelStep: 1, step: index + 1, toolCallId: "read" + index, attempts: [],
    decision: { type: "file", name: "read", input } as const
  }));
  const result = measure(turn({
    events: [
      ...reads.map((step) => ({ type: "model_finished" as const, taskId: "task", step })),
      { type: "transcript_appended", taskId: "task", messages: [
        { role: "tool", toolCallId: "read0", content: "INVALID_ARGUMENTS" }
      ] }
    ],
    toolCalls: reads.map((step) => ({
      callId: step.toolCallId, step: step.step, turnIndex: 0, toolName: "read", durationMs: 0,
      input: step.decision.input, ok: step.step === reads.length,
      result: step.step === reads.length ? { path: declare, lines: [] } : undefined
    }))
  }));
  expect(result.compliance.parallelReadRatio).toBe(1);
  expect(result.skillRouting.readSkills).toEqual([]);
  expect(result.declareCompliance).toMatchObject({
    totalReadCalls: 7, failedReadCalls: 6, totalReadBytes: Buffer.byteLength("INVALID_ARGUMENTS"),
    readDeclares: [declare], explicitLimitOnDeclareReads: [], paginatedDeclareReads: [], duplicateReadPaths: []
  });
});

it("requires per-attempt evidence even if a cached list shows only the expected model", () => {
  const request = { turnIndex: 0, step: 1, attempt: 1, messageCount: 0, payloadBytes: 0, toolsCount: 0 };
  const retry = { ...request, attempt: 2, modelName: "target" };
  const record = turn({ modelsSeen: ["target"], modelRequests: [request, retry] });
  expect(verifiedModelTurn(record, "target")).toBe(false);
  expect(verifiedModelTurn({ ...record, modelRequests: [] }, "target")).toBe(false);
  expect(verifiedModelTurn({ ...record, modelRequests: [{ ...request, modelName: "other" }, retry] }, "target")).toBe(false);
  expect(verifiedModelTurn({ ...record, modelRequests: [{ ...request, modelName: "target" }, retry] }, "target")).toBe(true);
});

it("preserves provider zeroes and cache hits without treating missing usage as zero", () => {
  const request = { turnIndex: 0, step: 1, attempt: 1, messageCount: 0, payloadBytes: 0, toolsCount: 0 };
  const usage = { source: "provider", inputTokens: 12, cachedInputTokens: 8, outputTokens: 0 };
  const metered = { ...request, telemetry: { modelName: "test", usage } };
  expect(measure(turn({ modelRequests: [metered] })).usageSummary).toEqual({
    reportedRequests: 1, promptTokens: 12, completionTokens: 0, totalTokens: 12, cachedTokens: 8
  });
  expect(measure(turn({ modelRequests: [request, metered] })).usageSummary).toMatchObject({
    reportedRequests: 1, totalTokens: null, cachedTokens: null
  });
});

it("separates reads, commits, independent effects, and replies, even with duplicate receipts", () => {
  const committed = { executionId: "edit", status: "committed" } as const;
  const read = { executionId: "read", status: "completed" } as const;
  const result = summarizeExecution(turn({
    taskResult: {
      visualReferences: [], taskId: "id", input: "", inputSource: "voice", finalMessage: "", stageResults: [], steps: [],
      result: { status: "completed", message: "完成", output: null, executions: [
        committed, read, { executionId: "file", status: "committed" }
      ] }
    },
    scripts: [committed, read].map((receipt, step) => ({
      turnIndex: 0, step, code: "", result: { ok: true, output: null, receipt }
    })),
    toolCalls: [{
      turnIndex: 0, step: 2, callId: "spawn", toolName: "animals.spawn", ok: true,
      input: null, result: { status: "accepted" }, durationMs: 1
    }]
  }));
  expect(result).toMatchObject({
    finalReply: "完成", successfulScripts: 2, committedScripts: 1, committedTransactions: 2, acceptedTools: ["animals.spawn"]
  });
});
