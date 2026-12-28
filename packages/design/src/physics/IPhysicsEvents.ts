import { ICollision } from "./ICollision";

/** The phase of a buffered collision or trigger event. */
export enum PhysicsEventState {
  Enter = 0,
  Stay = 1,
  Exit = 2
}

/**
 * A buffered contact event from the physics backend.
 */
export interface IContactEvent extends ICollision {
  readonly state: PhysicsEventState;
}

/**
 * A buffered trigger event from the physics backend.
 * @remarks Detaching a shape from its actor ends the pair silently. Replacing geometry on the same actor preserves overlaps.
 */
export interface ITriggerEvent {
  readonly shape0Id: number;
  readonly shape1Id: number;
  readonly state: PhysicsEventState;
}

/**
 * Borrowed event buffers for dispatch after a simulation step.
 * @remarks Consume event records and contact points before the next scene update, GC or scene destruction.
 */
export interface IPhysicsEvents {
  /** Buffered contact events for the step; only `[0, contactEventCount)` hold valid records. */
  readonly contactEvents: ReadonlyArray<IContactEvent>;
  /** The number of valid records at the start of the contact event buffer. */
  readonly contactEventCount: number;
  /** Trigger events for the step; all entries up to `triggerEvents.length` are valid. */
  readonly triggerEvents: ReadonlyArray<ITriggerEvent>;
  /** IDs passed to IJoint.setBreakForce for joints that broke during this step. */
  readonly brokenJointIds?: readonly number[];
}
