import { AssetPromise } from "../../asset/AssetPromise";
import { ContentRestorer } from "../../asset/ContentRestorer";
import { Engine } from "../../Engine";
import { Texture2D } from "../../texture";
import { FontAtlas } from "../atlas/FontAtlas";
import { CharInfo } from "./CharInfo";
import { TextUtils } from "./TextUtils";

/**
 * @internal
 */
export class SubFont {
  nativeFontString: string;
  /** Generate distance-field glyphs instead of plain coverage bitmaps. */
  isSDF: boolean = false;

  private _engine: Engine;
  private _fontAtlases: FontAtlas[] = [];
  private _lastIndex: number = -1;

  constructor(engine: Engine) {
    this._engine = engine;
  }

  destroy(): void {
    const fontAtlases = this._fontAtlases;
    for (let i = 0, n = fontAtlases.length; i < n; ++i) {
      fontAtlases[i].destroy(true);
    }
    fontAtlases.length = 0;
  }

  /**
   * @internal
   */
  _uploadCharTexture(charInfo: CharInfo): void {
    const fontAtlases = this._fontAtlases;
    let lastIndex = this._lastIndex;
    if (lastIndex === -1) {
      this._createFontAtlas();
      lastIndex++;
    }
    let fontAtlas = fontAtlases[lastIndex];
    if (!fontAtlas.uploadCharTexture(charInfo)) {
      fontAtlas = this._createFontAtlas();
      fontAtlas.uploadCharTexture(charInfo);
      lastIndex++;
    }
    this._lastIndex = lastIndex;
    charInfo.data = null;
  }

  /**
   * @internal
   */
  _addCharInfo(char: string, charInfo: CharInfo): void {
    const lastIndex = this._lastIndex;
    charInfo.index = lastIndex;
    this._fontAtlases[lastIndex].addCharInfo(char, charInfo);
  }

  /**
   * @internal
   */
  _getCharInfo(char: string): CharInfo | null {
    const fontAtlases = this._fontAtlases;
    for (let i = 0, n = fontAtlases.length; i < n; ++i) {
      const fontAtlas = fontAtlases[i];
      const charInfo = fontAtlas.getCharInfo(char);
      if (charInfo) {
        return charInfo;
      }
    }
    return null;
  }

  /**
   * @internal
   */
  _getTextureByIndex(index: number): Texture2D | null {
    const fontAtlas = this._fontAtlases[index];
    if (fontAtlas) {
      return fontAtlas.texture;
    }
    return null;
  }

  /**
   * @internal
   */
  _getLastIndex(): number {
    return this._lastIndex;
  }

  private _createFontAtlas(): FontAtlas {
    const { _engine: engine } = this;
    const fontAtlas = new FontAtlas(engine);
    this._fontAtlases.push(fontAtlas);

    const nativeFontString = this.nativeFontString;
    const isSDF = this.isSDF;

    engine.resourceManager.addContentRestorer(
      new (class extends ContentRestorer<FontAtlas> {
        constructor() {
          super(fontAtlas);
        }
        restoreContent(): void | AssetPromise<FontAtlas> {
          const { resource } = this;
          const charInfoMap = resource._charInfoMap;
          const texture = resource.texture;
          for (const k in charInfoMap) {
            const charInfo = charInfoMap[k];
            const data = TextUtils.measureChar(charInfo.char, nativeFontString, isSDF).data;

            if (charInfo.w > 0 && charInfo.h > 0 && data) {
              const bufferOffset = charInfo.bufferOffset!;
              texture.setPixelBuffer(data, 0, bufferOffset.x, bufferOffset.y, charInfo.w, charInfo.h);
            }
          }
        }
      })()
    );

    return fontAtlas;
  }
}
