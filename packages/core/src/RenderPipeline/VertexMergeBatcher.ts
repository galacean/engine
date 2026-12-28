import { SpriteMask, type SpriteRenderer, type TextRenderer } from "../2d";
import { SpriteMaskInteraction } from "../2d/enums/SpriteMaskInteraction";
import { ShaderTagKey, type SubShader } from "../shader";
import { RenderElement } from "./RenderElement";

/**
 * @internal
 */
export class VertexMergeBatcher {
  protected static _disableBatchTag: ShaderTagKey = ShaderTagKey.getByName("spriteDisableBatching");

  static disablesBatching(subShader: SubShader): boolean {
    const passes = subShader.passes;
    for (let i = 0, n = passes.length; i < n; i++) {
      if (passes[i].getTagValue(VertexMergeBatcher._disableBatchTag) === true) return true;
    }
    return false;
  }

  static canBatchSprite(preElement: RenderElement, curElement: RenderElement): boolean {
    const previous = preElement.component as SpriteRenderer | TextRenderer;
    const current = curElement.component as SpriteRenderer | TextRenderer;
    const interaction = current.maskInteraction;
    return (
      previous.maskInteraction === interaction &&
      (interaction === SpriteMaskInteraction.None || previous.maskLayer === current.maskLayer) &&
      VertexMergeBatcher.canBatch(preElement, curElement)
    );
  }

  static canBatch(preElement: RenderElement, curElement: RenderElement): boolean {
    return (
      preElement.subChunk!.chunk === curElement.subChunk!.chunk &&
      preElement.texture === curElement.texture &&
      preElement.material === curElement.material &&
      !VertexMergeBatcher.disablesBatching(curElement.subShader)
    );
  }

  static canBatchSpriteMask(preElement: RenderElement, curElement: RenderElement): boolean {
    if (preElement.subChunk!.chunk !== curElement.subChunk!.chunk) {
      return false;
    }

    const alphaCutoffProperty = SpriteMask._alphaCutoffProperty;

    // Compare renderer property
    return (
      preElement.texture === curElement.texture &&
      (<SpriteMask>preElement.component).shaderData.getFloat(alphaCutoffProperty) ===
        (<SpriteMask>curElement.component).shaderData.getFloat(alphaCutoffProperty)
    );
  }

  static batch(preElement: RenderElement | null, curElement: RenderElement): void {
    const subChunk = curElement.subChunk!;
    const { chunk, indices: localIndices } = subChunk;

    const length = localIndices.length;
    if (preElement) {
      preElement.subChunk!.subMesh.count += length;
    } else {
      // First write this frame — init subMesh range
      subChunk.subMesh.start = chunk.updateIndexLength;
      subChunk.subMesh.count = length;
    }

    let startIndex = chunk.updateIndexLength;
    const { start, size } = subChunk.vertexArea;
    // PrimitiveChunk vertex layout: pos(3) + uv(2) + color(4) = 9 floats per vertex
    const vertexOffset = start / 9;
    const indices = chunk.indices;
    for (let i = 0; i < length; ++i) {
      indices[startIndex++] = vertexOffset + localIndices[i];
    }
    chunk.updateIndexLength += length;
    chunk.updateVertexStart = Math.min(chunk.updateVertexStart, start);
    chunk.updateVertexEnd = Math.max(chunk.updateVertexEnd, start + size);
  }
}
