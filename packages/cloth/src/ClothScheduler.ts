import { DisorderedArray, Scene } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import { ClothRuntime } from "./ClothRuntime";
import { ClothSession, publishSession } from "./ClothSession";

export interface ClothStepOwner {
  readonly interCollisionFilter: ((other: Cloth) => boolean) | null;
  _onPreRenderUpdate(deltaTime: number): void;
}

interface SceneClothGroup {
  readonly members: DisorderedArray<ClothStepOwner>;
  _interCount: number;
  _onPreRenderUpdate(dt: number): void;
  submitInterCollision(session: ClothSession, distance: number, stiffness: number, group: number): void;
  remove(owner: ClothStepOwner): void;
}

const sceneCloths = new WeakMap<Scene, SceneClothGroup>();

function createSceneClothGroup(scene: Scene): SceneClothGroup {
  const members = new DisorderedArray<ClothStepOwner>();
  const interSessions: ClothSession[] = [];
  const interDistances: number[] = [];
  const interStiffnesses: number[] = [];
  const interGroups: number[] = [];
  const interDirty: boolean[] = [];
  let curDt = 0;
  const visit = (owner: ClothStepOwner) => owner._onPreRenderUpdate(curDt);

  const group: SceneClothGroup = {
    members,
    _interCount: 0,
    remove(owner: ClothStepOwner) {
      members.delete(owner);
      if (!members.length) {
        scene._componentsManager._removePreRenderUpdate(group);
        sceneCloths.delete(scene);
      }
    },
    submitInterCollision(session: ClothSession, distance: number, stiffness: number, grp: number) {
      const idx = group._interCount++;
      interSessions[idx] = session;
      interDistances[idx] = distance;
      interStiffnesses[idx] = stiffness;
      interGroups[idx] = grp;
      interDirty[idx] = false;
    },
    _onPreRenderUpdate(dt: number) {
      curDt = dt;
      group._interCount = 0;
      try {
        members.forEach(visit);
      } finally {
        const n = group._interCount;
        group._interCount = 0;
        if (n) {
          try {
            if (n >= 2) {
              const api = ClothRuntime._api;
              for (let i = 0; i < n - 1; i++) {
                const a = interSessions[i];
                if (a.released) continue;
                const aMin = a.bounds.min,
                  aMax = a.bounds.max,
                  groupA = interGroups[i],
                  distA = interDistances[i],
                  stiffA = interStiffnesses[i];
                for (let j = i + 1; j < n; j++) {
                  const b = interSessions[j];
                  if (b.released || groupA !== interGroups[j]) continue;
                  const d = 0.5 * (distA + interDistances[j]),
                    s = Math.min(stiffA, interStiffnesses[j]);
                  if (!(d > 0 && s > 0)) continue;
                  const fA = a.owner.interCollisionFilter,
                    fB = b.owner.interCollisionFilter;
                  if (fA && !fA(b.owner)) continue;
                  if (a.released) break;
                  if (b.released) continue;
                  if (fB && !fB(a.owner)) continue;
                  if (a.released) break;
                  if (b.released) continue;
                  const bMin = b.bounds.min,
                    bMax = b.bounds.max;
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
                  if (api.cloth_inter_collide(a.memory.handle, b.memory.handle, d, s) !== 0)
                    interDirty[i] = interDirty[j] = true;
                }
              }
              for (let i = 0; i < n; i++)
                if (interDirty[i] && !interSessions[i].released) publishSession(interSessions[i]);
            }
          } finally {
            for (let i = 0; i < n; i++) interSessions[i] = null!;
          }
        }
      }
    }
  };
  return group;
}

export function registerSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  let group = sceneCloths.get(scene);
  if (!group) {
    sceneCloths.set(scene, (group = createSceneClothGroup(scene)));
    scene._componentsManager._addPreRenderUpdate(group);
  }
  group.members.add(owner);
}

export function unregisterSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  sceneCloths.get(scene)!.remove(owner);
}

export function submitSceneInterCollision(
  scene: Scene,
  session: ClothSession,
  distance: number,
  stiffness: number,
  groupId: number
): void {
  const group = sceneCloths.get(scene);
  if (group?.members.isLopping) group.submitInterCollision(session, distance, stiffness, groupId);
}
