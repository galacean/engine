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

  Distance = 1 << 10,
  Tolerance = 1 << 11,
  Stiffness = 1 << 12,
  Damping = 1 << 13,
  Spring = Distance | Tolerance | Stiffness | Damping
}
