/**
 * @internal
 */
export const enum ColliderDirtyFlags {
  None = 0,
  ActorPose = 0x1,
  ShapePose = 0x2,
  Geometry = 0x4,
  Attachment = 0x8,
  Pose = ActorPose | ShapePose
}
