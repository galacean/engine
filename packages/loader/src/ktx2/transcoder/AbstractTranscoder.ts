import { WorkerPool } from "../WorkerPool";

export abstract class AbstractTranscoder {
  protected _transcodeWorkerPool: WorkerPool<IBinomialMessage, TranscodeResult>;
  protected _initPromise: Promise<any> | undefined;
  private _destroyed = false;

  constructor(public readonly workerLimitCount: number) {}

  init() {
    if (!this._initPromise) {
      this._initPromise = this._initTranscodeWorkerPool().catch((error) => {
        this._transcodeWorkerPool?.destroy();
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

  protected async _createTranscodePool(workerURL: string, wasmBuffer: ArrayBuffer) {
    if (this._destroyed) throw new Error("KTX2 transcoder released during initialization");

    this._transcodeWorkerPool = new WorkerPool();
    await this._transcodeWorkerPool.prepareWorker(this.workerLimitCount, workerURL, {
      type: "init",
      transcoderWasm: wasmBuffer
    });
    if (this._destroyed) throw new Error("KTX2 transcoder released during initialization");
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
