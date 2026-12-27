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

const phaseByType: Record<string, PointerPhase> = {
  pointerdown: PointerPhase.Down,
  pointermove: PointerPhase.Move,
  pointerup: PointerPhase.Up,
  pointerleave: PointerPhase.Leave,
  pointercancel: PointerPhase.Leave
};

function ended(pointer: Pointer): boolean {
  const events = pointer._events;
  return events.length > 0 && endsPointer(events[events.length - 1]);
}

function endsPointer(event: PointerEvent): boolean {
  return phaseByType[event.type] === PointerPhase.Leave;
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
  private _contactOrder: Pointer[] = [];
  private _left: number;
  private _top: number;
  private _widthDPR: number;
  private _heightDPR: number;
  private _pointerPool: Pointer[];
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
    this._pointerPool = new Array<Pointer>(11);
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
      _htmlCanvas: htmlCanvas,
      _engine: engine,
      _eventPool: eventPool
    } = this;
    const { width, height } = this._canvas;
    const { clientWidth, clientHeight } = htmlCanvas;
    const { left, top } = htmlCanvas.getBoundingClientRect();
    this._left = left;
    this._top = top;
    this._widthDPR = width / clientWidth;
    this._heightDPR = height / clientHeight;

    // Clear the pointer event data pool
    eventPool.clear();

    // Clean up the pointer released in the previous frame
    for (let i = pointers.length - 1; i >= 0; i--) {
      const pointer = pointers[i];
      if (pointer.phase === PointerPhase.Leave) {
        pointer._dispose();
        pointers.splice(i, 1);
      } else {
        pointer._resetOnFrameBegin();
      }
    }

    const order = this._contactOrder;
    order.length = 0;
    // Generate the pointer received for this frame
    for (let i = 0, n = nativeEvents.length; i < n; i++) {
      const evt = nativeEvents[i];
      const { pointerId } = evt;
      let pointer = this._getPointerByID(pointerId);
      if (!pointer) {
        // A touch ignored while another finger was down must not become active on move or up.
        if (evt.pointerType === "touch" && evt.type !== "pointerdown") continue;
        // Reuse only a finished contact, never the slot of another active finger.
        if (evt.type === "pointerdown") {
          pointer = pointers.find(ended) ?? null;
          if (pointer) pointer._uniqueID = pointerId;
        }
      }
      if (!pointer) {
        const lastCount = pointers.length;
        if (lastCount === 0 || this._multiPointerEnabled) {
          const { _pointerPool: pointerPool } = this;
          // Get Pointer smallest index
          let j = 0;
          for (; j < lastCount; j++) {
            if (pointers[j].id > j) {
              break;
            }
          }
          pointer = pointerPool[j];
          if (!pointer) {
            pointer = pointerPool[j] = new Pointer(j);
            engine._physicsInitialized && pointer._addEmitters(PhysicsPointerEventEmitter, eventPool);
            PointerManager._pointerEventEmitters.forEach((emitter) => {
              pointer!._addEmitters(emitter, eventPool);
            });
          }
          pointer._uniqueID = pointerId;
          this._setPosition(pointer, evt);
          pointers.splice(j, 0, pointer);
        }
      }
      if (pointer) {
        // Reusing a low-numbered slot must not move a new down ahead of another finger's up.
        if (!pointer._events.length || (evt.type === "pointerdown" && ended(pointer))) order.push(pointer);
        pointer._events.push(evt);
      }
    }
    nativeEvents.length = 0;

    this._upList.length = this._downList.length = 0;
    this._buttons = PointerButton.None;
    // Pointer handles its own events
    const frameCount = engine.time.frameCount;
    for (let i = 0, n = pointers.length; i < n; i++) {
      const pointer = pointers[i];
      if (!pointer._events.length) order.push(pointer);
      this._updatePointerInfo(frameCount, pointer);
      this._buttons |= pointer.pressedButtons;
    }
  }

  /**
   * @internal
   */
  _firePointerScript(scenes: readonly Scene[]) {
    // Keep ordinary frames in pointer order. A reused slot occurs once per contact in the event order.
    const order = this._contactOrder.length > this._pointers.length ? this._contactOrder : this._pointers;
    for (let i = 0, n = order.length; i < n; i++) {
      const pointer = order[i];
      const { _events: events, _emitters: emitters, _frameEvents: frameEvents, _contactStart: start } = pointer;
      const emittersLength = emitters.length;
      const length = events.length;
      let end = length;
      let moved = !!(frameEvents & PointerEventType.Move);
      // A leave clears the hit path. Only split the frame when a new contact follows it.
      if (frameEvents & PointerEventType.Restart) {
        moved = false;
        for (let j = start; j < length; j++) {
          if (events[j].type === "pointermove") moved = true;
          if (j > start && events[j].type === "pointerdown" && endsPointer(events[j - 1])) {
            end = j;
            break;
          }
        }
        if (start) this._setPosition(pointer, events[start]);
        else pointer.position.copyFrom(pointer._frameStartPosition);
        this._setState(pointer, events[end - 1]);
      }

      for (let k = 0; k < emittersLength; k++) {
        emitters[k].processRaycast(scenes, pointer);
      }
      if (moved) {
        // `Drag` must be processed first, otherwise `EndDrag` may be triggered first.
        pointer.phase = PointerPhase.Move;
        for (let k = 0; k < emittersLength; k++) {
          emitters[k].processDrag(pointer);
        }
      }
      for (let j = start; j < end; j++) {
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
      }
      if (end < length) pointer._contactStart = end;
      else events.length = 0;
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

  private _setPosition(pointer: Pointer, event: PointerEvent) {
    pointer.position.set((event.clientX - this._left) * this._widthDPR, (event.clientY - this._top) * this._heightDPR);
  }

  private _setState(pointer: Pointer, event: PointerEvent) {
    const { x, y } = pointer.position;
    this._setPosition(pointer, event);
    pointer.deltaPosition.set(pointer.position.x - x, pointer.position.y - y);
    pointer.button = _pointerDec2BinMap[event.button] || PointerButton.None;
    pointer.pressedButtons = event.buttons;
    pointer.phase = phaseByType[event.type];
  }

  private _updatePointerInfo(frameCount: number, pointer: Pointer) {
    const events = pointer._events;
    const length = events.length;
    if (length > 0) {
      const { _upList, _upMap, _downList, _downMap } = this;
      for (let i = 0; i < length; i++) {
        const event = events[i];
        switch (event.type) {
          case "pointerdown": {
            if (i > 0 && endsPointer(events[i - 1])) {
              if (!(pointer._frameEvents & PointerEventType.Restart)) {
                pointer._frameStartPosition.copyFrom(pointer.position);
                pointer._frameEvents |= PointerEventType.Restart;
              }
              this._setPosition(pointer, event);
            }
            const button = event.button;
            _downList.add(button);
            _downMap[button] = frameCount;
            pointer._downList.add(button);
            pointer._downMap[button] = frameCount;
            pointer._frameEvents |= PointerEventType.Down;
            break;
          }
          case "pointerup": {
            const button = event.button;
            _upList.add(button);
            _upMap[button] = frameCount;
            pointer._upList.add(button);
            pointer._upMap[button] = frameCount;
            pointer._frameEvents |= PointerEventType.Up;
            break;
          }
          case "pointermove":
            pointer._frameEvents |= PointerEventType.Move;
            break;
          case "pointerleave":
            pointer._frameEvents |= PointerEventType.Leave;
            break;
          case "pointercancel":
            pointer._frameEvents |= PointerEventType.Cancel;
            break;
          default:
            break;
        }
      }
      this._setState(pointer, events[length - 1]);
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
    this._nativeEvents.length = this._contactOrder.length = 0;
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
