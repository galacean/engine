import { type Engine, ModelMesh, Vector2, Vector3 } from "@galacean/engine";
import { billboardCardGeometry } from "./BillboardViews";

/** A camera-oriented quad; conservative bounds cover every yaw. */
export function makeCardMesh(engine: Engine, side: number) {
  const mesh = new ModelMesh(engine);
  const uv = [new Vector2(0, 1), new Vector2(1, 1), new Vector2(1, 0), new Vector2(0, 0)];
  mesh.setPositions(uv.map(({ x, y }) => new Vector3((x - 0.5) * side, (0.5 - y) * side, 0)));
  mesh.setUVs(uv);
  mesh.setIndices(new Uint16Array([0, 1, 2, 0, 2, 3]));
  mesh.addSubMesh(0, 6);
  mesh.bounds.min.set(-side / 2, -side / 2, -side / 2);
  mesh.bounds.max.set(side / 2, side / 2, side / 2);
  mesh.uploadData(true);
  return mesh;
}

/** One instanced mesh submits all nine cards together, with one capture ID per face. */
export function makeBillboardMesh(engine: Engine, side: number) {
  const { positions, uvs, frames, indices } = billboardCardGeometry(side);
  const mesh = new ModelMesh(engine);
  mesh.setPositions(positions.map(([x, y, z]) => new Vector3(x, y, z)));
  mesh.setUVs(uvs.map(([u, v]) => new Vector2(u, v)));
  mesh.setUVs(
    frames.map((frame) => new Vector2(frame, 0)),
    1
  );
  mesh.setIndices(new Uint16Array(indices));
  mesh.addSubMesh(0, indices.length);
  mesh.bounds.min.set(-side / 2, -side / 2, -side / 2);
  mesh.bounds.max.set(side / 2, side / 2, side / 2);
  mesh.uploadData(true);
  return mesh;
}
