# Half-grid hemisphere forest benchmark — 2026-12-02

Apple M3 Pro, Chrome 158 / ANGLE Metal; 960 × 720 canvas, DPR 1. Seed 1729, layout `a221cbb7`: 1,024 trees, two species, four models and 16 appearances. Two shadow cascades, 450 m shadow distance, wind off. Octahedral uses **7 × 7 / half: 25 upper-hemisphere captures**. Billboard draws one camera-facing quad using nine captures, with a light-facing shadow quad and captured surface depth.

Three interleaved full 360° orbits per representation at 20, 60 and 300 m from the forest centre: 540 paced frames and 108 separate GPU profile headings per case. These are forest-centre radii, not distances to individual trees.

| Radius | Mode                     |  FPS | 1% low | CPU p50 ms | GPU p50 / p95 ms | Draws/frame | Triangles/frame |
| -----: | ------------------------ | ---: | -----: | ---------: | ---------------: | ----------: | --------------: |
|   20 m | Billboard (one card)     | 60.0 |   59.5 |       1.50 |      3.21 / 6.17 |           8 |           2,439 |
|   20 m | Octahedral (25 captures) | 60.0 |   59.5 |       1.45 |     9.18 / 11.12 |           8 |           2,439 |
|   20 m | Mesh auto                | 60.0 |   59.5 |       1.80 |      5.05 / 6.88 |          48 |       1,563,226 |
|   20 m | Mesh highest             | 60.0 |   59.5 |       2.80 |      5.48 / 7.51 |          35 |       2,145,388 |
|   20 m | Mesh lowest              | 60.0 |   59.5 |       2.50 |      4.60 / 7.62 |          35 |       1,055,918 |
|   60 m | Billboard (one card)     | 60.0 |   59.5 |       2.00 |      2.90 / 6.95 |           8 |           3,608 |
|   60 m | Octahedral (25 captures) | 60.0 |   59.5 |       1.70 |    12.11 / 14.55 |           8 |           3,608 |
|   60 m | Mesh auto                | 60.0 |   59.5 |       3.00 |      5.94 / 7.69 |          48 |       2,276,666 |
|   60 m | Mesh highest             | 60.0 |   59.5 |       3.10 |      8.45 / 9.35 |          35 |       3,340,320 |
|   60 m | Mesh lowest              | 60.0 |   59.5 |       2.60 |      5.01 / 7.56 |          35 |       1,560,290 |
|  300 m | Billboard (one card)     | 60.0 |   59.5 |       1.50 |      1.71 / 4.66 |           6 |           4,099 |
|  300 m | Octahedral (25 captures) | 60.0 |   59.5 |       1.80 |      3.80 / 6.04 |           6 |           4,099 |
|  300 m | Mesh auto                | 60.0 |   59.5 |       3.00 |      6.60 / 7.58 |          33 |       2,190,807 |
|  300 m | Mesh highest             | 60.0 |   59.5 |       0.80 |    13.41 / 15.12 |          24 |       4,290,426 |
|  300 m | Mesh lowest              | 60.0 |   59.5 |       2.40 |      5.17 / 6.63 |          24 |       1,747,577 |

All 15 cases completed without console errors. The runner validated complete laps, matching visibility, native instancing, species texture sharing, compact half-grid atlas dimensions and two submitted triangles per captured tree per participating pass. Totals include ground and shadows. CPU draw is `engine.update()` and excludes the explicit camera/pool pose update. GPU profiling is separate from paced frame samples.

This is one desktop session, not a paired speedup claim against the previous 49-capture implementation. Smaller capture budgets reduce angular detail; the 8-view setting shows coarser silhouettes, especially from above. These captured shapes do not match every individual mesh variation. Desktop results do not establish mobile performance. Earlier [camera-facing timings](BENCHMARK-CAMERA-FACING.md) and [crossover measurements](BREAKPOINT.md) used 49 octahedral captures and are historical; their crossover distances do not apply to this 25-capture default.

## Capture count and texture allocation

The requested budget is `ceil(N² / 2)`: 4 × 4 captures 8 images; 9 × 9 captures 41. Every capture is on or above the horizon. Alternating lattice points are packed into an `N × ceil(N / 2)` rectangular atlas. Odd grid sizes leave a few unused cells at the end of the last row. They are neither rendered nor sampled, but the texture budget includes that padding. Odd grids capture zenith; even grids interpolate it and two omitted horizon corners.

The single-tree check counted actual capture render callbacks and non-empty alpha tiles for every setting: **8, 13, 18, 25, 32, 41**. All counts matched, and unused atlas tiles remained empty. GPU tests check packed atlas lookups, CPU/shader selection agreement and finite output for zero-weight horizon frames at a straight-down view.

The live forest sweep kept seed/layout and billboard texture IDs unchanged:

| Grid / half | Captures per species | Atlas dimensions | Octahedral textures, two species | Resident textures |
| ----------- | -------------------: | ---------------- | -------------------------------: | ----------------: |
| 4 × 4       |                    8 | 512 × 256        |                         4.33 MiB |         58.09 MiB |
| 5 × 5       |                   13 | 640 × 384        |                         8.12 MiB |         61.88 MiB |
| 6 × 6       |                   18 | 768 × 384        |                         9.75 MiB |         63.51 MiB |
| 7 × 7       |                   25 | 896 × 512        |                        15.17 MiB |         68.92 MiB |
| 8 × 8       |                   32 | 1024 × 512       |                        17.33 MiB |         71.09 MiB |
| 9 × 9       |                   41 | 1152 × 640       |                        24.37 MiB |         78.13 MiB |
| 4 × 4       |                    8 | 512 × 256        |                         4.33 MiB |         58.09 MiB |

Returning to 4 × 4 restored exactly 60,912,436 resident texture bytes. This validates engine allocation lifecycle, not OS/driver VRAM reclamation. Per-view resolution stays at 128² for octahedral: RGBA8 colour + RGBA16F surface data + R8 leaf weight. The totals include mips and both species. Billboard remains 13.50 MiB (nine 256² captures per species). These texture totals exclude mesh buffers, renderbuffers and driver overhead. All representations remain resident for comparison in the lab.

## First runtime bake

Billboard runs first and pays shared capture-shader compilation. Initialization timings include allocation, rendering and mip generation. Observed-ready time includes GPU fence polling; these are not paired warmed algorithm comparisons.

| Species                                   | Capture                  | CPU ms | GPU ms | Observed ready ms |
| ----------------------------------------- | ------------------------ | -----: | -----: | ----------------: |
| birch-tree                                | Billboard (one card)     | 790.50 |   3.70 |            797.70 |
| birch-tree                                | Octahedral (25 captures) |   1.90 |   1.51 |              6.70 |
| cartoon/tree/highlands-fir-3-candidate/v1 | Billboard (one card)     |  26.00 |   0.77 |             30.70 |
| cartoon/tree/highlands-fir-3-candidate/v1 | Octahedral (25 captures) |   0.80 |   0.74 |              5.50 |

## Reproduce

These measurements use the original RGBA16F octahedral surface data and uncompressed RGBA8 albedo. The preview now defaults to RGBA8 surface data and KTX2/UASTC albedo; select **Original** or pass `captureTextures=reference` to reproduce this report. The compressed formats have not been rerun through the timed orbit benchmark. See [the format comparison](../tree-billboard/TEXTURE-FORMATS.md).

Build and serve both demos as in [README.md](README.md), then run:

```sh
node world/demos/forest-benchmark/run.mjs \
  'http://127.0.0.1:5297/world/demos/forest-benchmark/index.html?octahedralGrid=7&captureTextures=reference' \
  half-grid-forest.json --seed 1729
```

[Machine-readable settings, rows, capture/memory checks and source hashes](benchmark-hemisphere.json). Full raw-run SHA-256: `a4252a36193f177e08240a236ff8888fbdf5373a74d1922863be114b576c6d65`.
