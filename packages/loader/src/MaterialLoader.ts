import {
  AssetPromise,
  AssetType,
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
    return resourceManager
      ._request<IMaterialSchema>(item.url!, { ...item, type: "json" })
      .then((schema) => this._parse(schema, resourceManager));
  }

  private async _parse(
    { name, shader: shaderName, shaderRef, shaderData, macros }: IMaterialSchema,
    resourceManager: ResourceManager
  ): Promise<Material> {
    const properties = Object.entries(shaderData ?? {});
    for (const [key, property] of properties) {
      if (key === "constructor" || key === "prototype" || key === "__proto__") {
        throw new Error("Reserved material property: " + key);
      }
      if (!materialLoaderTypes.has(property?.type)) {
        throw new Error(`MaterialLoader: unsupported shader data type "${property?.type}".`);
      }
    }

    const shader = shaderRef
      ? await resourceManager.getResourceByRef<Shader>(shaderRef)
      : shaderName && Shader.find(shaderName);
    if (!(shader instanceof Shader)) {
      if (shaderRef)
        throw new Error(`MaterialLoader: shader reference "${shaderRef.url}" did not resolve to a Shader.`);
      throw new Error(`MaterialLoader: shader "${shaderName}" not found.`);
    }

    const textures = new Map<string, Texture>();
    const texturePromises = new Array<AssetPromise<void>>();
    for (const [key, property] of properties) {
      if (property.type === MaterialLoaderType.Texture) {
        const { value } = property;
        texturePromises.push(
          resourceManager.getResourceByRef<Texture>(value).then((texture) => {
            if (!(texture instanceof Texture)) {
              throw new Error(`MaterialLoader: texture reference "${value.url}" did not resolve to a Texture.`);
            }
            textures.set(key, texture);
          })
        );
      }
    }
    await Promise.all(texturePromises);

    const material = new Material(resourceManager.engine, shader);
    try {
      material.name = name;
      const materialShaderData = material.shaderData;
      for (const [key, { type, value }] of properties) {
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
        }
      }

      for (const { name, value } of macros ?? []) {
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
