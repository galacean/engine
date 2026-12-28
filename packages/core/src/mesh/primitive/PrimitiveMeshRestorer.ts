import { ContentRestorer } from "../../asset/ContentRestorer";
import { Buffer } from "../../graphic/Buffer";
import { ModelMesh } from "../ModelMesh";
import { MeshTangentUtils } from "../MeshTangentUtils";
import { PrimitiveMeshBuilder } from "./PrimitiveMeshBuilder";

/**
 * @internal
 */
export class PrimitiveMeshRestorer<T extends unknown[]> extends ContentRestorer<ModelMesh> {
  private _vertexBuffer: Buffer;
  private _tangentBuffer: Buffer | undefined;
  private _geometryVersion: number;

  constructor(
    mesh: ModelMesh,
    private _generate: (...args: T) => PrimitiveMeshBuilder,
    private _args: T
  ) {
    super(mesh);
    this._geometryVersion = mesh._geometryVersion;
    const [vertices, tangents] = mesh.vertexBufferBindings;
    this._vertexBuffer = vertices!.buffer;
    this._tangentBuffer = tangents?.buffer;
    this._vertexBuffer._trackSource(vertices!.stride);
    if (tangents) tangents.buffer._trackSource(tangents.stride);
  }

  override restoreContent(): void {
    const mesh = this.resource;
    const data = this._generate(...this._args);
    data.trim();
    const bindings = mesh.vertexBufferBindings;
    for (let i = 0; i < bindings.length; i++) {
      const buffer = bindings[i]?.buffer;
      if (!buffer) {
        continue;
      }
      if (buffer === this._vertexBuffer) {
        buffer._setData(data.vertices, "restore");
      } else if (buffer === this._tangentBuffer) {
        buffer._setData(MeshTangentUtils.calculateTangentsFromBuffer(data.vertices, data.indices), "restore");
      }
    }
    this._geometryVersion = mesh._restoreGeometry(data.indices, this._geometryVersion);
  }
}
