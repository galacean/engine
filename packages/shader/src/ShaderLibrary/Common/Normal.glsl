#ifndef NORMAL_INCLUDED
#define NORMAL_INCLUDED

#define MIN_PERCEPTUAL_ROUGHNESS 0.045

float getAARoughnessFactor(vec3 normal) {
    // Kaplanyan 2016, "Stable specular highlights"
    // Tokuyoshi 2017, "Error Reduction and Simplification for Shading Anti-Aliasing"
    // Tokuyoshi and Kaplanyan 2019, "Improved Geometric Specular Antialiasing"
    vec3 dxy = max( abs(dFdx(normal)), abs(dFdy(normal)) );
    return max( max(dxy.x, dxy.y), dxy.z );
}

float getEffectiveRoughness(float roughness, vec3 normal) {
    return max(MIN_PERCEPTUAL_ROUGHNESS, min(roughness + getAARoughnessFactor(normal), 1.0));
}

vec3 getWorldNormalFromVertex(vec3 normalWS, bool isFrontFacing) {
    return normalize(normalWS) * (float(isFrontFacing) * 2.0 - 1.0);
}

vec3 getWorldNormalFromDerivatives(vec3 positionWS, bool isFrontFacing) {
    vec3 normal = normalize(cross(dFdx(positionWS), dFdy(positionWS))) * camera_ProjectionParams.x;
    return normal * (float(isFrontFacing) * 2.0 - 1.0);
}

vec3 getNormalByNormalTexture(mat3 tbn, sampler2D normalTexture, float normalIntensity, vec2 uv, bool isFrontFacing){
    vec3 normal = (texture2D(normalTexture, uv)).rgb;
    normal = normalize(tbn * ((2.0 * normal - 1.0) * vec3(normalIntensity, normalIntensity, 1.0)));
    normal *= float( isFrontFacing ) * 2.0 - 1.0;

    return normal;
}

mat3 getTBNByDerivatives(vec2 uv, vec3 normal, vec3 position, bool isFrontFacing){
        uv = isFrontFacing? uv: -uv;
        // ref: http://www.thetenthplanet.de/archives/1180
        // get edge vectors of the pixel triangle
	    vec3 dp1 = dFdx(position);
	    vec3 dp2 = dFdy(position);
	    vec2 duv1 = dFdx(uv);
	    vec2 duv2 = dFdy(uv);
	    // solve the linear system
	    vec3 dp2perp = cross(dp2, normal);
	    vec3 dp1perp = cross(normal, dp1);
	    vec3 tangent = dp2perp * duv1.x + dp1perp * duv2.x;
	    vec3 bitangent = dp2perp * duv1.y + dp1perp * duv2.y;
	    // construct a scale-invariant frame 
        float denom = max( dot(tangent, tangent), dot(bitangent, bitangent) );
        float invmax = (denom == 0.0) ? 0.0 : camera_ProjectionParams.x / sqrt( denom );
	    return mat3(tangent * invmax, bitangent * invmax, normal);
}


#endif