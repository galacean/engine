import {
  AssetPromise,
  AssetType,
  Engine,
  LoadItem,
  Loader,
  Material,
  ResourceManager,
  Shader,
  Texture,
  resourceLoader
} from "@galacean/engine-core";
import { Color, Vector2, Vector3, Vector4 } from "@galacean/engine-math";
import { MaterialLoaderType, type IMaterialSchema } from "./schema";

const materialLoaderTypes = new Set(Object.values(MaterialLoaderType));

@resourceLoader(AssetType.Material, ["mat"])
class MaterialLoader extends Loader<Material> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<Material> {
    return new AssetPromise<Material>((resolve, reject, _, __, onCancel) => {
      const request = resourceManager._request<IMaterialSchema>(item.url!, { ...item, type: "json" });
      let textures: Map<string, Texture> | undefined = new Map();
      const release = () => {
        textures?.forEach((texture) => texture._addReferCount(-1));
        textures = undefined;
      };
      onCancel(() => {
        release();
        // Shader and texture requests may be shared by other consumers.
        request.cancel();
      });

      const load = async () => {
        const schema = await request;
        if (!textures) return;
        const { shaderData, shaderRef, shader: shaderName } = schema;
        for (const key in shaderData) {
          const type = shaderData[key].type;
          if (!materialLoaderTypes.has(type)) {
            throw new Error(`MaterialLoader: unsupported shader data type "${type}".`);
          }
        }

        const shader = shaderRef
          ? await resourceManager.getResourceByRef<Shader>(shaderRef)
          : shaderName && Shader.find(shaderName);
        if (!textures) return;
        if (!(shader instanceof Shader)) {
          if (shaderRef) {
            throw new Error(`MaterialLoader: shader reference "${shaderRef.url}" did not resolve to a Shader.`);
          }
          throw new Error(`MaterialLoader: shader "${shaderName}" not found.`);
        }

        const pending: AssetPromise<void>[] = [];
        for (const key in shaderData) {
          const property = shaderData[key];
          if (property.type === MaterialLoaderType.Texture) {
            const { value } = property;
            pending.push(
              resourceManager.getResourceByRef<Texture>(value).then((texture) => {
                if (!textures) return;
                if (!(texture instanceof Texture)) {
                  throw new Error(`MaterialLoader: texture reference "${value.url}" did not resolve to a Texture.`);
                }
                // A texture can outlive its glTF load while the other material inputs are pending.
                texture._addReferCount(1);
                textures.set(key, texture);
              })
            );
          }
        }
        await Promise.all(pending);
        if (textures) {
          const material = this._createMaterial(schema, shader, resourceManager.engine, textures);
          release();
          resolve(material);
        }
      };
      load().catch((error) => {
        release();
        reject(error);
      });
    });
  }

  private _createMaterial(
    { name, shaderData, macros }: IMaterialSchema,
    shader: Shader,
    engine: Engine,
    textures: Map<string, Texture>
  ): Material {
    const material = new Material(engine, shader);
    try {
      material.name = name;
      const materialShaderData = material.shaderData;
      for (const key in shaderData) {
        const { type, value } = shaderData[key];

        switch (type) {
          case MaterialLoaderType.Vector2:
            materialShaderData.setVector2(key, new Vector2(value.x, value.y));
            break;
          case MaterialLoaderType.Vector3:
            materialShaderData.setVector3(key, new Vector3(value.x, value.y, value.z));
            break;
          case MaterialLoaderType.Vector4:
            materialShaderData.setVector4(key, new Vector4(value.x, value.y, value.z, value.w));
            break;
          case MaterialLoaderType.Color:
            materialShaderData.setColor(key, new Color(value.r, value.g, value.b, value.a));
            break;
          case MaterialLoaderType.Float:
            materialShaderData.setFloat(key, value);
            break;
          case MaterialLoaderType.Texture:
            materialShaderData.setTexture(key, textures.get(key)!);
            break;
          case MaterialLoaderType.Boolean:
            materialShaderData.setInt(key, value ? 1 : 0);
            break;
          case MaterialLoaderType.Integer:
            materialShaderData.setInt(key, Number(value));
            break;
          default:
            throw new Error(`MaterialLoader: unsupported shader data type "${type}".`);
        }
      }

      for (let i = 0, length = macros.length; i < length; i++) {
        const { name, value } = macros[i];
        if (value == undefined) {
          materialShaderData.enableMacro(name);
        } else {
          materialShaderData.enableMacro(name, value);
        }
      }
      return material;
    } catch (error) {
      material.destroy();
      throw error;
    }
  }
}
