import { expect, it, vi } from "vitest";
import { Color, DayNightColorGradient, DayNightSystem, Vector4, WeatherSystem, createConstantDayNightCurve } from "@galacean/engine";
import type { Engine } from "@galacean/engine";
import authoredProfile from "@galacean/engine-environment/terrain/lighting/IntegratedWorldLightingProfile.json";
import { TerrainTimeTransition } from "@galacean/engine-environment/terrain/lighting/TerrainTimeTransition";
import { TerrainLightingRuntime } from "@galacean/engine-world-planning/integrations/terrain/lighting/TerrainLightingRuntime";
import { WorldEnvironmentRuntime } from "@galacean/engine-world-planning/integrations/terrain/environment/WorldEnvironmentRuntime";
import { PlanningLightingProfileRuntime } from "@galacean/engine-world-planning/spatial/runtime/PlanningLightingProfileRuntime";

/** Runs the production curve writer, profile application and clock transition. Only GPU state is stubbed. */
function fixture() {
  const system = new DayNightSystem();
  const curve = () => createConstantDayNightCurve(0);
  const curves = () =>
    new Proxy({}, { get: (target: Record<string, unknown>, key: string) => (target[key] ??= curve()) });
  const gradient = () =>
    new DayNightColorGradient([
      { time: 0, color: new Color() },
      { time: 1, color: new Color() }
    ]);
  const lighting: TerrainLightingRuntime = Object.assign(Object.create(TerrainLightingRuntime.prototype), {
    system,
    _northOffsetDegrees: 0,
    _scene: { fogStart: 0, fogEnd: 100, shaderData: { setFloat() {}, enableMacro() {}, disableMacro() {} } },
    _proceduralSky: { material: { customSkyZenithTint: new Color(), customSkyHorizonTint: new Color() } },
    _moonLighting: { options: { color: new Color() } },
    _atmosphericFog: { tint: new Color(), setTint() {} },
    _bloomIntensityCurve: curve(),
    _moonLightIntensityCurve: curve(),
    _skyTimeCurves: curves(),
    _presentationTimeCurves: curves(),
    _customSkyZenithTintGradient: gradient(),
    _customSkyHorizonTintGradient: gradient(),
    _requestProceduralSkyBake() {},
    setVisibility() {}
  });
  const timeline = new TerrainTimeTransition(lighting["_applyTimeTransition"].bind(lighting));
  Object.assign(lighting, { _timeTransition: timeline });
  const engine = {
    resourceManager: { load: async () => ({ data: structuredClone(authoredProfile) }) }
  } as unknown as Engine;
  return { system, lighting, timeline, profile: new PlanningLightingProfileRuntime(engine, lighting) };
}

it.each(["finish", "cancel during preparation", "cancel during blend"])("keeps independent clock, season and wind durations on IBL %s", async action => {
  const { system, lighting, timeline } = fixture();
  const weatherSystem = new WeatherSystem();
  const initialWind = weatherSystem.getSnapshot().wind;
  const season = new Vector4(0, 1, 0, 0);
  const endpoint = { prepareEndpointCache: () => true, destroy: vi.fn() };
  const environment = Object.assign(Object.create(WorldEnvironmentRuntime.prototype), {
    weatherSystem,
    _lighting: lighting,
    _seasonVector: season,
    _seasonFrom: [],
    _seasonTarget: [],
    _ground: {},
    _wind: { applyWeatherForcing() {}, getCurrentState: () => ({ speedMps: 0 }) },
    _surface: { wetness: 0, puddles: 0, puddleWaterMillimetres: 0, snowCover: 0 },
    _surfaceClimateContext: {},
    _synchronizeWindFieldCenter() {},
    _publishSeasonState() {},
    _applyComposedState() {},
    _applyPrecipitationSurfaceWaterState() {},
    _clouds: {
      setWeatherValues() {},
      setEnvironmentModifierValues() {},
      applyDayNightState() {},
      material: { clone: () => endpoint }
    }
  });
  const baker = {
    prepareTransition: vi.fn(async (capture: () => boolean, restore: () => void) => {
      expect(capture()).toBe(true);
      restore();
    }),
    blendTransition: vi.fn(),
    finishTransition: vi.fn(),
    cancelTransition: vi.fn()
  };
  Object.assign(lighting, {
    _iblBakingEnabled: true,
    _iblBaker: baker,
    applySeasonLighting() {},
    applyWeatherState() {}
  });
  environment.setTransitionDuration(3);
  environment.setSeason("autumn");
  environment.setTransitionDuration(9);
  environment.setWind({ ...initialWind, gustStrength: 0.8 });
  lighting.setEnvironmentTransitionFactory(seconds => environment._beginTimeTransition(seconds));
  const controller = new AbortController();
  const pending = lighting.transitionTime(2, 1, controller.signal, 22, 9);
  environment.update(1);
  expect(system.state.timeHours).toBeCloseTo(22);
  expect(weatherSystem.getTransitionProgress("wind")).toBe(0);
  if (action !== "cancel during preparation") {
    await Promise.resolve();
    timeline.update(1);
    expect(system.state.timeHours).toBeCloseTo(2);
    expect(season.z).toBeCloseTo(7 / 27);
    expect(baker.blendTransition.mock.lastCall![0]).toBeCloseTo(1 / 3);
    expect(weatherSystem.getTransitionProgress("wind")).toBeCloseTo(1 / 9);
    timeline.update(2);
    environment.update(2);
    expect(system.state.timeHours).toBeCloseTo(2);
    expect(season.z).toBe(1);
    expect(baker.blendTransition).toHaveBeenLastCalledWith(1);
    expect(weatherSystem.getTransitionProgress("wind")).toBeCloseTo(1 / 3);
    expect(lighting["_environmentBakePending"]).toBeFalsy();
  }
  expect(baker.prepareTransition).toHaveBeenCalledOnce();
  expect(baker.finishTransition).not.toHaveBeenCalled();
  if (action !== "finish") {
    controller.abort();
    await expect(pending).rejects.toThrow("cancelled");
    expect(baker.cancelTransition).toHaveBeenCalledOnce();
    expect(system.state.timeHours).toBeCloseTo(22);
    expect(weatherSystem.state.wind).toEqual(initialWind);
    expect(season.y).toBe(1);
  } else {
    timeline.update(6);
    await pending;
    expect(baker.finishTransition).toHaveBeenCalledOnce();
    expect(weatherSystem.state.wind.gustStrength).toBeCloseTo(0.8);
  }
  expect(endpoint.destroy).toHaveBeenCalledOnce();
  expect(environment._timeDrivenTransition).toBe(false);
});

const values = { timeHours: 12, ambientIntensity: 0.42, direct: true, environment: true, shadows: true, fog: true };

it("keeps the live clock and the authored override at its authored time across a republish", async () => {
  const signal = new AbortController().signal;
  const { system, lighting, profile } = fixture();
  await profile.apply(values);
  expect(system.state.ambientIntensity).toBeCloseTo(0.42, 8);
  await lighting.transitionTime(21, 0, signal);
  const night = system.state.ambientIntensity;
  expect(night).not.toBeCloseTo(0.42, 2);

  await profile.apply({ ...values });
  expect(system.state.timeHours).toBeCloseTo(21, 8);
  expect(system.state.ambientIntensity).toBeCloseTo(night, 8);

  await lighting.transitionTime(12, 0, signal);
  expect(system.state.ambientIntensity).toBeCloseTo(0.42, 8);
});

it("moves the clock and the override together when the authored time changes", async () => {
  const signal = new AbortController().signal;
  const { system, lighting, profile } = fixture();
  await profile.apply(values);
  await profile.apply({ ...values, timeHours: 6 });
  expect(system.state.timeHours).toBeCloseTo(6, 8);
  expect(system.state.ambientIntensity).toBeCloseTo(0.42, 8);
  await lighting.transitionTime(12, 0, signal);
  expect(system.state.ambientIntensity).not.toBeCloseTo(0.42, 2);
});
