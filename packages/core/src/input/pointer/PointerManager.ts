import { Canvas } from "../../Canvas";
import { Engine } from "../../Engine";
import { Scene } from "../../Scene";
import { ClearableObjectPool } from "../../utils/ClearableObjectPool";
import { DisorderedArray } from "../../utils/DisorderedArray";
import { PointerButton, _pointerDec2BinMap } from "../enums/PointerButton";
import { PointerPhase } from "../enums/PointerPhase";
import { IInput } from "../interface/IInput";
import { Pointer, PointerEventType } from "./Pointer";
import { PointerEventData } from "./PointerEventData";
import { PhysicsPointerEventEmitter } from "./emitter/PhysicsPointerEventEmitter";
import { PointerEventEmitter } from "./emitter/PointerEventEmitter";

function hasEnded(pointer: Pointer, continuingTouch: boolean): boolean {
  const events = pointer._events;
  const last = events[events.length - 1];
  // Without capture a held touch can cross the boundary and return before the next update.
  return last?.type === "pointercancel" || (last?.type === "pointerleave" && (!continuingTouch || !last.buttons));
}

function canReuseSlot(pointer: Pointer): boolean {
  return hasEnded(pointer, false);
}

type PointerEventEmitterConstructor = new (pool: ClearableObjectPool<PointerEventData>) => PointerEventEmitter;

/**
 * Pointer Manager.
 * @internal
 */
export class PointerManager implements IInput {
  /** @internal */
  static _pointerEventEmitters: PointerEventEmitterConstructor[] = [];

  /** @internal */
  _pointers: Pointer[] = [];
  /** @internal */
  _multiPointerEnabled: boolean = true;
  /** @internal */
  _buttons: PointerButton = PointerButton.None;
  /** @internal */
  _upMap: number[] = [];
  /** @internal */
  _downMap: number[] = [];
  /** @internal */
  _upList: DisorderedArray<PointerButton> = new DisorderedArray();
  /** @internal */
  _downList: DisorderedArray<PointerButton> = new DisorderedArray();

  // @internal
  _target: EventTarget;
  private _engine: Engine;
  private _canvas: Canvas;
  private _nativeEvents: PointerEvent[] = [];
  private _rejectedTouches = new Set<number>();
  // _pointers exposes the final contact per slot. Keep every contact until the next frame for recycling.
  private _contacts: Pointer[] = [];
  // One entry per transition. Moves are coalesced into one drag per contact.
  private _dispatchOrder: Pointer[] = [];
  private _pointerPool: Pointer[][];
  private _htmlCanvas: HTMLCanvasElement;
  private _eventPool = new ClearableObjectPool(PointerEventData);

  /**
   * @internal
   */
  constructor(engine: Engine, target: EventTarget) {
    // Temporary solution for mini program, window does not exist
    if (typeof Window !== "undefined" && target instanceof Window) {
      throw "Do not set window as target because window cannot listen to pointer leave event.";
    }
    this._engine = engine;
    this._target = target;
    this._canvas = engine.canvas;
    // @ts-ignore
    this._htmlCanvas = engine._canvas._webCanvas;
    // If there are no compatibility issues, navigator.maxTouchPoints should be used here
    this._pointerPool = new Array<Pointer[]>(11);
    this._onPointerEvent = this._onPointerEvent.bind(this);
    this._addEventListener();
  }

  /**
   * @internal
   */
  _update(): void {
    const {
      _pointers: pointers,
      _nativeEvents: nativeEvents,
      _contacts: contacts,
      _dispatchOrder: order,
      _htmlCanvas: htmlCanvas,
      _engine: engine,
      _eventPool: eventPool
    } = this;
    const { width, height } = this._canvas;
    const { clientWidth, clientHeight } = htmlCanvas;
    const { left, top } = htmlCanvas.getBoundingClientRect();
    const widthDPR = width / clientWidth;
    const heightDPR = height / clientHeight;

    // Clear the pointer event data pool
    eventPool.clear();

    // A slot can serve several contacts in one frame. Recycle them only after dispatch.
    for (let i = contacts.length - 1; i >= 0; i--) {
      const pointer = contacts[i];
      if (pointer.phase === PointerPhase.Leave) {
        pointer._dispose();
        this._pointerPool[pointer.id].push(pointer);
        const index = pointers.indexOf(pointer);
        if (index >= 0) pointers.splice(index, 1);
      } else {
        pointer._resetOnFrameBegin();
      }
    }
    contacts.length = order.length = 0;

    const frameCount = engine.time.frameCount;
    this._upList.length = this._downList.length = 0;
    // Generate the pointer received for this frame
    for (let i = 0, n = nativeEvents.length; i < n; i++) {
      const evt = nativeEvents[i];
      const { pointerId } = evt;
      let pointer = this._getPointerByID(pointerId);
      const down = evt.type === "pointerdown";
      const touch = evt.pointerType === "touch";
      const continuingTouch = touch && !down && !this._rejectedTouches.has(pointerId);
      if (!pointer || ((down || touch) && hasEnded(pointer, continuingTouch))) {
        if (touch) {
          // Listening can start mid-touch. Only a new down can restart an ended or rejected touch.
          if (evt.type === "pointermove") {
            if (pointer || !continuingTouch) continue;
          } else {
            this._rejectedTouches.delete(pointerId);
            if (!down) continue;
          }
        }
        if (!this._multiPointerEnabled && !pointers.every(canReuseSlot)) {
          if (touch) this._rejectedTouches.add(pointerId);
          continue;
        }

        let index = -1;
        if (down || touch) index = pointer ? pointers.indexOf(pointer) : pointers.findIndex(canReuseSlot);
        const previous = index >= 0 ? pointers[index] : null;
        if (previous) {
          // Keep the old contact for dispatch and reuse its slot even when a lower ID is free.
          this._updatePointerInfo(frameCount, previous, left, top, widthDPR, heightDPR);
          contacts.push(previous);
        } else {
          index = 0;
          while (index < pointers.length && pointers[index].id === index) index++;
        }
        const id = previous?.id ?? index;
        const pool = (this._pointerPool[id] ??= []);
        pointer = pool.pop() ?? null;
        if (!pointer) {
          pointer = new Pointer(id);
          if (engine._physicsInitialized) pointer._addEmitters(PhysicsPointerEventEmitter, eventPool);
          PointerManager._pointerEventEmitters.forEach((emitter) => {
            pointer!._addEmitters(emitter, eventPool);
          });
        }
        pointer._uniqueID = pointerId;
        pointer.position.set((evt.clientX - left) * widthDPR, (evt.clientY - top) * heightDPR);
        if (previous) pointers[index] = pointer;
        else pointers.splice(index, 0, pointer);
      }
      if (evt.type !== "pointermove") order.push(pointer);
      pointer._events.push(evt);
    }
    nativeEvents.length = 0;

    const reused = contacts.length > 0;
    this._buttons = PointerButton.None;
    for (let i = 0, n = pointers.length; i < n; i++) {
      const pointer = pointers[i];
      this._updatePointerInfo(frameCount, pointer, left, top, widthDPR, heightDPR);
      contacts.push(pointer);
      if (
        reused &&
        (pointer._frameEvents === PointerEventType.None || pointer._frameEvents === PointerEventType.Move)
      ) {
        order.push(pointer);
      }
      this._buttons |= pointer.pressedButtons;
    }
  }

  /**
   * @internal
   */
  _firePointerScript(scenes: readonly Scene[]) {
    // Keep ordinary frames in slot order. Reused slots can interleave one contact's down with another's up.
    const ordered = this._contacts.length > this._pointers.length;
    const pointers = ordered ? this._dispatchOrder : this._pointers;
    for (let i = 0, n = pointers.length; i < n; i++) {
      const pointer = pointers[i];
      const { _events: events, _emitters: emitters, _eventIndex: start, phase, button, pressedButtons } = pointer;
      const emittersLength = emitters.length;
      if (start === 0) {
        for (let k = 0; k < emittersLength; k++) {
          emitters[k].processRaycast(scenes, pointer);
        }
        if (pointer._frameEvents & PointerEventType.Move) {
          // `Drag` must be processed first, otherwise `EndDrag` may be triggered first.
          pointer.phase = PointerPhase.Move;
          for (let k = 0; k < emittersLength; k++) {
            emitters[k].processDrag(pointer);
          }
        }
      }
      const length = events.length;
      if (length > 0) {
        for (let j = start; j < length; j++) {
          const event = events[j];
          pointer.button = _pointerDec2BinMap[event.button] || PointerButton.None;
          pointer.pressedButtons = event.buttons;
          switch (event.type) {
            case "pointerdown":
              pointer.phase = PointerPhase.Down;
              for (let k = 0; k < emittersLength; k++) {
                emitters[k].processDown(pointer);
              }
              break;
            case "pointerup":
              pointer.phase = PointerPhase.Up;
              for (let k = 0; k < emittersLength; k++) {
                emitters[k].processUp(pointer);
              }
              break;
            case "pointerleave":
            case "pointercancel":
              pointer.phase = PointerPhase.Leave;
              for (let k = 0; k < emittersLength; k++) {
                emitters[k].processLeave(pointer);
              }
              break;
          }
          if (ordered && event.type !== "pointermove") {
            pointer._eventIndex = j + 1;
            break;
          }
        }
        // Callbacks use individual events. Polling sees the frame's final state.
        pointer.phase = phase;
        pointer.button = button;
        pointer.pressedButtons = pressedButtons;
        if (!ordered || pointer._eventIndex === length) events.length = 0;
      }
    }
  }

  /**
   * @internal
   */
  _destroy(): void {
    this._removeEventListener();
    this._pointerPool.length = 0;
  }

  private _onPointerEvent(evt: PointerEvent) {
    this._nativeEvents.push(evt);
  }

  private _getPointerByID(pointerId: number): Pointer | null {
    const { _pointers: pointers } = this;
    for (let i = pointers.length - 1; i >= 0; i--) {
      if (pointers[i]._uniqueID === pointerId) {
        return pointers[i];
      }
    }
    return null;
  }

  private _updatePointerInfo(
    frameCount: number,
    pointer: Pointer,
    left: number,
    top: number,
    widthPixelRatio: number,
    heightPixelRatio: number
  ) {
    const { _events: events, position } = pointer;
    const length = events.length;
    if (length > 0) {
      const { _upList, _upMap, _downList, _downMap } = this;
      const latestEvent = events[length - 1];
      const currX = (latestEvent.clientX - left) * widthPixelRatio;
      const currY = (latestEvent.clientY - top) * heightPixelRatio;
      pointer.deltaPosition.set(currX - position.x, currY - position.y);
      position.set(currX, currY);
      pointer.button = _pointerDec2BinMap[latestEvent.button] || PointerButton.None;
      pointer.pressedButtons = latestEvent.buttons;
      for (let i = 0; i < length; i++) {
        const event = events[i];
        switch (event.type) {
          case "pointerdown": {
            const button = event.button;
            _downList.add(button);
            _downMap[button] = frameCount;
            pointer._downList.add(button);
            pointer._downMap[button] = frameCount;
            pointer._frameEvents |= PointerEventType.Down;
            pointer.phase = PointerPhase.Down;
            break;
          }
          case "pointerup": {
            const button = event.button;
            _upList.add(button);
            _upMap[button] = frameCount;
            pointer._upList.add(button);
            pointer._upMap[button] = frameCount;
            pointer._frameEvents |= PointerEventType.Up;
            pointer.phase = PointerPhase.Up;
            break;
          }
          case "pointermove":
            pointer._frameEvents |= PointerEventType.Move;
            pointer.phase = PointerPhase.Move;
            break;
          case "pointerleave":
            pointer._frameEvents |= PointerEventType.Leave;
            pointer.phase = PointerPhase.Leave;
            break;
          case "pointercancel":
            pointer._frameEvents |= PointerEventType.Cancel;
            pointer.phase = PointerPhase.Leave;
            break;
          default:
            break;
        }
      }
    } else {
      pointer.deltaPosition.set(0, 0);
      pointer.phase = PointerPhase.Stationary;
    }
  }

  private _addEventListener(): void {
    const { _target: target, _onPointerEvent: onPointerEvent } = this;
    target.addEventListener("pointerdown", onPointerEvent);
    target.addEventListener("pointerup", onPointerEvent);
    target.addEventListener("pointerleave", onPointerEvent);
    target.addEventListener("pointermove", onPointerEvent);
    target.addEventListener("pointercancel", onPointerEvent);
  }

  private _removeEventListener(): void {
    const { _target: target, _onPointerEvent: onPointerEvent } = this;
    target.removeEventListener("pointerdown", onPointerEvent);
    target.removeEventListener("pointerup", onPointerEvent);
    target.removeEventListener("pointerleave", onPointerEvent);
    target.removeEventListener("pointermove", onPointerEvent);
    target.removeEventListener("pointercancel", onPointerEvent);
    this._eventPool.garbageCollection();
    this._rejectedTouches.clear();
    this._nativeEvents.length = this._contacts.length = this._dispatchOrder.length = 0;
    this._pointers.length = 0;
    this._downList.length = 0;
    this._downMap.length = 0;
    this._upList.length = 0;
    this._upMap.length = 0;
  }
}

/**
 * Declare pointer event emitter decorator.
 */
export function registerPointerEventEmitter() {
  return <T extends PointerEventEmitter>(Target: { new (pool: ClearableObjectPool<PointerEventData>): T }) => {
    PointerManager._pointerEventEmitters.push(Target);
  };
}
