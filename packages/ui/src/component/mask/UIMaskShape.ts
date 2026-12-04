import { DataObject, ignoreClone } from "@galacean/engine";
import type { UIMask } from "../advanced/UIMask";

/** Geometry of a UI mask, sized and positioned by its owner's UITransform. */
export abstract class UIMaskShape extends DataObject {
  /** @internal */
  @ignoreClone
  _mask: UIMask | null = null;
}
