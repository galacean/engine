# Lit tree representations and forest benchmark

This lab compares two independent capture shaders with the existing procedural mesh LODs. It does not replace Seed World's production tree rendering.

- **Billboard** (`../tree-billboard/Billboard.glsl`): one camera-facing quad selecting from eight side captures and one top capture in a 3 × 3 atlas. The quad follows the viewport plane; its source axes preserve tree yaw, ground alignment and top-view orientation. A separate light-facing quad casts the shadow. Both passes use captured surface depth instead of shading the flat card plane.
- **Octahedral impostor** (`../tree-billboard/Octahedral.glsl`): one quad blending three upper-hemisphere captures from a selectable 4 × 4 through 9 × 9 grid (7 × 7 by default), with depth reprojection in the colour and shadow passes. Below-centre views use the horizon samples.
- **Existing mesh LODs**: automatic, forced highest, or forced lowest. All three retain the production pool's lowest-mesh shadow policy.

Both representations submit two triangles per participating pass. Billboard selects one of nine stored views; octahedral interpolates three views from the selected grid. Both shaders receive scene shadows and use `shared/FoliageLighting.glsl`, including directional diffuse, ambient/SH and leaf transmission. `TreeCapture.ts` reuses the production vertex deformation, material evaluation, normal mapping and alpha rejection. `TreeLighting.glsl` shares the lighting adapter; the rendering algorithms remain separate. Both demos use the same camera-facing billboard quad, capture layout and shader.

Captures contain unlit albedo/coverage and packed surface data: RG normal, B canopy visibility, A depth. A separate R8 leaf-weight map preserves the bark/leaf mix through mip filtering without turning material boundaries into false occlusion. Runtime normals use the tree's inverse-transpose transform, independently of camera-facing geometry. Canopy visibility remains active at all distances; external shadows can darken it further. Moving the sun does not rebake either atlas.

## Preview and reproduction

Prepare the workspace using the repository's normal dependency/build setup (`pnpm install`, `pnpm run b:module`). Then:

```sh
WORLD_DEMO=forest-benchmark pnpm --dir world dev
```

Open `/world/demos/forest-benchmark/index.html?seed=1729&mode=billboard&trees=1024`. `mode` also accepts `octahedral`, `auto`, `detail` and `low`; `cascades` accepts `0`, `1`, `2` and `4`. The seed field regenerates a deterministic forest and is also overridable with `?seed=`. Camera height lets you inspect the top capture from above; benchmarks retain a fixed 5 m eye height. The single-tree link exposes elevation, normals/depth and the capture atlas.

**Octahedral grid** offers 4 × 4, 5 × 5, 6 × 6, 7 × 7, 8 × 8 and 9 × 9 in both demos. Changing it rebakes only the octahedral captures, releases the old textures, updates memory/export metadata and keeps the seed, camera and per-view pixel resolution. `?octahedralGrid=4` through `9` shares the chosen grid in the URL. These are packed upper-hemisphere grids: every cell is used (16–81 views, not half that count). Odd grids contain a zenith capture; even grids interpolate it. Pixels per view remain independent: 128 in the forest, or the single-tree resolution control.

For measured results, use a production build, keep other GPU workloads closed, and run:

```sh
WORLD_DEMO=forest-benchmark pnpm --dir world build
# Serve world/dist, then pass the actual preview URL:
node world/demos/forest-benchmark/run.mjs \
  http://127.0.0.1:5296/world/demos/forest-benchmark/index.html \
  forest-orbits.json --seed 1729
```

The runner uses installed Chrome with Metal on macOS and a 1400 × 720 viewport (960 × 720 canvas at DPR 1). It rejects console errors, incomplete laps, inconsistent visibility, missing instanced submissions and atlas-sharing/accounting mismatches. The JSON includes the renderer, browser, layout, settings and raw samples. GPU times are unavailable on devices without timer-query support; CPU time is not a substitute.

For distance sweeps, the URL accepts `benchmarkRadii`, `benchmarkModes` (comma-separated), `benchmarkLaps`, `benchmarkFrames`, `benchmarkProfileSteps` and `benchmarkOrder`. Defaults preserve the three-lap 20/60/300 m comparison. The [current camera-facing benchmark](BENCHMARK-CAMERA-FACING.md) reports rendering, texture allocation and runtime bake costs. The [crossover report](BREAKPOINT.md) includes the exact command and results from three fresh browser sessions. The [earlier nine-fixed-card report](BENCHMARK-2026-12-02.md) and [December 1 report](BENCHMARK.md) are historical measurements of different billboard implementations. The crossover sweep used the default 7 × 7 grid; it does not establish a crossover for other grids.

## Fixture and measurements

The forest has 1,024 deterministic placements over approximately 144 × 134 metres. It samples every registered tree model, four seeded appearances per model, and random height, width, yaw, bark/leaf colours, leaf density/size and branch variation. Species, model and appearance counts and a layout fingerprint are exported. Captured representations share one representative shape per species; they preserve per-instance size, yaw and colours, but approximate the individual branch/leaf variations. Mesh LODs retain those variations.

The benchmark runs three complete 360° orbits per mode at radii 20, 60 and 300 metres from the forest centre. The first two radii are inside the stand, not the distance to every tree. Each lap records 180 paced frames, with 36 warm-up headings before measurement. Mode/radius order is interleaved and rotated across laps. Wind is off in timed runs; the selected shadows stay on.

- FPS and 1% low: from 540 rAF intervals per case. 1% low is 1000 divided by the mean of the slowest six intervals.
- CPU draw: `engine.update()` on paced frames; excludes the preceding explicit camera/pool pose update.
- GPU draw: timer queries around a separate full rendered frame at 36 headings per lap (108 samples per case). No queries/fences run in the paced orbit.
- Triangles/draw calls: actual WebGL submissions, weighted by instance count, including ground and all participating shadow passes. Matching shadows-off replays isolate shadow totals.
- Tree textures: deduplicated material and leaf-frame texture allocations, including mipmaps. These are allocation estimates, not an OS VRAM measurement.
- Resident textures: all engine texture allocations while every comparison's resources are retained. This deliberately differs from the selected representation's tree-texture budget and excludes buffers, renderbuffers and driver overhead.
- Bake timings: first generation per species, including allocation, rendering and mip generation. Billboard runs before octahedral, so its first capture also pays the shared capture-shader compilation cost. `observedReadyMs` ends after a polled GPU fence; it includes polling delay. These are initialization observations, not paired warmed bake comparisons.

## Texture budget and limits

| Representation | Per-view resolution | Atlas dimensions | Formats | Two species, including mips |
| --- | --: | --- | --- | --: |
| Billboard | 256² × 9 | 768 × 768 | RGBA8 colour + RGBA8 surface data + R8 leaf weight | 13.50 MiB |
| Octahedral | 128² × 49 | 896 × 896 | RGBA8 colour + RGBA16F surface data + R8 leaf weight | 26.54 MiB |
| Octahedral fallback | 128² × 49 | 896 × 896 | two RGBA8 textures + R8 leaf weight | 18.37 MiB |

Measured grid allocation for the forest's two species at 128² pixels per view, using RGBA16F surface data:

| Grid  | Views per species | Atlas side | Tree textures incl. mips |
| ----- | ----------------: | ---------: | -----------------------: |
| 4 × 4 |                16 |     512 px |                 8.67 MiB |
| 5 × 5 |                25 |     640 px |                13.54 MiB |
| 6 × 6 |                36 |     768 px |                19.50 MiB |
| 7 × 7 |                49 |     896 px |                26.54 MiB |
| 8 × 8 |                64 |    1024 px |                34.67 MiB |
| 9 × 9 |                81 |    1152 px |                43.87 MiB |

The live 4 → 5 → 6 → 7 → 8 → 9 → 4 check returned to exactly 65,456,248 resident texture bytes. Billboard texture IDs/allocations and the layout fingerprint stayed unchanged throughout. This checks engine allocation lifecycle, not OS/driver VRAM reclamation.

The billboard selects one discrete view, so its outline can pop at view boundaries, particularly when switching between a side capture and the top. Its single captured shape cannot reproduce continuous parallax or a full 3D shadow silhouette; captured depth improves surface shading but is not the octahedral shader’s iterative reprojection. Octahedral blending adds texture reads and depth work. Both lose fine geometry at close range, approximate leaf self-shadowing with baked canopy visibility, and freeze the baked leaf arrangement. Use the mesh comparison to judge the appropriate distance, rather than interpreting fewer triangles as an automatic GPU win. Desktop results do not establish mobile performance.

The lab also includes a necessary production vertex-input correction: GPU-varied leaf meshes already carry their tint in `ASSEMBLY_TREE_LEAF_COLOR`; declaring the redundant `ASSEMBLY_COLOR` exceeded WebGL's 16-input limit for framed fir leaves. Other instance formats keep their colour attribute. The three affected shipped shaders are regenerated, with GPU-link tests.
