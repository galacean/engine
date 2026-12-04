import { afterEach, expect, it, vi } from "vitest";
import { AudioManager, type Entity } from "@galacean/engine";
import {
  createEnvironmentAudioEmitter,
  EnvironmentAudioRuntime
} from "@galacean/engine-terrain/terrain/audio/EnvironmentAudioRuntime";
import { AudioPoint } from "@galacean/engine-terrain/terrain/audio/EnvironmentAudioMath";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("does not restart a failed ambient load on subsequent render frames", async () => {
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("window", new EventTarget());
  vi.spyOn(AudioManager, "state", "get").mockReturnValue("running");
  vi.spyOn(AudioManager, "resume").mockResolvedValue();
  const load = vi.fn().mockRejectedValue(new Error("audio unavailable"));
  const runtime = new EnvironmentAudioRuntime({
    engine: { resourceManager: { load } },
    isActiveInHierarchy: true,
    createChild: () => ({ addComponent: () => ({}) })
  } as unknown as Entity);
  runtime.setActive(true);
  await runtime.unlock();

  const listener = { position: new AudioPoint() };
  const wind = { ...createEnvironmentAudioEmitter("wind", "wind"), gain: 0.2 };
  const rain = { ...createEnvironmentAudioEmitter("rain-light", "rain"), gain: 0.3 };
  for (let i = 0; i < 60; i++) {
    runtime.update(listener, i < 30 ? [wind] : [wind, rain]);
    await Promise.resolve();
  }
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls.map(([asset]) => asset.url)).toEqual([
    expect.stringContaining("/wind.mp3"),
    expect.stringContaining("/rain-light.mp3")
  ]);
});
