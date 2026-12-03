# Basis encoder assets

`basis_encoder.js` and `basis_encoder.wasm` are copied unchanged from the Basis bundle in Galacean `tools-ktx2-encoder` (`packages/ktx2-encoder/src/basis`). The JavaScript bundle includes that project's browser/Node compatibility and optional logging wrapper.

Upstream: [Binomial Basis Universal](https://github.com/BinomialLLC/basis_universal). Its Apache-2.0 license is included as `LICENSE.basis-universal`.

SHA-256 of the bundled pair:

- JS: `ce6d92ef2b6125af3d9a5c43aeb6ed58ec5dbfb6d5ec5a7bf4604b87cb7a15b3`
- WASM: `dea2778b6d1705b4fdf12053e94cda0ac1cc4340a7e06911778a003ba785808a`

Only these labs load the encoder, in a worker. They encode real KTX2/UASTC with alpha, sRGB box-filtered mipmaps, UASTC quality level 2 and no RDO. The same bundle transcodes the file to the supported GPU block format. RGBA8 fallback is reported explicitly. Capture rendering time and worker compression time are reported separately.
