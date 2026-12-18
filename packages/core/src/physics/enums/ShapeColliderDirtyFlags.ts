/** @internal */
export const enum ShapeColliderDirtyFlags {
  ActorPose = 0x1,
  ShapePose = 0x2,
  Geometry = 0x4,
  Owner = 0x8,
  Attachment = 0x10,
  Pose = ActorPose | ShapePose,
  OwnerChanged = Owner | Pose,
  All = OwnerChanged | Geometry | Attachment
}
