import type { PhysXApi } from "./PhysXApi";
import { Quaternion, SystemInfo, Vector3 } from "@galacean/engine";
import {
  DynamicActorOptions,
  IBoxPhysicsShape,
  ICapsulePhysicsShape,
  IDynamicActor,
  IMeshPhysicsShape,
  IPhysics,
  IPhysicsActor,
  IPhysicsMaterialProperties,
  IPhysicsScene,
  IPhysicsShape,
  ISpherePhysicsShape,
  MeshColliderCookingFlag
} from "@galacean/engine-design";
import { PhysXRuntimeMode } from "./enum/PhysXRuntimeMode";
import { PhysXActor } from "./PhysXActor";
import { PhysXDynamicActor } from "./PhysXDynamicActor";
import { PhysXPhysicsMaterial } from "./PhysXPhysicsMaterial";
import { PhysXPhysicsScene } from "./PhysXPhysicsScene";
import { PhysXMeshShape } from "./shape/PhysXMeshShape";
import { PhysXShape } from "./shape/PhysXShape";

/**
 * PhysX object creation.
 */
export class PhysXPhysics implements IPhysics {
  /** @internal */
  _physX!: PhysXApi;

  private readonly _runtimeMode: PhysXRuntimeMode;
  private readonly _wasmSIMDModeUrl: string;
  private readonly _wasmModeUrl: string;
  private _initializePromise: Promise<void> | null;

  /**
   * Creates a PhysX backend.
   * @param runtimeMode - Runtime mode. `Auto` prefers WebAssembly SIMD when supported.
   * @param runtimeUrls - Manually specify the runtime URLs. Each override must load the PhysX build shipped with this
   * package version.
   */
  constructor(runtimeMode: PhysXRuntimeMode = PhysXRuntimeMode.Auto, runtimeUrls?: PhysXRuntimeUrls) {
    this._runtimeMode = runtimeMode;
    this._wasmSIMDModeUrl =
      runtimeUrls?.wasmSIMDModeUrl ??
      "https://mdn.alipayobjects.com/rms/afts/file/A*7awPSLrsUGQAAAAAQWAAAAgAehQnAQ/physx.release.simd.js";
    this._wasmModeUrl =
      runtimeUrls?.wasmModeUrl ??
      "https://mdn.alipayobjects.com/rms/afts/file/A*nKJZT4WKd-wAAAAAQWAAAAgAehQnAQ/physx.release.js";
  }

  /**
   * Loads the selected PhysX runtime and initializes the backend.
   * @returns A shared promise that rejects if the backend is destroyed during initialization.
   */
  initialize(): Promise<void> {
    if (this._initializePromise) return this._initializePromise;

    // Cache the promise before loading starts so a restart can invalidate this attempt.
    const attempt: Promise<void> = Promise.resolve()
      .then(() => this._initialize(attempt))
      .catch((error) => {
        if (this._initializePromise === attempt) this._initializePromise = null;
        throw error;
      });
    this._initializePromise = attempt;
    return attempt;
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
  createBoxShape(colliderId: number, halfExtents: Vector3, material: PhysXPhysicsMaterial): IBoxPhysicsShape {
    return new PhysXShape(
      this._physX,
      this._physX._pxCreateBox(colliderId, material._pxMaterial, halfExtents.x, halfExtents.y, halfExtents.z),
      colliderId
    );
  }

  /**
   * {@inheritDoc IPhysics.createSphereShape }
   */
  createSphereShape(colliderId: number, radius: number, material: PhysXPhysicsMaterial): ISpherePhysicsShape {
    return new PhysXShape(
      this._physX,
      this._physX._pxCreateSphere(colliderId, material._pxMaterial, radius),
      colliderId
    );
  }

  /**
   * {@inheritDoc IPhysics.createPlaneShape }
   */
  createPlaneShape(colliderId: number, material: PhysXPhysicsMaterial): IPhysicsShape {
    return new PhysXShape(this._physX, this._physX._pxCreatePlane(colliderId, material._pxMaterial), colliderId);
  }

  /**
   * {@inheritDoc IPhysics.createCapsuleShape }
   */
  createCapsuleShape(
    colliderId: number,
    radius: number,
    halfHeight: number,
    material: PhysXPhysicsMaterial
  ): ICapsulePhysicsShape {
    return new PhysXShape(
      this._physX,
      this._physX._pxCreateCapsule(colliderId, material._pxMaterial, radius, halfHeight),
      colliderId
    );
  }

  /**
   * {@inheritDoc IPhysics.createMeshShape }
   */
  createMeshShape(
    colliderId: number,
    positions: Vector3[],
    indices: Uint8Array | Uint16Array | Uint32Array | null,
    isConvex: boolean,
    material: PhysXPhysicsMaterial,
    cookingFlags: MeshColliderCookingFlag,
    scale: Vector3
  ): IMeshPhysicsShape | null {
    return PhysXMeshShape._create(this._physX, colliderId, positions, indices, isConvex, material, cookingFlags, scale);
  }

  private async _initialize(attempt: Promise<void>): Promise<void> {
    this._assertCurrentInitialization(attempt);
    const mode = this._runtimeMode;
    const simd =
      mode === PhysXRuntimeMode.WebAssemblySIMD ||
      (mode === PhysXRuntimeMode.Auto && SystemInfo._detectSIMDSupported());
    const scriptUrl = simd ? this._wasmSIMDModeUrl : this._wasmModeUrl;
    const host = globalThis as typeof globalThis & { PHYSX: PhysXFactory };
    const create = await new Promise<PhysXFactory>((resolve, reject) => {
      const script = document.createElement("script");
      script.async = true;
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

    this._assertCurrentInitialization(attempt);
    if (typeof create !== "function") throw new Error(`No PhysX factory was exported by ${scriptUrl}.`);
    const physX = await create();

    this._assertCurrentInitialization(attempt);
    if (typeof physX?._pxInitV1 !== "function") throw new Error("Incompatible PhysX runtime.");
    const result = physX._pxInitV1();
    if (!result) throw new Error("Failed to initialize the PhysX runtime.");
    if (result !== 0x50580001) throw new Error("Incompatible PhysX runtime.");
    this._physX = physX;
  }

  private _assertCurrentInitialization(attempt: Promise<void>): void {
    if (this._initializePromise !== attempt) throw new Error("PhysXPhysics was destroyed during initialization.");
  }
}

type PhysXFactory = () => Promise<PhysXApi>;

/**
 * Custom script URLs for the standard and SIMD PhysX runtimes.
 */
export interface PhysXRuntimeUrls {
  /** The URL of `PhysXRuntimeMode.WebAssembly` mode. */
  wasmModeUrl?: string;
  /** The URL of `PhysXRuntimeMode.WebAssemblySIMD` mode. */
  wasmSIMDModeUrl?: string;
}
