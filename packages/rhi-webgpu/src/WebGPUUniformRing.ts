import type { WebGPUGraphicDevice } from "./WebGPUGraphicDevice";

const RING_FRAMES = 3;
const INITIAL_RING_BYTES = 256 * 1024;

interface RingSlot {
  gpuBuffer?: GPUBuffer;
  cpuBytes: Uint8Array;
  cpuWords: Uint32Array;
  cursor: number;
  flushedCursor: number;
  serial: number;
}

/**
 * Coalesces per-frame transient uniform writes across render and compute passes
 * into a 3-frame isolated ring of GPUBuffers, flushing once per queue submission.
 */
export class WebGPUUniformRing {
  private readonly _slots: RingSlot[];
  private readonly _writeResult = { gpuBuffer: undefined as unknown as GPUBuffer, offset: 0 };
  private _capacity = INITIAL_RING_BYTES;
  private _activeSlot?: RingSlot;
  private _epoch = 0;
  private _epochSerial = -1;

  /** Monotonic epoch identifying the active `(submissionSerial, backingBuffer)` pair. */
  get currentEpoch(): number {
    return this._epoch;
  }

  /** Current ring slot GPUBuffer for re-binding offsets written in `submissionSerial`. */
  getActiveBuffer(submissionSerial: number): GPUBuffer | undefined {
    const slot = this._activeSlot;
    return slot && slot.serial === submissionSerial ? slot.gpuBuffer : undefined;
  }

  constructor(public deviceOwner: WebGPUGraphicDevice) {
    this._slots = Array.from({ length: RING_FRAMES }, () => {
      const ab = new ArrayBuffer(INITIAL_RING_BYTES);
      return {
        gpuBuffer: undefined,
        cpuBytes: new Uint8Array(ab),
        cpuWords: new Uint32Array(ab),
        cursor: 0,
        flushedCursor: 0,
        serial: -1
      };
    });
  }

  /** Return the epoch for `submissionSerial`, advancing if a new submission started. */
  getEpoch(submissionSerial: number): number {
    if (this._epochSerial !== submissionSerial) {
      this._epochSerial = submissionSerial;
      this._epoch++;
    }
    return this._epoch;
  }

  /**
   * Copy `words` (or its leading `activeWords`) into the active submission's staging slice and return its aligned byte offset.
   * When `minBindingBytes` exceeds the written slice (e.g. declared instancing UBO array size), guarantees
   * `offset + minBindingBytes <= gpuBuffer.size` without uploading the unused trailing bytes.
   * No `queue.writeBuffer` IPC happens until `flush()` right before `queue.submit()`.
   */
  writeWords(
    words: Uint32Array,
    submissionSerial: number,
    alignment: number,
    activeWords?: number,
    minBindingBytes?: number
  ): { gpuBuffer: GPUBuffer; offset: number } {
    const slot = this._slots[submissionSerial % RING_FRAMES];
    if (slot.serial !== submissionSerial) {
      slot.serial = submissionSerial;
      slot.cursor = 0;
      slot.flushedCursor = 0;
      if (slot.cpuBytes.byteLength < this._capacity) {
        if (slot.gpuBuffer) {
          this.deviceOwner._retireBuffer(slot.gpuBuffer);
          slot.gpuBuffer = undefined;
        }
        const ab = new ArrayBuffer(this._capacity);
        slot.cpuBytes = new Uint8Array(ab);
        slot.cpuWords = new Uint32Array(ab);
      }
      if (this._epochSerial !== submissionSerial) {
        this._epochSerial = submissionSerial;
        this._epoch++;
      }
    }
    const copyWords = activeWords !== undefined ? activeWords : words.length;
    const writeBytes = copyWords * 4;
    const alignedSize = Math.max(alignment, Math.ceil(writeBytes / alignment) * alignment);
    const requiredEnd = Math.max(alignedSize, minBindingBytes ?? alignedSize);

    if (!slot.gpuBuffer) {
      slot.gpuBuffer = this._createBuffer(slot.cpuBytes.byteLength);
    }

    if (slot.cursor + requiredEnd > slot.cpuBytes.byteLength) {
      // Flush any bytes already referenced by earlier draws in this submission to the old backing,
      // then retire it and continue writing into a fresh grown backing.
      this._flushSlot(slot);
      this.deviceOwner._retireBuffer(slot.gpuBuffer);
      let nextCapacity = Math.max(this._capacity, slot.cpuBytes.byteLength);
      while (nextCapacity < requiredEnd) nextCapacity *= 2;
      if (nextCapacity === slot.cpuBytes.byteLength) nextCapacity *= 2;
      this._capacity = nextCapacity;
      const ab = new ArrayBuffer(nextCapacity);
      slot.cpuBytes = new Uint8Array(ab);
      slot.cpuWords = new Uint32Array(ab);
      slot.gpuBuffer = this._createBuffer(nextCapacity);
      slot.cursor = 0;
      slot.flushedCursor = 0;
      this._epoch++;
    }

    const offset = slot.cursor;
    const dstWord = offset >>> 2;
    const dst = slot.cpuWords;
    if (copyWords === words.length) {
      dst.set(words, dstWord);
    } else {
      for (let i = 0; i < copyWords; i++) {
        dst[dstWord + i] = words[i];
      }
    }
    slot.cursor = offset + alignedSize;
    this._activeSlot = slot;
    this._writeResult.gpuBuffer = slot.gpuBuffer;
    this._writeResult.offset = offset;
    return this._writeResult;
  }

  /** Upload all staged uniform slices for the current submission in a single `queue.writeBuffer`. */
  flush(): void {
    const slot = this._activeSlot;
    if (slot && slot.cursor > slot.flushedCursor && slot.gpuBuffer) {
      this._flushSlot(slot);
    }
  }

  /** Reset buffers after device loss or destruction. */
  destroy(): void {
    for (let i = 0; i < this._slots.length; i++) {
      const slot = this._slots[i];
      if (slot.gpuBuffer) {
        slot.gpuBuffer.destroy();
        slot.gpuBuffer = undefined;
      }
      slot.cursor = 0;
      slot.flushedCursor = 0;
      slot.serial = -1;
    }
    this._activeSlot = undefined;
    this._epoch++;
    this._epochSerial = -1;
  }

  private _flushSlot(slot: RingSlot): void {
    if (!slot.gpuBuffer || slot.cursor <= slot.flushedCursor) return;
    this.deviceOwner.device.queue.writeBuffer(
      slot.gpuBuffer,
      slot.flushedCursor,
      slot.cpuBytes,
      slot.flushedCursor,
      slot.cursor - slot.flushedCursor
    );
    slot.flushedCursor = slot.cursor;
  }

  private _createBuffer(size: number): GPUBuffer {
    return this.deviceOwner.device.createBuffer({
      label: "Galacean frame uniform ring",
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
  }
}
