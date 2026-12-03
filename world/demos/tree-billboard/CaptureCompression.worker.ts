import basisSource from "./vendor/basis_encoder.js?raw";
import basisWasm from "./vendor/basis_encoder.wasm?url";

export type EncodeRequest = {
  id: number;
  pixels: Uint8Array;
  width: number;
  height: number;
  target: number;
  srgb: boolean;
};
export type EncodeResult = {
  id: number;
  levels: Uint8Array[];
  preview: Uint8Array;
  ktx2Bytes: number;
  encodeMs: number;
  transcodeMs: number;
};

let basis: Promise<any> | undefined;
async function module() {
  return (basis ??= (async () => {
    const response = await fetch(basisWasm);
    if (!response.ok) throw new Error(`Basis encoder load failed: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    const url = URL.createObjectURL(
      new Blob([basisSource, "\nexport default BASIS;"], { type: "application/javascript" })
    );
    try {
      const { default: initialize } = await import(/* @vite-ignore */ url);
      const result = await initialize({ wasmBinary });
      result.initializeBasis();
      return result;
    } finally {
      URL.revokeObjectURL(url);
    }
  })());
}

async function encode({ id, pixels, width, height, target, srgb }: EncodeRequest): Promise<EncodeResult> {
  const basis = await module();
  const encoder = new basis.BasisEncoder();
  const start = performance.now();
  let ktx2: Uint8Array;
  try {
    encoder.setCreateKTX2File(true);
    encoder.setUASTC(true);
    encoder.setPackUASTCFlags(2); // Default UASTC quality; no additional RDO loss.
    encoder.setRDOUASTC(false);
    encoder.setKTX2UASTCSupercompression(false);
    // Packed normals, canopy visibility and depth are linear data, not colour.
    // Do not apply normal-map swizzles/renormalization to these four independent channels.
    encoder.setKTX2SRGBTransferFunc(srgb);
    encoder.setPerceptual(srgb);
    encoder.setForceAlpha(true);
    encoder.setMipGen(true);
    encoder.setMipSRGB(srgb);
    encoder.setMipFilter("box");
    encoder.setMipWrapping(false);
    encoder.setSliceSourceImage(0, pixels, width, height, 0);
    const output = new Uint8Array(width * height * 4 + 65536);
    const length = encoder.encode(output);
    if (!length) throw new Error("KTX2/UASTC capture encoding failed.");
    ktx2 = output.slice(0, length);
  } finally {
    encoder.delete();
  }
  const encodeMs = performance.now() - start;
  const transcodeStart = performance.now();
  const file = new basis.KTX2File(ktx2);
  try {
    if (!file.isValid() || !file.startTranscoding()) throw new Error("Encoded KTX2 cannot be transcoded.");
    if (file.getWidth() !== width || file.getHeight() !== height || !file.getHasAlpha())
      throw new Error("KTX2 lost the atlas dimensions or coverage channel.");
    function level(mip: number, format: number) {
      const data = new Uint8Array(file.getImageTranscodedSizeInBytes(mip, 0, 0, format));
      if (!file.transcodeImage(data, mip, 0, 0, format, 0, -1, -1))
        throw new Error(`KTX2 transcode failed at mip ${mip}.`);
      return data;
    }
    const levels = Array.from({ length: file.getLevels() }, (_, mip) => level(mip, target));
    return {
      id,
      levels,
      preview: level(0, 13),
      ktx2Bytes: ktx2.byteLength,
      encodeMs,
      transcodeMs: performance.now() - transcodeStart
    };
  } finally {
    file.close();
    file.delete();
  }
}

// One encoder instance at a time; each response transfers its buffers back.
let queue = Promise.resolve();
self.onmessage = (event: MessageEvent<EncodeRequest>) => {
  queue = queue.then(async () => {
    try {
      const result = await encode(event.data);
      self.postMessage(result, { transfer: [...result.levels.map((level) => level.buffer), result.preview.buffer] });
    } catch (error) {
      self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
};
