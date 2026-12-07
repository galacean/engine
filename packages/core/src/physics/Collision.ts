import { ICollision } from "@galacean/engine-design";
import { Vector3 } from "@galacean/engine-math";
import { Collider } from "./Collider";

/**
 * Contact data reported to a script during a collision callback.
 * @remarks The physics scene reuses this object. Read it during the callback and copy any values needed afterward.
 */
export class Collision {
  /** The Collider on the other side of this contact pair. */
  collider: Collider;
  /** The receiving Collider (on this Entity or owned by its Rigidbody). Contact normals and impulses are oriented from {@link collider} toward this Collider. */
  selfCollider: Collider;

  /** @internal */
  _nativeCollision: ICollision;

  /** The number of contact points in this callback. */
  get contactCount(): number {
    return this._nativeCollision.contactCount;
  }

  /**
   * Copies contact points into the supplied array.
   * @param outContacts - Output array. Existing contact objects are reused, and the array grows as needed.
   * @returns The number of entries written. Entries beyond this count are left unchanged.
   */
  getContacts(outContacts: ContactPoint[]): number {
    const nativeCollision = this._nativeCollision;
    const length = nativeCollision.contactCount;
    const invert = this.selfCollider._id !== nativeCollision.shape0Id;
    for (let i = 0; i < length; i++) {
      const contact = (outContacts[i] ||= new ContactPoint());
      nativeCollision.getContact(i, contact);
      if (invert) {
        contact.normal.scale(-1);
        contact.impulse.scale(-1);
      }
    }
    return length;
  }
}

/**
 * Describes a contact point where the collision occurs.
 */
export class ContactPoint {
  /** The position of the contact point between the shapes, in world space. */
  readonly position = new Vector3();
  /** The normal of the contacting surfaces at the contact point. The normal direction points from the other shape to the self shape. */
  readonly normal = new Vector3();
  /** The impulse applied at the contact point, in world space. Divide by the simulation time step to get a force value. */
  readonly impulse = new Vector3();
  /** The separation of the shapes at the contact point.  A negative separation denotes a penetration. */
  separation: number;
}
