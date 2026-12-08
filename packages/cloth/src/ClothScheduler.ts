import { DisorderedArray, Scene } from "@galacean/engine";
import type { Cloth } from "./Cloth";
import { ClothRuntime } from "./ClothRuntime";
import { ClothSession, publishSession } from "./ClothSession";

export interface ClothStepOwner {
  readonly interCollisionFilter: ((other: Cloth) => boolean) | null;
  _onPreRenderUpdate(deltaTime: number): void;
}
interface InterSlot {
  session: ClothSession | null;
  distance: number;
  stiffness: number;
  group: number;
  dirty: boolean;
}
interface SceneClothGroup {
  readonly members: DisorderedArray<ClothStepOwner>;
  _onPreRenderUpdate(dt: number): void;
  submit(session: ClothSession, distance: number, stiffness: number, group: number): void;
  remove(owner: ClothStepOwner): void;
}

const sceneCloths = new WeakMap<Scene, SceneClothGroup>();

function solveInter(slots: InterSlot[], n: number): void {
  const api = ClothRuntime._api;
  for (let i = 0; i < n - 1; i++) {
    const slotA = slots[i];
    const a = slotA.session!;
    if (a.released) continue;
    const { min: aMin, max: aMax } = a.bounds;
    for (let j = i + 1; j < n; j++) {
      const slotB = slots[j];
      const b = slotB.session!;
      if (b.released || slotA.group !== slotB.group) continue;
      const distance = 0.5 * (slotA.distance + slotB.distance);
      const stiffness = Math.min(slotA.stiffness, slotB.stiffness);
      if (!(distance > 0 && stiffness > 0)) continue;
      const fA = a.owner.interCollisionFilter;
      const fB = b.owner.interCollisionFilter;
      if (fA && !fA(b.owner)) continue;
      // Re-check released state after each user filter callback in case it destroys either Cloth.
      if (a.released) break;
      if (b.released || (fB && !fB(a.owner))) continue;
      if (a.released) break;
      if (b.released) continue;
      const { min: bMin, max: bMax } = b.bounds;
      if (
        aMax.x + distance < bMin.x ||
        bMax.x + distance < aMin.x ||
        aMax.y + distance < bMin.y ||
        bMax.y + distance < aMin.y ||
        aMax.z + distance < bMin.z ||
        bMax.z + distance < aMin.z
      )
        continue;
      if (api.cloth_inter_collide(a.memory.handle, b.memory.handle, distance, stiffness) !== 0)
        slotA.dirty = slotB.dirty = true;
    }
  }
  for (let i = 0; i < n; i++) {
    const slot = slots[i];
    if (slot.dirty && !slot.session!.released) publishSession(slot.session!);
  }
}

function createSceneClothGroup(scene: Scene): SceneClothGroup {
  const members = new DisorderedArray<ClothStepOwner>();
  const inter: InterSlot[] = [];
  let interCount = 0;
  let curDt = 0;
  const visit = (owner: ClothStepOwner) => owner._onPreRenderUpdate(curDt);
  const group: SceneClothGroup = {
    members,
    remove(owner: ClothStepOwner) {
      members.delete(owner);
      if (!members.length) {
        scene._componentsManager._removePreRenderUpdate(group);
        sceneCloths.delete(scene);
      }
    },
    submit(session: ClothSession, distance: number, stiffness: number, grp: number) {
      const idx = interCount++;
      const slot = (inter[idx] ??= { session: null, distance: 0, stiffness: 0, group: 0, dirty: false });
      slot.session = session;
      slot.distance = distance;
      slot.stiffness = stiffness;
      slot.group = grp;
      slot.dirty = false;
    },
    _onPreRenderUpdate(dt: number) {
      curDt = dt;
      interCount = 0;
      try {
        members.forEach(visit);
      } finally {
        const n = interCount;
        interCount = 0;
        try {
          if (n >= 2) solveInter(inter, n);
        } finally {
          for (let i = 0; i < n; i++) inter[i].session = null;
        }
      }
    }
  };
  return group;
}

export function registerSceneCloth(scene: Scene, owner: ClothStepOwner): void {
  let group = sceneCloths.get(scene);
  if (!group) {
    group = createSceneClothGroup(scene);
    sceneCloths.set(scene, group);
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
  if (group?.members.isLopping) group.submit(session, distance, stiffness, groupId);
}
