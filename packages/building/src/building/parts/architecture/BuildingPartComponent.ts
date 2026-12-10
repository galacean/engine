import { isInGeneratedBuildingOutput } from "../BuildingGeneratedOutput";
import { buildingAuthorMarker } from "./BuildingAuthorMarker";
import { Component, Loader, Entity } from "@galacean/engine";
import type { BuildingPartDef, ConnectionDef } from "../../core";
import { BuildingManager } from "./BuildingManager";
import { validateBuildingAuthorJson, validateBuildingPartSourceProps } from "./BuildingPartAuthoring";

/** One flat building part: a core part definition and the author connections it starts.
 * Node hierarchy owns grouping; units are not recursively expanded. */
export class BuildingPartComponent extends Component {
  /** @internal Validate Source edits independently of the deserialization setter. */
  static _validateSourceEdit(
    props: Readonly<Record<string, unknown>>,
    previous?: Readonly<Record<string, unknown>>
  ): void {
    validateBuildingPartSourceProps(props, previous);
  }

  readonly [buildingAuthorMarker] = true;
  private _inputRevision = 0;
  /** Runtime invalidation only; never part of the saved construction definition. */
  get inputRevision(): number {
    return this._inputRevision;
  }
  /** Rebuild after editing a referenced Mesh/Unit in place. */
  rebuild(): void {
    this.changed();
  }
  private _frame: Entity | null = null;
  /** Shared compilation coordinates. This must be the part Entity or an ancestor. */
  get frame(): Entity | null {
    return this._frame;
  }
  set frame(value: Entity | null) {
    if (value && (value.destroyed || value.engine !== this.engine))
      throw Error("Building frame belongs to another engine or is destroyed");
    const previousFrame = this.inputFrame;
    this._frame = value;
    this.changed(previousFrame);
  }
  private _definition: BuildingPartDef | null = null;
  private _connections: ConnectionDef[] = [];
  get definition(): BuildingPartDef | null {
    return structuredClone(this._definition);
  }
  /** @internal Read classification without copying or exposing the author definition. */
  get _groupId(): string | undefined {
    return (this._definition !== undefined ? this._definition : this.definition)?.group;
  }
  /** @internal */
  get _partType(): string | undefined {
    return (this._definition !== undefined ? this._definition : this.definition)?.type;
  }
  /** @internal Read author definition without structuredClone. Caller must not mutate. */
  get _rawDefinition(): BuildingPartDef | null {
    return this._definition !== undefined ? this._definition : this.definition;
  }
  /** @internal Read author connections without structuredClone. Caller must not mutate. */
  get _rawConnections(): readonly ConnectionDef[] {
    return this._connections !== undefined ? this._connections : this.connections;
  }
  set definition(value: BuildingPartDef | null) {
    validateBuildingAuthorJson(value, "BuildingPartComponent.definition");
    this._definition = structuredClone(value);
    this.changed();
  }
  /** Author connections this part starts: those where it is the guest of an attach, or the
   * first part of a join. */
  get connections(): ConnectionDef[] {
    return structuredClone(this._connections);
  }
  set connections(value: ConnectionDef[]) {
    validateBuildingAuthorJson(value ?? [], "BuildingPartComponent.connections");
    this._connections = structuredClone(value ?? []);
    this.changed();
  }
  _onEnableInScene(): void {
    // Loading author components must not insert host roots into SceneParser's
    // ordered root list. The scene owner creates/binds the manager explicitly;
    // forScene collects parts that were enabled before that binding.
    BuildingManager.existing(this.entity.scene!)?.register(this);
  }
  _onDisableInScene(): void {
    BuildingManager.existing(this.entity.scene!)?.unregister(this);
  }
  protected override _onDestroy(): void {
    this._definition = null;
    if (this.entity.scene && !isInGeneratedBuildingOutput(this.entity))
      BuildingManager.existing(this.entity.scene!)?.invalidate(this.inputFrame);
    super._onDestroy();
  }
  private get inputFrame(): Entity {
    return this._frame ?? this.entity.parent ?? this.entity;
  }
  private changed(previousFrame?: Entity): void {
    this._inputRevision++;
    if (this.entity.scene && !isInGeneratedBuildingOutput(this.entity))
      BuildingManager.existing(this.entity.scene!)?.invalidate(this.inputFrame, previousFrame);
  }
}
Loader.registerClass("BuildingPartComponent", BuildingPartComponent);
