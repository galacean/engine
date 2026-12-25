export type Vec3Tuple = [number, number, number];
export type Vec4Tuple = [number, number, number, number];

export interface RefItem {
  url: string;
  key?: string;
}

/** path[0] = flat index into top-level entities[]; subsequent indices descend via children. */
export type EntityRef = number[];

export interface ComponentRef {
  entity: EntityRef;
  type: string;
  index: number;
}

/** Reference to a registered runtime class constructor. */
export interface ClassRef {
  $class: string;
}

/** Registered DataObject, physics material or supported math value with recursively resolved constructor arguments. */
export interface TypeValue {
  $type: string;
  $args?: unknown[];
  [key: string]: unknown;
}

/** JSON-safe encoding for positive infinity. */
export interface SpecialNumberValue {
  $number: "Infinity";
}

export interface SignalListener {
  target: { $component: ComponentRef };
  /** Public component handler invoked when the signal fires. */
  methodName: string;
  args?: unknown[];
}

export interface CallSpec {
  /** Path to a nested configuration object within the mutation target. */
  target?: string[];
  /** Initialization method supported by the receiver, such as PostProcess.addEffect. */
  method: string;
  args?: unknown[];
  result?: MutationBlock;
}

export interface MutationBlock {
  props?: Record<string, unknown>;
  calls?: CallSpec[];
}
