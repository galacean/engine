import { Vector3 } from "@galacean/engine-math";

/**
 * Interface of collision.
 */
export interface ICollision {
  /** The unique ID of the first shape in the contact pair. */
  readonly shape0Id: number;
  /** The unique ID of the second shape in the contact pair. */
  readonly shape1Id: number;
  /** Count of contact points. */
  readonly contactCount: number;

  /**
   * Write the contact point at `index` into `out`.
   * @param index - Zero-based contact index below {@link contactCount}
   * @param out - Receives contact point data; normals and impulses must point from the second shape toward the first
   */
  getContact(index: number, out: IContactPoint): void;
}

/**
 * Contact point data populated by {@link ICollision.getContact}.
 */
export interface IContactPoint {
  readonly position: Vector3;
  readonly normal: Vector3;
  readonly impulse: Vector3;
  separation: number;
}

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
 * @remarks Consume event records and contact points before the next scene update or event collection.
 */
export interface IPhysicsEvents {
  readonly contactEvents: ReadonlyArray<IContactEvent>;
  /** The number of valid records at the start of the contact event buffer. */
  readonly contactEventCount: number;
  readonly triggerEvents: ReadonlyArray<ITriggerEvent>;
}
