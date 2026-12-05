import { Vector2 } from "@galacean/engine-math";
import { FontStyle } from "../enums/FontStyle";
import { OverflowMode } from "../enums/TextOverflow";
import { CharInfo } from "./CharInfo";
import { ITextRenderer } from "./ITextRenderer";
import { SubFont } from "./SubFont";

/**
 * @internal
 * TextUtils includes some helper function for text.
 */
export class TextUtils {
  /** @internal */
  static _genericFontFamilies: string[] = [
    "serif",
    "sans-serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "math",
    "emoji",
    "fangsong"
  ];

  // _extendHeight used to extend the height of canvas, because in miniprogram performance is different from h5.
  /** @internal */
  static _extendHeight: number = 0;
  /** These characters are all tall to help calculate the height required for text. */
  private static _measureString: string = "|ÉqÅ";
  private static _measureBaseline: string = "M";
  private static _heightMultiplier: number = 2;
  private static _baselineMultiplier: number = 1.4;
  private static _fontSizeInfoCache: Record<string, FontSizeInfo> = {};
  private static _textContext: TextContext | null = null;

  /**
   * The instance function to get an object includes 2d context and canvas.
   * @returns the TextContext object
   */
  static textContext(): TextContext {
    let { _textContext: textContext } = TextUtils;
    if (!textContext) {
      let canvas: HTMLCanvasElement | OffscreenCanvas;
      try {
        canvas = new OffscreenCanvas(1, 1);
      } catch {
        canvas = document.createElement("canvas");
      }
      const context = <CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D>(
        canvas.getContext("2d", { willReadFrequently: true })
      );
      textContext = { canvas, context };
      TextUtils._textContext = textContext;
    }
    return textContext;
  }

  /**
   * Measure the font.
   * @param fontString - the string of the font
   * @returns the font size info
   */
  static measureFont(fontString: string): FontSizeInfo {
    const { _fontSizeInfoCache: fontSizeInfoCache } = TextUtils;
    let info = fontSizeInfoCache[fontString];
    if (info) {
      return info;
    }

    info = <FontSizeInfo>TextUtils._measureFontOrChar(fontString, TextUtils._measureString, false);
    fontSizeInfoCache[fontString] = info;
    return info;
  }

  /**
   * Get native font string.
   * @param fontName - The font name
   * @param fontSize - The font size
   * @param style - The font style
   * @returns The native font string
   */
  static getNativeFontString(fontName: string, fontSize: number, style: FontStyle): string {
    let str = style & FontStyle.Bold ? "bold " : "";
    style & FontStyle.Italic && (str += "italic ");
    // Check if font already contains strings
    if (!/([\"\'])[^\'\"]+\1/.test(fontName) && TextUtils._genericFontFamilies.indexOf(fontName) == -1) {
      fontName = `"${fontName}"`;
    }
    str += `${fontSize}px ${fontName}`;
    return str;
  }

  static measureChar(char: string, fontString: string, sdf: boolean = false): CharInfo {
    return <CharInfo>TextUtils._measureFontOrChar(fontString, char, true, sdf);
  }

  /**
   * Radius, in pixels, of the distance gradient generated around a glyph edge.
   * @remarks
   * A 4 px gradient is enough for mip-less scaling up to roughly 4x: the shader rebuilds the
   * coverage ramp from the distance value, so the edge stays smooth instead of turning into
   * interpolated atlas texels.
   */
  static _sdfSpread: number = 6;

  static measureTextWithWrap(
    renderer: ITextRenderer,
    rendererWidth: number,
    rendererHeight: number,
    lineSpacing: number,
    characterSpacing: number
  ): TextMetrics {
    const subFont = renderer._getSubFont();
    const fontString = subFont.nativeFontString;
    const fontSizeInfo = TextUtils.measureFont(fontString);
    const subTexts = renderer.text.split(/(?:\r\n|\r|\n)/);

    const lines = new Array<string>();
    const lineWidths = new Array<number>();
    const lineMaxSizes = new Array<FontSizeInfo>();

    const lineHeight = fontSizeInfo.size + lineSpacing;
    let textWidth = 0;

    subFont.nativeFontString = fontString;
    for (let i = 0, n = subTexts.length; i < n; i++) {
      const subText = subTexts[i];
      // If subText is empty, push an empty line directly
      if (subText.length === 0) {
        this._pushLine(lines, lineWidths, lineMaxSizes, "", 0, 0, 0);
        continue;
      }

      let word = "";
      let wordWidth = 0;
      let wordMaxAscent = 0;
      let wordMaxDescent = 0;

      let line = "";
      let lineWidth = 0;
      let lineMaxAscent = 0;
      let lineMaxDescent = 0;

      let notFirstLine = false;

      for (let j = 0, m = subText.length; j < m; ++j) {
        const char = subText[j];
        const charInfo = TextUtils._getCharInfo(char, fontString, subFont);
        const charCode = char.charCodeAt(0);
        const isSpace = charCode === 32;

        if (isSpace && notFirstLine && line.length === 0 && word.length === 0) {
          continue;
        }

        // The char code scope of Chinese is [\u4e00-\u9fff]
        const unableFromWord = isSpace || (charCode >= 0x4e00 && charCode <= 0x9fff);
        const { w, offsetY } = charInfo;
        const halfH = charInfo.h * 0.5;
        const ascent = halfH + offsetY;
        const descent = halfH - offsetY;

        if (unableFromWord) {
          // If it is a word before, need to handle the previous word and line
          if (word.length > 0) {
            if (lineWidth + wordWidth > rendererWidth) {
              // Push if before line is not empty
              if (lineWidth > 0) {
                lineWidth -= characterSpacing;
                this._pushLine(lines, lineWidths, lineMaxSizes, line, lineWidth, lineMaxAscent, lineMaxDescent);
              }

              textWidth = Math.max(textWidth, lineWidth);
              notFirstLine = true;
              line = word;
              lineWidth = wordWidth;
              lineMaxAscent = wordMaxAscent;
              lineMaxDescent = wordMaxDescent;
            } else {
              line += word;
              lineWidth += wordWidth;
              lineMaxAscent = Math.max(lineMaxAscent, wordMaxAscent);
              lineMaxDescent = Math.max(lineMaxDescent, wordMaxDescent);
            }

            word = "";
            wordWidth = wordMaxAscent = wordMaxDescent = 0;
          }

          // Handle char
          // At least one char in a line
          if (lineWidth + w > rendererWidth && lineWidth > 0) {
            lineWidth -= characterSpacing;
            this._pushLine(lines, lineWidths, lineMaxSizes, line, lineWidth, lineMaxAscent, lineMaxDescent);
            textWidth = Math.max(textWidth, lineWidth);
            notFirstLine = true;
            if (isSpace) {
              line = "";
              lineWidth = lineMaxAscent = lineMaxDescent = 0;
            } else {
              line = char;
              lineWidth = charInfo.xAdvance + characterSpacing;
              lineMaxAscent = ascent;
              lineMaxDescent = descent;
            }
          } else {
            line += char;
            lineWidth += charInfo.xAdvance + characterSpacing;
            lineMaxAscent = Math.max(lineMaxAscent, ascent);
            lineMaxDescent = Math.max(lineMaxDescent, descent);
          }
        } else {
          if (wordWidth + charInfo.w > rendererWidth) {
            if (lineWidth > 0) {
              lineWidth -= characterSpacing;
              this._pushLine(lines, lineWidths, lineMaxSizes, line, lineWidth, lineMaxAscent, lineMaxDescent);
              textWidth = Math.max(textWidth, lineWidth);
              line = "";
              lineWidth = lineMaxAscent = lineMaxDescent = 0;
            }

            // Push if before word is not empty
            if (wordWidth > 0) {
              wordWidth -= characterSpacing;
              this._pushLine(lines, lineWidths, lineMaxSizes, word, wordWidth, wordMaxAscent, wordMaxDescent);
            }

            textWidth = Math.max(textWidth, wordWidth);
            notFirstLine = true;
            word = char;
            wordWidth = charInfo.xAdvance + characterSpacing;
            wordMaxAscent = ascent;
            wordMaxDescent = descent;
          } else {
            word += char;
            wordWidth += charInfo.xAdvance + characterSpacing;
            wordMaxAscent = Math.max(wordMaxAscent, ascent);
            wordMaxDescent = Math.max(wordMaxDescent, descent);
          }
        }
      }

      if (wordWidth > 0) {
        // If the total width from line and word exceed wrap width
        if (lineWidth + wordWidth > rendererWidth) {
          // Push chars to a single line
          if (lineWidth > 0) {
            lineWidth -= characterSpacing;
            this._pushLine(lines, lineWidths, lineMaxSizes, line, lineWidth, lineMaxAscent, lineMaxDescent);
          }
          textWidth = Math.max(textWidth, lineWidth);

          lineWidth = 0;
          // Push word to a single line
          if (wordWidth > 0) {
            wordWidth -= characterSpacing;
            this._pushLine(lines, lineWidths, lineMaxSizes, word, wordWidth, wordMaxAscent, wordMaxDescent);
          }
          textWidth = Math.max(textWidth, wordWidth);
        } else {
          // Merge to chars
          line += word;
          lineWidth += wordWidth;
          lineMaxAscent = Math.max(lineMaxAscent, wordMaxAscent);
          lineMaxDescent = Math.max(lineMaxDescent, wordMaxDescent);
        }
      }

      if (lineWidth > 0) {
        lineWidth -= characterSpacing;
        this._pushLine(lines, lineWidths, lineMaxSizes, line, lineWidth, lineMaxAscent, lineMaxDescent);
        textWidth = Math.max(textWidth, lineWidth);
      }
    }

    let height = rendererHeight;
    if (renderer.overflowMode === OverflowMode.Overflow) {
      height = lineHeight * lines.length;
    }

    return {
      width: textWidth,
      height,
      lines,
      lineWidths,
      lineHeight,
      lineMaxSizes
    };
  }

  static measureTextWithoutWrap(
    renderer: ITextRenderer,
    rendererHeight: number,
    lineSpacing: number,
    characterSpacing: number
  ): TextMetrics {
    const subFont = renderer._getSubFont();
    const fontString = subFont.nativeFontString;
    const fontSizeInfo = TextUtils.measureFont(fontString);
    const subTexts = renderer.text.split(/(?:\r\n|\r|\n)/);
    const textCount = subTexts.length;
    const lines = new Array<string>();
    const lineWidths = new Array<number>();
    const lineMaxSizes = new Array<FontSizeInfo>();
    const lineHeight = fontSizeInfo.size + lineSpacing;

    let width = 0;
    subFont.nativeFontString = fontString;
    for (let i = 0; i < textCount; ++i) {
      const line = subTexts[i];
      const lineLength = line.length;
      let curWidth = lineLength > 1 ? characterSpacing * (lineLength - 1) : 0;
      let maxAscent = 0;
      let maxDescent = 0;

      for (let j = 0; j < lineLength; ++j) {
        const charInfo = TextUtils._getCharInfo(line[j], fontString, subFont);
        curWidth += charInfo.xAdvance;
        const { offsetY } = charInfo;
        const halfH = charInfo.h * 0.5;
        const ascent = halfH + offsetY;
        const descent = halfH - offsetY;
        maxAscent < ascent && (maxAscent = ascent);
        maxDescent < descent && (maxDescent = descent);
      }

      if (curWidth > 0) {
        this._pushLine(lines, lineWidths, lineMaxSizes, line, curWidth, maxAscent, maxDescent);
        width = Math.max(width, curWidth);
      }
    }

    let height = rendererHeight;
    if (renderer.overflowMode === OverflowMode.Overflow) {
      height = lineHeight * lines.length;
    }

    return {
      width,
      height,
      lines,
      lineWidths,
      lineHeight,
      lineMaxSizes
    };
  }

  /**
   * Get native font hash.
   * @param fontName - The font name
   * @param fontSize - The font size
   * @param style - The font style
   * @returns The native font hash
   */
  static getNativeFontHash(fontName: string, fontSize: number, style: FontStyle): string {
    let str = style & FontStyle.Bold ? "bold" : "";
    style & FontStyle.Italic && (str += "italic");
    // Check if font already contains strings
    if (!/([\"\'])[^\'\"]+\1/.test(fontName) && TextUtils._genericFontFamilies.indexOf(fontName) == -1) {
      fontName = `${fontName}`;
    }
    str += `${fontSize}px${fontName}`;
    return str;
  }

  /**
   * @internal
   */
  static _measureFontOrChar(
    fontString: string,
    measureString: string,
    isChar: boolean,
    sdf: boolean = false
  ): FontSizeInfo | CharInfo {
    const { canvas, context } = TextUtils.textContext();
    context.font = fontString;
    // Safari gets data confusion through getImageData when the canvas width is not an integer.
    // The measure text width of some special invisible characters may be 0, so make sure the width is at least 1.
    // @todo: Text layout may vary from standard and not support emoji.
    const { actualBoundingBoxLeft, actualBoundingBoxRight, width: actualWidth } = context.measureText(measureString);
    // In some case (ex: " "), actualBoundingBoxRight and actualBoundingBoxLeft will be 0, so use width.
    // TODO: With testing, actualBoundingBoxLeft + actualBoundingBoxRight is the actual rendering width
    // but the space rules between characters are unclear. Using actualBoundingBoxRight + Math.abs(actualBoundingBoxLeft) is the closest to the native effect.
    const width = Math.max(
      1,
      Math.round(Math.max(actualBoundingBoxRight + Math.abs(actualBoundingBoxLeft), actualWidth))
    );
    // Make sure enough width.
    let baseline = Math.ceil(context.measureText(TextUtils._measureBaseline).width);
    let height = baseline * TextUtils._heightMultiplier;
    baseline = (TextUtils._baselineMultiplier * baseline) | 0;
    const { _extendHeight } = TextUtils;
    height += _extendHeight;
    baseline += _extendHeight * 0.5;

    // SDF glyphs get `spread` transparent pixels on every side: the distance transform needs room
    // to grow beyond the ink, and the extra ring is where an outline is drawn. Non-SDF glyphs keep
    // the original tight box, so their atlas layout and metrics are byte-for-byte unchanged.
    const spread = TextUtils._sdfSpread;
    const pad = sdf && isChar ? spread : 0;

    canvas.width = width + pad * 2;
    canvas.height = height + pad * 2;

    context.font = fontString;
    context.fillStyle = "#000";
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.textBaseline = "middle";
    context.fillStyle = "#fff";
    context.fillText(measureString, (actualBoundingBoxLeft > 0 ? actualBoundingBoxLeft : 0) + pad, baseline + pad);

    const colorData = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const len = colorData.length;

    let top = -1;
    let bottom = -1;
    let y;
    let ascent = 0;
    let descent = 0;
    let size = 0;

    const integerW = canvas.width;
    const integerWReciprocal = 1.0 / integerW;
    for (let i = 0; i < len; i += 4) {
      if (colorData[i + 3] !== 0) {
        const idx = i * 0.25;
        y = ~~(idx * integerWReciprocal);

        if (top === -1) {
          top = y;
        }

        if (y > bottom) {
          bottom = y;
        }
      }
    }

    if (top !== -1 && bottom !== -1) {
      // Crop one `pad` ring around the ink so the bitmap carries the whole distance gradient.
      // `ascent`/`descent` are measured against the crop edges, which keeps the quad covering the
      // padded bitmap exactly and leaves the glyph drawn at the same world position as before.
      const cropTop = Math.max(0, top - pad);
      const cropBottom = Math.min(canvas.height - 1, bottom + pad);
      const baselineInCanvas = baseline + pad;
      ascent = baselineInCanvas - cropTop;
      // Baseline belong to descent
      descent = cropBottom - baselineInCanvas + 1;
      size = ascent + descent;
      top = cropTop;
    }

    if (isChar) {
      let data: Uint8Array | null = null;
      if (size > 0) {
        // Store glyph coverage from the canvas alpha channel in the R8 atlas.
        const alphaPixelCount = size * integerW;
        data = new Uint8Array(alphaPixelCount);
        let offset = top * integerW * 4 + 3;
        for (let i = 0; i < alphaPixelCount; i++, offset += 4) {
          data[i] = colorData[offset];
        }
        sdf && (data = TextUtils._convertToSDF(data, integerW, size, spread));
      }
      return {
        char: measureString,
        x: 0,
        y: 0,
        w: integerW,
        h: size,
        offsetX: actualBoundingBoxLeft > 0 ? actualBoundingBoxLeft : 0,
        offsetY: (ascent - descent) * 0.5,
        xAdvance: Math.round(actualWidth),
        uvs: [new Vector2(), new Vector2(), new Vector2(), new Vector2()],
        ascent,
        descent,
        index: 0,
        data
      };
    } else {
      return { ascent, descent, size };
    }
  }

  /**
   * @internal
   */
  static _getCharInfo(char: string, fontString: string, font: SubFont): CharInfo {
    let charInfo = font._getCharInfo(char);
    if (!charInfo) {
      charInfo = TextUtils.measureChar(char, fontString, font.isSDF);
      font._uploadCharTexture(charInfo);
      font._addCharInfo(char, charInfo);
    }

    return charInfo;
  }

  /**
   * Turn a glyph alpha bitmap into an encoded signed distance field.
   * @remarks
   * 128 is the glyph edge, higher is inside, lower is outside, and `spread` maps to 0/255.
   * The transform is the exact squared Euclidean one (Felzenszwalb), not a chamfer approximation,
   * so round letterforms keep a circular gradient instead of turning octagonal when scaled up.
   */
  private static _convertToSDF(alpha: Uint8Array, width: number, height: number, spread: number): Uint8Array {
    const count = width * height;
    const inside = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      inside[i] = alpha[i] >= 128 ? 1 : 0;
    }

    // Distance to the nearest pixel of the opposite class, both computed exactly:
    // seeds are the pixels we measure *towards*, so outside seeds give the inside distance.
    const distToOutside = TextUtils._edt(inside, width, height, 0);
    const distToInside = TextUtils._edt(inside, width, height, 1);

    const data = new Uint8Array(count);
    const scale = 127 / spread;
    for (let i = 0; i < count; i++) {
      const signed = inside[i] ? distToOutside[i] : -distToInside[i];
      const value = 128 + signed * scale;
      data[i] = value < 0 ? 0 : value > 255 ? 255 : (value + 0.5) | 0;
    }
    return data;
  }

  /**
   * Squared Euclidean distance transform over a binary mask.
   * @param seedValue - 1 measures the distance to the nearest zero pixel, 0 to the nearest one.
   */
  private static _edt(mask: Uint8Array, width: number, height: number, seedValue: number): Float32Array {
    const INF = 1e20;
    const grid = new Float32Array(width * height);
    for (let i = 0; i < grid.length; i++) {
      grid[i] = mask[i] === seedValue ? 0 : INF;
    }

    const maxSize = width > height ? width : height;
    const f = new Float64Array(maxSize);
    const d = new Float64Array(maxSize);
    const v = new Int32Array(maxSize);
    const z = new Float64Array(maxSize + 1);

    const transform = (n: number): void => {
      let k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (let q = 1; q < n; q++) {
        let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) {
          k--;
          s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) {
          k++;
        }
        const delta = q - v[k];
        d[q] = delta * delta + f[v[k]];
      }
    };

    // Columns first, then rows: the 1D transform is separable, the order only affects cache use.
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        f[y] = grid[y * width + x];
      }
      transform(height);
      for (let y = 0; y < height; y++) {
        grid[y * width + x] = d[y];
      }
    }
    for (let y = 0; y < height; y++) {
      const rowStart = y * width;
      for (let x = 0; x < width; x++) {
        f[x] = grid[rowStart + x];
      }
      transform(width);
      for (let x = 0; x < width; x++) {
        grid[rowStart + x] = d[x];
      }
    }

    const result = new Float32Array(width * height);
    for (let i = 0; i < result.length; i++) {
      result[i] = Math.sqrt(grid[i]);
    }
    return result;
  }

  private static _pushLine(
    lines: string[],
    lineWidths: number[],
    lineMaxSizes: FontSizeInfo[],
    line: string,
    lineWidth: number,
    ascent: number,
    descent: number
  ): void {
    lines.push(line);
    lineWidths.push(lineWidth);
    lineMaxSizes.push({
      ascent,
      descent,
      size: ascent + descent
    });
  }
}

/**
 * @internal
 * TextContext.
 */
export interface TextContext {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

/**
 * @internal
 * FontSizeInfo.
 */
export interface FontSizeInfo {
  ascent: number;
  descent: number;
  size: number;
}

/**
 * @internal
 * TextMetrics.
 */
export interface TextMetrics {
  width: number;
  height: number;
  lines: Array<string>;
  lineWidths: Array<number>;
  lineHeight: number;
  lineMaxSizes?: Array<FontSizeInfo>;
}
