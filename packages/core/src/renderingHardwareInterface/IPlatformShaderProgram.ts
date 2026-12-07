export interface IPlatformShaderProgram {
  readonly id: number;
  readonly attributeLayoutId?: number;
  readonly attributeLocation: Record<string, number>;
}
