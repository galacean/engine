import {
  AnimationClip,
  AnimationFloatArrayCurve,
  AnimationQuaternionCurve,
  AnimationVector3Curve,
  AssetPromise,
  Entity,
  InterpolationType,
  SkinnedMeshRenderer,
  Transform,
  TypedArray
} from "@galacean/engine-core";
import { AnimationChannelTargetPath, AnimationSamplerInterpolation, IAnimation } from "../GLTFSchema";
import { GLTFUtils } from "../GLTFUtils";
import { GLTFParser } from "./GLTFParser";
import { GLTFParserContext, GLTFParserType, registerGLTFParser } from "./GLTFParserContext";

@registerGLTFParser(GLTFParserType.Animation)
export class GLTFAnimationParser extends GLTFParser {
  /**
   * @internal
   */
  static _parseStandardProperty(
    context: GLTFParserContext,
    animationClip: AnimationClip,
    animationInfo: IAnimation
  ): AssetPromise<AnimationClip> {
    const { channels, samplers } = animationInfo;
    const { nodes, meshes } = context.glTF;
    const entities = context.get<Entity>(GLTFParserType.Entity);
    const bindings = context.get<Entity>(GLTFParserType.Scene).then(() => {
      // Cache paths after scene extensions finish and scope them to this clip
      const paths: (string | null | undefined)[] = [];
      const sceneRoots = context.glTFResource.sceneRoots;
      const samples = new Map<number, TypedArray>();
      for (let j = 0, m = channels.length; j < m; j++) {
        const {
          sampler,
          target: { node }
        } = channels[j];
        if (paths[node] === undefined) {
          let entity = entities[node];
          let path = "";
          while (entity.parent) {
            path = path === "" ? entity.name : `${entity.name}/${path}`;
            entity = entity.parent;
          }
          paths[node] = sceneRoots.indexOf(entity) === -1 ? null : path;
        }

        if (paths[node] === null) continue;
        const { input, output } = samplers[sampler];
        samples.set(input, null!);
        samples.set(output, null!);
      }
      return { paths, samples };
    });

    return this._loadSamplerAccessors(context, animationInfo, bindings).then(({ paths, samples }) => {
      for (let j = 0, m = channels.length; j < m; j++) {
        const { sampler: samplerIndex, target } = channels[j];
        const relativePath = paths[target.node];
        if (relativePath === null) continue;

        let curve: AnimationVector3Curve | AnimationQuaternionCurve | AnimationFloatArrayCurve;
        let propertyName: string;
        switch (target.path) {
          case AnimationChannelTargetPath.TRANSLATION:
            curve = new AnimationVector3Curve();
            propertyName = "position";
            break;
          case AnimationChannelTargetPath.ROTATION:
            curve = new AnimationQuaternionCurve();
            propertyName = "rotationQuaternion";
            break;
          case AnimationChannelTargetPath.SCALE:
            curve = new AnimationVector3Curve();
            propertyName = "scale";
            break;
          case AnimationChannelTargetPath.WEIGHTS:
            curve = new AnimationFloatArrayCurve();
            propertyName = "blendShapeWeights";
            break;
        }

        const { input, output, interpolation } = samplers[samplerIndex];
        switch (interpolation) {
          case AnimationSamplerInterpolation.CubicSpine:
            curve.interpolation = InterpolationType.CubicSpine;
            break;
          case AnimationSamplerInterpolation.Step:
            curve.interpolation = InterpolationType.Step;
            break;
        }
        curve._setKeyBuffers(
          samples.get(input)!,
          samples.get(output)!,
          curve.interpolation === InterpolationType.CubicSpine
        );

        if (target.path === AnimationChannelTargetPath.WEIGHTS) {
          const mesh = nodes![target.node].mesh;
          for (let i = 0, n = meshes![mesh!].primitives.length; i < n; i++) {
            animationClip.addCurveBinding(relativePath!, SkinnedMeshRenderer, i, propertyName, curve);
          }
        } else {
          animationClip.addCurveBinding(relativePath!, Transform, propertyName, curve);
        }
      }
      return animationClip;
    });
  }

  private static _loadSamplerAccessors(
    context: GLTFParserContext,
    { channels, samplers }: IAnimation,
    bindings: AssetPromise<ClipBindings>
  ): AssetPromise<ClipBindings> {
    const { accessors, bufferViews } = context.glTF;
    const requested = new Set<number>();
    const unpacked = new Map<number, TypedArray>();
    const byView = new Map<number, { indices: number[]; data?: Uint8Array }>();
    const pending: AssetPromise<void>[] = [];

    function request(index: number): void {
      if (requested.has(index)) return;
      requested.add(index);
      const accessor = accessors![index];
      const { bufferView: viewIndex, sparse } = accessor;
      if (viewIndex === undefined || sparse) {
        pending.push(
          GLTFUtils.getAccessorBuffer(context, bufferViews, accessor).then(({ data }) => {
            unpacked.set(index, data);
          })
        );
        return;
      }

      const group = byView.get(viewIndex);
      if (group) {
        group.indices.push(index);
      } else {
        byView.set(viewIndex, { indices: [index] });
      }
    }

    for (let i = 0, n = channels.length; i < n; i++) {
      const { input, output } = samplers[channels[i].sampler];
      request(input);
      request(output);
    }

    byView.forEach((group, viewIndex) => {
      pending.push(
        context.get<Uint8Array>(GLTFParserType.BufferView, viewIndex).then((view) => {
          group.data = view;
        })
      );
    });

    return AssetPromise.all([bindings, AssetPromise.all(pending)]).then(([result]) => {
      const { samples } = result;
      const copies: { index: number; data: TypedArray; offset: number }[] = [];
      let packBytes = 0;

      function queueAccessor(index: number, data: TypedArray): void {
        const normalized = accessors![index].normalized;
        if (!normalized && data.byteLength === data.buffer.byteLength) {
          samples.set(index, data);
          return;
        }
        const align = normalized ? Float32Array.BYTES_PER_ELEMENT : data.BYTES_PER_ELEMENT;
        const offset = Math.ceil(packBytes / align) * align;
        copies.push({ index, data, offset });
        packBytes = offset + data.length * align;
      }

      byView.forEach(({ data, indices }) => {
        const { buffer, byteOffset: viewOffset } = data!;
        for (let i = 0, n = indices.length; i < n; i++) {
          const index = indices[i];
          if (!samples.has(index)) continue;
          const { byteOffset = 0, count, type, componentType } = accessors![index];
          const ArrayType = GLTFUtils.getComponentType(componentType);
          queueAccessor(
            index,
            new ArrayType(buffer, viewOffset + byteOffset, count * GLTFUtils.getAccessorTypeSize(type))
          );
        }
      });
      unpacked.forEach((data, index) => {
        if (samples.has(index)) queueAccessor(index, data);
      });

      if (copies.length) {
        const source = copies[0].data.buffer;
        // Clips can share the same raw backing when a copy would use just as many bytes.
        if (source.byteLength === packBytes) {
          let canReuseSource = true;
          for (let i = 0, n = copies.length; i < n; i++) {
            const { index, data } = copies[i];
            if (data.buffer !== source || accessors![index].normalized) {
              canReuseSource = false;
              break;
            }
          }
          if (canReuseSource) {
            for (let i = 0, n = copies.length; i < n; i++) {
              const { index, data } = copies[i];
              samples.set(index, data);
            }
            return result;
          }
        }

        const slab = new ArrayBuffer(packBytes);
        for (let i = 0, n = copies.length; i < n; i++) {
          const { index, data, offset } = copies[i];
          const { componentType, normalized } = accessors![index];
          let values: TypedArray;
          if (normalized) {
            const scale = GLTFUtils.getNormalizedComponentScale(componentType);
            values = new Float32Array(slab, offset, data.length);
            for (let j = 0, m = data.length; j < m; j++) {
              values[j] = Math.max(-1, data[j] * scale);
            }
          } else {
            const ArrayType = GLTFUtils.getComponentType(componentType);
            values = new ArrayType(slab, offset, data.length);
            values.set(data);
          }
          samples.set(index, values);
        }
      }

      return result;
    });
  }

  parse(context: GLTFParserContext, index: number): AssetPromise<AnimationClip> {
    const animationInfo = context.glTF.animations![index];
    const { name = `AnimationClip${index}` } = animationInfo;

    const animationClipPromise =
      <AssetPromise<AnimationClip> | AnimationClip>(
        GLTFParser.executeExtensionsCreateAndParse(animationInfo.extensions, context, animationInfo)
      ) || GLTFAnimationParser._parseStandardProperty(context, new AnimationClip(name), animationInfo);

    return AssetPromise.resolve(animationClipPromise).then((animationClip) => {
      GLTFParser.executeExtensionsAdditiveAndParse(animationInfo.extensions, context, animationClip, animationInfo);
      return animationClip;
    });
  }
}

interface ClipBindings {
  paths: (string | null | undefined)[];
  samples: Map<number, TypedArray>;
}
