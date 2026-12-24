import { AssetPromise, Logger } from "@galacean/engine-core";
import type { IBufferView } from "../GLTFSchema";
import { registerGLTFExtension } from "../parser/GLTFParser";
import { GLTFParserContext, GLTFParserType } from "../parser/GLTFParserContext";
import { GLTFExtensionMode, GLTFExtensionParser } from "./GLTFExtensionParser";
import { IEXTMeshoptCompressionSchema } from "./GLTFExtensionSchema";
import { getMeshoptDecoder } from "./MeshoptDecoder";

/**
 * @internal
 */
@registerGLTFExtension("EXT_meshopt_compression", GLTFExtensionMode.CreateAndParse)
export class EXT_meshopt_compression extends GLTFExtensionParser {
  static decodeBufferView(schema: IEXTMeshoptCompressionSchema, buffer: ArrayBuffer): Promise<Uint8Array> {
    return getMeshoptDecoder().then((decoder) =>
      decoder.decodeGltfBuffer(
        schema.count,
        schema.byteStride,
        new Uint8Array(buffer, schema.byteOffset, schema.byteLength),
        schema.mode,
        schema.filter
      )
    );
  }

  override createAndParse(
    context: GLTFParserContext,
    schema: IEXTMeshoptCompressionSchema,
    view: IBufferView
  ): AssetPromise<Uint8Array> {
    // A custom parser can select the uncompressed fallback instead
    (context.meshoptSources ??= new Map()).set(view, schema);
    return context
      .get<ArrayBuffer>(GLTFParserType.Buffer, schema.buffer)
      .then((arrayBuffer) => EXT_meshopt_compression.decodeBufferView(schema, arrayBuffer))
      .catch((e) => {
        Logger.error("EXT_meshopt_compression: buffer error", e);
      });
  }
}

declare module "@galacean/engine-core" {
  interface EngineConfiguration {
    glTFLoader?: {
      /** Meshopt options. If set this option and workCount is great than 0, workers will be created. */
      meshOpt?: {
        /**
         * Worker count for transcoder.
         * @defaultValue 4
         */
        workerCount?: number;
      };
    };
    /** @deprecated glTF loader options. */
    glTF?: {
      /** Meshopt options. If set this option and workCount is great than 0, workers will be created. */
      meshOpt?: {
        /**
         * Worker count for transcoder.
         * @defaultValue 4
         */
        workerCount?: number;
      };
    };
  }
}
