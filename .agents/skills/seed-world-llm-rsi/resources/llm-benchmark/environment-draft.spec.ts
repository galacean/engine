import { expect, it } from "vitest";
import { createHeadlessSeedWorldFixture, type HeadlessSeedWorldFixture } from "./seed-world-headless-fixture";

function editFixture(fixture: HeadlessSeedWorldFixture) {
  const signal = new AbortController().signal;
  const begin = fixture.configuration.definition.beginEdit!;
  return async (id: string) => {
    const edit = await begin(id, signal);
    return {
      call(name: string, input: unknown = {}) {
        const tool = edit.tools.find((entry) => entry.name === name)!;
        return tool.execute(tool.parseInput(input), { signal });
      },
      async publish() {
        await edit.prepare(signal);
        await edit.commit();
        await edit.activate?.(signal);
        await edit.complete?.();
      },
      async discard() {
        await edit.discard();
        await edit.complete?.();
      }
    };
  };
}

it("projects time and weather inside the draft and records only activated changes", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_environment_draft" });
  try {
    const { getLiveState, getEnvironmentMutations } = fixture.state;
    const open = editFixture(fixture);
    const initial = getLiveState();
    const cold = await open("cold-read");
    expect(await cold.call("time.get")).toMatchObject({ timeHours: initial.lighting.timeHours });
    await cold.discard();
    expect(getEnvironmentMutations()).toHaveLength(0);

    const draft = await open("rain-at-dusk");
    await draft.call("time.update", { timeHours: 18 });
    await draft.call("atmosphere.update", { precipitation: { rainIntensity: 0.3 } });
    expect(await draft.call("time.get")).toMatchObject({ timeHours: 18 });
    expect(await draft.call("atmosphere.get")).toMatchObject({ environment: { rainIntensity: 0.3 } });
    expect(getLiveState()).toEqual(initial);
    expect(getEnvironmentMutations()).toHaveLength(0);
    await draft.publish();
    const committed = getLiveState();
    expect(committed).toMatchObject({ lighting: { timeHours: 18 }, environment: { rainIntensity: 0.3 } });
    expect(getEnvironmentMutations()).toHaveLength(1);

    const warm = await open("warm-read");
    expect(await warm.call("time.get")).toMatchObject({ timeHours: 18 });
    await warm.discard();
    expect(getLiveState()).toEqual(committed);
    expect(getEnvironmentMutations()).toHaveLength(1);

    const aborted = await open("aborted");
    await aborted.call("time.update", { timeHours: 4 });
    expect(await aborted.call("time.get")).toMatchObject({ timeHours: 4 });
    await aborted.discard();
    expect(getLiveState()).toEqual(committed);
    expect(getEnvironmentMutations()).toHaveLength(1);

    const later = await open("night");
    await later.call("time.update", { timeHours: 22 });
    await later.publish();
    expect(getLiveState().lighting.timeHours).toBe(22);
    const undo = await open("undo-night");
    await undo.call("history.undo", { transactionIds: ["night"] });
    await undo.publish();
    expect(getLiveState()).toEqual(committed);
    expect(getEnvironmentMutations()).toHaveLength(3);
  } finally {
    await fixture.dispose();
  }
});

it.each(["rainIntensity", "snowIntensity"] as const)("restores the initial weather on undo of the first %s edit", async (key) => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_undo_" + key });
  try {
    const open = editFixture(fixture);
    const initial = fixture.state.getLiveState();
    const change = await open("precipitation");
    await change.call("time.update", { timeHours: 18 });
    await change.call("atmosphere.update", { precipitation: { [key]: 0.3 } });
    await change.publish();
    expect(fixture.state.getLiveState()).toMatchObject({ lighting: { timeHours: 18 }, environment: { [key]: 0.3 } });

    const undo = await open("undo-precipitation");
    await undo.call("history.undo", { transactionIds: ["precipitation"] });
    await undo.publish();
    expect(fixture.state.getLiveState()).toEqual(initial);
  } finally {
    await fixture.dispose();
  }
});

it("restores both precipitation channels and keeps unrelated channels out of the write", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_undo_mixed_weather" });
  try {
    const open = editFixture(fixture);
    const rain = await open("rain");
    await rain.call("atmosphere.update", { precipitation: { rainIntensity: 0.3 } });
    await rain.publish();
    const rainy = fixture.state.getLiveState();
    expect(fixture.state.getEnvironmentMutations()[0]).not.toHaveProperty("atmosphere");
    expect(fixture.state.getEnvironmentMutations()[0]).not.toHaveProperty("lightning");

    const snow = await open("snow");
    await snow.call("atmosphere.update", { precipitation: { snowIntensity: 0.6 } });
    await snow.publish();
    expect(fixture.state.getLiveState().environment).toMatchObject({ rainIntensity: 0.3, snowIntensity: 0.6 });
    const undo = await open("undo-snow");
    await undo.call("history.undo", { transactionIds: ["snow"] });
    await undo.publish();
    expect(fixture.state.getLiveState()).toEqual(rainy);
  } finally {
    await fixture.dispose();
  }
});

it("restores a preset and explicit weather overrides from the same editor defaults", async () => {
  const fixture = await createHeadlessSeedWorldFixture({ caseId: "fixture_undo_storm" });
  try {
    const open = editFixture(fixture);
    const initial = fixture.state.getLiveState();
    const edit = await open("storm");
    await edit.call("atmosphere.update", {
      weatherPreset: "storm",
      precipitation: { rainIntensity: 0.8 },
      atmosphere: { fogIntensity: 0.4, skyColorRgb: [180, 80, 255] },
      wind: { speedMetresPerSecond: 8 }
    });
    await edit.publish();
    expect(fixture.state.getLiveState().environment).toMatchObject({
      rainIntensity: 0.8, fogIntensity: 0.4, skyColorRgb: [180, 80, 255], windSpeed: 8, lightningIntensity: 1
    });
    const undo = await open("undo-storm");
    await undo.call("history.undo", { transactionIds: ["storm"] });
    await undo.publish();
    expect(fixture.state.getLiveState()).toEqual(initial);
  } finally {
    await fixture.dispose();
  }
});
