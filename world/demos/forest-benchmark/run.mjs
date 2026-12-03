// node world/demos/forest-benchmark/run.mjs [preview URL] [output JSON] [--seed 1729]
import { writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const seedIndex = args.indexOf("--seed");
let seed;
if (seedIndex !== -1) {
  const raw = args[seedIndex + 1];
  if (!raw || !/^[+-]?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw Error("--seed requires a safe integer.");
  seed = Number(raw);
  args.splice(seedIndex, 2);
}
const url = new URL(args[0] ?? "http://127.0.0.1:5284/world/demos/forest-benchmark/index.html");
if (seed !== undefined) url.searchParams.set("seed", String(seed));
const output = args[1] ?? "forest-orbits.json";
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding"
  ]
});
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 720 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(msg.text());
      console.error(msg.text());
    }
  });
  await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => !!document.querySelector("#forest")?.dataset.state, null, { timeout: 120000 });
  if ((await page.locator("#forest").getAttribute("data-state")) !== "ready")
    throw Error(await page.locator("#status").innerText());
  let previous;
  const progress = setInterval(async () => {
    const current = await page
      .locator("#status")
      .textContent()
      .catch(() => null);
    if (current && current !== previous) {
      console.log(current);
      previous = current;
    }
  }, 3000);
  let result;
  try {
    result = await page.evaluate(() => window.forestOrbitLab.run());
  } finally {
    clearInterval(progress);
  }
  if (errors.length) throw Error(errors.join("\n"));
  if (
    result.layout.trees.length !== 1024 ||
    Object.keys(result.layout.speciesCounts).length < 2 ||
    result.layout.appearances.some((look) => !result.layout.appearanceCounts[look.key]) ||
    result.settings.layoutFingerprint !== result.layout.fingerprint ||
    (seed !== undefined && seed !== result.settings.seed)
  )
    throw Error("Mixed forest or seed did not match the requested fixture.");
  const species = Object.keys(result.layout.speciesCounts);
  const atlases = result.settings.atlasSources;
  const atlasIds = new Set(atlases.flatMap((atlas) => atlas.billboard.textures.map((texture) => texture.id)));
  const impostorIds = new Set(atlases.flatMap((atlas) => atlas.octahedral.textures.map((texture) => texture.id)));
  if (
    atlasIds.size !== species.length * 3 ||
    atlases.length !== species.length ||
    impostorIds.size !== species.length * 3 ||
    species.some(
      (group) =>
        !atlases.some(
          (atlas) =>
            atlas.speciesGroup === group &&
            atlas.billboard.views === 9 &&
            atlas.billboard.cards === 1 &&
            atlas.billboard.textures.length === 3 &&
            atlas.billboard.textures.reduce((sum, texture) => sum + texture.bytes, 0) === atlas.billboard.totalBytes &&
            atlas.octahedral.gridSize === Number(url.searchParams.get("octahedralGrid") ?? 7) &&
            atlas.octahedral.views === Math.ceil(atlas.octahedral.gridSize ** 2 / 2) &&
            atlas.octahedral.width === atlas.octahedral.tile * atlas.octahedral.gridSize &&
            atlas.octahedral.height === atlas.octahedral.tile * Math.ceil(atlas.octahedral.gridSize / 2) &&
            atlas.octahedral.textures.length === 3 &&
            atlas.octahedral.textures.reduce((sum, texture) => sum + texture.bytes, 0) === atlas.octahedral.totalBytes
        )
    )
  ) {
    throw Error("Expected one colour/surface-data/leaf-weight texture set per representation and species.");
  }
  const radii = (url.searchParams.get("benchmarkRadii") ?? "20,60,300").split(",").map(Number);
  const modes = (url.searchParams.get("benchmarkModes") ?? "billboard,octahedral,auto,detail,low").split(",");
  if (result.cases.length !== radii.length * modes.length) throw Error("Unexpected benchmark case count.");
  for (const radius of radii) {
    const cases = result.cases.filter((c) => c.radius === radius);
    if (cases.length !== modes.length || modes.some((mode) => !cases.some((c) => c.mode === mode)))
      throw Error("Missing forest modes.");
    const counts = cases[0].profile.map((p) => p.visibleTrees);
    for (const item of cases) {
      if (
        item.laps.length !== result.route.laps ||
        item.laps.some(
          (lap) => lap.intervalsMs.length !== result.route.framesPerLap || lap.intervalsMs.some((v) => v <= 0)
        )
      )
        throw Error("Incomplete paced orbit.");
      if (
        item.profile.length !== result.route.profiledHeadingsPerLap * result.route.laps ||
        item.profile.some(
          (p, i) => p.visibleTrees !== counts[i] || !p.visibleTrees || !p.instancedDrawCalls || !p.triangles
        )
      )
        throw Error("Inconsistent tree visibility or missing instanced draws.");
      if (!item.textures.length) throw Error("Missing tree texture accounting.");
      if (
        item.mode === "billboard" &&
        item.profile.some((p) => p.triangles !== p.instances * 2 + 3 || p.shadowTriangles % 2 !== 0)
      )
        throw Error("Expected 2 submitted billboard triangles per tree, plus the ground and final blit.");
      if (item.mode === "billboard" || item.mode === "octahedral") {
        const used = new Set(item.textures.map((texture) => texture.id));
        const expected = item.mode === "billboard" ? atlasIds : impostorIds;
        if (used.size !== expected.size || [...expected].some((id) => !used.has(id)))
          throw Error("Captured trees did not draw from the shared species atlases.");
      }
    }
  }
  await writeFile(output, JSON.stringify(result, null, 2) + "\n");
  console.table(
    result.rows.map(({ radius, mode, fps, onePercentLowFps, gpuDrawP50Ms, triangles }) => ({
      radius,
      mode,
      fps: fps.toFixed(1),
      low: onePercentLowFps.toFixed(1),
      gpuMs: gpuDrawP50Ms?.toFixed(2),
      triangles: Math.round(triangles)
    }))
  );
  console.log(output);
} finally {
  await browser.close();
}
