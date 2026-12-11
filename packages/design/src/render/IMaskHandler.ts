/** @internal */
export interface IMaskHandler<TContext, TElement, TPass, TDrawState> {
  prepare(
    context: TContext,
    stage: string,
    element: TElement,
    pass: TPass,
    passIndex: number
  ): TDrawState | false | undefined;
  reset(): void;
  destroy?(): void;
}
