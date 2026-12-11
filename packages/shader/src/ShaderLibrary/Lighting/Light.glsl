#ifndef LIGHT_INCLUDED
#define LIGHT_INCLUDED


ivec4 renderer_Layer;

// 运行时灯数：(点光数, 聚光数, 0, 0)。灯数据一律从灯数据纹理取，纹理容量由 CPU 侧
// 决定（MAX_LIGHT_DATA），shader 侧不再有 uniform 数组容量上限，循环读到这里的计数就 break。
vec4 scene_LightCounts;

// 灯数据纹理：一盏灯占 4 个 RGBA32F 纹素 —— (位置 xyz, 距离)、(颜色 rgb, 0)、
// (方向 xyz, 角度余弦)、(半影余弦, 图层掩码低 16 位, 图层掩码高 16 位, 0)，一行 64 盏。
sampler2D scene_LightDataTexture;
// (每行盏数, 行数, 点光数, 聚光数)
vec4 scene_LightDataParams;

// 每盏灯的纹素数，与 CPU 侧 LightTileCulling.LIGHT_DATA_TEXELS 对应。
const int LIGHT_DATA_TEXELS = 4;
// 灯循环的统一上界，与 CPU 侧 MAX_LIGHT_DATA 对应；真实灯数由 scene_LightCounts 截断。
const int LIGHT_ITER_MAX = 256;

vec4 fetchLightTexel(int lightIndex, int texel) {
    int perRow = int(scene_LightDataParams.x);
    int row = lightIndex / perRow;
    int col = lightIndex - row * perRow;
    vec2 uv = vec2(
        (float(col * LIGHT_DATA_TEXELS + texel) + 0.5) / float(perRow * LIGHT_DATA_TEXELS),
        (float(row) + 0.5) / scene_LightDataParams.y
    );
    return texture2D(scene_LightDataTexture, uv);
}

ivec2 lightTexelCullingMask(int lightIndex) {
    vec4 texel3 = fetchLightTexel(lightIndex, 3);
    return ivec2(int(texel3.y + 0.5), int(texel3.z + 0.5));
}
#ifndef GRAPHICS_API_WEBGL2
    bool isBitSet(float value, float mask, float bitIndex){
        return mod(floor(value / pow(2.0, bitIndex)), 2.0) == 1.0 && mod(floor(mask / pow(2.0, bitIndex)), 2.0) == 1.0;
    }
#endif

bool isRendererCulledByLight(ivec2 rendererLayer, ivec2 lightCullingMask){
    #ifdef GRAPHICS_API_WEBGL2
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

// 点光/聚光的距离衰减：反平方 + 仅在 cutoff 有限时做窗口平滑。
// cutoff 为 Infinity 时退化成纯反平方（不做清零），这样远距离光源不会凭空消失。
// d = 0 用 1e-4 钳住避免除零爆成 Infinity。
// 不用 isinf：GLSL ES 1.00 没有这个内建，用数值上界判断对 WebGL1 才安全。
float distanceAttenuation(float d, float cutoff) {
    float att = 1.0 / max(d * d, 1e-4);
    if (cutoff < 1e30) {
        float f = min((d * d) / (cutoff * cutoff), 1.0);
        float s = 1.0 - f * f;
        att *= s * s;
    }
    return att;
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
struct PointLight {
    vec3 color;
    vec3 position;
    float distance;
};

PointLight getPointLight(int index){
    PointLight light;
    vec4 texel0 = fetchLightTexel(index, 0);
    vec4 texel1 = fetchLightTexel(index, 1);
    light.position = texel0.xyz;
    light.distance = texel0.w;
    light.color = texel1.rgb;
    return light;
}

PointLight getPointLightAt(int pointIndex){
    // 点光在灯数据纹理里排在图块灯序号的前面，序号直接就是 pointIndex。
    return getPointLight(pointIndex);
}


// Spot light
struct SpotLight {
    vec3 color;
    vec3 position;
    vec3 direction;
    float distance;
    float angleCos;
    float penumbraCos;
};

SpotLight getSpotLight(int index){
    SpotLight light;
    vec4 texel0 = fetchLightTexel(index, 0);
    vec4 texel1 = fetchLightTexel(index, 1);
    vec4 texel2 = fetchLightTexel(index, 2);
    vec4 texel3 = fetchLightTexel(index, 3);
    light.position = texel0.xyz;
    light.distance = texel0.w;
    light.color = texel1.rgb;
    light.direction = texel2.xyz;
    light.angleCos = texel2.w;
    light.penumbraCos = texel3.x;
    return light;
}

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
