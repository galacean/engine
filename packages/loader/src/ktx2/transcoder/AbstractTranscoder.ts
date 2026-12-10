import { WorkerPool } from "../WorkerPool";

export abstract class AbstractTranscoder {
  protected _transcodeWorkerPool: WorkerPool | null = null;
  protected _initPromise: Promise<any> | null = null;

  constructor(public readonly workerLimitCount: number) {}

  init() {
    if (!this._initPromise) {
      this._initPromise = this._initTranscodeWorkerPool().catch((error) => {
        this.destroy();
        throw error;
      });
    }
    return this._initPromise;
  }

  destroy() {
    this._transcodeWorkerPool?.destroy();
    this._transcodeWorkerPool = null;
    this._initPromise = null;
  }

  protected abstract _initTranscodeWorkerPool(): Promise<any>;

  protected _createTranscodePool(workerURL: string, wasmModule: WebAssembly.Module) {
    this._transcodeWorkerPool = new WorkerPool(this.workerLimitCount, () => {
      return new Promise<Worker>((resolve, reject) => {
        const worker = new Worker(workerURL);
        const msg: InitMessage = {
          type: "init",
          transcoderModule: wasmModule
        };
        const cleanup = () => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
        };
        function onMessage(e: MessageEvent<{ error?: Error }>) {
          cleanup();
          if (e.data.error) {
            worker.terminate();
            reject(e.data.error);
          } else {
            resolve(worker);
          }
        }
        function onError(e: ErrorEvent) {
          cleanup();
          worker.terminate();
          reject(e.error ?? new Error(e.message || "Failed to initialize KTX2 worker"));
        }
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        worker.postMessage(msg);
      });
    });
    return this._transcodeWorkerPool.prepareWorker();
  }
}

type MessageType = "init" | "transcode";

export interface BaseMessage {
  type: MessageType;
}

export interface InitMessage extends BaseMessage {
  type: "init";
  transcoderModule: WebAssembly.Module;
}

export interface BinomialTranscodeMessage extends BaseMessage {
  type: "transcode";
  format: number;
  buffer: Uint8Array;
}

export type IBinomialMessage = InitMessage | BinomialTranscodeMessage;

export type TranscodeResult = {
  width: number;
  height: number;
  hasAlpha: boolean;
  format: number;
  faces: Array<{ data: Uint8Array; width: number; height: number }>[];
  faceCount: number;
};

export type TranscodeResponse = {
  id: number;
  type: "transcoded";
} & TranscodeResult;

export interface EncodedData {
  buffer: Uint8Array;
  levelWidth: number;
  levelHeight: number;
  uncompressedByteLength: number;
}

export interface KhronosTranscoderMessage extends BaseMessage {
  type: "transcode";
  format: number;
  needZstd: boolean;
  data: EncodedData[][];
}

export type IKhronosMessageMessage = InitMessage | KhronosTranscoderMessage;
