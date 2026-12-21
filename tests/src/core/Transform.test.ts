import {
  deepClone,
  dependentComponents,
  DependentMode,
  Entity,
  ICloneHook,
  MeshRenderer,
  Scene,
  Script,
  Transform,
  TransformModifyFlags
} from "@galacean/engine-core";
import { Matrix, Matrix3x3, Quaternion, Vector2, Vector3 } from "@galacean/engine-math";
import { WebGLEngine } from "@galacean/engine";
import { beforeAll, describe, expect, it, vi } from "vitest";

const canvasDOM = document.createElement("canvas");
canvasDOM.width = 1024;
canvasDOM.height = 1024;

describe("Transform test", function () {
  let engine: WebGLEngine;
  let scene: Scene;
  let entity: Entity;
  beforeAll(async function () {
    engine = await WebGLEngine.create({ canvas: canvasDOM });
    scene = engine.sceneManager.scenes[0];
    entity = scene.createRootEntity();
  });

  it("World direction", () => {
    const transform = entity.transform;
    transform.position.set(1, -2, 3);
    transform.rotate(0, 45, 0);

    expect(transform.worldForward).to.deep.equal(new Vector3(-0.7071067811865476, -0, -0.7071067811865476));
    expect(transform.worldRight).to.deep.equal(new Vector3(0.7071067811865476, 0, -0.7071067811865476));
    expect(transform.worldUp).to.deep.equal(new Vector3(0, 1, 0));
  });

  it("World Scale", () => {
    const root = scene.createRootEntity();
    root.transform.setScale(1, 2, 3);
    const entity = root.createChild();
    const transform = entity.transform;
    transform.setScale(4, 5, 6);
    transform.setRotation(0, 0, 0);
    expect(transform.lossyWorldScale).to.deep.equal(new Vector3(4, 10, 18));
    transform.setRotation(90, 0, 0);
    expect(transform.lossyWorldScale).to.deep.equal(new Vector3(4, 15, 12));
  });

  it("updates child world scale after a parent position and scale edit following a child read", () => {
    const parent = scene.createRootEntity("scale parent");
    const child = parent.createChild("scale child");
    // Reading only the child also cleans ancestor WorldScale so later propagation cannot prune
    expect(child.transform.lossyWorldScale.x).to.equal(1);

    parent.transform.position.set(4, 0, 0);
    parent.transform.setScale(2, 1, 1);
    expect(child.transform.lossyWorldScale.x).to.equal(2);
    expect(child.transform.worldPosition.x).to.equal(4);
    parent.destroy();
  });

  it("updates child world scale after a parent rotation and scale edit following a child read", () => {
    const parent = scene.createRootEntity("rotated scale parent");
    parent.transform.setScale(2, 2, 2);
    const child = parent.createChild("rotated scale child");
    expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(2, 2, 2));

    // A uniformly scaled parent rotation does not notify children of a scale change
    parent.transform.setRotation(0, 90, 0);
    parent.transform.setScale(3, 3, 3);
    const scale = child.transform.lossyWorldScale;
    expect(scale.x).to.be.closeTo(3, 1e-6);
    expect(scale.y).to.be.closeTo(3, 1e-6);
    expect(scale.z).to.be.closeTo(3, 1e-6);
    parent.destroy();
  });

  it("uses uniform ancestor fast path recursively and falls back to matrix scale decomposition when non-uniform", () => {
    const grandparent = scene.createRootEntity("grandparent");
    const parent = grandparent.createChild("parent");
    const child = parent.createChild("child");
    const scaleMatMultiplySpy = vi.spyOn(Matrix3x3, "multiply");
    try {
      // Uniform ancestors with negative scale and arbitrary rotations take the exact scalar-multiply fast path
      grandparent.transform.setScale(2, 2, 2);
      parent.transform.setScale(-1, -1, -1);
      parent.transform.setRotation(0, 90, 0);
      child.transform.setScale(1, 3, 5);
      child.transform.setRotation(45, 0, 0);
      expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(-2, -6, -10));
      expect(scaleMatMultiplySpy).toHaveBeenCalledTimes(0);

      // Non-uniform ancestor after a position edit must still notify and fall back to matrix scale decomposition
      grandparent.transform.setScale(1, 2, 3);
      parent.transform.setScale(1, 1, 1);
      parent.transform.setRotation(0, 0, 0);
      child.transform.setScale(4, 5, 6);
      child.transform.setRotation(90, 0, 0);
      expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(4, 15, 12));
      expect(scaleMatMultiplySpy).toHaveBeenCalledTimes(2);

      parent.transform.setPosition(4, 0, 0);
      grandparent.transform.setScale(2, 2, 3);
      const afterNonUniform = child.transform.lossyWorldScale;
      expect(afterNonUniform.x).to.be.closeTo(8, 1e-6);
      expect(afterNonUniform.y).to.be.closeTo(15, 1e-6);
      expect(afterNonUniform.z).to.be.closeTo(12, 1e-6);

      // Establish a clean uniform baseline before testing set localMatrix after position + uniform rotation
      grandparent.transform.setScale(2, 2, 2);
      expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(8, 10, 12));

      parent.transform.setPosition(1, 2, 3);
      parent.transform.setRotation(0, 90, 0);
      const matrix = new Matrix();
      Matrix.affineTransformation(new Vector3(5, 5, 5), new Quaternion(), new Vector3(1, 2, 3), matrix);
      parent.transform.localMatrix = matrix;
      expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(40, 50, 60));
    } finally {
      scaleMatMultiplySpy.mockRestore();
      grandparent.destroy();
    }
  });

  it("preserves descendant scale invalidation across rotations under non-uniform scale", () => {
    const root = scene.createRootEntity();
    const parent = root.createChild();
    const child = parent.createChild();
    const leaf = child.createChild();
    parent.transform.setScale(2, 1, 1);
    child.transform.rotation.z = 45;
    leaf.transform.rotation.z = 45;
    const changes: number[] = [];
    for (const node of [child, leaf]) {
      node._updateFlagManager.addListener((flags) => {
        if (flags! & TransformModifyFlags.WorldScale) changes.push(node.instanceId);
      });
    }

    expect(child.transform.lossyWorldScale.x).toBeCloseTo(1.5);
    expect(leaf.transform.lossyWorldScale.x).toBeCloseTo(1);
    parent.transform.rotation.z = 35;
    expect(changes).toEqual([child.instanceId, leaf.instanceId]);
    changes.length = 0;
    expect(child.transform.lossyWorldScale.x).toBeCloseTo(1.5);
    expect(leaf.transform.lossyWorldScale.x).toBeCloseTo(1);

    // The world rotations are still dirty from the parent's turn.
    child.transform.rotation.z = 90;
    expect(changes).toEqual([child.instanceId, leaf.instanceId]);
    expect(child.transform.lossyWorldScale.x).toBeCloseTo(1);
    expect(leaf.transform.lossyWorldScale.x).toBeCloseTo(1.5);
    leaf.transform.rotation.z = 0;
    expect(leaf.transform.lossyWorldScale.x).toBeCloseTo(1);
    root.destroy();
  });

  it.each(["local", "ancestor", "rescaled", "relative", "nested"])(
    "refreshes scale through a sheared matrix (%s)",
    (mode) => {
      const root = scene.createRootEntity();
      const source = root.createChild();
      source.transform.setScale(2, 1, 1);
      const rotated = source.createChild();
      rotated.transform.rotation.z = 45;
      const shear = rotated.transform.worldMatrix.clone();
      const pivot = root.createChild();
      const parent = pivot.createChild();
      if (mode === "nested") parent.transform.setScale(2, 1, 1);
      const target = parent.createChild();
      target.transform.localMatrix = shear;
      if (mode === "rescaled") target.transform.setScale(2, 1, 1);
      if (mode === "relative") target.transform.rotate(0, 0, 30);
      const leaf = mode === "nested" ? target : target.createChild();
      if (leaf !== target) leaf.transform.rotation.z = 45;
      void leaf.transform.lossyWorldScale;

      if (mode === "relative") target.transform.rotate(0, 0, 30);
      else pivot.transform.rotation.z = 30;
      if (mode === "local") target.transform.rotation.z = 60;

      // A new sibling computes the same pose without a cached scale.
      const fresh = leaf.parent!.createChild();
      if (leaf === target) fresh.transform.localMatrix = shear;
      else fresh.transform.rotation.z = 45;
      expect(leaf.transform.lossyWorldScale.x).toBeCloseTo(fresh.transform.lossyWorldScale.x, 5);
      root.destroy();
    }
  );

  it("preserves a singular matrix through ancestor rotation until local rotation rebuilds it", () => {
    const root = scene.createRootEntity();
    const pivot = root.createChild();
    const child = pivot.createChild();
    const matrix = new Matrix();
    matrix.elements[0] = 0;
    matrix.elements[4] = 1;
    pivot.transform.localMatrix = matrix;
    child.transform.rotation.z = 45;

    expect(child.transform.lossyWorldScale.x).toBeCloseTo(1);
    root.transform.rotation.z = 30;
    expect(child.transform.lossyWorldScale.x).toBeCloseTo(1);
    pivot.transform.rotation.z = 30;
    expect(child.transform.lossyWorldScale.x).toBeCloseTo(Math.SQRT1_2);
    root.destroy();
  });

  it("notifies local edits without revisiting descendants whose world position is already dirty", () => {
    const root = scene.createRootEntity();
    const bracket = root.createChild();
    const leaf = bracket.createChild();
    void leaf.transform.worldMatrix;
    const changes: number[] = [];
    bracket._updateFlagManager.addListener((flags) => changes.push(flags!));
    const visit = vi.spyOn(leaf, "transform", "get");
    root.transform.position.x = 1;
    expect(visit).toHaveBeenCalledOnce();
    visit.mockClear();
    bracket.transform.position.x = 2;
    expect(changes).toEqual([TransformModifyFlags.WorldMatrix, TransformModifyFlags.LocalMatrix]);
    expect(visit).not.toHaveBeenCalled();
    expect(leaf.transform.worldPosition.x).toBe(3);
    visit.mockRestore();
    root.destroy();
  });

  it("dispatches LocalMatrix only on the edited node and only once until the matrix is read", () => {
    const root = scene.createRootEntity();
    const child = root.createChild();
    const transform = root.transform;
    void child.transform.worldMatrix;
    const changes: number[] = [];
    const childChanges: number[] = [];
    root._updateFlagManager.addListener((flags) => changes.push(flags!));
    child._updateFlagManager.addListener((flags) => childChanges.push(flags!));

    transform.position.x = 1;
    transform.position.y = 2;
    transform.rotation.y = 30;
    transform.scale.x = 2;
    const localChanges = () => changes.filter((flags) => flags & TransformModifyFlags.LocalMatrix);
    expect(localChanges()).toEqual([TransformModifyFlags.LocalMatrix]);
    expect(childChanges.some((flags) => flags & TransformModifyFlags.LocalMatrix)).toBe(false);

    void transform.localMatrix;
    transform.rotationQuaternion.x = 0.1;
    transform.rotationQuaternion.y = 0.2;
    expect(localChanges()).toHaveLength(2);
    void transform.localMatrix;
    transform.scale.y = 3;
    transform.scale.z = 4;
    expect(localChanges()).toHaveLength(3);
    root.destroy();
  });

  it("makes the updated world position visible to local matrix listeners", () => {
    const root = scene.createRootEntity();
    const transform = root.transform;
    void transform.worldMatrix;
    const positions: number[] = [];
    root._updateFlagManager.addListener((flags) => {
      if (flags! & TransformModifyFlags.LocalMatrix) positions.push(transform.worldMatrix.elements[12]);
    });
    transform.position.x = 1;
    transform.position.x = 2;
    expect(positions).toEqual([1, 2]);
    root.destroy();
  });

  it("marks the entire subtree before listeners and drains nested changes before resuming", () => {
    const parent = scene.createRootEntity();
    const first = parent.createChild();
    const leaf = first.createChild();
    const sibling = parent.createChild();
    const other = scene.createRootEntity();
    const nested = other.createChild();
    leaf.transform.position.x = 2;
    const dirty = sibling.registerWorldChangeFlag();
    void leaf.transform.worldMatrix;
    void sibling.transform.worldMatrix;
    void nested.transform.worldMatrix;
    dirty.flag = false;
    const events: string[] = [];
    parent._updateFlagManager.addListener((flags) => {
      if (!(flags! & TransformModifyFlags.WorldMatrix)) return;
      events.push("parent begin");
      expect(dirty.flag).toBe(true);
      expect(leaf.transform.worldMatrix.elements[12]).toBe(12);
      other.transform.position.x = 4;
      events.push("parent end");
    });
    other._updateFlagManager.addListener((flags) => {
      if (flags! & TransformModifyFlags.WorldMatrix) events.push("other");
    });
    nested._updateFlagManager.addListener(() => events.push("nested"));
    first._updateFlagManager.addListener(() => {
      expect(sibling.transform.worldMatrix.elements[12]).toBe(10);
      events.push("first");
    });
    leaf._updateFlagManager.addListener(() => events.push("leaf"));
    sibling._updateFlagManager.addListener(() => events.push("sibling"));

    parent.transform.position.x = 10;
    expect(events).toEqual(["parent begin", "other", "nested", "parent end", "first", "leaf", "sibling"]);
    dirty.destroy();
    parent.destroy();
    other.destroy();
  });

  it("preserves each rotation mask when a nested edit targets a child still awaiting notification", () => {
    const parent = scene.createRootEntity();
    const child = parent.createChild();
    const sibling = parent.createChild();
    for (const node of [parent, child, sibling]) {
      void node.transform.worldMatrix;
      void node.transform.worldPosition;
      void node.transform.worldRotation;
      void node.transform.lossyWorldScale;
    }
    const events: [string, number][] = [];
    parent._updateFlagManager.addListener((flags) => {
      events.push(["parent", flags!]);
      if (flags! & TransformModifyFlags.WorldMatrix) {
        // Clear the child's cached dirty bits before its outer notification runs.
        void child.transform.worldPosition;
        void child.transform.worldRotation;
        child.transform.setScale(2, 2, 2);
      }
    });
    child._updateFlagManager.addListener((flags) => events.push(["child", flags!]));
    sibling._updateFlagManager.addListener((flags) => events.push(["sibling", flags!]));

    parent.transform.rotation.y = 45;
    expect(events).toEqual([
      ["parent", TransformModifyFlags.WmWeWq],
      ["child", TransformModifyFlags.WmWs],
      ["child", TransformModifyFlags.LocalMatrix],
      ["child", TransformModifyFlags.WmWpWeWq],
      ["sibling", TransformModifyFlags.WmWpWeWq],
      ["parent", TransformModifyFlags.LocalMatrix]
    ]);
    parent.destroy();
  });

  it.each(["worldPosition", "worldMatrix", "worldRotation", "worldRotationQuaternion"])(
    "keeps a nested edit to the same node after assigning %s",
    (property) => {
      const root = scene.createRootEntity();
      const transform = root.transform;
      const rotate = property.startsWith("worldRotation");
      void transform.worldMatrix;
      let calls = 0;
      root._updateFlagManager.addListener((flags) => {
        if (!(flags! & TransformModifyFlags.WorldMatrix)) return;
        if (++calls !== 1) return;
        void transform.worldMatrix;
        if (rotate) transform.rotation.y = 60;
        else transform.position.x = 6;
      });

      if (property === "worldPosition") transform.worldPosition.x = 1;
      else if (property === "worldMatrix") {
        const matrix = new Matrix();
        Matrix.translation(new Vector3(1, 0, 0), matrix);
        transform.worldMatrix = matrix;
      } else if (property === "worldRotation") transform.worldRotation.y = 20;
      else transform.setWorldRotationQuaternion(0, 0, 0, 1);

      expect(calls).toBe(2);
      if (rotate) {
        expect(transform.worldRotation.y).toBeCloseTo(60);
        expect(transform.worldRotationQuaternion.y).toBeCloseTo(0.5);
      } else {
        expect(transform.worldPosition.x).toBe(6);
        expect(transform.worldMatrix.elements[12]).toBe(6);
      }
      root.destroy();
    }
  );

  it("restores the outer range when a nested listener throws", () => {
    const parent = scene.createRootEntity();
    const child = parent.createChild();
    const other = scene.createRootEntity();
    const skipped = other.createChild();
    void child.transform.worldMatrix;
    void skipped.transform.worldMatrix;
    const events: string[] = [];
    const fail = () => {
      throw new Error("nested listener");
    };
    other._updateFlagManager.addListener(fail);
    skipped._updateFlagManager.addListener(() => events.push("skipped"));
    child._updateFlagManager.addListener(() => events.push("child"));
    parent._updateFlagManager.addListener((flags) => {
      if (!(flags! & TransformModifyFlags.WorldMatrix)) return;
      expect(() => other.transform.position.x++).toThrow("nested listener");
      other._updateFlagManager.removeListener(fail);
      void skipped.transform.worldMatrix;
      other.transform.position.x++;
    });

    parent.transform.position.x = 3;
    expect(events).toEqual(["skipped", "child"]);
    parent.destroy();
    other.destroy();
  });

  it("propagates world changes through a Transform override that returns void", () => {
    class CustomTransform extends Transform {
      protected override _worldAssociatedChange(type: number): void {
        super._worldAssociatedChange(type);
      }
    }

    const parent = scene.createRootEntity();
    parent.addComponent(CustomTransform);
    const child = parent.createChild();
    expect(child.transform.worldPosition.x).toBe(0);
    parent.transform.position.x = 5;
    expect(child.transform.worldPosition.x).toBe(5);
    parent.destroy();
  });

  it("preserves WorldScale listener fidelity across position, uniform rotation, and scale changes", () => {
    const parent = scene.createRootEntity("listener scale parent");
    const child = parent.createChild("listener scale child");
    const childFlags: number[] = [];
    // @ts-ignore
    child._updateFlagManager.addListener((type?: number) => {
      if (typeof type === "number") childFlags.push(type);
    });

    expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(1, 1, 1));
    childFlags.length = 0;

    // Position and uniform rotation must not dirty or dispatch WorldScale
    parent.transform.setPosition(4, 0, 0);
    parent.transform.setRotation(0, 90, 0);
    expect(childFlags.some((flag) => (flag & TransformModifyFlags.WorldScale) !== 0)).to.equal(false);

    parent.transform.setScale(2, 1, 1);
    expect(childFlags.some((flag) => (flag & TransformModifyFlags.WorldScale) !== 0)).to.equal(true);
    expect(child.transform.lossyWorldScale).to.deep.equal(new Vector3(2, 1, 1));

    parent.destroy();
  });

  it("Parent Dirty", () => {
    const root1 = scene.createRootEntity();
    const root2 = scene.createRootEntity();
    root1.transform.setPosition(1, 1, 1);
    root2.transform.setPosition(0, 0, 0);

    let worldPosition = root2.transform.worldPosition;
    expect(worldPosition.x).to.equal(0);
    expect(worldPosition.y).to.equal(0);
    expect(worldPosition.z).to.equal(0);
    root1.addChild(root2);
    worldPosition = root2.transform.worldPosition;
    expect(worldPosition.x).to.equal(1);
    expect(worldPosition.y).to.equal(1);
    expect(worldPosition.z).to.equal(1);
    scene.addRootEntity(root2);
    worldPosition = root2.transform.worldPosition;
    expect(worldPosition.x).to.equal(0);
    expect(worldPosition.y).to.equal(0);
    expect(worldPosition.z).to.equal(0);

    // Transform
    const parent = new Entity(engine, "parent");
    const child = parent.createChild("child");
    parent.addChild(child);
    const worldMatrix = child.transform.worldMatrix;

    // Replace transform
    parent.addComponent(Transform);

    // Check child transform parent cache
    // @ts-ignore
    expect(parent.transform.instanceId).eq(child.transform._getParentTransform()?.instanceId);
  });

  it("Subclasses of Transform", () => {
    // Create by constructor
    const entity0 = new Entity(engine, "entity");
    expect(entity0.transform instanceof Transform).to.equal(true);
    expect(entity0.transform instanceof SubClassOfTransform).to.equal(false);
    entity0.transform.position.set(1, 2, 3);
    entity0.transform.rotation.set(0, 45, 0);
    entity0.transform.scale.set(1, 2, 3);
    const entity1 = new Entity(engine, "entity", SubClassOfTransform);
    expect(entity1.transform instanceof SubClassOfTransform).to.equal(true);
    entity1.transform.position.set(4, 5, 6);
    entity1.transform.rotation.set(0, 90, 0);
    entity1.transform.scale.set(4, 5, 6);
    (entity1.transform as SubClassOfTransform).size.set(100, 100);

    // Created by createChild
    const entity2 = entity0.createChild();
    expect(entity2.transform instanceof Transform).to.equal(true);
    expect(entity2.transform instanceof SubClassOfTransform).to.equal(false);
    const entity3 = entity0.createChild();
    expect(entity3.transform instanceof Transform).to.equal(true);

    // Created by clone
    const entity4 = entity0.clone();
    expect(entity4.transform instanceof Transform).to.equal(true);
    expect(entity4.transform instanceof SubClassOfTransform).to.equal(false);
    expect(entity4.transform.position).to.deep.include({ x: 1, y: 2, z: 3 });
    expect(entity4.transform.rotation).to.deep.include({ x: 0, y: 45, z: 0 });
    expect(entity4.transform.scale).to.deep.include({ x: 1, y: 2, z: 3 });
    const entity5 = entity1.clone();
    expect(entity5.transform instanceof SubClassOfTransform).to.equal(true);
    expect(entity5.transform.position).to.deep.include({ x: 4, y: 5, z: 6 });
    expect(entity5.transform.rotation).to.deep.include({ x: 0, y: 90, z: 0 });
    expect(entity5.transform.scale).to.deep.include({ x: 4, y: 5, z: 6 });
    expect((entity5.transform as SubClassOfTransform).size).to.deep.include({ x: 100, y: 100 });

    // Add component
    const preTransform0 = entity0.transform;
    const meshRenderer = entity0.addComponent(MeshRenderer);
    const transformIndex = entity0._components.indexOf(preTransform0);
    entity0.addComponent(SubClassOfTransform);
    expect(preTransform0.destroyed).to.equal(true);
    expect(entity0.transform instanceof Transform).to.equal(true);
    expect(entity0.transform instanceof SubClassOfTransform).to.equal(true);
    expect(entity0._components[transformIndex]).to.equal(entity0.transform);
    expect(entity0._components.indexOf(meshRenderer)).to.equal(1);
    expect(entity0.transform.position).to.deep.include({ x: 1, y: 2, z: 3 });
    expect(entity0.transform.rotation.x).to.be.approximately(0, 1e-6);
    expect(entity0.transform.rotation.y).to.be.approximately(45, 1e-6);
    expect(entity0.transform.rotation.z).to.be.approximately(0, 1e-6);
    expect(entity0.transform.scale).to.deep.include({ x: 1, y: 2, z: 3 });

    const preTransform1 = entity1.transform;
    const meshRenderer1 = entity1.addComponent(MeshRenderer);
    const transformIndex1 = entity1._components.indexOf(preTransform1);
    entity1.addComponent(Transform);
    expect(preTransform1.destroyed).to.equal(true);
    expect(entity1.transform instanceof Transform).to.equal(true);
    expect(entity1.transform instanceof SubClassOfTransform).to.equal(false);
    expect(entity1._components[transformIndex1]).to.equal(entity1.transform);
    expect(entity1._components.indexOf(meshRenderer1)).to.equal(1);
    expect(entity1.transform.position).to.deep.include({ x: 4, y: 5, z: 6 });
    expect(entity1.transform.rotation.x).to.be.approximately(0, 1e-6);
    expect(entity1.transform.rotation.y).to.be.approximately(90, 1e-6);
    expect(entity1.transform.rotation.z).to.be.approximately(0, 1e-6);
    expect(entity1.transform.scale).to.deep.include({ x: 4, y: 5, z: 6 });
  });

  it("installs the final Transform before constructor components", () => {
    const entityWithRenderer = new Entity(engine, "entity-with-renderer", MeshRenderer);
    expect(entityWithRenderer._components[0]).to.equal(entityWithRenderer.transform);
    expect(entityWithRenderer.getComponent(MeshRenderer)).not.to.equal(null);

    const entityWithLateTransform = new Entity(
      engine,
      "entity-with-late-transform",
      MeshRenderer,
      Transform,
      SubClassOfTransform
    );
    const transforms: Transform[] = [];
    entityWithLateTransform.getComponents(Transform, transforms);
    expect(transforms).to.deep.equal([entityWithLateTransform.transform]);
    expect(entityWithLateTransform.transform).to.be.instanceOf(SubClassOfTransform);
    expect(entityWithLateTransform._components[0]).to.equal(entityWithLateTransform.transform);
    expect(entityWithLateTransform._components[1]).to.be.instanceOf(MeshRenderer);

    const clone = entityWithLateTransform.clone();
    expect(clone.transform).to.be.instanceOf(SubClassOfTransform);
    expect(clone._components[0]).to.equal(clone.transform);
    expect(clone._components.map((component) => component.constructor)).to.deep.equal(
      entityWithLateTransform._components.map((component) => component.constructor)
    );
  });

  it("clones components that depend on the final Transform subtype", () => {
    const source = new Entity(engine, "dependent-transform-clone", SubClassOfTransform);
    source.addComponent(RequiresSubClassOfTransform);

    const clone = source.clone();
    expect(clone.transform).to.be.instanceOf(SubClassOfTransform);
    expect(clone._components[0]).to.equal(clone.transform);
    expect(clone.getComponent(RequiresSubClassOfTransform)).not.to.equal(null);
    expect(clone._components.map((component) => component.constructor)).to.deep.equal(
      source._components.map((component) => component.constructor)
    );
  });

  it("keeps a single Transform while destruction is deferred", () => {
    const deferredEntity = new Entity(engine, "deferred-transform");
    const previous = deferredEntity.transform;
    let replacement: SubClassOfTransform;

    engine._frameInProcess = true;
    try {
      replacement = deferredEntity.addComponent(SubClassOfTransform);
      const transforms: Transform[] = [];
      deferredEntity.getComponents(Transform, transforms);
      expect(previous.pendingDestroy).to.equal(true);
      expect(transforms).to.deep.equal([replacement]);
      expect(deferredEntity._components[0]).to.equal(replacement);
    } finally {
      engine._frameInProcess = false;
      previous.destroy();
    }

    const transforms: Transform[] = [];
    deferredEntity.getComponents(Transform, transforms);
    expect(previous.destroyed).to.equal(true);
    expect(deferredEntity.transform).to.equal(replacement);
    expect(transforms).to.deep.equal([replacement]);
  });

  it("rejects Transform replacement before construction when a dependency prevents it", () => {
    let constructed = false;
    class ReplacementTransform extends Transform {
      constructor(entity: Entity) {
        super(entity);
        constructed = true;
      }
    }

    const dependentEntity = new Entity(engine, "dependent-transform", SubClassOfTransform);
    const previous = dependentEntity.transform;
    dependentEntity.addComponent(RequiresSubClassOfTransform);

    expect(() => dependentEntity.addComponent(ReplacementTransform)).to.throw(
      "Should remove RequiresSubClassOfTransform before remove SubClassOfTransform"
    );
    // Validation runs before construction, so no replacement is ever allocated.
    expect(constructed).to.equal(false);
    const transforms: Transform[] = [];
    dependentEntity.getComponents(Transform, transforms);
    expect(dependentEntity.transform).to.equal(previous);
    expect(transforms).to.deep.equal([previous]);
    expect(dependentEntity._components[0]).to.equal(previous);
  });

  it("keeps the previous Transform when replacement construction fails", () => {
    const entity = new Entity(engine, "failed-transform-replacement");
    const previous = entity.transform;
    previous.position.set(1, 2, 3);

    expect(() => entity.addComponent(ThrowingReplacementTransform)).to.throw("transform construction failed");
    expect(entity.transform).to.equal(previous);
    expect(entity._components).to.deep.equal([previous]);
    expect(previous.position).to.deep.include({ x: 1, y: 2, z: 3 });
    expect(previous.destroyed).to.equal(false);
  });

  it.each([CheckOnlyDependentTransform, AutoAddDependentTransform, InheritedDependentTransform])(
    "rejects dependencies declared by Transform-compatible components: %s",
    (type) => {
      const message = `Transform-compatible component ${type.name} cannot declare component dependencies`;
      expect(() => new Entity(engine, "invalid-transform", type)).to.throw(message);

      const entity = new Entity(engine, "invalid-replacement");
      const previous = entity.transform;
      expect(() => entity.addComponent(type)).to.throw(message);
      expect(entity.transform).to.equal(previous);
      expect(entity._components).to.deep.equal([previous]);
      expect(() => entity.destroy()).not.to.throw();
      expect(previous.destroyed).to.equal(true);
    }
  );

  it("installs AutoAdd dependencies before component construction and destroys the complete entity", () => {
    @dependentComponents(SubClassOfTransform, DependentMode.AutoAdd)
    class TransformReader extends Script {
      constructor(entity: Entity) {
        super(entity);
        expect(entity.transform).to.be.instanceOf(SubClassOfTransform);
        expect(entity.getComponent(SubClassOfTransform)).to.equal(entity.transform);
      }
    }

    const entity = new Entity(engine, "auto-transform-dependency");
    const reader = entity.addComponent(TransformReader);
    const transform = entity.transform;
    expect(entity._components).to.deep.equal([transform, reader]);
    expect(() => entity.destroy()).not.to.throw();
    expect(reader.destroyed).to.equal(true);
    expect(transform.destroyed).to.equal(true);
    expect(entity._components).to.have.lengthOf(0);
  });

  it.each([false, true])(
    "allows component additions from a compatible Transform constructor (initial: %s)",
    (initial) => {
      class AddingTransform extends Transform {
        constructor(entity: Entity) {
          super(entity);
          entity.addComponent(CloneTailComponent);
        }
      }

      const entity = new Entity(engine, "constructor-component", ...(initial ? [AddingTransform] : []));
      const replacement = initial ? entity.transform : entity.addComponent(AddingTransform);
      expect(entity.transform).to.equal(replacement);
      expect(entity._components[0].instanceId).to.equal(replacement.instanceId);
      expect(entity.getComponent(CloneTailComponent)).not.to.equal(null);
      expect(() => entity.destroy()).not.to.throw();
    }
  );

  it("updates cached child world transforms after replacing the parent Transform", () => {
    const entity = scene.createRootEntity("replacement-child-cache");
    entity.transform.setPosition(1, 2, 3);
    const child = entity.createChild();
    child.transform.setPosition(4, 5, 6);
    expect(child.transform.worldPosition).to.deep.include({ x: 5, y: 7, z: 9 });
    expect(Array.from(child.transform.worldMatrix.elements.slice(12, 15))).to.deep.equal([5, 7, 9]);

    const previous = entity.transform;
    const replacement = entity.addComponent(SubClassOfTransform);
    replacement.setPosition(10, 20, 30);

    expect(child.transform.worldPosition).to.deep.include({ x: 14, y: 25, z: 36 });
    expect(Array.from(child.transform.worldMatrix.elements.slice(12, 15))).to.deep.equal([14, 25, 36]);
    expect(previous.destroyed).to.equal(true);
    entity.destroy();
  });

  it("preserves quaternion-authored rotation while replacing Transform", () => {
    const entity = new Entity(engine, "quaternion-transform");
    const expected = new Quaternion();
    Quaternion.rotationEuler(Math.PI / 2 - 1e-7, 0.4, -0.2, expected);
    entity.transform.rotationQuaternion = expected;

    entity.addComponent(SubClassOfTransform);

    expect(Math.abs(Quaternion.dot(entity.transform.rotationQuaternion, expected))).to.be.approximately(1, 1e-6);
  });

  it.each(["replacement", "clone"])("refreshes constructor-read world caches after %s", (operation) => {
    class ReadingTransform extends Transform {
      constructor(entity: Entity) {
        super(entity);
        void this.worldPosition;
        void this.worldRotation;
        void this.worldRotationQuaternion;
        void this.lossyWorldScale;
        void this.worldMatrix;
      }
    }

    const source = new Entity(engine, "cached-pose", ReadingTransform);
    source.transform.setPosition(10, 20, 30);
    source.transform.setRotation(0, 190, 0);
    source.transform.setScale(2, 3, 4);
    const expectedRotation = source.transform.worldRotation.clone();
    const expectedQuaternion = source.transform.worldRotationQuaternion.clone();
    const expectedMatrix = source.transform.worldMatrix.clone();

    const target = operation === "replacement" ? source.addComponent(ReadingTransform) : source.clone().transform;
    expect(target.rotation).to.deep.include({ x: 0, y: 190, z: 0 });
    expect(target.worldPosition).to.deep.include({ x: 10, y: 20, z: 30 });
    expect(Vector3.equals(target.worldRotation, expectedRotation)).to.equal(true);
    expect(Quaternion.equals(target.worldRotationQuaternion, expectedQuaternion)).to.equal(true);
    expect(target.lossyWorldScale).to.deep.include({ x: 2, y: 3, z: 4 });
    expect(Array.from(target.worldMatrix.elements)).to.deep.equal(Array.from(expectedMatrix.elements));

    target.setPosition(40, 50, 60);
    expect(target.worldPosition).to.deep.include({ x: 40, y: 50, z: 60 });
    target.setScale(5, 6, 7);
    expect(target.lossyWorldScale).to.deep.include({ x: 5, y: 6, z: 7 });
    target.setRotation(0, 0, 0);
    expect(target.worldRotationQuaternion).to.deep.include({ x: 0, y: 0, z: 0, w: 1 });
    target.rotationQuaternion.set(0, 0.6, 0, 0.8);
    expect(target.worldRotationQuaternion).to.deep.include({ x: 0, y: 0.6, z: 0, w: 0.8 });

    if (operation === "clone") {
      target.entity.destroy();
    }
    source.destroy();
  });

  it("preserves a non-canonical euler rotation across replacement", () => {
    const entity = new Entity(engine, "non-canonical-euler");
    entity.transform.setRotation(0, 190, 0);

    entity.addComponent(SubClassOfTransform);

    // The euler representation is authoritative, so it must survive verbatim instead of
    // being re-derived from the equivalent quaternion (which would yield -170).
    expect(entity.transform.rotation.x).to.be.approximately(0, 1e-9);
    expect(entity.transform.rotation.y).to.be.approximately(190, 1e-9);
    expect(entity.transform.rotation.z).to.be.approximately(0, 1e-9);
  });

  it("preserves euler rotation at gimbal lock across replacement", () => {
    const entity = new Entity(engine, "gimbal-lock-euler");
    entity.transform.setRotation(90, 0, 30);

    entity.addComponent(SubClassOfTransform);

    // At pitch 90 the quaternion loses the roll/yaw split, so a quaternion round trip would
    // renormalize this pose to (90, -30, 0).
    expect(entity.transform.rotation.x).to.be.approximately(90, 1e-9);
    expect(entity.transform.rotation.y).to.be.approximately(0, 1e-9);
    expect(entity.transform.rotation.z).to.be.approximately(30, 1e-9);
  });

  it("does not allow the current Transform to be destroyed directly", () => {
    const entity = new Entity(engine, "destroy-transform");
    const transform = entity.transform;

    expect(() => transform.destroy()).to.throw(
      "Transform cannot be destroyed directly; replace it by adding another Transform-compatible component"
    );
    expect(transform.destroyed).to.equal(false);
    expect(entity.transform).to.equal(transform);
    expect(entity._components).to.deep.equal([transform]);
  });

  it("keeps component lists and references correct across nested clones", () => {
    const nestedSource = new Entity(engine, "nested-source");
    const source = new Entity(engine, "outer-source");
    const nestedComponent = source.addComponent(NestedCloneComponent);
    const tailComponent = source.addComponent(CloneTailComponent);
    nestedComponent.reference = tailComponent;

    NestedCloneComponent.source = nestedSource;
    const clone = source.clone();

    expect(NestedCloneComponent.result._components).to.deep.equal([NestedCloneComponent.result.transform]);
    const clonedTail = clone.getComponent(CloneTailComponent);
    expect(clonedTail).not.to.equal(tailComponent);
    expect(clone.getComponent(NestedCloneComponent).reference).to.equal(clonedTail);
  });

  it("does not leak component constructors after a failed clone", () => {
    const source = new Entity(engine, "failed-clone");
    source.addComponent(ThrowingCloneComponent);

    ThrowingCloneComponent.throwOnConstruction = true;
    try {
      expect(() => source.clone()).to.throw("clone construction failed");
    } finally {
      ThrowingCloneComponent.throwOnConstruction = false;
    }

    const unrelated = new Entity(engine, "unrelated-clone");
    const clone = unrelated.clone();
    expect(clone._components).to.deep.equal([clone.transform]);
  });

  it("clone with worldMatrix listener should not produce stale parent cache after reparent", () => {
    class WorldMatrixListener extends Script {
      constructor(entity: Entity) {
        super(entity);
        // @ts-ignore
        entity._updateFlagManager.addListener(() => {
          entity.transform.worldMatrix;
        });
      }
    }

    const source = new Entity(engine, "source");
    const child = source.createChild("child");
    child.transform.setPosition(10, 20, 30);
    child.addComponent(WorldMatrixListener);

    const clone = source.clone();
    const cloneChild = clone.findByName("child");

    const root = scene.createRootEntity("root");
    root.transform.setPosition(1000, 2000, 3000);
    root.addChild(clone);

    const world = cloneChild.transform.worldMatrix;
    expect(world.elements[12]).to.equal(1010);
    expect(world.elements[13]).to.equal(2020);
    expect(world.elements[14]).to.equal(3030);
  });

  it("clone keeps correct world position when a component reads worldMatrix during clone", () => {
    // A component that reads its (world) transform inside `_onClone` — exactly what the engine's own
    // DynamicCollider does (`_onClone` -> `_syncNative` -> `_addNativeShape` reads `lossyWorldScale`).
    // Clone fills children before the parent's own components, so this read resolves the PARENT's
    // `_parentTransformCache` (and sets `_isParentDirty = false`) BEFORE the parent transform's
    // `_parentTransformCache` is cloned. Without `@ignoreClone` that copy overwrites the resolved
    // value with the source's `null`, leaving `cache === null` while `_isParentDirty === false`
    // (a stale cache that is never revalidated), so after reparent the node renders at the origin.
    class WorldReaderOnClone extends Script implements ICloneHook<WorldReaderOnClone> {
      _onClone(target: any): void {
        target.entity.transform.worldMatrix;
      }
    }

    // Source prefab-like subtree, never read/rendered, so its parent caches stay unresolved.
    const source = new Entity(engine, "source-cloneto");
    const layer = source.createChild("layer");
    layer.transform.setPosition(10, 20, 0);
    layer.createChild("leaf").addComponent(WorldReaderOnClone);

    const clone = source.clone();
    const cloneLayer = clone.findByName("layer");

    const holder = scene.createRootEntity("holder-cloneto");
    holder.transform.setPosition(1000, 2000, 0);
    holder.addChild(clone);

    // Must follow holder (1000 + 10, 2000 + 20), not fall back to its local position (10, 20).
    const world = cloneLayer.transform.worldMatrix;
    expect(world.elements[12]).to.equal(1010);
    expect(world.elements[13]).to.equal(2020);
  });
});

class SubClassOfTransform extends Transform {
  @deepClone
  size: Vector2 = new Vector2();
}

@dependentComponents(SubClassOfTransform, DependentMode.CheckOnly)
class RequiresSubClassOfTransform extends Script {}

@dependentComponents(MeshRenderer, DependentMode.CheckOnly)
class CheckOnlyDependentTransform extends Transform {}

@dependentComponents(MeshRenderer, DependentMode.AutoAdd)
class AutoAddDependentTransform extends Transform {}

class InheritedDependentTransform extends AutoAddDependentTransform {}

class ThrowingReplacementTransform extends Transform {
  constructor(entity: Entity) {
    super(entity);
    throw "transform construction failed";
  }
}

class NestedCloneComponent extends Script {
  static source: Entity;
  static result: Entity;

  reference: CloneTailComponent;

  constructor(entity: Entity) {
    super(entity);
    if (NestedCloneComponent.source) {
      const source = NestedCloneComponent.source;
      NestedCloneComponent.source = null;
      NestedCloneComponent.result = source.clone();
    }
  }
}

class CloneTailComponent extends Script {}

class ThrowingCloneComponent extends Script {
  static throwOnConstruction = false;

  constructor(entity: Entity) {
    super(entity);
    if (ThrowingCloneComponent.throwOnConstruction) {
      throw "clone construction failed";
    }
  }
}
