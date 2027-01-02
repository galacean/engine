import type { PlanningSession } from "@galacean/engine-world-planning/spatial/PlanningSession";
import type { PlanningWaterCreation } from "@galacean/engine-world-planning/spatial/PlanningWaterAuthoring";
import type { PlanPoint } from "@galacean/engine-world-planning/semantic-study/IslandPlanModel";
import {
  createPlanningGroundSampler,
  createPlanningRingQuery
} from "@galacean/engine-world-planning/semantic-study/WorldPlanningTerrain";
import { planningLakeCollarMinHeight } from "@galacean/engine-world-planning/spatial/hydrology/LakeRegions";
import type { PlantProjectResources } from "@galacean/engine-vegetation/asset-assembly/PlantSpeciesResources";

/** Owns planning transactions independently of any building representation. */
export class SeedWorldPlanningService {
  constructor(private readonly session: PlanningSession, private readonly assertActive: () => void,
    private readonly assetsChanged?: (references: PlantProjectResources) => void) {}

  invalidateAssets(references: PlantProjectResources): boolean {
    if (!this.assetsChanged) return false;
    this.assetsChanged(references);
    return true;
  }

  document() { return this.session.export(); }

  /** Stage a water body through the same solver and publication path as the editor. */
  createWater(input: PlanningWaterCreation) {
    this.assertActive();
    return this.session.createWater(input);
  }

  /** Build a placement test against the accepted land, hydrology and template footprints. */
  riverPlacementTest(): (outline: PlanPoint[]) => boolean {
    const plan = this.session.result?.plan;
    if (!plan) throw new Error("Planning world is not ready");
    const land = createPlanningRingQuery(plan.land);
    const obstacles = [
      ...plan.waters.map(water => water.outline),
      ...(plan.worldTemplateSite?.footprints ?? []).map(footprint => footprint.outline)
    ].filter(outline => outline.length >= 3).map(createPlanningRingQuery);
    return outline => land.containsPolygon(outline) && !obstacles.some(obstacle => obstacle.overlapsPolygon(outline));
  }

  /** Build a placement test and safe datum calculator for authored lakes. */
  lakePlacementPlanner(): {
    fitsPlan: (outline: PlanPoint[], bankWidthM: number, options?: { allowFootprintOverlap?: boolean }) => boolean;
    referenceLevel: (outline: PlanPoint[]) => number;
  } {
    const plan = this.session.result?.plan;
    if (!plan) throw new Error("Planning world is not ready");
    const lands = [plan.land, ...plan.islands].filter((outline) => outline.length >= 3).map(createPlanningRingQuery);
    const waters = plan.waters
      .map((water) => water.outline)
      .filter((outline) => outline.length >= 3)
      .map(createPlanningRingQuery);
    const footprints = (plan.worldTemplateSite?.footprints ?? [])
      .map((footprint) => footprint.outline)
      .filter((outline) => outline.length >= 3)
      .map(createPlanningRingQuery);
    const ground = createPlanningGroundSampler(plan, { natural: true });
    return {
      fitsPlan: (outline, bankWidthM, options) => {
        const clearance = Math.max(1.5, bankWidthM * 0.5);
        return (
          lands.some((land) => land.containsPolygon(outline)) &&
          !waters.some(
            (water) =>
              water.overlapsPolygon(outline) ||
              outline.some((point) => water.distance(point, clearance) < clearance)
          ) &&
          (options?.allowFootprintOverlap === true ||
            !footprints.some((footprint) => footprint.overlapsPolygon(outline)))
        );
      },
      referenceLevel: (outline) => Math.fround(planningLakeCollarMinHeight(plan, outline, ground) - 0.1)
    };
  }

  beginEdit() {
    this.assertActive();
    const edit = this.session.beginProjectEdit();
    const before = this.session.export();
    return { ...edit, before,
      service: new SeedWorldPlanningService(edit.session, this.assertActive, this.assetsChanged),
      document: () => edit.session.export()
    };
  }
}
