import { expect, it, vi } from "vitest";
import { requestAsapChat } from "@galacean/engine-ai-chat/ai-chat/asap-chat";
import { BENCHMARK_CASES } from "./benchmark-cases.ts";
import { createHeadlessSeedWorldFixture } from "./seed-world-headless-fixture.ts";

vi.mock("@galacean/engine-ai-chat/ai-chat/asap-chat", () => ({ requestAsapChat: vi.fn() }));

const def = BENCHMARK_CASES.find((entry) => entry.id.startsWith("13_"))!;
const select = `
  const { items: [system] } = await editor.component.query({ type: "FarmingSystem" });
  const farmId = (await system.list()).value[0].farmId;
  const { plotId } = (await system.getTarget({ farmId })).value;
  if (!plotId) throw new Error("No target");
`;
const irrigate = "const { receipt } = (await system.irrigate({ farmId, plotId })).value;";
const read = "await system.getPlot({ farmId, plotId });";
const actions = "await system.getAvailableActions({ farmId, target: plotId });";
const moisture = 'await system.getFieldValues({ farmId, fieldId: "soilMoisture", plotIds: [plotId] });';
const coordinates = "const { groundId, cellX, cellZ } = (await system.queryPlots({ farmId })).value[0];";

async function evaluate(code: string, planted = false, scenario = def) {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: scenario.id });
  try {
    await scenario.setup?.(fixture);
    if (planted) await fixture.seedYoungCrop();
    vi.mocked(requestAsapChat)
      .mockReset()
      .mockResolvedValueOnce({
        content: "",
        finishReason: "tool_calls",
        toolCalls: [{ id: "test", type: "function", function: { name: "execute", arguments: JSON.stringify({ code }) } }]
      })
      .mockResolvedValueOnce({ content: "done", finishReason: "stop", toolCalls: [] });
    const turn = await fixture.runTurn(scenario.turns[0]!);
    expect(turn.scripts[0]?.result?.ok).toBe(true);
    const checks = await scenario.verify(fixture, [turn]);
    return Object.fromEntries(checks.map(({ name, pass }) => [name, pass]));
  } finally {
    await fixture.dispose();
  }
}

it("ignores method names in source without a farming operation", async () => {
  expect(await evaluate('return "irrigate verify";')).toEqual({
    inspected_target_plot: false,
    checked_irrigation_availability: false,
    called_farming_irrigate: false,
    called_farming_verify: false,
    irrigation_succeeded: false
  });
});

it.each([
  ["plot and actions", read + actions, true, true],
  ["moisture and actions", actions + moisture, true, true],
  ["plot list and cell", coordinates + "await system.getAvailableActions({ farmId, target: { groundId, cellX, cellZ } });", true, true],
  ["target ID only", "", false, false],
  ["missing plot", 'await system.getPlot({ farmId, plotId: "missing" });' + actions, false, true],
  ["no actions", read, true, false],
  ["another irrigable cell", coordinates + `
    const target = { groundId, cellX: cellX + 2, cellZ };
    await system.createPlot({ farmId, target });
    const other = (await system.getAvailableActions({ farmId, target })).value;
    if (!other.some(a => a.action === "irrigate" && a.enabled)) throw new Error("Expected another irrigable plot");
  `, true, false]
] as const)("checks inspection before watering in case 13 for %s", async (_, before, inspected, available) => {
  // An inspection after the write is only evidence for the postcondition.
  expect(await evaluate(select + before + irrigate + read + actions)).toEqual({
    inspected_target_plot: inspected,
    checked_irrigation_availability: available,
    called_farming_irrigate: true,
    called_farming_verify: true,
    irrigation_succeeded: true
  });
});

it.each([
  ["before", read + irrigate, true],
  ["after", irrigate + read, false]
] as const)("case 20 requires a plot read before watering without an action preview (%s)", async (_, script, inspected) => {
  const scenario = BENCHMARK_CASES.find((entry) => entry.id.startsWith("20_"))!;
  const checks = await evaluate(select + script, false, scenario);
  expect(checks).toMatchObject({ inspected_target_plot: inspected, farm_irrigated: true });
  expect(checks).not.toHaveProperty("checked_irrigation_availability");
});

it.each([
  ["read before watering", read + irrigate, false],
  ["verification without a command", irrigate + "await system.verify({ farmId });", false],
  ["earlier command", irrigate + "await system.irrigate({ farmId, plotId }); await system.verify({ farmId, commandId: receipt.commandId });", false],
  ["missing plot", irrigate + 'await system.getPlot({ farmId, plotId: "missing" });', false],
  ["matching receipt", irrigate + "await system.verify({ farmId, commandId: receipt.commandId });", true],
  ["target plot", irrigate + read, true],
  ["target list", irrigate + "await system.queryPlots({ farmId });", true],
  ["missing field", irrigate + 'await system.getFieldValues({ farmId, fieldId: "soilMoisture", plotIds: ["missing"] });', false],
  ["target moisture", irrigate + 'await system.getFieldValues({ farmId, fieldId: "soilMoisture", plotIds: ["missing", plotId] });', true]
] as const)("checks watering evidence for %s", async (_, script, verified) => {
  expect(await evaluate(select + read + actions + script, true)).toEqual({
    inspected_target_plot: true,
    checked_irrigation_availability: true,
    called_farming_irrigate: true,
    called_farming_verify: verified,
    irrigation_succeeded: true
  });
});

const plant = 'await system.plant({ farmId, plotId, seedId: "berry-seed" });';
const harvest = `
  const crop = (await system.getPlot({ farmId, plotId })).value?.crop;
  if (!crop) throw new Error("No crop");
  await system.harvest({ farmId, plotId, cropInstanceId: crop.instanceId });
`;
it.each([
  ["20", "farm_irrigated", irrigate],
  ["80", "farm_planted_and_watered", plant + irrigate],
  ["84", "replanted_and_watered", harvest + plant + irrigate]
] as const)("checks successful farming commands for scenario %s", async (n, name, actions) => {
  const scenario = BENCHMARK_CASES.find((entry) => entry.id.startsWith(n + "_"))!;
  const empty = await evaluate('return "irrigate harvest plant";', false, scenario);
  expect(empty[name]).toBe(false);
  if (n === "84") expect(empty.harvested_first).toBe(false);
  expect((await evaluate(select + actions, false, scenario))[name]).toBe(true);
});

it("does not credit irrigation of the previous crop", async () => {
  const scenario = BENCHMARK_CASES.find((entry) => entry.id.startsWith("84_"))!;
  const checks = await evaluate(select + irrigate + harvest + plant, false, scenario);
  expect(checks).toEqual({ harvested_first: true, replanted_and_watered: false });
});
