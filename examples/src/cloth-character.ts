/**
 * @title Character Cape
 * @category Physics
 */
import {
  Camera,
  CapsuleColliderShape,
  DirectLight,
  Matrix,
  MeshRenderer,
  ModelMesh,
  PBRMaterial,
  PrimitiveMesh,
  RenderFace,
  Script,
  Skin,
  SkinnedMeshRenderer,
  StaticCollider,
  Vector3,
  Vector4,
  WebGLEngine
} from "@galacean/engine";
import { Cloth, ClothRuntime, ClothWindZone } from "@galacean/engine-cloth";
import { PhysXPhysics, PhysXRuntimeMode } from "../../packages/physics-physx";

class Walk extends Script {
  override onUpdate(): void {
    const t = this.engine.time.elapsedTime;
    this.entity.transform.setPosition(Math.sin(t) * 0.8, Math.cos(t * 4) * 0.06, 0);
    this.entity.transform.setRotation(0, Math.sin(t * 1.5) * 32, 0);
  }
}

async function main(): Promise<void> {
  await ClothRuntime.initialize();
  const engine = await WebGLEngine.create({
    canvas: "canvas",
    physics: new PhysXPhysics(PhysXRuntimeMode.Auto, {
      wasmModeUrl: new URL("../../packages/physics-physx/libs/physx.release.js", import.meta.url).href,
      wasmSIMDModeUrl: new URL("../../packages/physics-physx/libs/physx.release.simd.js", import.meta.url).href
    })
  });
  const root = engine.sceneManager.activeScene!.createRootEntity();
  const camera = root.createChild();
  camera.transform.setPosition(2, 0.8, 4);
  camera.transform.lookAt(new Vector3());
  camera.addComponent(Camera);
  root.createChild().addComponent(DirectLight).entity.transform.setRotation(-35, 35, 0);
  const actor = root.createChild("Character");
  actor.addComponent(Walk);
  actor.addComponent(MeshRenderer).mesh = PrimitiveMesh.createCapsule(engine, 0.3, 0.75);
  actor.getComponent(MeshRenderer)!.setMaterial(new PBRMaterial(engine));
  const body = actor.addComponent(StaticCollider);
  const capsule = new CapsuleColliderShape();
  capsule.radius = 0.3;
  capsule.height = 0.75;
  body.addShape(capsule);
  const cape = actor.createChild("Cape");
  const renderer = cape.addComponent(SkinnedMeshRenderer);
  function fabric(segments: number): ModelMesh {
    const mesh = PrimitiveMesh.createPlane(engine, 1.2, 1.35, { widthSegments: segments, keepMeshData: true });
    const points = mesh.getPositions()!;
    for (const p of points) p.set(p.x, 0.1 - p.z, 0.33);
    mesh.setPositions(points);
    const normals = points.map(() => new Vector3(0, 0, 1));
    mesh.setNormals(normals);
    mesh.setBoneIndices(points.map(() => new Vector4()));
    mesh.setBoneWeights(points.map(() => new Vector4(1, 0, 0, 0)));
    mesh.uploadData(true);
    return mesh;
  }
  renderer.mesh = fabric(32);
  const skin = new Skin("Shoulders");
  skin.rootBone = actor;
  skin.bones = [actor];
  skin.inverseBindMatrices = [new Matrix()];
  renderer.skin = skin;
  const material = new PBRMaterial(engine);
  material.renderFace = RenderFace.Double;
  material.baseColor.set(0.6, 0.03, 0.09, 1);
  renderer.setMaterial(material);
  const wind = root.createChild("Wind").addComponent(ClothWindZone);
  wind.entity.transform.setRotation(0, 165, 0);
  wind.size.set(6, 4, 4);
  wind.strength = 2;
  const cloth = cape.addComponent(Cloth);
  cloth.proxyMesh = fabric(8);
  cloth.inertiaScale = 0.45;
  cloth.windZones = [wind];
  cloth.colliders = [body];
  cloth.setSkinnedConstraints({ maxDistances: Array.from({ length: 81 }, (_, i) => (i < 9 ? 0 : Infinity)) });
  engine.run();
}
main();
