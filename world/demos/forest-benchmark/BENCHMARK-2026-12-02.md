# Historical fixed nine-card forest benchmark — 2026-12-02

This records commit `5eb521753` with nine **drawn** cards. The current billboard draws one camera-facing card using nine **captured views**; see [the current benchmark](BENCHMARK-CAMERA-FACING.md). These numbers must not be reported as current billboard performance.

Apple M3 Pro, Chrome 158 / ANGLE Metal; 960 × 720 canvas, DPR 1. Seed 1729, layout `a221cbb7`: 1,024 trees, 528 fir and 496 birch, four models and 16 appearances. Two shadow cascades, 450 m shadow distance, wind off.

Three interleaved 360° orbits per case at radii 20, 60 and 300 m from the forest centre: 540 paced frames and 108 separate GPU profile headings per case. This run measures the new **eight vertical + one horizontal billboard** (18 submitted triangles per tree per pass), with the same lighting and shadows as the previews.

| Radius | Mode                |  FPS | 1% low | CPU p50 ms | GPU p50 / p95 ms | Draws/frame | Triangles/frame |
| -----: | ------------------- | ---: | -----: | ---------: | ---------------: | ----------: | --------------: |
|   20 m | Billboard (9 cards) | 60.0 |   59.5 |       1.60 |      3.18 / 5.60 |           8 |          21,930 |
|   20 m | Octahedral          | 60.0 |   59.5 |       1.60 |    10.39 / 12.21 |           8 |           2,439 |
|   20 m | Mesh auto           | 60.0 |   59.5 |       2.15 |      5.15 / 8.83 |          48 |       1,563,226 |
|   20 m | Mesh highest        | 60.0 |   59.5 |       2.70 |      5.89 / 7.97 |          35 |       2,145,388 |
|   20 m | Mesh lowest         | 60.0 |   59.5 |       2.70 |      4.35 / 7.33 |          35 |       1,055,918 |
|   60 m | Billboard (9 cards) | 60.0 |   59.5 |       1.70 |      3.33 / 6.43 |           8 |          32,453 |
|   60 m | Octahedral          | 60.0 |   59.5 |       0.80 |    14.16 / 17.80 |           8 |           3,609 |
|   60 m | Mesh auto           | 60.0 |   59.5 |       3.30 |      6.04 / 7.33 |          48 |       2,276,666 |
|   60 m | Mesh highest        | 60.0 |   59.5 |       3.00 |      8.10 / 9.69 |          35 |       3,340,320 |
|   60 m | Mesh lowest         | 60.0 |   59.5 |       2.40 |      4.89 / 6.87 |          35 |       1,560,290 |
|  300 m | Billboard (9 cards) | 60.0 |   59.5 |       1.60 |      1.66 / 2.67 |           6 |          36,867 |
|  300 m | Octahedral          | 60.0 |   59.5 |       1.90 |      5.01 / 7.42 |           6 |           4,099 |
|  300 m | Mesh auto           | 60.0 |   59.5 |       3.30 |      6.64 / 8.10 |          33 |       2,190,807 |
|  300 m | Mesh highest        | 60.0 |   59.5 |       0.90 |    13.35 / 15.24 |          24 |       4,290,426 |
|  300 m | Mesh lowest         | 60.0 |   59.5 |       2.00 |      5.51 / 6.93 |          24 |       1,747,577 |

All 15 cases completed three laps without console errors. The runner verified visibility, native instancing, species texture sharing and **18 triangles for every submitted billboard instance in colour and shadow passes**. The nine-card mesh stays one instanced draw per species per pass; it does not issue nine draw calls per tree. Counts include the ground and shadow passes and are orbit averages. All paced cases were approximately 60 Hz; use the GPU column to distinguish rendering cost. CPU draw measures `engine.update()`, excluding the preceding explicit camera/pool pose update.

Billboard used less full-frame GPU time than all mesh modes at each tested radius in this run. It approximates shapes with intersecting flat cards, so lower time does not mean equivalent image quality. The horizontal card fills overhead canopy views; close views expose card edges/intersections. Octahedral remained expensive inside the stand and won at 300 m. For the finer, repeated crossover sweep, see [BREAKPOINT.md](BREAKPOINT.md). Its profiling order and shorter paced windows differ, so do not pool their timings with this run.

## Texture allocation

| Selected tree representation | Tree textures incl. mips | Whole-lab resident textures |
| ---------------------------- | -----------------------: | --------------------------: |
| Billboard (9 cards)          |                13.50 MiB |                   80.30 MiB |
| Octahedral                   |                26.54 MiB |                   80.30 MiB |
| Mesh auto                    |                 5.76 MiB |                   80.30 MiB |

The billboard uses nine 256² captures in a 768 × 768 atlas per species: RGBA8 albedo, RGBA8 normal/visibility/depth, and R8 leaf weight, all mipmapped. The ninth view adds 12.5% to its former 12.00 MiB budget. Octahedral uses 49 128² captures and RGBA16F surface data on this device. Two species share both sets of atlases; there are no per-tree atlases. Whole-lab texture allocation retains every representation and source texture. It excludes vertex/index buffers, renderbuffers and driver overhead, so it is not total OS VRAM usage.

## First runtime bake

Billboard is baked first and pays the shared capture-shader compilation cost. These CPU timings are initialization observations, not warmed algorithm comparisons. Timings include texture allocation, rendering and mipmaps; observed-ready time includes GPU fence polling delay.

| Species | Representation      | CPU ms | GPU ms | Observed ready ms |
| ------- | ------------------- | -----: | -----: | ----------------: |
| Birch   | Billboard (9 cards) | 872.50 |  18.67 |           1722.70 |
| Birch   | Octahedral          |   2.70 |   7.70 |             16.50 |
| Fir     | Billboard (9 cards) |  29.70 |   0.96 |             38.90 |
| Fir     | Octahedral          |   1.50 |   1.72 |             19.90 |

## Reproduce

Build and serve both demos as in [README.md](README.md). Then:

```sh
node world/demos/forest-benchmark/run.mjs \
  http://127.0.0.1:5297/world/demos/forest-benchmark/index.html \
  nine-card-forest.json --seed 1729
```

[Machine-readable settings and results](benchmark-2026-12-02.json). Raw full-run SHA-256: `3725dbbee34709ef9029680ac78d516a038cda9b57e26d5b46bb2ea2bf96524b`. Rendering-source hashes are included. The [December 1 report](BENCHMARK.md) records the earlier one-card billboard and is not a paired before/after test. Desktop results do not establish mobile performance.
