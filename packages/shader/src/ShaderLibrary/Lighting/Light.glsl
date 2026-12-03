#ifndef LIGHT_INCLUDED
#define LIGHT_INCLUDED


ivec4 renderer_Layer;

// 运行时灯数：(点光数, 聚光数, 0, 0)。灯数据仍走 uniform 数组，数组长度由固定的
// SCENE_POINT_LIGHT_COUNT / SCENE_SPOT_LIGHT_COUNT 决定，循环读到这里的计数就 break，
// 因此增删灯只改 uniform、不触发材质重编译。
vec4 scene_LightCounts;
#ifndef GRAPHICS_API_WEBGL2
    bool isBitSet(float value, float mask, float bitIndex){
        return mod(floor(value / pow(2.0, bitIndex)), 2.0) == 1.0 && mod(floor(mask / pow(2.0, bitIndex)), 2.0) == 1.0;
    }
#endif

bool isRendererCulledByLight(ivec2 rendererLayer, ivec2 lightCullingMask){    #ifdef GRAPHICS_API_WEBGL2
    return !((rendererLayer.x & lightCullingMask.x) != 0 || (rendererLayer.y & lightCullingMask.y) != 0);
    #else
    for (int i = 0; i < 16; i++) {
        if (isBitSet( float(rendererLayer.x), float(lightCullingMask.x), float(i)) || isBitSet( float(rendererLayer.y), float(lightCullingMask.y), float(i))) {
            return false;
        }
    }
    return true;
    #endif
}

// 逐图块灯数据（前向与前向+ 共用）。
// 声明放在宏外面，宏只控制使用处：否则某些宏配置下会报「标识符不可用」。
// 掩码：一个图块连着 MASK_TEXELS 个纹素，每个纹素 r/g/b/a 各承载 8 盏灯，
// 所以单图块能表达 MASK_TEXELS × 32 盏灯。序号先点光后聚光，与 CPU 端
// LightTileCulling 的编排一致。
sampler2D scene_LightTileMask;
vec4 scene_LightTileParams;
vec2 scene_LightTileOrigin;
// (每图块纹素数, tilesX, tilesY, 0)
vec4 scene_LightTileMaskParams;
// 灯索引列表：一个图块连着 LIST_SLOTS 个纹素，值为灯序号 + 1；配套一张每图块灯数纹理。
sampler2D scene_LightTileIndices;
sampler2D scene_LightTileCounts;
// (列表纹理宽, 列表纹理高, 每图块槽位, 可入列表的灯数)
vec4 scene_LightTileListParams;
#ifdef SCENE_LIGHT_TILE_CULLING
    // ndcPos 是视口内归一化坐标（0 到 1，原点在左下）。
    // 这里不用 gl_FragCoord：Light.glsl 同时进入 vertex 与 fragment 两份源码，
    // 而 gl_FragCoord 在 vertex 阶段不可用，一旦被引用整份 vertex 编译就会失败。
    // 前向路径改用 Varyings.positionCS 反算，两条路径都能编译。
    bool isLightInTileForward(vec2 ndcPos, int lightIndex) {
        // 灯数超过掩码容量时，只有前 scene_LightTileParams.w 盏进了掩码，
        // 序号更大的灯直接当作「覆盖所有图块」，保证一盏灯都不会被误剔除。
        if (lightIndex >= int(scene_LightTileParams.w)) {
            return true;
        }

        vec2 tilePos = floor(ndcPos * scene_LightTileParams.xy);
        float maskTexels = scene_LightTileMaskParams.x;
        int texelIndex = lightIndex >> 5;
        // 图块在纹理里按行排布，一个图块占 maskTexels 个连续纹素
        vec2 uv = vec2(
            (tilePos.x * maskTexels + float(texelIndex) + 0.5) / (scene_LightTileParams.x * maskTexels),
            (tilePos.y + 0.5) / scene_LightTileParams.y
        );
        vec4 texel = texture2D(scene_LightTileMask, uv);

        int channel = (lightIndex >> 3) & 3;
        float packed = channel == 0 ? texel.r : (channel == 1 ? texel.g : (channel == 2 ? texel.b : texel.a));
        // 满 255 时 floor(x * 255 + 0.5) 会落到 255.0，刚好填满 8 位。
        packed = floor(packed * 255.0 + 0.5);

        int bitIndex = lightIndex & 7;
        float slot = floor(packed / pow(2.0, float(bitIndex)));

        return mod(slot, 2.0) >= 1.0;
    }
#endif

// Directional light
#ifdef SCENE_DIRECT_LIGHT_COUNT

    struct DirectLight {
        vec3 color;
        vec3 direction;
    };

    ivec2 scene_DirectLightCullingMask[SCENE_DIRECT_LIGHT_COUNT];
    vec3 scene_DirectLightColor[SCENE_DIRECT_LIGHT_COUNT];
    vec3 scene_DirectLightDirection[SCENE_DIRECT_LIGHT_COUNT];

    #ifdef GRAPHICS_API_WEBGL2
        DirectLight getDirectLight(int index){
            DirectLight light;
            light.color = scene_DirectLightColor[index];
            light.direction = scene_DirectLightDirection[index];
    
            return light;
        }
    #endif

#endif


// Point light
#ifdef SCENE_POINT_LIGHT_COUNT

    struct PointLight {
        vec3 color;
        vec3 position;
        float distance;
    };

    ivec2 scene_PointLightCullingMask[ SCENE_POINT_LIGHT_COUNT ];
    vec3 scene_PointLightColor[ SCENE_POINT_LIGHT_COUNT ];
    vec3 scene_PointLightPosition[ SCENE_POINT_LIGHT_COUNT ];
    float scene_PointLightDistance[ SCENE_POINT_LIGHT_COUNT ];

    #ifdef GRAPHICS_API_WEBGL2
        PointLight getPointLight(int index){
            PointLight light;
            light.color = scene_PointLightColor[index];
            light.position = scene_PointLightPosition[index];
            light.distance = scene_PointLightDistance[index];

            return light;
        }
    #endif

#endif


// Spot light
#ifdef SCENE_SPOT_LIGHT_COUNT

    struct SpotLight {
        vec3 color;
        vec3 position;
        vec3 direction;
        float distance;
        float angleCos;
        float penumbraCos;
    };

    ivec2 scene_SpotLightCullingMask[ SCENE_SPOT_LIGHT_COUNT ];
    vec3 scene_SpotLightColor[ SCENE_SPOT_LIGHT_COUNT ];
    vec3 scene_SpotLightPosition[ SCENE_SPOT_LIGHT_COUNT ];
    vec3 scene_SpotLightDirection[ SCENE_SPOT_LIGHT_COUNT ];
    float scene_SpotLightDistance[ SCENE_SPOT_LIGHT_COUNT ];
    float scene_SpotLightAngleCos[ SCENE_SPOT_LIGHT_COUNT ];
    float scene_SpotLightPenumbraCos[ SCENE_SPOT_LIGHT_COUNT ];

    #ifdef GRAPHICS_API_WEBGL2
        SpotLight getSpotLight(int index){
            SpotLight light;
            light.color = scene_SpotLightColor[index];
            light.position = scene_SpotLightPosition[index];
            light.direction = scene_SpotLightDirection[index];
            light.distance = scene_SpotLightDistance[index];
            light.angleCos = scene_SpotLightAngleCos[index];
            light.penumbraCos = scene_SpotLightPenumbraCos[index];

            return light;
        }
    #endif


#endif

// Ambient light
struct EnvMapLight {
    vec3 diffuse;
    float mipMapLevel;
    float diffuseIntensity;
    float specularIntensity;
};


EnvMapLight scene_EnvMapLight;

#ifdef SCENE_USE_SH
    vec3 scene_EnvSH[9];
#endif

#ifdef SCENE_USE_SPECULAR_ENV
    samplerCube scene_EnvSpecularSampler;
#endif




#endif
