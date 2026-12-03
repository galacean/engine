# Capture texture comparison

Both the single-tree and forest previews default to **RGBA8 + KTX2/UASTC albedo**. The Capture textures selector rebuilds the page while retaining camera, representation, grid, and other preview controls. The forest seed stays unchanged. Use the middle option to separate surface-data quantization from albedo compression:

| URL `captureTextures` | Octahedral normal/depth | Albedo |
| --- | --- | --- |
| `reference` | RGBA16F, or RGBA8 if float targets are unavailable | Uncompressed RGBA8 |
| `rgba8` | RGBA8 | Uncompressed RGBA8 |
| `ktx2` (default) | RGBA8 | KTX2/UASTC, transcoded to the supported GPU format |

Billboard normal/depth data was already RGBA8. Both representations retain octahedral normals in RG, canopy visibility in B, and depth in A. Leaf weight remains a separate R8 map. The normal/depth usage switches in the single-tree preview still work independently of storage format.

KTX2 encoding runs in a dedicated worker using the bundled Basis encoder. It preserves alpha, generates sRGB box-filtered mipmaps, and uses UASTC quality level 2 without RDO. The worker transcodes to ASTC 4x4, BC7, ETC2 RGBA8 or BC3 depending on device support; RGBA8 fallback is explicitly labelled. The uncompressed GPU albedo capture is destroyed after successful replacement. The atlas inspector uses a CPU decode of the KTX2; the scene uses the actual uploaded GPU texture.

The UI and benchmark exports report the GPU format and texture allocation, including padded blocks in the smallest mip levels. KTX2 file size, worker encode/transcode time and capture rendering time remain separate. The encoder is loaded only by these labs; it is not part of Seed World startup.

## Checked on 2026-12-03

Chrome / ANGLE Metal on Apple M3 Pro selected **ASTC 4x4**. Seed 1729, 4x4/half grid (8 captures), 128 px per octahedral view; forest billboards use 256 px per view. The forest shares two species captures across 1,024 trees.

| Preview texture allocation, including mips            |  Original | RGBA8 only | RGBA8 + KTX2 |
| ----------------------------------------------------- | --------: | ---------: | -----------: |
| Forest octahedral, both species                       |  4.33 MiB |   3.00 MiB |     2.00 MiB |
| Forest billboard, both species                        | 13.50 MiB |  13.50 MiB |     9.00 MiB |
| Single-tree, both comparison representations resident |  3.85 MiB |   3.19 MiB |     2.13 MiB |

These figures exclude geometry, shadow/render targets, driver overhead and the encoder's CPU/WASM memory. They are not total process VRAM. Both representations remain resident in each lab, with only the selected representation drawn.

All three formats were viewed with shadows in both representations and both demos. Format changes retained the chosen camera, and grid rebakes retained KTX2. Continuous drawing resumed after rebakes, including with wind off. Targeted checks passed: 43 browser/GPU tests and 31 unit tests. Full World typecheck retained the same 22 pre-existing diagnostics.

This is a visual/storage experiment, not a new rendering-performance benchmark. Earlier orbit results use `captureTextures=reference`. Coarse 4x4 view sampling and its close-range reprojection artifacts remain visible in the original reference too; the texture-format selector does not change the view count or shader algorithm.
