import { type Entity, MeshRenderer, type Vector3 } from "@galacean/engine";
import { createBillboardMaterial } from "../tree-billboard/Billboard";
import { makeBillboardMesh } from "../tree-billboard/CardMesh";

export function createForestCard(root: Entity, side: number, centerY: number, towardSun: Vector3) {
  const source = root.createChild("Lit billboard");
  source.transform.setPosition(0, centerY, 0);
  const renderer = source.addComponent(MeshRenderer);
  renderer.shaderData.enableMacro("RENDERER_PROCEDURAL_TREE_GPU_VARIATION");
  renderer.mesh = makeBillboardMesh(root.engine, side);
  renderer.castShadows = renderer.receiveShadows = true;
  renderer.setMaterial(createBillboardMaterial(root.engine, centerY, towardSun, true));
  return renderer;
}
