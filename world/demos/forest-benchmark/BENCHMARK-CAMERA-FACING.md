# Camera-facing billboard forest benchmark — 2026-12-02

> Historical octahedral measurements: this run used 49 captures for 7 × 7. The current half-grid implementation captures 25 at that setting. See [the half-grid benchmark](BENCHMARK-HEMISPHERE.md); these timings and crossover distances do not establish current half-grid performance.

Apple M3 Pro, Chrome 158 / ANGLE Metal; 960 × 720 canvas, DPR 1. Seed 1729, layout `a221cbb7`: 1,024 trees, two species, four models and 16 appearances. Two shadow cascades, 450 m shadow distance, wind off. The octahedral grid is 7 × 7; billboard is **one camera-facing quad using nine captured views**, with a light-facing shadow quad and captured surface depth.

Three interleaved full 360° orbits per representation at 20, 60 and 300 m from the forest centre: 540 paced frames and 108 separate GPU profile headings per case. These are forest-centre radii, not distances to individual trees.

| Radius | Mode                 |  FPS | 1% low | CPU p50 ms | GPU p50 / p95 ms | Draws/frame | Triangles/frame |
| -----: | -------------------- | ---: | -----: | ---------: | ---------------: | ----------: | --------------: |
|   20 m | Billboard (one card) | 60.0 |   59.5 |       0.70 |      3.20 / 6.19 |           8 |           2,439 |
|   20 m | Octahedral (7 × 7)   | 60.0 |   59.5 |       0.70 |    10.63 / 14.40 |           8 |           2,439 |
|   20 m | Mesh auto            | 60.0 |   59.5 |       1.40 |      4.97 / 8.12 |          48 |       1,563,226 |
|   20 m | Mesh highest         | 60.0 |   59.5 |       1.40 |      6.02 / 7.65 |          35 |       2,145,388 |
|   20 m | Mesh lowest          | 60.0 |   59.5 |       1.30 |      4.12 / 7.64 |          35 |       1,055,918 |
|   60 m | Billboard (one card) | 60.0 |   59.5 |       0.90 |      2.98 / 6.01 |           8 |           3,608 |
|   60 m | Octahedral (7 × 7)   | 58.9 |   29.9 |       0.70 |    15.05 / 20.30 |           8 |           3,608 |
|   60 m | Mesh auto            | 60.0 |   59.5 |       1.40 |      5.94 / 7.48 |          48 |       2,276,666 |
|   60 m | Mesh highest         | 60.0 |   59.5 |       1.50 |     8.31 / 10.74 |          35 |       3,340,320 |
|   60 m | Mesh lowest          | 60.0 |   59.5 |       1.70 |      4.65 / 7.46 |          35 |       1,560,290 |
|  300 m | Billboard (one card) | 60.0 |   59.5 |       0.90 |      1.33 / 4.28 |           6 |           4,099 |
|  300 m | Octahedral (7 × 7)   | 60.0 |   59.5 |       1.50 |      4.05 / 6.89 |           6 |           4,099 |
|  300 m | Mesh auto            | 60.0 |   59.5 |       1.60 |      6.69 / 8.78 |          33 |       2,190,807 |
|  300 m | Mesh highest         | 60.0 |   59.5 |       0.90 |    13.45 / 15.80 |          24 |       4,290,426 |
|  300 m | Mesh lowest          | 60.0 |   59.5 |       1.50 |      5.53 / 6.87 |          24 |       1,747,577 |

All 15 cases completed without console errors. The runner validated complete laps, matching tree visibility, native instancing, species texture sharing and **two submitted triangles per billboard instance per participating pass**. Draw/triangle totals include ground and shadows. CPU draw is `engine.update()` and excludes the preceding explicit camera/pool pose update. GPU profiles run separately from paced frame samples.

This is one desktop session, not a paired performance comparison with the old fixed-card renderer. The old results remain [explicitly historical](BENCHMARK-2026-12-02.md). Captured representations approximate species shapes and fine geometry; fewer triangles do not establish equivalent image quality. Nine-view billboards can pop between captured directions and approximate shadow silhouettes. Desktop results do not establish mobile performance.

## Texture allocation and grid controls

| Representation       | Tree textures incl. mips | Whole-lab resident textures |
| -------------------- | -----------------------: | --------------------------: |
| Billboard (one card) |                13.50 MiB |                   80.30 MiB |
| Octahedral (7 × 7)   |                26.54 MiB |                   80.30 MiB |
| Mesh auto            |                 5.76 MiB |                   80.30 MiB |

Billboard has nine 256² views in a 768 × 768 atlas per species (RGBA8 colour + RGBA8 normal/visibility/depth + R8 leaf weight). It draws one quad, not all nine captures. Octahedral uses 128² pixels per view, RGBA8 colour + RGBA16F surface data + R8 leaf weight on this device. Source/other-mode textures remain resident in the lab. These are allocation estimates, excluding buffers, renderbuffers and driver overhead.

The live grid sweep verified every size, retaining the seed, layout and billboard texture IDs:

| Grid  | Views per species | Octahedral textures, two species | Resident textures |
| ----- | ----------------: | -------------------------------: | ----------------: |
| 4 × 4 |                16 |                         8.67 MiB |         62.42 MiB |
| 5 × 5 |                25 |                        13.54 MiB |         67.30 MiB |
| 6 × 6 |                36 |                        19.50 MiB |         73.26 MiB |
| 7 × 7 |                49 |                        26.54 MiB |         80.30 MiB |
| 8 × 8 |                64 |                        34.67 MiB |         88.42 MiB |
| 9 × 9 |                81 |                        43.87 MiB |         97.63 MiB |
| 4 × 4 |                16 |                         8.67 MiB |         62.42 MiB |

Returning from 9 × 9 to 4 × 4 restored exactly 65,456,248 resident texture bytes. Old atlas allocations are released. This checks the engine's allocation lifecycle, not OS/driver VRAM reclamation. The selected grid is included in exported benchmark settings. Even grids interpolate zenith; odd grids include it as a capture. This sweep checks memory/rebaking, not per-grid orbit performance.

## First runtime bake

Billboard runs first and pays shared capture-shader compilation. These initialization observations include allocation, rendering and mipmaps; observed-ready time includes GPU fence polling. They are not warmed algorithm comparisons.

| Species                                   | Capture              | CPU ms | GPU ms | Observed ready ms |
| ----------------------------------------- | -------------------- | -----: | -----: | ----------------: |
| birch-tree                                | Billboard (one card) | 784.90 |   3.90 |            792.00 |
| birch-tree                                | Octahedral (7 × 7)   |   3.10 |   7.04 |             13.60 |
| cartoon/tree/highlands-fir-3-candidate/v1 | Billboard (one card) |  26.70 |   0.85 |             36.00 |
| cartoon/tree/highlands-fir-3-candidate/v1 | Octahedral (7 × 7)   |   1.70 |   1.59 |              6.30 |

## Reproduce

Build and serve the demos as in [README.md](README.md), then run:

```sh
node world/demos/forest-benchmark/run.mjs \
  'http://127.0.0.1:5297/world/demos/forest-benchmark/index.html?octahedralGrid=7' \
  camera-facing-forest.json --seed 1729
```

[Machine-readable settings, rows, grid memory sweep and source hashes](benchmark-camera-facing.json). Full raw-run SHA-256: `69752929e61248bff0d694802c93f1fe9399fa368db822695e7fd8d5a4a4c712`.
