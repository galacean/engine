# Capture texture comparison

Both the single-tree and forest previews default to **RGBA8 + KTX2/UASTC albedo**. The Capture textures selector rebuilds the page while retaining camera, representation, grid, and other preview controls. The forest seed stays unchanged. Use the middle option to separate surface-data quantization from albedo compression:

| URL `captureTextures` | Octahedral normal/depth | Albedo |
| --- | --- | --- |
| `reference` | RGBA16F, or RGBA8 if float targets are unavailable | Uncompressed RGBA8 |
| `rgba8` | RGBA8 | Uncompressed RGBA8 |
| `ktx2` (default) | RGBA8 | KTX2/UASTC, transcoded to the supported GPU format |
| `ktx2-all` (experimental) | Linear KTX2/UASTC | sRGB KTX2/UASTC |

Billboard normal/depth data was already RGBA8. Both representations retain octahedral normals in RG, canopy visibility in B, and depth in A. Leaf weight remains a separate R8 map. The normal/depth usage switches in the single-tree preview still work independently of storage format. **KTX2/UASTC albedo + normal/depth** enables the experimental compressed surface map in either demo; the default keeps surface data uncompressed for comparison.

KTX2 encoding runs in a dedicated worker using the bundled Basis encoder. It preserves alpha, generates sRGB box-filtered mipmaps, and uses UASTC quality level 2 without RDO. The worker transcodes to ASTC 4x4, BC7, ETC2 RGBA8 or BC3 depending on device support; RGBA8 fallback is explicitly labelled. The uncompressed GPU albedo capture is destroyed after successful replacement. The atlas inspector uses a CPU decode of the KTX2; the scene uses the actual uploaded GPU texture.

The UI and benchmark exports report the GPU format and texture allocation, including padded blocks in the smallest mip levels. KTX2 file size, worker encode/transcode time and capture rendering time remain separate. The encoder is loaded only by these labs; it is not part of Seed World startup.

## Rebaking and encoder latency

Each selected map is passed to `BasisEncoder.encode()` once, with mip generation enabled. The default `ktx2` mode encodes only albedo; `ktx2-all` adds one encoding job for the packed normal/depth map. Leaf weight stays uncompressed. The worker and its WASM module are reused for subsequent requests; clicking rebake deliberately creates a fresh capture and encoding. Camera, lighting and normal/depth switches do not encode anything.

In the single-tree preview, **Rebake octahedral** or **Rebake billboard** now rebuilds only the selected representation. Changing pixels per view rebuilds both atlases; changing the hemisphere grid rebuilds only octahedral. Mesh modes expose **Rebake both atlases**. Initial loading also prepares both for instant representation switching.

The preview displays the fresh uncompressed capture while the worker runs, then replaces its albedo with the compressed texture. Rendering and camera/material controls remain active. Capture settings and benchmark/rebake buttons stay disabled until completion to prevent overlapping rebuilds. The status names the atlas dimensions and job count; compression metadata includes readback, worker round-trip (including first-use initialization), upload and total time, separately from the encoder/transcoder's own timings.

Three warm manual octahedral rebakes on the same desktop at 4x4/half and 128 px/view:

| | Previous behavior | Updated behavior |
| --- | --- | --- |
| Encoder requests per click | 512 × 256 octahedral + 384 × 384 billboard | One 512 × 256 octahedral atlas |
| Combined encoding CPU time | 336–403 ms | 159–186 ms |
| Preview during encoding | Rendering paused; all controls disabled | Continuous drawing; camera/material controls available |

The updated page measured 177–248 ms for the whole rebake, including capture, GPU completion, compression and upload. These are three desktop observations, not a mobile or frame-rate benchmark. The first worker request in the two fresh page launches took 1.9–2.1 seconds end-to-end, of which only 177–216 ms was encoding; warm requests reuse the initialized worker. First-use loading/initialization and encoding are therefore distinct costs.

A regression check deliberately delayed worker submission by 2.5 seconds: every observed animation frame still submitted draws, heading and material switches responded, switching representations was safe, and only one atlas was encoded. Separate checks covered billboard-only rebakes, grid-only rebakes, shared tile changes and the uncompressed path. The real KTX2 alpha/mipmap/upload test passed, both preview entries built, and World typecheck retained the same 22 baseline diagnostics.

## Compressed surface-data comparison

Surface compression uses linear KTX2 metadata, non-perceptual error weighting, linear box-filtered mips and a linear GPU texture. It preserves all four channels, including depth in A. Normal-map swizzles or XYZ renormalization in the encoder would corrupt our packed canopy/depth channels, so they are not applied; the shader already normalizes the decoded normal. This follows the distinction between color and non-color data in [Arm's ASTC encoding guidance](https://github.com/ARM-software/astc-encoder/blob/main/Docs/Encoding.md).

With ASTC 4x4 on the tested Mac, each 512 × 256 octahedral surface map falls from **699,052 to 174,800 bytes**, including mips and padded blocks. The single-tree octahedral allocation becomes **0.50 MiB** (0.17 albedo + 0.17 surface + 0.17 leaf weight, rounded separately); both single-tree representations together use **1.06 MiB**, down from 2.13 MiB. The two-species forest uses **1.00 MiB** of octahedral textures or **4.50 MiB** of billboard textures. These are texture allocations, not total VRAM.

This is lossy, and the packed data has unrelated channels and sharp depth discontinuities. Against the original RGBA8 source, the birch octahedral base mip's UASTC-to-RGBA8 decode measured **4.03° mean / 13.53° p95 normal-angle error** and **1.31% mean / 3.92% p95 absolute depth error**, expressed as a fraction of the full capture depth range. Only source texels with at least 40% coverage were counted. This is a codec-data comparison, not a measurement of final reconstructed vertex positions or filtered GPU samples. Sparse outliers were much larger. Filtering and dividing by coverage can amplify errors around thin branches.

Same-view checks at 25 m (single tree) and 300 m (forest centre) showed changes around thin branches and shadow edges; the coarse hemisphere view artifacts also exist in the uncompressed reference. Consequently `ktx2-all` remains an explicit experiment, not the default. If depth fidelity is unacceptable, select the existing `ktx2` mode. A possible later compromise is to compress normals/shading and retain depth in a separate uncompressed map; this implementation keeps the current packing.

Both representations in both demos were checked with normal/depth compression, including rebakes, grid changes, captured-map inspection and the independent normal/depth switches. The GPU test samples real compressed texels and their smallest mip to reject accidental sRGB decoding/filtering and verify all four packed channels. Both GPU compression tests and both preview builds pass; the 22 pre-existing World typecheck diagnostics are unchanged. No frame-rate benchmark was run.

## Single-tree color variants

The single-tree lab exposes source colors, seeded variation using the production bark/foliage rules, the five actual oil-paint tree palette swatches, and independent custom foliage/bark color pickers. All mesh LODs and both captured representations receive the same linear RGB values; the HTML color pickers display sRGB. Palette presets retain their exact source values instead of being rounded through the pickers.

Captures use neutral instance colors. Billboard and octahedral shaders apply the chosen bark/foliage colors after sampling, using the existing leaf-weight map. Recoloring updates mesh instance colors and card uniforms without rebuilding or encoding textures. Manual rebakes still capture neutral colors and restore the selected appearance. Texture-format reloads retain the colors and camera controls.

Checked in Chrome / ANGLE Metal on 2026-12-03 at 30 m, heading 135°, elevation 8°, shadows on, 4×4/half and 128 px/view. All five representation settings were exercised with source colors, two deterministic variation seeds, an oil-paint swatch, foliage-only recoloring, and independent bark recoloring, with both `ktx2` and `ktx2-all`. The reset screenshots matched the original screenshots exactly. Color changes left both atlas images and compression metadata unchanged. Encoding requests stayed at 2 in `ktx2` and 4 in `ktx2-all`; resident atlas bytes stayed at 2,228,301 and 1,114,281 respectively. Rebaking each representation under custom colors preserved both the neutral atlas image and the rendered image exactly. No browser errors occurred. Both demo entries built; World typecheck diagnostics match the same 22 baseline errors.

This tests color variation in the lab. It does not wire these experimental representations into Seed World's live template, authored pigment or seasonal update paths.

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
