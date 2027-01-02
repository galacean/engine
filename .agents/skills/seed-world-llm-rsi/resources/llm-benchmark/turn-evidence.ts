import type { AgentExecutionReceipt } from "@galacean/engine-ai-chat/ai-chat/agent-types.ts";
import type { FarmingCommands, FarmingOutputs, FarmingResult } from "@galacean/engine-farming/farming/native/index";
import type { HeadlessSeedWorldFixture, TurnExecutionRecord } from "./seed-world-headless-fixture.ts";
import { SEED_WORLD_MODEL } from "../../../demos/seed-world/assistant/SeedWorldModel.ts";

// Changes to scoring or telemetry invalidate cached verdicts, even with the same prompts.
export const METRICS_VERSION = 6;

// modelsSeen is for display. Its distinct, known names cannot establish coverage of every request.
export function verifiedModelTurn(turn: TurnExecutionRecord, expectedModel: string = SEED_WORLD_MODEL): boolean {
  const requests = turn.modelRequests;
  return Array.isArray(requests) && requests.length > 0 && requests.every((r) => r?.modelName === expectedModel);
}

export function executionReceipts(turn: TurnExecutionRecord): AgentExecutionReceipt[] {
  const receipts = new Map<string, AgentExecutionReceipt>();
  for (const { result } of turn.scripts) {
    if (result?.receipt) receipts.set(result.receipt.executionId, result.receipt);
  }
  // When completion rejects, the failure event still carries the task's script and document receipts.
  const outcome = turn.taskResult?.result ?? turn.events.findLast((event) => event.type === "task_failed")?.failure.result;
  for (const receipt of outcome?.executions ?? []) receipts.set(receipt.executionId, receipt);
  return [...receipts.values()];
}

export function summarizeExecution(turn: TurnExecutionRecord) {
  const outcome = turn.taskResult?.result;
  const receipts = executionReceipts(turn);
  const failures = turn.scripts.flatMap(({ result }) => result && !result.ok ? [result.error.phase] : []);
  return {
    taskStatus: outcome?.status ?? (turn.error ? "error" : "unknown"),
    finalReply: outcome?.message ?? "",
    executeScripts: turn.scripts.length,
    successfulScripts: turn.scripts.filter(({ result }) => result?.ok).length,
    committedScripts: turn.scripts.filter(({ result }) => result?.receipt?.status === "committed").length,
    committedTransactions: receipts.filter(({ status }) => status === "committed").length,
    commands: receipts.flatMap((receipt) => receipt.commands ?? []),
    acceptedTools: turn.toolCalls.filter(({ ok, result }) =>
      ok && result && typeof result === "object" && "status" in result && result.status === "accepted"
    ).map((call) => call.toolName),
    toolErrorCount: turn.toolCalls.filter((call) => call.ok === false).length,
    typecheckRepairs: failures.filter((phase) => phase === "check").length,
    parseErrors: failures.filter((phase) => phase === "parse").length,
    runtimeErrors: failures.filter((phase) => phase !== "check" && phase !== "parse").length
  };
}

function readsPlotState(method: string, value: unknown, plotId: string): boolean {
  if (method === "getPlot") return (value as FarmingOutputs["getPlot"])?.plotId === plotId;
  if (method === "queryPlots") return (value as FarmingOutputs["queryPlots"]).some((p) => p.plotId === plotId);
  if (method === "getFieldValues") {
    const { fieldId, values } = value as FarmingOutputs["getFieldValues"];
    return fieldId === "soilMoisture" && values.some((v) => v?.plotId === plotId);
  }
  return false;
}

// Each farm scenario starts with a single targeted plot. Check effects and their order on that plot.
export function farmingEvidence(fixture: HeadlessSeedWorldFixture, turns: readonly TurnExecutionRecord[]) {
  const { farmId, coordinator } = fixture.farmingArea;
  const plotId = coordinator.presentation?.getTarget?.().plotId;
  const plot = plotId ? fixture.farmingArea.service.getPlot(plotId) : null;
  let harvestedAt = -1;
  let plantedAt = -1;
  const prefix = "editorComponents.FarmingSystem.methods.";
  let inspected = false;
  let checkedActions = false;
  let irrigateCalled = false;
  let irrigation: FarmingOutputs["irrigate"]["receipt"] | undefined;
  let verified = false;
  // Farming commands settle independently of the enclosing editor transaction.
  for (const call of turns.flatMap((turn) => turn.toolCalls)) {
    if (!call.ok || !call.toolName.startsWith(prefix)) continue;
    const result = call.result as FarmingResult<unknown>;
    if (!result?.ok || result.context?.farmId !== farmId) continue;
    const method = call.toolName.slice(prefix.length);
    if (method === "harvest" || method === "plant") {
      const { receipt } = result.value as FarmingOutputs["harvest" | "plant"];
      if (!receipt.ok || receipt.replayed) continue;
      for (const change of receipt.changes) {
        if (change.kind === "crop-harvested" && change.plotId === plotId) harvestedAt = receipt.revision;
        if (change.kind === "crop-planted" && change.plotId === plotId && change.cropId === "berry" &&
            change.cropInstanceId === plot?.crop?.instanceId) plantedAt = receipt.revision;
      }
    } else if (method === "irrigate") {
      irrigateCalled = true;
      const { receipt } = result.value as FarmingOutputs["irrigate"];
      if (receipt.ok && !receipt.replayed && receipt.changes.some((c) => c.kind === "soil-irrigated" && c.plotId === plotId)) {
        irrigation = receipt;
        verified = false;
      }
    } else if (!irrigation && method === "getAvailableActions") {
      // The result lists actions but only the request identifies their target.
      const target = (call.input as { input: FarmingCommands["getAvailableActions"] } | null)?.input?.target;
      const matches = typeof target === "string"
        ? target === plotId
        : target && plot && target.groundId === plot.groundId && target.cellX === plot.cellX && target.cellZ === plot.cellZ;
      if (matches) {
        const actions = result.value as FarmingOutputs["getAvailableActions"];
        checkedActions ||= actions.some(({ action, enabled }) => action === "irrigate" && enabled);
      }
    } else if (plotId && readsPlotState(method, result.value, plotId)) {
      // Post-write reads may verify the latest command, never backfill the initial inspection.
      if (!irrigation) inspected = true;
      else if (result.context.revision >= irrigation.revision) verified = true;
    } else if (method === "verify" && irrigation && result.context.revision >= irrigation.revision) {
      const { receipt } = result.value as FarmingOutputs["verify"];
      verified ||= receipt?.commandId === irrigation.commandId && receipt.committedRevision === irrigation.revision;
    }
  }
  const detail = `farm=${farmId}, plot=${plotId}, inspected=${inspected}, checkedActions=${checkedActions}, ` +
    `command=${irrigation?.commandId}, verified=${verified}`;
  return {
    inspected, checkedActions, irrigateCalled, verified, detail,
    watered: !!irrigation,
    harvested: harvestedAt >= 0,
    plantedAfterHarvest: harvestedAt >= 0 && plantedAt > harvestedAt,
    wateredAfterPlanting: plantedAt >= 0 && (irrigation?.revision ?? -1) > plantedAt
  };
}
