/**
 * @internal
 */
export const enum JointDirtyFlags {
  MassScale = 1 << 0,
  ConnectedMassScale = 1 << 1,
  BreakThresholds = 1 << 2,

  TargetVelocity = 1 << 3,
  ForceLimit = 1 << 4,
  GearRatio = 1 << 5,
  FreeSpin = 1 << 6,
  Motor = TargetVelocity | ForceLimit | GearRatio | FreeSpin,
  MotorEnabled = 1 << 7,
  Limits = 1 << 8,
  LimitsEnabled = 1 << 9,

  MinDistance = 1 << 10,
  MaxDistance = 1 << 11,
  Tolerance = 1 << 12,
  Stiffness = 1 << 13,
  Damping = 1 << 14,
  Spring = MinDistance | MaxDistance | Tolerance | Stiffness | Damping
}
