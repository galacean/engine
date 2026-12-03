import { TerrainRenderSubmissionMonitor } from "@galacean/engine-terrain/terrain/performance/TerrainRenderSubmissionMonitor";
import { makeTimer, percentile } from "../tree-billboard/Benchmark";
import { modeLabels, type OrbitMode } from "./Forest";
import { forestTextureMemory } from "./TextureMemory";

const sweep = new URLSearchParams(location.search);
function integer(name: string, fallback: number, min: number, max: number) {
  const value = Number(sweep.get(name) ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be ${min}–${max}.`);
  return value;
}
export const radii = (sweep.get("benchmarkRadii") ?? "20,60,300").split(",").map(Number);
const modes = (sweep.get("benchmarkModes") ?? "billboard,octahedral,auto,detail,low").split(",") as OrbitMode[];
if (!radii.length || radii.some((r) => !Number.isFinite(r) || r < 1 || r > 450) || new Set(radii).size !== radii.length)
  throw new Error("benchmarkRadii must contain unique radii between 1 and 450 metres.");
if (!modes.length || modes.some((m) => !Object.hasOwn(modeLabels, m)) || new Set(modes).size !== modes.length)
  throw new Error("benchmarkModes must contain unique billboard, octahedral, auto, detail or low modes.");
const orderOffset = integer("benchmarkOrder", 0, 0, 1000);
const framesPerLap = integer("benchmarkFrames", 180, 12, 1800);
const laps = integer("benchmarkLaps", 3, 1, 9);
const profileSteps = integer("benchmarkProfileSteps", 36, 8, 360);
export const benchmarkRoute = {
  radiiMetres: radii,
  modes,
  orderOffset,
  degreesPerLap: 360,
  laps,
  framesPerLap,
  profiledHeadingsPerLap: profileSteps
};
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

interface OrbitLab {
  gl: WebGL2RenderingContext;
  cascades: number;
  select(mode: OrbitMode): void;
  pose(radius: number, degrees: number): void;
  draw(): void;
  shadows(enabled: boolean): void;
  visibleCount(): number;
  treeTextures(mode: OrbitMode): { id: number; name: string; bytes: number }[];
  textureMemory(): number;
  check(): void;
}

async function profile(lab: OrbitLab, radius: number, round: number) {
  const time = makeTimer(lab.gl);
  const monitor = new TerrainRenderSubmissionMonitor(lab.gl, profileSteps + 1);
  const samples = [];
  monitor.start();
  try {
    for (let i = 0; i < profileSteps; i++) {
      lab.check();
      const degrees = (i * 360) / profileSteps;
      lab.pose(radius, degrees);
      const { gpuMs } = await time(lab.draw);
      monitor.endFrame();
      const counters = monitor.takeSnapshot(lab.cascades);
      if (counters.sampledFrames !== 1) throw new Error("Missing WebGL submissions for an orbit position.");
      samples.push({
        round,
        degrees,
        gpuMs,
        visibleTrees: lab.visibleCount(),
        shadowTriangles: 0,
        shadowDrawCalls: 0,
        ...counters
      });
    }
    // An empty near cascade has no submission to identify its atlas tile. Replay the same
    // viewpoints without casting and count the actual difference after all GPU timings finish.
    if (lab.cascades) {
      lab.shadows(false);
      for (const sample of samples) {
        lab.check();
        lab.pose(radius, sample.degrees);
        lab.draw();
        monitor.endFrame();
        const without = monitor.takeSnapshot(0);
        if (without.sampledFrames !== 1 || lab.visibleCount() !== sample.visibleTrees)
          throw new Error("Shadow control did not render the same camera view.");
        sample.shadowTriangles = sample.triangles - without.triangles;
        sample.shadowDrawCalls = sample.drawCalls - without.drawCalls;
        if (sample.shadowTriangles < 0 || sample.shadowDrawCalls < 0)
          throw new Error("Inconsistent shadow submission totals.");
      }
    }
  } finally {
    lab.shadows(lab.cascades > 0);
    monitor.stop();
  }
  return samples;
}

export async function measureForestOrbits(lab: OrbitLab, status: (text: string) => void) {
  const cases = radii.flatMap((radius) =>
    modes.map((mode) => ({
      radius,
      mode,
      laps: [] as { round: number; intervalsMs: number[]; cpuDrawMs: number[] }[],
      profile: [] as Awaited<ReturnType<typeof profile>>,
      textures: [] as ReturnType<OrbitLab["treeTextures"]>,
      residentTextureBytes: 0
    }))
  );
  // Interleave full laps across all cases and rotate the starting mode and radius each round.
  for (let round = 0; round < laps; round++) {
    for (let r = 0; r < radii.length; r++) {
      const order = round + orderOffset;
      const ri = (r + order) % radii.length;
      for (let m = 0; m < modes.length; m++) {
        const mi = (ri + order + (order % 2 ? modes.length - 1 - m : m)) % modes.length;
        const item = cases[ri * modes.length + mi];
        lab.select(item.mode);
        status(`${item.radius} m · ${modeLabels[item.mode]} · lap ${round + 1}/${laps}`);
        // Cross the seam at 0° after warming every quadrant; mode switches and shader compiles stay outside samples.
        for (let i = 1; i <= profileSteps; i++) {
          lab.check();
          lab.pose(item.radius, (360 * i) / profileSteps);
          lab.draw();
          await nextFrame();
        }
        const intervalsMs = [],
          cpuDrawMs = [];
        let last = await nextFrame();
        for (let i = 1; i <= framesPerLap; i++) {
          lab.check();
          lab.pose(item.radius, (i * 360) / framesPerLap);
          const start = performance.now();
          lab.draw();
          cpuDrawMs.push(performance.now() - start);
          const now = await nextFrame();
          intervalsMs.push(now - last);
          last = now;
        }
        item.laps.push({ round, intervalsMs, cpuDrawMs });
        status(`${item.radius} m · ${modeLabels[item.mode]} · GPU profile ${round + 1}/${laps}`);
        item.profile.push(...(await profile(lab, item.radius, round)));
        item.textures = lab.treeTextures(item.mode);
        item.residentTextureBytes = lab.textureMemory();
      }
    }
  }
  // Snapshot every representation, even when the requested timing sweep omits some modes.
  // All source/atlas textures remain resident for instant comparison switches.
  const textureSets = Object.keys(modeLabels).map((mode) => lab.treeTextures(mode as OrbitMode));
  const residentTextureBytes = lab.textureMemory();
  const textureMemoryByMode = Object.keys(modeLabels).map((mode) => ({
    mode: mode as OrbitMode,
    ...forestTextureMemory(lab.treeTextures(mode as OrbitMode), textureSets, residentTextureBytes)
  }));
  const rows = cases.map((item) => {
    const intervals = item.laps.flatMap((lap) => lap.intervalsMs);
    const cpu = item.laps.flatMap((lap) => lap.cpuDrawMs);
    const slowest = intervals
      .slice()
      .sort((a, b) => b - a)
      .slice(0, Math.ceil(intervals.length * 0.01));
    const gpu = item.profile.flatMap((s) => (s.gpuMs === null ? [] : [s.gpuMs]));
    return {
      radius: item.radius,
      frames: intervals.length,
      fps: 1000 / mean(intervals),
      onePercentLowFps: 1000 / mean(slowest),
      slowFrameCount: slowest.length,
      frameP95Ms: percentile(intervals, 0.95)!,
      frameP99Ms: percentile(intervals, 0.99)!,
      cpuDrawP50Ms: percentile(cpu)!,
      cpuDrawP95Ms: percentile(cpu, 0.95)!,
      gpuSampleCount: gpu.length,
      gpuDrawP50Ms: percentile(gpu),
      gpuDrawP95Ms: percentile(gpu, 0.95),
      drawCalls: mean(item.profile.map((s) => s.drawCalls)),
      instancedDrawCalls: mean(item.profile.map((s) => s.instancedDrawCalls)),
      triangles: mean(item.profile.map((s) => s.triangles)),
      shadowTriangles: mean(item.profile.map((s) => s.shadowTriangles)),
      shadowDrawCalls: mean(item.profile.map((s) => s.shadowDrawCalls)),
      visibleTrees: mean(item.profile.map((s) => s.visibleTrees)),
      ...textureMemoryByMode.find((memory) => memory.mode === item.mode)!
    };
  });
  return {
    route: benchmarkRoute,
    methodology: {
      onePercentLow: "1000 / mean of the slowest ceil(1% of pooled rAF intervals in ms)",
      drawTime:
        "CPU times full engine.update on paced frames; GPU uses elapsed queries around a separate full frame at each profiled heading.",
      submissions:
        "Mean per full frame including ground and shadow cascades, weighted by actual instance counts. Shadow totals use matching shadows-off frames at every profiled heading.",
      textureMemory:
        "One post-run snapshot, including mipmaps and deduplicated by texture identity. Tree bytes are textures referenced by the selected mode; other-mode bytes are exclusive to inactive representations. Other lab bytes are remaining resident textures (including environment and retained capture/source resources), not a standalone-mode estimate. Resident bytes are their sum across the lab; buffers, renderbuffers and driver overhead are excluded."
    },
    textureMemoryByMode,
    rows,
    cases
  };
}
