import { KTX2TargetFormat } from "../KTX2TargetFormat";
import { AbstractTranscoder, TranscodeResult } from "./AbstractTranscoder";
import { TranscodeWorkerCode, _init, init, transcode } from "./BinomialLLCWorkerCode";

/** @internal */
export class BinomialLLCTranscoder extends AbstractTranscoder {
  constructor(workerLimitCount: number) {
    super(workerLimitCount);
  }

  _initTranscodeWorkerPool() {
    return Promise.all([
      fetch("https://mdn.alipayobjects.com/rms/afts/file/A*J8IrSL8WE8EAAAAAQ6AAAAgAehQnAQ/basis_transcoder.js").then(
        (res) => res.text()
      ),
      fetch("https://mdn.alipayobjects.com/rms/afts/file/A*F3duSLqOP2sAAAAAXjAAAAgAehQnAQ/basis_transcoder.wasm").then(
        (res) => res.arrayBuffer()
      )
    ]).then(([jsCode, wasmBuffer]) => {
      if (this.workerLimitCount === 0) {
        const script = document.createElement("script");
        script.src = URL.createObjectURL(new Blob([jsCode], { type: "application/javascript" }));
        return new Promise<void>((resolve, reject) => {
          script.onload = () => resolve();
          script.onerror = () => reject(new Error("Failed to load Basis transcoder"));
          document.body.appendChild(script);
        })
          .finally(() => {
            URL.revokeObjectURL(script.src);
            script.remove();
          })
          .then(() => init(wasmBuffer));
      } else {
        // Pass both functions explicitly so bundler renaming cannot break worker references.
        const workerCode = `
        ${jsCode}
        ;(${TranscodeWorkerCode.toString()})((${_init.toString()})(), ${transcode.toString()});
        `;

        const workerURL = URL.createObjectURL(new Blob([workerCode], { type: "application/javascript" }));

        return this._createTranscodePool(workerURL, wasmBuffer).finally(() => URL.revokeObjectURL(workerURL));
      }
    });
  }

  transcode(buffer: Uint8Array, format: KTX2TargetFormat): Promise<TranscodeResult> {
    if (this.workerLimitCount === 0) {
      return init().then((KTX2File) => transcode(buffer, format, KTX2File));
    } else {
      return this._transcodeWorkerPool.postMessage({
        buffer,
        format,
        type: "transcode"
      });
    }
  }
}
