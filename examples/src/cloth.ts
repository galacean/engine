/**
 * @title Wind and Cloth
 * @category Physics
 */
import {
  Camera,
  Color,
  DirectLight,
  MeshRenderer,
  PBRMaterial,
  PrimitiveMesh,
  RenderFace,
  Script,
  ShadowType,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { Cloth, ClothBoxCollider, ClothPlaneCollider, ClothRuntime, ClothSphereCollider } from "@galacean/engine-cloth";

class SwingSphere extends Script {
  override onUpdate(): void {
    const t = this.engine.time.elapsedTime;
    this.entity.transform.setPosition(-2.2 + Math.sin(t * 1.4) * 1.1, 0.0, Math.cos(t * 0.9) * 0.8);
  }
}

class SwingArm extends Script {
  override onUpdate(): void {
    const t = this.engine.time.elapsedTime;
    this.entity.transform.setRotation(0, Math.sin(t * 1.1) * 35, 0);
  }
}

async function main(): Promise<void> {
  await ClothRuntime.initialize();
  const engine = await WebGLEngine.create({ canvas: "canvas" });
  const scene = engine.sceneManager.activeScene!;
  scene.background.solidColor = new Color(0.08, 0.1, 0.14, 1);
  scene.shadowDistance = 20;

  const root = scene.createRootEntity();
  const camera = root.createChild();
  camera.transform.setPosition(0.2, 1.4, 8.8);
  camera.transform.lookAt(new Vector3(0.0, -0.3, 0.0));
  camera.addComponent(Camera);

  const light = root.createChild();
  light.transform.setRotation(-38, 30, 0);
  const directLight = light.addComponent(DirectLight);
  directLight.shadowType = ShadowType.Hard;

  // Ground plane receiving directional shadows and blocking falling cloth.
  const ground = root.createChild("Ground");
  ground.transform.setPosition(0, -2.2, 0);
  const groundRenderer = ground.addComponent(MeshRenderer);
  groundRenderer.mesh = PrimitiveMesh.createPlane(engine, 14, 10);
  groundRenderer.castShadows = false;
  const groundMaterial = new PBRMaterial(engine);
  groundMaterial.baseColor.set(0.24, 0.27, 0.31, 1);
  groundMaterial.roughness = 0.85;
  groundRenderer.setMaterial(groundMaterial);
  const groundCollider = ground.addComponent(ClothPlaneCollider);

  // Left: Three.js webgpu_compute_cloth parity (interval pins, turbulent wind, PBR sheen, moving sphere).
  const velvetEntity = root.createChild("VelvetCloth");
  velvetEntity.transform.setPosition(-2.2, 0.3, 0);
  velvetEntity.transform.setRotation(90, 0, 0);
  const velvetRenderer = velvetEntity.addComponent(MeshRenderer);
  velvetRenderer.mesh = PrimitiveMesh.createPlane(engine, 3, 3, { widthSegments: 30, depthSegments: 30 });
  const velvetMaterial = new PBRMaterial(engine);
  velvetMaterial.baseColor.set(0.28, 0.02, 0.05, 1);
  velvetMaterial.sheenColor.set(0.85, 0.35, 0.25, 1);
  velvetMaterial.sheenRoughness = 0.6;
  velvetMaterial.renderFace = RenderFace.Double;
  velvetRenderer.setMaterial(velvetMaterial);

  const sphereEntity = root.createChild("SwingingSphere");
  sphereEntity.addComponent(SwingSphere);
  const sphereCollider = sphereEntity.addComponent(ClothSphereCollider);
  sphereCollider.radius = 0.5;
  const sphereRenderer = sphereEntity.addComponent(MeshRenderer);
  sphereRenderer.mesh = PrimitiveMesh.createSphere(engine, sphereCollider.radius);
  sphereRenderer.setMaterial(new PBRMaterial(engine));

  const velvetCloth = velvetEntity.addComponent(Cloth);
  velvetCloth.windVelocity.set(1.2, 0, 2.4);
  velvetCloth.turbulence = 1.2;
  velvetCloth.colliders = [sphereCollider, groundCollider];
  velvetCloth.setPins([0, 6, 12, 18, 24, 30].map((vertex) => ({ vertex })));

  // Right: Three.js physics_ammo_cloth parity (moving arm with soft 0.5-weight anchors, box & plane colliders, shadows).
  const arm = root.createChild("RotatingArm");
  arm.transform.setPosition(2.3, 1.55, 0);
  arm.addComponent(SwingArm);
  const armBar = arm.createChild("ArmMesh");
  const armRenderer = armBar.addComponent(MeshRenderer);
  armRenderer.mesh = PrimitiveMesh.createCuboid(engine, 2.7, 0.16, 0.16);
  armRenderer.setMaterial(new PBRMaterial(engine));

  const obstacle = root.createChild("ObstacleBox");
  obstacle.transform.setPosition(2.3, -1.5, 0.45);
  const obstacleRenderer = obstacle.addComponent(MeshRenderer);
  obstacleRenderer.mesh = PrimitiveMesh.createCuboid(engine, 1.2, 1.4, 1.0);
  const obstacleMaterial = new PBRMaterial(engine);
  obstacleMaterial.baseColor.set(0.32, 0.42, 0.56, 1);
  obstacleRenderer.setMaterial(obstacleMaterial);
  const boxCollider = obstacle.addComponent(ClothBoxCollider);
  boxCollider.size = new Vector3(1.2, 1.4, 1.0);

  const bannerEntity = root.createChild("BannerCloth");
  bannerEntity.transform.setPosition(2.3, 0.3, 0);
  bannerEntity.transform.setRotation(90, 0, 0);
  const bannerRenderer = bannerEntity.addComponent(MeshRenderer);
  bannerRenderer.mesh = PrimitiveMesh.createPlane(engine, 2.4, 2.4, { widthSegments: 20, depthSegments: 20 });
  const bannerMaterial = new PBRMaterial(engine);
  bannerMaterial.baseColor.set(0.84, 0.72, 0.52, 1);
  bannerMaterial.roughness = 0.75;
  bannerMaterial.renderFace = RenderFace.Double;
  bannerRenderer.setMaterial(bannerMaterial);

  const bannerCloth = bannerEntity.addComponent(Cloth);
  bannerCloth.windVelocity.set(0.4, 0, 1.0);
  bannerCloth.turbulence = 0.5;
  bannerCloth.colliders = [groundCollider, boxCollider];
  bannerCloth.setPins([
    { vertex: 0, weight: 0.5, target: arm },
    { vertex: 10, weight: 0.5, target: arm },
    { vertex: 20, weight: 0.5, target: arm }
  ]);

  engine.run();
}

main();
