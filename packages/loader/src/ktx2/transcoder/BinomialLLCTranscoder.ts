import { loadWasmModule } from "../../wasmLoader";
import { KTX2TargetFormat } from "../KTX2TargetFormat";
import { AbstractTranscoder, TranscodeResult } from "./AbstractTranscoder";
import { instantiateBasis, KTX2RuntimeLoader, TranscodeWorkerCode, transcode } from "./BinomialLLCWorkerCode";

// A classic script's document.currentScript is non-null only while evaluating; ES modules always see null.
const isClassicScript = typeof document !== "undefined" && document.currentScript !== null;
const capturedClassicUrls =
  isClassicScript && document.currentScript?.getAttribute("src")
    ? ([getPackagedBasisGlueUrl(true), getPackagedBasisWasmUrl()] as const)
    : undefined;

const basisGlueCache = new Map<string, Promise<any>>();

function getPackagedBasisGlueUrl(useClassic: boolean): string {
  return useClassic
    ? new URL("../../../libs/basis_transcoder.js", import.meta.url).href
    : new URL("../../../libs/basis_transcoder.mjs", import.meta.url).href;
}

function getPackagedBasisWasmUrl(): string {
  return new URL("../../../libs/basis_transcoder.wasm", import.meta.url).href;
}

function loadBasisGlue(url: string, useClassic: boolean): Promise<any> {
  let cached = basisGlueCache.get(url);
  if (!cached) {
    cached = (useClassic ? loadClassicBasisGlue(url) : loadModuleBasisGlue(url)).catch((error) => {
      basisGlueCache.delete(url);
      throw error;
    });
    basisGlueCache.set(url, cached);
  }
  return cached;
}

async function loadModuleBasisGlue(url: string): Promise<any> {
  const mod = await import(/* @vite-ignore */ url);
  const create = mod?.default;
  if (typeof create !== "function") {
    throw new Error(`No Basis transcoder factory was exported by ${url}.`);
  }
  return create;
}

function loadClassicBasisGlue(url: string): Promise<any> {
  const host = globalThis as { BASIS?: any };
  return new Promise<any>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => {
      script.remove();
      const create = host.BASIS;
      if (typeof create !== "function") {
        reject(new Error(`No Basis transcoder factory was exported by ${url}.`));
        return;
      }
      Reflect.deleteProperty(host, "BASIS");
      resolve(create);
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(`Failed to load Basis transcoder glue: ${url}`));
    };
    document.head.appendChild(script);
  });
}

/** @internal */
export class BinomialLLCTranscoder extends AbstractTranscoder {
  private readonly _wasmUrl?: string;
  private readonly _glueUrl?: string;
  private readonly _runtimeLoader?: KTX2RuntimeLoader;
  private _ktx2FilePromise: Promise<any> | null = null;
  private _workerURL: string | null = null;

  constructor(workerLimitCount: number, wasmUrl?: string, glueUrl?: string, runtimeLoader?: KTX2RuntimeLoader) {
    super(workerLimitCount);
    this._wasmUrl = wasmUrl;
    this._glueUrl = glueUrl;
    this._runtimeLoader = runtimeLoader;
  }

  override destroy(): void {
    super.destroy();
    if (this._workerURL) {
      URL.revokeObjectURL(this._workerURL);
      this._workerURL = null;
    }
    this._ktx2FilePromise = null;
  }

  _initTranscodeWorkerPool(): Promise<any> {
    if (this._runtimeLoader) {
      this._ktx2FilePromise = Promise.resolve()
        .then(() => this._runtimeLoader!())
        .then((basisModule) => {
          basisModule.initializeBasis?.();
          return basisModule.KTX2File;
        });
      return this._ktx2FilePromise;
    }

    const useClassic = isClassicScript;
    const glueUrl =
      this._glueUrl ?? (useClassic ? capturedClassicUrls?.[0] : undefined) ?? getPackagedBasisGlueUrl(useClassic);
    const wasmUrl = this._wasmUrl ?? (useClassic ? capturedClassicUrls?.[1] : undefined) ?? getPackagedBasisWasmUrl();

    return Promise.all([loadBasisGlue(glueUrl, useClassic), loadWasmModule(wasmUrl)]).then(
      ([createBasis, wasmModule]) => {
        if (this.workerLimitCount === 0 || typeof Worker === "undefined") {
          this._ktx2FilePromise = instantiateBasis(createBasis, wasmModule);
          return this._ktx2FilePromise;
        }

        const funcCode = TranscodeWorkerCode.toString();
        const transcodeString = funcCode.substring(funcCode.indexOf("{") + 1, funcCode.lastIndexOf("}"));
        const workerCode = `self.__createBasis = ${createBasis.toString()};\nself.__instantiateBasis = ${instantiateBasis.toString()};\nself.__transcode = ${transcode.toString()};\n${transcodeString}`;
        this._workerURL = URL.createObjectURL(new Blob([workerCode], { type: "application/javascript" }));
        return this._createTranscodePool(this._workerURL, wasmModule);
      }
    );
  }

  transcode(buffer: Uint8Array, format: KTX2TargetFormat): Promise<TranscodeResult> {
    if (this._ktx2FilePromise) {
      return this._ktx2FilePromise.then((KTX2File) => transcode(buffer, format, KTX2File));
    }
    return this._transcodeWorkerPool!.postMessage({
      buffer,
      format,
      type: "transcode"
    });
  }
}
