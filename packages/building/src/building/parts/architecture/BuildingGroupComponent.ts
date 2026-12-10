import { isInGeneratedBuildingOutput } from "../BuildingGeneratedOutput";
import { buildingAuthorMarker } from "./BuildingAuthorMarker";
import { Component, Entity, Loader, PrefabResource } from "@galacean/engine";
import { retainBuildingResource } from "../../resources/BuildingAssetKit";
import type { BuildingGroupDef } from "../../core";
import { BuildingManager } from "./BuildingManager";
import { validateBuildingGroupEdit } from "./BuildingPartAuthoring";

/** Independent author owner for a building group: a core group definition (identity, seed,
 * shared values such as the house shape and palette). Removing a part never removes it. */
export class BuildingGroupComponent extends Component {
  /** @internal Validate Source edits before commit so malformed refs never poison runtime projection. */
  static _validateSourceEdit(props: Readonly<Record<string, unknown>>): void {
    if (Object.hasOwn(props, "definition")) {
      validateBuildingGroupEdit(props.definition as BuildingGroupDef | null);
    }
  }

  readonly [buildingAuthorMarker] = true;
  private _definition: BuildingGroupDef | null = null;
  private _frame: Entity | null = null;
  private _assetLibrary: PrefabResource | null = null;
  get definition(): BuildingGroupDef | null {
    return structuredClone(this._definition);
  }
  /** @internal Read classification without copying or exposing the author definition. */
  get _groupId(): string | undefined {
    return (this._definition !== undefined ? this._definition : this.definition)?.id;
  }
  /** @internal Read author group definition without structuredClone. Caller must not mutate. */
  get _rawDefinition(): BuildingGroupDef | null {
    return this._definition !== undefined ? this._definition : this.definition;
  }
  set definition(value: BuildingGroupDef | null) {
    validateBuildingGroupEdit(value);
    this._definition = structuredClone(value);
    this.changed();
  }
  /** Native instance/compilation scope shared by this group's parts. */
  get frame(): Entity | null {
    return this._frame;
  }
  set frame(value: Entity | null) {
    if (value && (value.destroyed || value.engine !== this.engine)) throw Error("Invalid building group frame");
    const previousFrame = this.inputFrame;
    this._frame = value;
    this.changed(previousFrame);
  }
  get assetLibrary(): PrefabResource | null {
    return this._assetLibrary;
  }
  set assetLibrary(value: PrefabResource | null) {
    if (value && (value.destroyed || value.engine !== this.engine)) throw Error("Invalid building group library");
    if (value === this._assetLibrary) return;
    retainBuildingResource(value, 1);
    retainBuildingResource(this._assetLibrary, -1);
    this._assetLibrary = value;
    this.changed();
  }
  _onEnableInScene(): void {
    BuildingManager.existing(this.entity.scene!)?.register(this);
  }
  _onDisableInScene(): void {
    BuildingManager.existing(this.entity.scene!)?.unregister(this);
  }
  protected override _onDestroy(): void {
    retainBuildingResource(this._assetLibrary, -1);
    this._assetLibrary = null;
    if (this.entity.scene && !isInGeneratedBuildingOutput(this.entity))
      BuildingManager.existing(this.entity.scene!)?.invalidate(this.inputFrame);
    super._onDestroy();
  }
  private get inputFrame(): Entity {
    return this._frame ?? this.entity.parent ?? this.entity;
  }
  private changed(previousFrame?: Entity): void {
    if (this.entity.scene && !isInGeneratedBuildingOutput(this.entity))
      BuildingManager.existing(this.entity.scene!)?.invalidate(this.inputFrame, previousFrame);
  }
}
Loader.registerClass("BuildingGroupComponent", BuildingGroupComponent);
