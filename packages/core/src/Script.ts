import { Camera } from "./Camera";
import { Component } from "./Component";
import { ignoreClone } from "./clone/CloneDecorators";
import { PointerEventData } from "./input/pointer/PointerEventData";
import { Collider } from "./physics";
import { Collision } from "./physics/Collision";

/**
 * Script class, used for logic writing.
 */
export class Script extends Component {
  /** @internal */
  @ignoreClone
  _started: boolean = false;
  /** @internal */
  @ignoreClone
  _onStartIndex: number = -1;
  /** @internal */
  @ignoreClone
  _onUpdateIndex: number = -1;
  /** @internal */
  @ignoreClone
  _onLateUpdateIndex: number = -1;
  /** @internal */
  @ignoreClone
  _onPhysicsUpdateIndex: number = -1;
  /** @internal */
  @ignoreClone
  _entityScriptsIndex: number = -1;

  /**
   * Called when be enabled first time, only once.
   */
  onAwake(): void {}

  /**
   * Called when be enabled.
   */
  onEnable(): void {}

  /**
   * Called before the frame-level loop start for the first time, only once.
   */
  onStart(): void {}

  /**
   * The main loop, called frame by frame.
   * @param deltaTime - The delta time since last frame in seconds
   */
  onUpdate(deltaTime: number): void {}

  /**
   * Called after the onUpdate finished, called frame by frame.
   * @param deltaTime - The delta time since last frame in seconds
   */
  onLateUpdate(deltaTime: number): void {}

  /**
   * Called before camera rendering, called per camera.
   * @param camera - Current camera.
   */
  onBeginRender(camera: Camera): void {}

  /**
   * Called after camera rendering, called per camera.
   * @param camera - Current camera.
   */
  onEndRender(camera: Camera): void {}

  /**
   * Called before each fixed physics step. A rendered frame may contain zero or more steps.
   */
  onPhysicsUpdate(): void {}

  /**
   * Called when a trigger overlap begins.
   * @param other - The collider on the other side of the overlap
   * @param self - The receiving collider on this entity or owned by its Rigidbody
   */
  onTriggerEnter(other: Collider, self: Collider): void {}

  /**
   * Called when a trigger overlap ends. Disabling or removing a collider ends its pairs silently.
   * An overlap detected after the collider rejoins the scene starts with a new Enter.
   * @param other - The collider on the other side of the overlap
   * @param self - The receiving collider on this entity or owned by its Rigidbody
   */
  onTriggerExit(other: Collider, self: Collider): void {}

  /**
   * Called on subsequent physics steps while a trigger overlap continues.
   * @param other - The collider on the other side of the overlap
   * @param self - The receiving collider on this entity or owned by its Rigidbody
   */
  onTriggerStay(other: Collider, self: Collider): void {}

  /**
   * Called when contact begins on a collider owned by this entity or its Rigidbody.
   * @param other - Contact data for the receiving collider and the other collider
   * @remarks Child colliders report to scripts on the owning Rigidbody entity. The physics scene reuses this object;
   * copy any values you need after the callback.
   */
  onCollisionEnter(other: Collision): void {}

  /**
   * Called when contact ends on a collider owned by this entity or its Rigidbody.
   * @param other - Contact data for the receiving collider and the other collider
   * @remarks Child colliders report to scripts on the owning Rigidbody entity. The physics scene reuses this object;
   * copy any values you need after the callback.
   */
  onCollisionExit(other: Collision): void {}

  /**
   * Called when contact persists across physics steps on a collider owned by this entity or its Rigidbody.
   * @param other - Contact data for the receiving collider and the other collider
   * @remarks Child colliders report to scripts on the owning Rigidbody entity. The physics scene reuses this object;
   * copy any values you need after the callback.
   */
  onCollisionStay(other: Collision): void {}

  /**
   * Called when a pointer press is dispatched to this entity.
   * @remarks In UI, bubbles from the hit element to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerDown(eventData: PointerEventData): void {}

  /**
   * Called when a pointer release is dispatched to this entity.
   * @remarks In UI, bubbles from the hit element to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerUp(eventData: PointerEventData): void {}

  /**
   * Called when the press and release hit the same entity.
   * @remarks In UI, each entity common to the press and release paths receives a click.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerClick(eventData: PointerEventData): void {}

  /**
   * Called when the pointer enters this entity.
   * @remarks Physics sends Enter only to the hit collider's entity, even if a parent owns the Rigidbody.
   * UI requires no collider. Enter goes to entities added to the path from the hit element to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerEnter(eventData: PointerEventData): void {}

  /**
   * Called when the pointer leaves this entity.
   * @remarks Physics sends Exit only to the previous collider's entity when the ray misses, hits another entity,
   * or when the pointer leaves or cancels input. UI sends Exit to entities that leave the path from the hit element
   * to the root canvas; moving directly between siblings keeps their common ancestors on the path.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerExit(eventData: PointerEventData): void {}

  /**
   * Called when a pointer press starts a drag on this entity.
   * @remarks In UI, bubbles from the pressed element to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerBeginDrag(eventData: PointerEventData): void {}

  /**
   * Called on the original drag target when the pointer moves, even outside the target.
   * @remarks In UI, bubbles from the drag target to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerDrag(eventData: PointerEventData): void {}

  /**
   * Called on the original drag target on release, cancellation, or leaving the input area.
   * @remarks In UI, bubbles from the drag target to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerEndDrag(eventData: PointerEventData): void {}

  /**
   * Called on the target under the pointer at release as the drop receiver.
   * @remarks Fires on release over a target even if no drag started elsewhere. In UI, bubbles from the release target
   * to the root canvas.
   * @param eventData - The pointer event data that triggered this callback
   */
  onPointerDrop(eventData: PointerEventData): void {}

  /**
   * Called when the script becomes inactive.
   * When a subtree leaves the scene, its components are unregistered before any script in it receives this callback.
   */
  onDisable(): void {}

  /**
   * Called at the end of the destroyed frame.
   */
  onDestroy(): void {}

  /**
   * @internal
   */
  override _onAwake(): void {
    this.onAwake();
  }

  /**
   * @internal
   */
  override _onEnable(): void {
    this.onEnable();
  }

  /**
   * @internal
   */
  override _onDisable(): void {
    this.onDisable();
  }

  /**
   * @internal
   */
  override _onEnableInScene(): void {
    const { _componentsManager: componentsManager } = this.scene!;
    const { prototype } = Script;
    if (!this._started) {
      componentsManager.addOnStartScript(this);
    }
    if (this.onUpdate !== prototype.onUpdate) {
      componentsManager.addOnUpdateScript(this);
    }
    if (this.onLateUpdate !== prototype.onLateUpdate) {
      componentsManager.addOnLateUpdateScript(this);
    }
    if (this.onPhysicsUpdate !== prototype.onPhysicsUpdate) {
      componentsManager.addOnPhysicsUpdateScript(this);
    }

    for (let i = 0, n = pointerMethods.length; i < n; i++) {
      const pointerMethod = pointerMethods[i];
      if (this[pointerMethod] === prototype[pointerMethod]) {
        this[pointerMethod] = null!;
      }
    }

    this._entity._addScript(this);
    if (this._hasCollisionEventCallbacks()) {
      this.scene!.physics._addContactEventConsumer(1);
    }
  }

  /**
   * @internal
   */
  override _onDisableInScene(): void {
    const componentsManager = this.scene!._componentsManager;
    const { prototype } = Script;

    if (!this._started) {
      componentsManager.removeOnStartScript(this);
    }
    if (this.onUpdate !== prototype.onUpdate) {
      componentsManager.removeOnUpdateScript(this);
    }
    if (this.onLateUpdate !== prototype.onLateUpdate) {
      componentsManager.removeOnLateUpdateScript(this);
    }
    if (this.onPhysicsUpdate !== prototype.onPhysicsUpdate) {
      componentsManager.removeOnPhysicsUpdateScript(this);
    }

    this._entity._removeScript(this);
    if (this._hasCollisionEventCallbacks()) {
      this.scene!.physics._addContactEventConsumer(-1);
    }
  }

  protected override _onDestroy(): void {
    super._onDestroy();
    this.onDestroy();
  }

  private _hasCollisionEventCallbacks(): boolean {
    const { prototype } = Script;
    return (
      this.onCollisionEnter !== prototype.onCollisionEnter ||
      this.onCollisionExit !== prototype.onCollisionExit ||
      this.onCollisionStay !== prototype.onCollisionStay
    );
  }
}

const pointerMethods = [
  "onPointerDown",
  "onPointerUp",
  "onPointerClick",
  "onPointerEnter",
  "onPointerExit",
  "onPointerBeginDrag",
  "onPointerDrag",
  "onPointerEndDrag",
  "onPointerDrop"
] as const;
