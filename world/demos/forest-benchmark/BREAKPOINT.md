# Octahedral versus mesh crossover — 2026-12-02

> Historical octahedral measurements: this run used 49 captures for 7 × 7. The current half-grid implementation captures 25 at that setting. See [the half-grid benchmark](BENCHMARK-HEMISPHERE.md); these timings and crossover distances do not establish current half-grid performance.

The first sampled radius where octahedral impostors won in **all three independent runs** was **120 m versus highest mesh, 200 m versus automatic mesh LOD, and 280 m versus lowest mesh**. These are orbit radii from this 1,024-tree forest’s centre, not per-tree LOD distances. No production LOD thresholds were changed.

| Comparison | Last mixed result | First consistent win | GPU-time reduction at that radius, across three runs |
| --- | ---: | ---: | ---: |
| Highest mesh | 110 m | 120 m | 13.1–17.8% |
| Automatic mesh LOD | 180 m | 200 m | 7.8–12.9% |
| Lowest mesh | 260 m | 280 m | 27.5–28.5% |

At 200 m the automatic-LOD advantage is still modest. **220 m provides a larger measured margin: 21.6–29.1% less GPU time in all three runs.** Against lowest mesh, 240 and 260 m were not reliable crossover points: at 260 m one run was effectively tied (octahedral 0.2% slower). At 280 m its saving was 27.5–28.5% in all runs.

## Full-frame GPU time

Cells are the median of the three session medians, in milliseconds. Win counts compare octahedral against each mesh within the same session; they do not compare isolated fastest frames.

| Orbit radius | Octahedral | Automatic mesh | Highest mesh | Lowest mesh | Wins vs automatic | Wins vs lowest |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 m | 17.49 | 7.93 | 13.56 | 5.20 | 0/3 | 0/3 |
| 110 m | 14.36 | 7.81 | 14.83 | 5.29 | 0/3 | 0/3 |
| 120 m | 12.97 | 7.89 | 15.52 | 5.42 | 0/3 | 0/3 |
| 160 m | 10.90 | 8.19 | 16.47 | 5.78 | 0/3 | 0/3 |
| 180 m | 8.25 | 8.44 | 16.81 | 5.53 | 2/3 | 0/3 |
| 200 m | 7.61 | 8.63 | 16.08 | 5.56 | 3/3 | 0/3 |
| 220 m | 6.14 | 8.16 | 16.47 | 5.59 | 3/3 | 1/3 |
| 240 m | 5.53 | 8.33 | 16.31 | 5.70 | 3/3 | 2/3 |
| 260 m | 4.49 | 7.93 | 16.44 | 5.51 | 3/3 | 2/3 |
| 280 m | 4.07 | 8.03 | 16.40 | 5.61 | 3/3 | 3/3 |
| 300 m | 3.71 | 7.73 | 16.50 | 5.40 | 3/3 | 3/3 |

## Setup and limits

- Apple M3 Pro, Chrome 158 / ANGLE Metal; 960 × 720 canvas, DPR 1, 52° vertical field of view.
- Seed 1729, layout `a221cbb7`: 1,024 trees, 528 fir and 496 birch, four models and 16 appearances. The stand is approximately 144 × 134 m.
- Wind off, two shadow cascades, 450 m shadow distance. Mesh modes use the production lowest-mesh shadow policy; octahedral uses its depth-corrected capture shadow pass.
- Three fresh browser sessions ran sequentially, with case order rotated and reversed. Each radius/mode has 108 GPU timings total (36 headings per session), plus a 60-frame paced orbit per session. The shorter paced samples were for traversal verification; use the full three-lap benchmark for frame-rate/1% low reporting.
- This measures the total cost of each representation with its shadows. It does not isolate only the colour pass or hold shadow geometry identical.
- GPU clock/thermal state was not locked. This is why borderline medians are treated as mixed and why these measurements should not be combined with the December 1 session as one trial.
- Smaller projected trees reduce the octahedral shader’s fragment/texture/depth work. Mesh vertex and shadow costs remain comparatively steady as the whole stand comes into view. This interpretation fits the measured trend; no hardware counter decomposition was collected.
- A different GPU, resolution, tree density, field of view or shadow policy can move the crossover. These desktop results do not establish iPhone performance or a universal per-tree switch distance.
- Rendering was frozen at `c36b9302a` while the nine-card billboard change was developed. Billboard was excluded from this sweep; octahedral and mesh rendering were unchanged.

## Reproduce

Build and serve the forest lab as described in [README](README.md), then run each command sequentially with no other GPU tests running. The query controls only the benchmark route; default UI runs remain three laps at 20, 60 and 300 m.

```sh
for trial in 0 1 2; do
  node world/demos/forest-benchmark/run.mjs \
    "http://127.0.0.1:5297/world/demos/forest-benchmark/index.html?benchmarkRadii=100,110,120,160,180,200,220,240,260,280,300&benchmarkModes=octahedral,auto,detail,low&benchmarkFrames=60&benchmarkLaps=1&benchmarkOrder=$trial" \
    "breakpoint-$trial.json" --seed 1729
done
```

[All session medians and raw GPU timings](breakpoint-2026-12-02.json). GPU values are ordered by heading 0°, 10°, …, 350°. Raw full-run SHA-256 hashes are included for provenance.
