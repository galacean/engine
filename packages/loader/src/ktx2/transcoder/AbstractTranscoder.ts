import { WorkerPool } from "../WorkerPool";

export abstract class AbstractTranscoder {
  protected _transcodeWorkerPool: WorkerPool;
  protected _initPromise: Promise<any> | undefined;
  private _destroyed = false;

  constructor(public readonly workerLimitCount: number) {}

  init() {
    if (!this._initPromise) {
      this._initPromise = this._initTranscodeWorkerPool().catch((error) => {
        this._initPromise = undefined;
        throw error;
      });
    }
    return this._initPromise;
  }

  destroy() {
    this._destroyed = true;
    this._transcodeWorkerPool?.destroy();
  }

  protected abstract _initTranscodeWorkerPool(): Promise<any>;

  protected _createTranscodePool(workerURL: string, wasmBuffer: ArrayBuffer) {
    if (this._destroyed) {
      return Promise.reject(new Error("KTX2 transcoder released during initialization"));
    }

    // A failed startup must also terminate workers that have not reported ready yet.
    const starting: Worker[] = [];
    const pool = new WorkerPool(this.workerLimitCount, () => {
      return new Promise<Worker>((resolve, reject) => {
        const worker = new Worker(workerURL);
        starting.push(worker);
        const msg: InitMessage = {
          type: "init",
          transcoderWasm: wasmBuffer
        };
        function onMessage(e: MessageEvent<{ error?: Error }>) {
          worker.removeEventListener("message", onMessage);
          worker.onerror = null;
          if (e.data.error) {
            reject(e.data.error);
          } else {
            resolve(worker);
          }
        }
        worker.addEventListener("message", onMessage);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(msg);
      });
    });
    return pool.prepareWorker().then(
      (workers) => {
        starting.length = 0;
        if (this._destroyed) {
          pool.destroy();
          throw new Error("KTX2 transcoder released during initialization");
        }
        this._transcodeWorkerPool = pool;
        return workers;
      },
      (error) => {
        for (const worker of starting) worker.terminate();
        throw error;
      }
    );
  }
}

type MessageType = "init" | "transcode";

export interface BaseMessage {
  type: MessageType;
}

export interface InitMessage extends BaseMessage {
  type: "init";
  transcoderWasm: ArrayBuffer;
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
