import { Shader, ShaderPass } from "../../shader";
import { ShaderLanguage } from "../../shader/enums/ShaderLanguage";
import { ShaderPreprocessorDirective } from "../../shader/enums/ShaderPreprocessorDirective";

export function maskBitsPerPixel(samples: number): number {
  return 2 ** Math.ceil(Math.log2(samples));
}

/** One feedback point writes one packed uint. Tile boundaries align with UBO range offsets. */
export function getSpriteMaskPackPass(side: number, samples: number, wordsPerTile: number): ShaderPass {
  const name = `Galacean_Internal/SpriteMaskPack/${side}/${samples}/${wordsPerTile}`;
  const cached = Shader.find(name);
  if (cached) return cached.subShaders[0].passes[0];
  const bits = maskBitsPerPixel(samples);
  const pixelsPerWord = 32 / bits;
  const unpack =
    samples === 1
      ? "uint value = uint(coverage.r >= 0.5);"
      : `
      uint value = 0u;
      for (int channel = 0; channel < ${Math.ceil(samples / 4)}; channel++)
        value |= uint(round(coverage[channel] * ${8 * samples}.0)) << uint(channel * 4);`;
  const vertex = `uniform highp sampler2D renderElement_SpriteMaskCoverage;
    uniform highp vec4 renderElement_SpriteMaskTileLayout;
    flat out highp uint packedMaskWord;
    void main() {
      int tile = gl_VertexID / ${wordsPerTile};
      int first = (gl_VertexID % ${wordsPerTile}) * ${pixelsPerWord};
      int columns = int(renderElement_SpriteMaskTileLayout.z);
      ivec2 origin = ivec2(renderElement_SpriteMaskTileLayout.xy) + ivec2(tile % columns, tile / columns) * ${side};
      ivec2 pixel = origin + ivec2(first % ${side}, first / ${side});
      uint word = 0u;
      for (int i = 0; i < ${pixelsPerWord}; i++) {
        vec4 coverage = texelFetch(renderElement_SpriteMaskCoverage, pixel + ivec2(i, 0), 0);
        ${unpack}
        word |= value << uint(i * ${bits});
      }
      packedMaskWord = word;
      gl_Position = vec4(0, 0, 0, 1);
    }`;
  const { Text } = ShaderPreprocessorDirective;
  const pass = new ShaderPass("Pack", [[Text, vertex]], [[Text, "void main() {}"]], ShaderLanguage.GLSLES300);
  Shader.create(name, [pass]);
  return pass;
}

/** Clip a material's final fragment on targets where the application's stencil occupies all eight bits. */
export function clipSpriteMaskFragment(source: string, samples: number, tileSide: number): string {
  if (tileSide < 0) {
    if (samples === 1) return source;
    return `#define main galaceanSpriteMaskMaterialMain
${source}
#undef main
uniform highp float renderElement_SpriteMaskPattern;
void main() {
  galaceanSpriteMaskMaterialMain();
  if ((int(renderElement_SpriteMaskPattern) & (1 << gl_SampleID)) == 0) discard;
}`;
  }
  const bits = maskBitsPerPixel(samples);
  const pixelsPerWord = 32 / bits;
  const block = tileSide
    ? `layout(std140) uniform SpriteMaskCoverageTile { highp uvec4 galaceanMaskPixels[${(tileSide * tileSide) / (pixelsPerWord * 4)}]; };`
    : "uniform highp sampler2D renderElement_SpriteMaskCoverage;";
  const load = tileSide
    ? `ivec2 pixel = ivec2(gl_FragCoord.xy) % ${tileSide};
       int index = pixel.y * ${tileSide} + pixel.x;
       int word = index / ${pixelsPerWord};
       uint sampleBits = galaceanMaskPixels[word / 4][word % 4] >> uint((index % ${pixelsPerWord}) * ${bits});`
    : `vec4 coverage = texelFetch(renderElement_SpriteMaskCoverage, ivec2(gl_FragCoord.xy), 0);
       uint sampleBits = ${samples === 1 ? "uint(coverage.r >= 0.5)" : `uint(round(coverage[gl_SampleID / 4] * ${8 * samples}.0))`};`;
  const sampleBit = samples === 1 ? "0" : tileSide ? "gl_SampleID" : "(gl_SampleID % 4)";
  return `#define main galaceanSpriteMaskMaterialMain
${source}
#undef main
${block}
uniform highp float renderElement_SpriteMaskInside;
void main() {
  galaceanSpriteMaskMaterialMain();
  ${load}
  bool inside = (sampleBits & (1u << uint(${sampleBit}))) != 0u;
  if (inside != (renderElement_SpriteMaskInside > 0.5)) discard;
}`;
}
