import { Quaternion, SystemInfo, Vector3 } from "@galacean/engine";
import {
  IBoxColliderShape,
  ICapsuleColliderShape,
  ICharacterController,
  IDynamicCollider,
  IFixedJoint,
  IHingeJoint,
  IMeshColliderShape,
  IPhysics,
  IPhysicsManager,
  IPhysicsMaterialProperties,
  IPhysicsScene,
  IPlaneColliderShape,
  ISphereColliderShape,
  ISpringJoint,
  IStaticCollider
} from "@galacean/engine-design";
import { PhysXCharacterController } from "./PhysXCharacterController";
import { PhysXCollider } from "./PhysXCollider";
import { PhysXDynamicCollider } from "./PhysXDynamicCollider";
import { PhysXPhysicsManager } from "./PhysXPhysicsManager";
import { PhysXPhysicsMaterial } from "./PhysXPhysicsMaterial";
import { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXStaticCollider } from "./PhysXStaticCollider";
import { PhysXRuntimeMode } from "./enum/PhysXRuntimeMode";
import { PhysXFixedJoint } from "./joint/PhysXFixedJoint";
import { PhysXHingeJoint } from "./joint/PhysXHingeJoint";
import { PhysXSpringJoint } from "./joint/PhysXSpringJoint";
import { PhysXBoxColliderShape } from "./shape/PhysXBoxColliderShape";
import { PhysXCapsuleColliderShape } from "./shape/PhysXCapsuleColliderShape";
import { PhysXMeshColliderShape } from "./shape/PhysXMeshColliderShape";
import { PhysXPlaneColliderShape } from "./shape/PhysXPlaneColliderShape";
import { PhysXSphereColliderShape } from "./shape/PhysXSphereColliderShape";

import createPhysX from "../libs/physx.release.js";
import { loadWasmModule } from "./wasmLoader";

/**
 * PhysX object creation.
 */

export class PhysXPhysics implements IPhysics {
  private static _defaultRuntimeLoader: PhysXRuntimeLoader | null = null;

  /**
   * Instantiates the packaged PhysX JavaScript glue with a custom WebAssembly instantiator.
   * @param instantiateWasm - Instantiator such as `WXWebAssembly.instantiate` or `WebAssembly.instantiate(module, imports)`
   * @returns Promise resolving to the instantiated PhysX module
   */
  static createRuntime(instantiateWasm: PhysXWasmInstantiator): Promise<any> {
    return new Promise<any>((resolve, reject) => {
      (createPhysX as PhysXFactory)({
        instantiateWasm(imports, receiveInstance) {
          Promise.resolve()
            .then(() => instantiateWasm(imports))
            .then((result) => {
              const instance = "instance" in result ? result.instance : result;
              const module = "module" in result ? result.module : undefined;
              receiveInstance(instance, module);
            }, reject);
          return {};
        }
      }).then(resolve, reject);
    });
  }

  /**
   * Registers or clears the default runtime loader used when `new PhysXPhysics()` omits the `runtime` argument.
   * @param loader - Custom runtime loader, or `null` to restore the packaged WebAssembly loader
   */
  static setDefaultRuntimeLoader(loader: PhysXRuntimeLoader | null): void {
    PhysXPhysics._defaultRuntimeLoader = loader;
  }
  /** @internal PhysX wasm object */
  _physX: any;
  /** @internal PhysX Foundation SDK singleton class */
  _pxFoundation: any;
  /** @internal PhysX physics object */
  _pxPhysics: any;
  /** @internal PhysX cooking object for mesh colliders */
  _pxCooking: any;
  /** @internal PhysX cooking params */
  _pxCookingParams: any;

  private readonly _runtimeMode: PhysXRuntimeMode;
  private readonly _runtimeSource?: PhysXRuntimeUrls | PhysXRuntimeLoader;
  private _initializePromise: Promise<void> | null = null;
  private _defaultErrorCallback: any;
  private _allocator: any;

  /**
   * Creates a PhysX backend.
   * @param runtimeMode - Runtime mode. `Auto` prefers WebAssembly SIMD when supported. When a custom
   * loader function is active, pass `PhysXRuntimeMode.WebAssemblySIMD` if that loader returns the SIMD build.
   * @param runtime - Overrides the packaged `.wasm` binaries with custom WebAssembly URLs or a custom loader function
   * returning a PhysX module Promise. Prefer `() => ...` when a platform binding is attached lazily, or pair
   * `PhysXPhysics.createRuntime()` with a custom WebAssembly instantiator.
   */
  constructor(runtimeMode: PhysXRuntimeMode = PhysXRuntimeMode.Auto, runtime?: PhysXRuntimeUrls | PhysXRuntimeLoader) {
    this._runtimeMode = runtimeMode;
    this._runtimeSource = runtime;
  }

  /**
   * Loads the selected PhysX runtime and initializes the backend.
   */
  initialize(): Promise<void> {
    return (this._initializePromise ??= this._initialize().catch((error) => {
      this._initializePromise = null;
      throw error;
    }));
  }

  /**
   * Destroy PhysXPhysics.
   */
  destroy(): void {
    this._pxCooking.release();
    this._pxCookingParams.delete();
    this._physX.PxCloseExtensions();
    this._pxPhysics.release();
    this._pxFoundation.release();
    this._defaultErrorCallback.delete();
    this._allocator.delete();
    this._initializePromise = null;
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsManager }
   */
  createPhysicsManager(): IPhysicsManager {
    return new PhysXPhysicsManager();
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsScene }
   */
  createPhysicsScene(physicsManager: PhysXPhysicsManager): IPhysicsScene {
    const scene = new PhysXPhysicsScene(this, physicsManager);
    return scene;
  }

  /**
   * {@inheritDoc IPhysics.createStaticCollider }
   */
  createStaticCollider(position: Vector3, rotation: Quaternion): IStaticCollider {
    return new PhysXStaticCollider(this, position, rotation);
  }

  /**
   * {@inheritDoc IPhysics.createDynamicCollider }
   */
  createDynamicCollider(position: Vector3, rotation: Quaternion): IDynamicCollider {
    return new PhysXDynamicCollider(this, position, rotation);
  }

  /**
   * {@inheritDoc IPhysics.createCharacterController }
   */
  createCharacterController(): ICharacterController {
    return new PhysXCharacterController(this);
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsMaterial }
   */
  createPhysicsMaterial(properties: IPhysicsMaterialProperties): PhysXPhysicsMaterial {
    return new PhysXPhysicsMaterial(this, properties);
  }

  /**
   * {@inheritDoc IPhysics.createBoxColliderShape }
   */
  createBoxColliderShape(uniqueID: number, size: Vector3, material: PhysXPhysicsMaterial): IBoxColliderShape {
    return new PhysXBoxColliderShape(this, uniqueID, size, material);
  }

  /**
   * {@inheritDoc IPhysics.createSphereColliderShape }
   */
  createSphereColliderShape(uniqueID: number, radius: number, material: PhysXPhysicsMaterial): ISphereColliderShape {
    return new PhysXSphereColliderShape(this, uniqueID, radius, material);
  }

  /**
   * {@inheritDoc IPhysics.createPlaneColliderShape }
   */
  createPlaneColliderShape(uniqueID: number, material: PhysXPhysicsMaterial): IPlaneColliderShape {
    return new PhysXPlaneColliderShape(this, uniqueID, material);
  }

  /**
   * {@inheritDoc IPhysics.createCapsuleColliderShape }
   */
  createCapsuleColliderShape(
    uniqueID: number,
    radius: number,
    height: number,
    material: PhysXPhysicsMaterial
  ): ICapsuleColliderShape {
    return new PhysXCapsuleColliderShape(this, uniqueID, radius, height, material);
  }

  /**
   * {@inheritDoc IPhysics.createMeshColliderShape }
   */
  createMeshColliderShape(
    uniqueID: number,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    material: PhysXPhysicsMaterial,
    cookingFlags: number,
    worldScale: Vector3
  ): IMeshColliderShape | null {
    const shape = new PhysXMeshColliderShape(
      this,
      uniqueID,
      positions,
      indices,
      isConvex,
      material,
      cookingFlags,
      worldScale
    );
    return shape._pxShape ? shape : null;
  }

  /**
   * {@inheritDoc IPhysics.createFixedJoint }
   */
  createFixedJoint(collider: PhysXCollider): IFixedJoint {
    return new PhysXFixedJoint(this, collider);
  }

  /**
   * {@inheritDoc IPhysics.createHingeJoint }
   */
  createHingeJoint(collider: PhysXCollider): IHingeJoint {
    return new PhysXHingeJoint(this, collider);
  }

  /**
   * {@inheritDoc IPhysics.createSpringJoint }
   */
  createSpringJoint(collider: PhysXCollider): ISpringJoint {
    return new PhysXSpringJoint(this, collider);
  }

  /**
   * {@inheritDoc IPhysics.getColliderLayerCollision }
   */
  getColliderLayerCollision(layer1: number, layer2: number): boolean {
    return this._physX.getGroupCollisionFlag(layer1, layer2);
  }

  /**
   * {@inheritDoc IPhysics.setColliderLayerCollision }
   */
  setColliderLayerCollision(layer1: number, layer2: number, isCollide: boolean): void {
    this._physX.setGroupCollisionFlag(layer1, layer2, isCollide);
  }

  private async _initialize(): Promise<void> {
    const source = this._runtimeSource ?? PhysXPhysics._defaultRuntimeLoader;
    if (typeof source === "function") {
      this._init(await source(), this._runtimeMode === PhysXRuntimeMode.WebAssemblySIMD);
      return;
    }
    const mode = this._runtimeMode;
    const simd =
      mode === PhysXRuntimeMode.WebAssemblySIMD ||
      (mode === PhysXRuntimeMode.Auto && SystemInfo._detectSIMDSupported());
    const override = simd ? source?.wasmSIMDModeUrl : source?.wasmModeUrl;
    const wasmUrl = override ?? capturedWasmUrls?.[simd ? 1 : 0] ?? getPackagedWasmUrl(simd);
    const wasmModule = await loadWasmModule(wasmUrl);
    this._init(await PhysXPhysics.createRuntime((imports) => WebAssembly.instantiate(wasmModule, imports)), simd);
  }

  private _init(physX: any, simd: boolean): void {
    const version = physX.PX_PHYSICS_VERSION;
    const defaultErrorCallback = new physX.PxDefaultErrorCallback();
    const allocator = new physX.PxDefaultAllocator();
    const pxFoundation = physX.PxCreateFoundation(version, allocator, defaultErrorCallback);
    const tolerancesScale = new physX.PxTolerancesScale();
    const pxPhysics = physX.PxCreatePhysics(version, pxFoundation, tolerancesScale, false, null);

    physX.PxInitExtensions(pxPhysics, null);

    // Initialize cooking for mesh colliders
    const cookingParams = new physX.PxCookingParams(tolerancesScale);
    // PxPhysics and PxCookingParams copy the scale
    tolerancesScale.delete();
    physX.setCookingMeshPreprocessParams(cookingParams, 1); // eWELD_VERTICES
    cookingParams.meshWeldTolerance = 0.001;
    // BVH34 midphase requires SSE2; SIMD WASM provides SSE2 via WASM SIMD
    if (simd) {
      physX.setCookingMidphaseType(cookingParams, 1); // eBVH34
    }
    const pxCooking = physX.PxCreateCooking(version, pxFoundation, cookingParams);

    this._physX = physX;
    this._pxFoundation = pxFoundation;
    this._pxPhysics = pxPhysics;
    this._pxCooking = pxCooking;
    this._pxCookingParams = cookingParams;
    this._defaultErrorCallback = defaultErrorCallback;
    this._allocator = allocator;
  }
}

// A classic script's URL is available only while its module is evaluating.
const capturedWasmUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? ([getPackagedWasmUrl(false), getPackagedWasmUrl(true)] as const)
    : undefined;

function getPackagedWasmUrl(simd: boolean): string {
  return simd
    ? new URL("../libs/physx.release.simd.wasm", import.meta.url).href
    : new URL("../libs/physx.release.wasm", import.meta.url).href;
}

type PhysXFactory = (options: {
  instantiateWasm: (
    imports: WebAssembly.Imports,
    receiveInstance: (instance: WebAssembly.Instance, module?: WebAssembly.Module) => void
  ) => Record<string, never>;
}) => Promise<any>;

/**
 * Custom WebAssembly instantiator passed to `PhysXPhysics.createRuntime()`.
 */
export type PhysXWasmInstantiator = (
  imports: WebAssembly.Imports
) => Promise<WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource>;

/**
 * Custom loader returning a Promise that resolves to an instantiated PhysX module.
 * @remarks
 * Invoked with zero arguments inside `initialize()`. Compatible with `PhysXPhysics.createRuntime()`, custom
 * Emscripten factories, and deferred mini-game subpackage loaders (`() => ...`).
 */
export type PhysXRuntimeLoader = () => Promise<any>;

/**
 * Custom WebAssembly binary URLs for the standard and SIMD PhysX runtimes.
 */
export interface PhysXRuntimeUrls {
  /** The `.wasm` URL of `PhysXRuntimeMode.WebAssembly` mode. */
  wasmModeUrl?: string;
  /** The `.wasm` URL of `PhysXRuntimeMode.WebAssemblySIMD` mode. */
  wasmSIMDModeUrl?: string;
}
