import type { PhysXApi } from "./PhysXApi";
import { Quaternion, SystemInfo, Vector3 } from "@galacean/engine";
import {
  DynamicActorOptions,
  IBoxShape,
  ICapsuleShape,
  IDynamicActor,
  IMeshShape,
  IPhysics,
  IPhysicsActor,
  IPhysicsMaterialProperties,
  IPhysicsScene,
  IPhysicsShape,
  ISphereShape,
  MeshColliderCookingFlag
} from "@galacean/engine-design";
import { PhysXRuntimeMode } from "./enum/PhysXRuntimeMode";
import { PhysXActor } from "./PhysXActor";
import { PhysXDynamicActor } from "./PhysXDynamicActor";
import { PhysXPhysicsMaterial } from "./PhysXPhysicsMaterial";
import { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXMesh, PhysXMeshShape } from "./shape/PhysXMeshShape";
import { PhysXShape } from "./shape/PhysXShape";

/**
 * PhysX object creation.
 */
export class PhysXPhysics implements IPhysics {
  /** @internal */
  _physX!: PhysXApi;

  private readonly _runtimeMode: PhysXRuntimeMode;
  private readonly _runtimeSource?: PhysXRuntimeUrls | PhysXRuntimeLoader;
  private _initializePromise: Promise<void> | null;

  /**
   * Creates a PhysX backend.
   * @param runtimeMode - Runtime mode. `Auto` prefers WebAssembly SIMD when supported. Ignored when `runtime` is a
   * custom loader function.
   * @param runtime - Overrides the packaged loaders with custom URLs or a custom loader function returning a PhysX
   * factory Promise. Use a module with a default factory in module Workers and Node.js. Each override must load the
   * PhysX build shipped with this package version. For deferred global bindings (such as mini-game subpackages), wrap
   * the call in an arrow function (`() => ...`).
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
   * Releases the runtime after its scenes and objects have been destroyed. Call initialize() to start it again.
   */
  destroy(): void {
    this._physX?._pxDestroy();
    this._physX = null!;
    this._initializePromise = null;
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsScene }
   */
  createPhysicsScene(): IPhysicsScene {
    return new PhysXPhysicsScene(this._physX);
  }

  /**
   * {@inheritDoc IPhysics.createStaticActor }
   */
  createStaticActor(position: Vector3, rotation: Quaternion): IPhysicsActor {
    return new PhysXActor(
      this._physX,
      this._physX._pxCreateStatic(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w)
    );
  }

  /**
   * {@inheritDoc IPhysics.createDynamicActor }
   */
  createDynamicActor(options: DynamicActorOptions): IDynamicActor {
    const {
      position,
      rotation,
      isKinematic,
      useCCD,
      linearVelocity,
      angularVelocity,
      mass,
      centerOfMass,
      inertiaTensor
    } = options;
    const actor = new PhysXDynamicActor(
      this._physX,
      this._physX._pxCreateDynamic(position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w)
    );
    // Set the motion mode before attaching kinematic-only triangle meshes.
    if (isKinematic || useCCD) actor.setMotionState(isKinematic, useCCD);
    if (options.linearDamping !== 0) actor.setLinearDamping(options.linearDamping);
    if (options.angularDamping !== 0.05) actor.setAngularDamping(options.angularDamping);
    if (linearVelocity) actor.setLinearVelocity(linearVelocity);
    if (angularVelocity) actor.setAngularVelocity(angularVelocity);
    if (mass !== 1 || centerOfMass || inertiaTensor) {
      actor.setMassProperties(mass === 1 ? undefined : mass, centerOfMass, inertiaTensor);
    }
    if (options.maxAngularVelocity !== 100) actor.setMaxAngularVelocity(options.maxAngularVelocity);
    actor.setMaxDepenetrationVelocity(options.maxDepenetrationVelocity);
    if (options.sleepThreshold !== 5e-3) actor.setSleepThreshold(options.sleepThreshold);
    if (options.solverIterations !== 4) actor.setSolverIterations(options.solverIterations);
    if (!options.useGravity) actor.setUseGravity(false);
    if (options.constraints) actor.setConstraints(options.constraints);
    return actor;
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsMaterial }
   */
  createPhysicsMaterial(properties: IPhysicsMaterialProperties): PhysXPhysicsMaterial {
    return new PhysXPhysicsMaterial(this._physX, properties);
  }

  /**
   * {@inheritDoc IPhysics.createBoxShape }
   */
  createBoxShape(uniqueID: number, halfExtents: Vector3, material: PhysXPhysicsMaterial): IBoxShape {
    return new PhysXShape(
      this._physX,
      this._physX._pxCreateBox(uniqueID, material._pxMaterial, halfExtents.x, halfExtents.y, halfExtents.z),
      uniqueID
    );
  }

  /**
   * {@inheritDoc IPhysics.createSphereShape }
   */
  createSphereShape(uniqueID: number, radius: number, material: PhysXPhysicsMaterial): ISphereShape {
    return new PhysXShape(this._physX, this._physX._pxCreateSphere(uniqueID, material._pxMaterial, radius), uniqueID);
  }

  /**
   * {@inheritDoc IPhysics.createPlaneShape }
   */
  createPlaneShape(uniqueID: number, material: PhysXPhysicsMaterial): IPhysicsShape {
    return new PhysXShape(this._physX, this._physX._pxCreatePlane(uniqueID, material._pxMaterial), uniqueID);
  }

  /**
   * {@inheritDoc IPhysics.createCapsuleShape }
   */
  createCapsuleShape(
    uniqueID: number,
    radius: number,
    halfHeight: number,
    material: PhysXPhysicsMaterial
  ): ICapsuleShape {
    return new PhysXShape(
      this._physX,
      this._physX._pxCreateCapsule(uniqueID, material._pxMaterial, radius, halfHeight),
      uniqueID
    );
  }

  /**
   * {@inheritDoc IPhysics.createPhysicsMesh }
   */
  createPhysicsMesh(
    positions: Float32Array,
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    cookingFlags: MeshColliderCookingFlag
  ): PhysXMesh | null {
    return PhysXMesh._cook(this._physX, positions, indices, isConvex, cookingFlags);
  }

  /**
   * {@inheritDoc IPhysics.createMeshShape }
   */
  createMeshShape(uniqueID: number, mesh: PhysXMesh, material: PhysXPhysicsMaterial, scale: Vector3): IMeshShape {
    return PhysXMeshShape._create(this._physX, uniqueID, mesh, material, scale);
  }

  private async _initialize(): Promise<void> {
    const source = this._runtimeSource;
    let physX: PhysXApi;
    if (typeof source === "function") {
      physX = await source();
    } else {
      const mode = this._runtimeMode;
      const simd =
        mode === PhysXRuntimeMode.WebAssemblySIMD ||
        (mode === PhysXRuntimeMode.Auto && SystemInfo._detectSIMDSupported());
      physX = await this._loadRuntime(simd);
    }
    if (typeof physX?._pxInitV1 !== "function") throw new Error("Incompatible PhysX runtime.");
    const result = physX._pxInitV1();
    if (!result) throw new Error("Failed to initialize the PhysX runtime.");
    if (result !== 0x50580001) throw new Error("Incompatible PhysX runtime.");
    this._physX = physX;
  }

  private async _loadRuntime(simd: boolean): Promise<PhysXApi> {
    const source = this._runtimeSource as PhysXRuntimeUrls | undefined;
    const host = globalThis as typeof globalThis & {
      PHYSX: PhysXFactory;
      importScripts?: (...urls: string[]) => void;
    };
    const hasDocument = typeof document !== "undefined";
    const useModule = !hasDocument && !isClassicWorker(host);
    const override = simd ? source?.wasmSIMDModeUrl : source?.wasmModeUrl;
    const [scriptUrl, wasmUrl] = override
      ? ([override, undefined] as const)
      : (capturedRuntimeUrls?.[simd ? 1 : 0] ?? getPackagedRuntimeUrls(simd, useModule));
    let create: PhysXFactory;
    let locateFile: ((file: string) => string) | undefined = wasmUrl ? () => wasmUrl : undefined;
    if (useModule) {
      create = (await import(/* @vite-ignore */ scriptUrl)).default;
    } else if (!hasDocument) {
      const runtimeUrl = new URL(scriptUrl, location.href).href;
      host.importScripts!(runtimeUrl);
      create = host.PHYSX;
      locateFile ??= (file: string) => new URL(file, runtimeUrl).href;
    } else {
      create = await new Promise<PhysXFactory>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = scriptUrl;
        script.onload = () => {
          script.remove();
          resolve(host.PHYSX);
        };
        script.onerror = () => {
          script.remove();
          reject(new Error(`Failed to load PhysX runtime: ${scriptUrl}`));
        };
        document.head.appendChild(script);
      });
    }
    if (typeof create !== "function") throw new Error(`No PhysX factory was exported by ${scriptUrl}.`);
    return create(locateFile ? { locateFile } : undefined);
  }
}

// A classic script's URL is available only while its module is evaluating.
const capturedRuntimeUrls =
  typeof document !== "undefined" && document.currentScript?.getAttribute("src")
    ? [getPackagedRuntimeUrls(false), getPackagedRuntimeUrls(true)]
    : undefined;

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

function getPackagedRuntimeUrls(simd: boolean, useModule = false): [script: string, wasm: string] {
  return simd
    ? [
        useModule
          ? new URL("../libs/physx.release.simd.mjs", import.meta.url).href
          : new URL("../libs/physx.release.simd.js", import.meta.url).href,
        new URL("../libs/physx.release.simd.wasm", import.meta.url).href
      ]
    : [
        useModule
          ? new URL("../libs/physx.release.mjs", import.meta.url).href
          : new URL("../libs/physx.release.js", import.meta.url).href,
        new URL("../libs/physx.release.wasm", import.meta.url).href
      ];
}

type PhysXFactory = (options?: { locateFile: (file: string) => string }) => Promise<PhysXApi>;

/**
 * Custom loader returning a Promise that resolves to an instantiated PhysX module.
 * @remarks
 * Invoked with zero arguments inside `initialize()`. Compatible with Emscripten factories (`PHYSX`) and wrappers
 * configuring `instantiateWasm`, `wasmBinary`, or `locateFile`. Prefer `() => ...` when the factory is attached
 * lazily (for example after loading a mini-game subpackage).
 */
export type PhysXRuntimeLoader = () => Promise<any>;

/**
 * Custom script URLs for the standard and SIMD PhysX runtimes.
 */
export interface PhysXRuntimeUrls {
  /** The URL of `PhysXRuntimeMode.WebAssembly` mode. */
  wasmModeUrl?: string;
  /** The URL of `PhysXRuntimeMode.WebAssemblySIMD` mode. */
  wasmSIMDModeUrl?: string;
}
