import { Engine, Entity, MeshRenderer, ModelMesh, Vector3 } from "@galacean/engine";
import { Cloth } from "@galacean/engine-cloth";

export function stepScene(engine: Engine, dt = 1 / 60): void {
  engine.sceneManager.activeScene!._updateRendering(dt);
}

export function createGrid(
  engine: Engine,
  plane: "xy" | "xz",
  columns: number,
  rows: number,
  width: number,
  height: number,
  { y = 0, readable = false } = {}
): ModelMesh {
  const positions: Vector3[] = [];
  const normals: Vector3[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column <= columns; column++) {
      const x = (column / columns - 0.5) * width;
      if (plane === "xy") {
        positions.push(new Vector3(x, y + (1 - row / rows) * height, 0));
        normals.push(new Vector3(0, 0, 1));
      } else {
        positions.push(new Vector3(x, y, (row / rows - 0.5) * height));
        normals.push(new Vector3(0, 1, 0));
      }
      if (row < rows && column < columns) {
        const a = row * (columns + 1) + column;
        const c = a + columns + 1;
        indices.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
  }
  const mesh = new ModelMesh(engine);
  mesh.setPositions(positions);
  mesh.setNormals(normals);
  mesh.setIndices(new Uint16Array(indices));
  mesh.addSubMesh(0, indices.length);
  mesh.uploadData(!readable);
  return mesh;
}

export function createCloth(parent: Entity, mesh: ModelMesh) {
  const entity = parent.createChild("cloth");
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = mesh;
  const cloth = entity.addComponent(Cloth);
  cloth.sleepWhenCulled = false;
  cloth.solverFrequency = 120;
  return { entity, renderer, cloth };
}
