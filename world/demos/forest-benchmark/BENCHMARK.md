# Forest benchmark — 2026-12-01

> Historical result for commit `c36b9302a`: Billboard here is the earlier single camera-facing card selecting eight views. These timings do not measure the subsequent nine-card billboard. Octahedral and mesh rendering are unchanged by that geometry update.

Base: `5d36166cc30281a7138f9845a4118e2371ddd7a7`. Apple M3 Pro, Chrome 158 / ANGLE Metal; 960 × 720 canvas, DPR 1. Seed 1729, layout `a221cbb7`: 1,024 trees, 528 fir and 496 birch (three birch models), 16 seeded appearances. Two shadow cascades, 450 m shadow distance, wind off.

Three interleaved 360° orbits per case at 20, 60 and 300 m from the forest centre; 540 paced frames and 108 separate GPU-profile frames per case. These are desktop results. See [methodology and reproduction](README.md) and the [machine-readable summary](benchmark-2026-12-01.json).

| Radius | Mode         |  FPS | 1% low | CPU p50 ms | GPU p50 / p95 ms | Draws/frame | Triangles/frame |
| -----: | ------------ | ---: | -----: | ---------: | ---------------: | ----------: | --------------: |
|   20 m | Billboard    | 60.0 |   59.5 |       2.00 |      2.57 / 3.67 |           8 |           2,439 |
|   20 m | Octahedral   | 60.0 |   59.5 |       0.80 |    14.33 / 17.62 |           8 |           2,439 |
|   20 m | Mesh auto    | 60.0 |   59.5 |       3.00 |     6.95 / 14.30 |          48 |       1,563,226 |
|   20 m | Mesh highest | 60.0 |   59.5 |       2.40 |    11.27 / 16.75 |          35 |       2,145,388 |
|   20 m | Mesh lowest  | 60.0 |   59.5 |       2.85 |     8.04 / 10.24 |          35 |       1,055,918 |
|   60 m | Billboard    | 60.0 |   59.5 |       2.50 |      2.91 / 4.10 |           8 |           3,608 |
|   60 m | Octahedral   | 60.0 |   59.5 |       2.40 |    13.75 / 18.68 |           8 |           3,608 |
|   60 m | Mesh auto    | 60.0 |   59.5 |       2.20 |    11.60 / 17.43 |          48 |       2,276,666 |
|   60 m | Mesh highest | 60.0 |   59.5 |       3.40 |    13.96 / 21.30 |          35 |       3,340,320 |
|   60 m | Mesh lowest  | 60.0 |   59.5 |       3.50 |     6.31 / 12.77 |          35 |       1,560,290 |
|  300 m | Billboard    | 60.0 |   59.5 |       2.10 |      1.25 / 1.33 |           6 |           4,099 |
|  300 m | Octahedral   | 60.0 |   59.5 |       1.80 |     6.33 / 12.28 |           6 |           4,099 |
|  300 m | Mesh auto    | 60.0 |   59.5 |       3.60 |    13.89 / 19.66 |          33 |       2,190,807 |
|  300 m | Mesh highest | 60.0 |   59.5 |       2.70 |    14.98 / 18.66 |          24 |       4,290,426 |
|  300 m | Mesh lowest  | 60.0 |   59.5 |       3.10 |    10.93 / 16.94 |          24 |       1,747,577 |

Draw counts and triangles include ground and shadow passes; triangle counts are orbit averages. At 20–60 m the camera is inside the forest. All paced cases were capped at approximately 60 Hz. GPU profiles are separate from paced frames, so neither their median nor p95 is the frame-time percentile used for 1% low.

Billboards used less GPU time in this measured sequence at every radius. Octahedral impostors cost more than automatic and lowest mesh LODs at 20–60 m despite the large triangle reduction; at 300 m they used less GPU time than all mesh modes. These results support testing them as a distant representation. Three laps in one desktop run do not establish performance on mobile or across sessions.

## Memory

| Selected tree representation | Tree textures incl. mips | Whole-lab resident textures |
| ---------------------------- | -----------------------: | --------------------------: |
| Billboard                    |                12.00 MiB |                   78.80 MiB |
| Octahedral                   |                26.54 MiB |                   78.80 MiB |
| Mesh auto                    |                 5.76 MiB |                   78.80 MiB |

Captured textures are shared by species, not allocated per tree. Each uses colour, surface data, and a small R8 leaf-weight atlas. Keeping leaf identity separate from canopy visibility prevents false black fringes when bark and leaves filter together. The lab retains both capture sets plus source meshes/materials for immediate comparison. Resident totals are texture allocations, not total GPU/VRAM use; they exclude vertex/index buffers, renderbuffers and driver overhead.

## First runtime bake

Billboard uses eight 256² captures; octahedral uses 49 128² captures. Both produce albedo, surface data and leaf weight. Timings include allocation and mipmaps. Billboard runs first and pays the shared capture-shader compilation cost: **the CPU columns are not a warmed comparison of the two algorithms**.

| Species | Representation |  CPU ms | GPU ms | Observed ready ms |
| ------- | -------------- | ------: | -----: | ----------------: |
| Birch   | Billboard      | 1007.60 |   8.88 |           1050.10 |
| Birch   | Octahedral     |    2.80 |   6.76 |             52.40 |
| Fir     | Billboard      |  128.00 |   0.76 |            138.20 |
| Fir     | Octahedral     |    1.60 |   1.56 |             21.60 |

Observed ready ends after polling a GPU fence and includes polling delay. Source resource loading and CPU tree generation precede these measurements. Once baked, moving the camera or sun reuses the textures.

Raw sample SHA-256: `c9f148db808f8eb6614084c234816de75f1e9b95e77fee7d062aa604a44023d2`. The runner exports raw intervals and WebGL submissions; the committed summary keeps aggregate and per-lap measurements without a large sample dump.
