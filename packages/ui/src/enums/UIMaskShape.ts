/** Geometry shape used by a UIMask. */
export enum UIMaskShape {
  /** Clip using the full local rectangle of the entity's UITransform. */
  Rect = 0,
  /** Clip using the alpha channel of the assigned Sprite. */
  Sprite = 1
}
