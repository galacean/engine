import { DisorderedArray, Scene } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import { ClothRuntime } from "./ClothRuntime";
import type { ClothSession } from "./ClothSession";

export interface ClothStepOwner {
  readonly interCollisionFilter: ((other: Cloth) => boolean) | null;
  _onPreRenderUpdate(deltaTime: number): void;
}

const sceneCloths = new WeakMap<Scene, SceneCloths>();

/** Coordinates per-frame cloth updates and post-step inter-cloth collision passes within a Scene. */
export class SceneCloths {
  readonly members = new DisorderedArray<ClothStepOwner>();
  private readonly _interSessions: ClothSession[] = [];
  private readonly _interDistances: number[] = [];
  private readonly _interStiffnesses: number[] = [];
  private readonly _interGroups: number[] = [];
  private readonly _interDirty: boolean[] = [];
  private readonly _visit = (owner: ClothStepOwner) => owner._onPreRenderUpdate(this._dt);
  private _interCount = 0;
  private _dt = 0;

  constructor(private readonly _scene: Scene) {}

  remove(owner: ClothStepOwner): void {
    this.members.delete(owner);
    if (!this.members.length) this._unregister();
  }

  _onPreRenderUpdate(dt: number): void {
    this._dt = dt;
    this._interCount = 0;
    try {
      this.members.forEach(this._visit);
    } finally {
      this._solveInterCollision();
      if (!this.members.length) this._unregister();
    }
  }

  submitInterCollision(session: ClothSession, distance: number, stiffness: number, group: number): void {
    const idx = this._interCount++;
    this._interSessions[idx] = session;
    this._interDistances[idx] = distance;
    this._interStiffnesses[idx] = stiffness;
    this._interGroups[idx] = group;
    this._interDirty[idx] = false;
  }

  private _solveInterCollision(): void {
    const n = this._interCount;
    this._interCount = 0;
    if (!n) return;
    const sessions = this._interSessions;
    try {
      if (n < 2) return;
      const api = ClothRuntime._api;
      const distances = this._interDistances;
      const stiffnesses = this._interStiffnesses;
      const groups = this._interGroups;
      const dirty = this._interDirty;
      for (let i = 0; i < n - 1; i++) {
        const a = sessions[i];
        const aMin = a.bounds.min;
        const aMax = a.bounds.max;
        const groupA = groups[i];
        const distA = distances[i];
        const stiffA = stiffnesses[i];
        for (let j = i + 1; j < n; j++) {
          if (groupA !== groups[j]) continue;
          const d = 0.5 * (distA + distances[j]);
          const s = Math.min(stiffA, stiffnesses[j]);
          if (!(d > 0) || !(s > 0)) continue;
          const b = sessions[j];
          const fA = a.owner.interCollisionFilter;
          const fB = b.owner.interCollisionFilter;
          if ((fA && !fA(b.owner as Cloth)) || (fB && !fB(a.owner as Cloth))) continue;
          const bMin = b.bounds.min;
          const bMax = b.bounds.max;
          if (
            aMax.x + d < bMin.x ||
            bMax.x + d < aMin.x ||
            aMax.y + d < bMin.y ||
            bMax.y + d < aMin.y ||
            aMax.z + d < bMin.z ||
            bMax.z + d < aMin.z
          ) {
            continue;
          }
          if (api.cloth_inter_collide(a.memory.handle, b.memory.handle, d, s) !== 0) {
            dirty[i] = true;
            dirty[j] = true;
          }
        }
      }
      for (let i = 0; i < n; i++) {
        if (dirty[i]) sessions[i].publish();
      }
    } finally {
      for (let i = 0; i < n; i++) sessions[i] = null!;
    }
  }

  private _unregister(): void {
    this._scene._componentsManager._removePreRenderUpdate(this);
    sceneCloths.delete(this._scene);
  }
}

export function registerSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  let members = sceneCloths.get(scene);
  if (!members) {
    members = new SceneCloths(scene);
    sceneCloths.set(scene, members);
    scene._componentsManager._addPreRenderUpdate(members);
  }
  members.members.add(owner);
}

export function unregisterSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  sceneCloths.get(scene)!.remove(owner);
}

export function submitSceneInterCollision(
  scene: Scene,
  session: ClothSession,
  distance: number,
  stiffness: number,
  group: number
): void {
  const members = sceneCloths.get(scene);
  if (members?.members.isLopping) members.submitInterCollision(session, distance, stiffness, group);
}
