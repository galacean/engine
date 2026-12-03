import { TerrainRenderSubmissionMonitor } from "@galacean/engine-terrain/terrain/performance/TerrainRenderSubmissionMonitor";

export type Mode = "auto" | "detail" | "low" | "billboard" | "octahedral" | "empty";
export type Pose = { angle: number; distance: number; elevation: number };
export type Target = "screen" | "treePass";
type Sample = { cpuMs: number; gpuMs: number | null; observedReadyMs: number };
type Lab = {
  gl: WebGL2RenderingContext;
  select(mode: Mode): void;
  pose(pose: Pose): void;
  draw(): void;
  bake(tile: number): void;
  finishBake(): Promise<unknown>;
  level(): number | null;
  target(target: Target): void;
};

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

export function makeTimer(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  return async (work: () => void): Promise<Sample> => {
    const query = ext ? gl.createQuery() : null;
    if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    const start = performance.now();
    let fence: WebGLSync | null = null;
    try {
      try {
        work();
      } finally {
        if (query) gl.endQuery(ext.TIME_ELAPSED_EXT);
      }
      const cpuMs = performance.now() - start;
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) throw new Error("Could not create GPU completion fence");
      gl.flush();
      let valid = !!query;
      while (true) {
        if (gl.isContextLost()) throw new Error("WebGL context lost");
        if (ext && gl.getParameter(ext.GPU_DISJOINT_EXT)) valid = false;
        const state = gl.clientWaitSync(fence, 0, 0);
        if (state === gl.WAIT_FAILED) throw new Error("GPU completion fence failed");
        if (state !== gl.TIMEOUT_EXPIRED) break;
        await delay();
      }
      const observedReadyMs = performance.now() - start;
      let gpuMs: number | null = null;
      if (query && valid) {
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
          if (gl.isContextLost() || gl.getParameter(ext.GPU_DISJOINT_EXT)) {
            valid = false;
            break;
          }
          await delay();
        }
        if (valid && !gl.getParameter(ext.GPU_DISJOINT_EXT)) gpuMs = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      }
      return { cpuMs, gpuMs, observedReadyMs };
    } finally {
      if (fence) gl.deleteSync(fence);
      if (query) gl.deleteQuery(query);
    }
  };
}

export function percentile(values: number[], p = 0.5) {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  return sorted[Math.floor(index)] + (sorted[Math.ceil(index)] - sorted[Math.floor(index)]) * (index % 1);
}

export async function benchmark(lab: Lab, progress: (value: string) => void, displayTile: number, order: number) {
  const time = makeTimer(lab.gl);
  const tiles = [128, 256, 512];
  const captures = [];
  for (let round = 0; round < 9; round++) {
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[(round + i) % tiles.length];
      progress(`Baking both atlases at ${tile} px per view · trial ${round + 1}/9`);
      const capture = await time(() => lab.bake(tile));
      const compression = await lab.finishBake();
      captures.push({ round, tile, ...capture, compression });
    }
  }
  await time(() => lab.bake(displayTile));
  await lab.finishBake();
  const modes: Mode[] = ["empty", "auto", "detail", "low", "billboard", "octahedral"];
  const distances = [35, 60, 120, 350];
  const batches = [];
  const submissions = [];
  for (const target of ["screen", "treePass"] as const) {
    lab.target(target);
    const framesPerBatch = target === "screen" ? 1 : 16;
    for (const distance of distances) {
      // Count draws outside the timed region, then warm every representation on the display target.
      for (const mode of modes) {
        lab.select(mode);
        lab.pose({ angle: 0, distance, elevation: 0 });
        await time(() => {
          for (let i = 0; i < 3; i++) lab.draw();
        });
        const monitor = new TerrainRenderSubmissionMonitor(lab.gl);
        monitor.start();
        try {
          lab.draw();
          monitor.endFrame();
          // Count all draws, including shadow passes. A lone tree may leave some cascade tiles empty.
          const { drawCalls, triangles } = monitor.takeSnapshot(0);
          submissions.push({ target, distance, mode, level: lab.level(), drawCalls, triangles });
        } finally {
          monitor.stop();
        }
      }
      for (let round = 0; round < 12; round++) {
        progress(
          `${target === "screen" ? "On-screen orbit" : "Tree color pass"} at ${distance} m · trial ${round + 1}/12`
        );
        for (let i = 0; i < modes.length; i++) {
          const index = (round + (round % 2 === 0 ? i : modes.length - 1 - i)) % modes.length;
          const mode = modes[index];
          lab.select(mode);
          // A mode change creates/removes the pool membership in this isolated comparison.
          // Settle the first upload before timing normal steady-state orbit frames.
          lab.pose({ angle: round * 30, distance, elevation: 0 });
          lab.draw();
          if (target === "screen") await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const timing = await time(() => {
            for (let step = 0; step < framesPerBatch; step++) {
              lab.pose({ angle: round * 30 + ((step + 1) * 30) / framesPerBatch, distance, elevation: 0 });
              lab.draw();
            }
          });
          batches.push({ target, framesPerBatch, distance, round, mode, ...timing });
        }
      }
    }
  }
  // One real camera render per animation frame, without GPU queries or fences in the orbit.
  const pacing = [];
  const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
  const pacedModes: Mode[] = ["auto", "billboard", "octahedral"];
  lab.target("screen");
  for (let index = 0; index < pacedModes.length; index++) {
    const mode = pacedModes[(index + order) % pacedModes.length];
    progress(`Frame pacing at 60 m · ${mode}`);
    lab.select(mode);
    let previous = await nextFrame();
    const intervalsMs = [];
    for (let frame = -15; frame < 120; frame++) {
      lab.pose({ angle: frame * 3, distance: 60, elevation: 0 });
      lab.draw();
      const now = await nextFrame();
      if (frame >= 0) intervalsMs.push(now - previous);
      previous = now;
    }
    pacing.push({ mode, distance: 60, intervalsMs });
  }
  return { captures, batches, submissions, pacing, displayTile };
}
