/**
 * @title PhysX Mesh Collider
 * @category Physics
 */
import {
  AmbientLight,
  AssetType,
  BoxCollider,
  Camera,
  Color,
  Entity,
  GLTFResource,
  MeshCollider,
  MeshRenderer,
  ModelMesh,
  PBRMaterial,
  PointLight,
  PrimitiveMesh,
  Rigidbody,
  Vector3,
  WebGLEngine
} from "@galacean/engine";
import { PhysXPhysics, PhysXRuntimeMode } from "@galacean/engine-physics-physx";
import { initScreenshot, updateForE2E } from "./.mockForE2E";

// Create a box that falls into the pot
function createFallingBox(
  engine: WebGLEngine,
  rootEntity: Entity,
  position: Vector3,
  size: Vector3,
  color: Color
): void {
  const entity = rootEntity.createChild("box");
  entity.transform.setPosition(position.x, position.y, position.z);

  // Visual
  const renderer = entity.addComponent(MeshRenderer);
  renderer.mesh = PrimitiveMesh.createCuboid(engine, size.x, size.y, size.z);
  const material = new PBRMaterial(engine);
  material.baseColor.copyFrom(color);
  material.roughness = 0.6;
  material.metallic = 0.2;
  renderer.setMaterial(material);

  // Physics - box collider with CCD to prevent tunneling
  entity.addComponent(BoxCollider).size = size;
  entity.addComponent(Rigidbody).useCCD = true;
}

const physics = new PhysXPhysics(PhysXRuntimeMode.WebAssemblySIMD);
WebGLEngine.create({ canvas: "canvas", physics }).then((engine) => {
  const scene = engine.sceneManager.activeScene;
  const rootEntity = scene.createRootEntity("root");

  scene.ambientLight.diffuseSolidColor.set(1, 1, 1, 1);
  scene.ambientLight.diffuseIntensity = 1.2;

  // Camera - positioned to see the pot from above-front angle
  const cameraEntity = rootEntity.createChild("camera");
  const camera = cameraEntity.addComponent(Camera);
  cameraEntity.transform.setPosition(0, 10, 10);
  cameraEntity.transform.lookAt(new Vector3(0, 0.07, 0));

  // Light
  const lightEntity = rootEntity.createChild("light");
  lightEntity.transform.setPosition(3, 5, 3);
  const pointLight = lightEntity.addComponent(PointLight);
  pointLight.color.set(43, 43, 43, 1);

  // Load pot model and environment
  Promise.all([
    engine.resourceManager.load<GLTFResource>({
      url: "https://mdn.alipayobjects.com/rms/afts/file/A*UZO7RaRQa2kAAAAAgDAAAAgAehQnAQ/pot.glb",
      type: AssetType.GLTF,
      params: { keepMeshData: true } // Required for MeshCollider.mesh
    }),
    engine.resourceManager.load<AmbientLight>({
      type: AssetType.AmbientLight,
      url: "https://mdn.alipayobjects.com/oasis_be/afts/file/A*eRJ8QKzf5zAAAAAAgBAAAAgAekp5AQ/ambient.ambLight"
    })
  ]).then(([gltf, ambientLight]) => {
    scene.ambientLight = ambientLight;

    // Add pot to scene
    const pot = gltf.instantiateSceneRoot();
    pot.name = "pot";
    rootEntity.addChild(pot);

    pot.transform.setPosition(0, 0, 0);

    // Add MeshCollider to each mesh's entity (not the root!)
    // This ensures collision mesh aligns with visual mesh in local space
    const renderers = pot.getComponentsIncludeChildren(MeshRenderer, []);

    // Calculate pot bounds for positioning objects
    let minY = Infinity,
      maxY = -Infinity,
      minX = Infinity,
      maxX = -Infinity;

    for (const renderer of renderers) {
      const mesh = renderer.mesh as ModelMesh;
      if (mesh) {
        const positions = mesh.getPositions();
        if (positions && positions.length > 0) {
          // Calculate bounds (in local space)
          for (const pos of positions) {
            minY = Math.min(minY, pos.y);
            maxY = Math.max(maxY, pos.y);
            minX = Math.min(minX, pos.x);
            maxX = Math.max(maxX, pos.x);
          }

          // Add collider to the RENDERER'S entity, not root
          const meshEntity = renderer.entity;
          // Scale 20 can expose penetration issues in non-SIMD mode
          meshEntity.transform.setScale(20, 20, 20);
          meshEntity.addComponent(MeshCollider).mesh = mesh;
        }
      }
    }

    const potWidth = maxX - minX;
    const potHeight = maxY - minY;
    // Use defaults if bounds are invalid (no mesh data found)
    const validBounds = isFinite(potWidth) && isFinite(potHeight) && potWidth > 0;
    const actualPotWidth = validBounds ? potWidth : 0.24;
    const actualMaxY = validBounds ? maxY : 0.05;

    const boxSize = actualPotWidth * 0.9;
    const dropHeight = actualMaxY + actualPotWidth * 2;
    createFallingBox(
      engine,
      rootEntity,
      new Vector3(0, dropHeight + 0.3, 0),
      new Vector3(boxSize, boxSize, boxSize),
      new Color(0.9, 0.5, 0.2, 1.0)
    );

    updateForE2E(engine, 80, 50);
    initScreenshot(engine, camera);
  });
});
