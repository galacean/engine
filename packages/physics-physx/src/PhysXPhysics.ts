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

import { loadWasmModule } from "./wasmLoader";

/**
 * PhysX object creation.
 */

export class PhysXPhysics implements IPhysics {
  private static _defaultRuntimeLoader: PhysXRuntimeLoader | null = null;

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
   * @param runtime - Overrides the packaged runtime assets with custom URLs or a custom loader function returning a
   * PhysX module Promise. Prefer `() => ...` when a platform binding is attached lazily (such as mini-game subpackages).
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
    this._init(await this._loadRuntime(simd), simd);
  }

  private async _loadRuntime(simd: boolean): Promise<any> {
    const source = this._runtimeSource as PhysXRuntimeUrls | undefined;
    const host = globalThis as { importScripts?: (...urls: string[]) => void };
    const useClassic = isClassicScript || (typeof document === "undefined" && isClassicWorker(host));
    const glueUrl =
      source?.glueUrl ?? (useClassic ? capturedClassicUrls?.[0] : undefined) ?? getPackagedGlueUrl(useClassic);
    const wasmOverride = simd ? source?.wasmSIMDModeUrl : source?.wasmModeUrl;
    const wasmUrl =
      wasmOverride ?? (useClassic ? capturedClassicUrls?.[simd ? 2 : 1] : undefined) ?? getPackagedWasmUrl(simd);

    const [create, wasmModule] = await Promise.all([loadPhysXGlue(glueUrl, useClassic), loadWasmModule(wasmUrl)]);
    return new Promise<any>((resolve, reject) => {
      create({
        instantiateWasm(imports, receiveInstance) {
          WebAssembly.instantiate(wasmModule, imports).then((instance) => {
            receiveInstance(instance, wasmModule);
          }, reject);
          return {};
        }
      }).then(resolve, reject);
    });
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

// A classic script's document.currentScript is non-null only while evaluating; ES modules always see null.
const isClassicScript = typeof document !== "undefined" && document.currentScript !== null;
const capturedClassicUrls =
  isClassicScript && document.currentScript?.getAttribute("src")
    ? ([getPackagedGlueUrl(true), getPackagedWasmUrl(false), getPackagedWasmUrl(true)] as const)
    : undefined;

const glueFactoryCache = new Map<string, Promise<PhysXFactory>>();

function isClassicWorker(host: { importScripts?: (...urls: string[]) => void }): boolean {
  if (!host.importScripts) return false;
  try {
    // Module Workers expose importScripts but reject even an empty call.
    host.importScripts();
    return true;
  } catch {
    return false;
  }
}

function getPackagedGlueUrl(useClassic: boolean): string {
  return useClassic
    ? new URL("../libs/physx.release.js", import.meta.url).href
    : new URL("../libs/physx.release.mjs", import.meta.url).href;
}

function getPackagedWasmUrl(simd: boolean): string {
  return simd
    ? new URL("../libs/physx.release.simd.wasm", import.meta.url).href
    : new URL("../libs/physx.release.wasm", import.meta.url).href;
}

function loadPhysXGlue(url: string, useClassic: boolean): Promise<PhysXFactory> {
  let cached = glueFactoryCache.get(url);
  if (!cached) {
    cached = (useClassic ? loadClassicGlue(url) : loadModuleGlue(url)).catch((error) => {
      glueFactoryCache.delete(url);
      throw error;
    });
    glueFactoryCache.set(url, cached);
  }
  return cached;
}

async function loadModuleGlue(url: string): Promise<PhysXFactory> {
  const mod = await import(/* @vite-ignore */ url);
  const create = mod?.default;
  if (typeof create !== "function") {
    throw new Error(`No PhysX factory was exported by ${url}.`);
  }
  return create;
}

function loadClassicGlue(url: string): Promise<PhysXFactory> {
  const host = globalThis as { PHYSX?: PhysXFactory; importScripts?: (...urls: string[]) => void };
  if (typeof document === "undefined") {
    const resolved = new URL(url, location.href).href;
    host.importScripts!(resolved);
    const create = host.PHYSX;
    if (typeof create !== "function") {
      return Promise.reject(new Error(`No PhysX factory was exported by ${resolved}.`));
    }
    Reflect.deleteProperty(host, "PHYSX");
    return Promise.resolve(create);
  }
  return new Promise<PhysXFactory>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => {
      script.remove();
      const create = host.PHYSX;
      if (typeof create !== "function") {
        reject(new Error(`No PhysX factory was exported by ${url}.`));
        return;
      }
      Reflect.deleteProperty(host, "PHYSX");
      resolve(create);
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(`Failed to load PhysX runtime: ${url}`));
    };
    document.head.appendChild(script);
  });
}

type PhysXFactory = (options: {
  instantiateWasm: (
    imports: WebAssembly.Imports,
    receiveInstance: (instance: WebAssembly.Instance, module?: WebAssembly.Module) => void
  ) => Record<string, never>;
}) => Promise<any>;

/**
 * Custom loader returning a Promise that resolves to an instantiated PhysX module.
 * @remarks
 * Invoked with zero arguments inside `initialize()`. Compatible with Emscripten factories (`PHYSX`) and wrappers
 * configuring `instantiateWasm`, `wasmBinary`, or `locateFile`. Prefer `() => ...` when a platform binding is
 * attached lazily (for example after loading a mini-game subpackage).
 */
export type PhysXRuntimeLoader = () => Promise<any>;

/**
 * Custom runtime asset URLs for the standard and SIMD PhysX runtimes.
 */
export interface PhysXRuntimeUrls {
  /** The `.wasm` URL of `PhysXRuntimeMode.WebAssembly` mode. */
  wasmModeUrl?: string;
  /** The `.wasm` URL of `PhysXRuntimeMode.WebAssemblySIMD` mode. */
  wasmSIMDModeUrl?: string;
  /** Custom URL for the shared PhysX JavaScript glue (`physx.release.mjs` in ESM/Node/Module Worker, `physx.release.js` in classic UMD/Worker). */
  glueUrl?: string;
}
