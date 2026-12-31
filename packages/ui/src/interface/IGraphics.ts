import type { Vector4 } from "@galacean/engine";
import type { IGroupAble } from "./IGroupAble";

export interface IGraphics extends IGroupAble {
  raycastEnabled: boolean;
  raycastPadding: Vector4;
}
