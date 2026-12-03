export interface IReferable {
  /**
   * @internal
   */
  _addReferCount(count: number): void;
}
