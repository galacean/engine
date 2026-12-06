#ifndef SKIN_INCLUDED
#define SKIN_INCLUDED


#ifdef RENDERER_HAS_SKIN
    #ifdef RENDERER_USE_BAKED_SKIN
        sampler2D renderer_JointSampler;
        vec4 renderer_BakedSkinParam;

        mat3x4 fetchBakedRows(int col, int row) {
            return mat3x4(
                texelFetch(renderer_JointSampler, ivec2(col, row), 0),
                texelFetch(renderer_JointSampler, ivec2(col + 1, row), 0),
                texelFetch(renderer_JointSampler, ivec2(col + 2, row), 0)
            );
        }

        mat3x4 mixBakedRows(mat3x4 a, mat3x4 b, float t) {
            return mat3x4(mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t));
        }

        mat3x4 sampleBakedBone(float index, int f0, float frac) {
            int col = int(index) * 3;
            mat3x4 rows = fetchBakedRows(col, f0);
            if (frac > 0.0) {
                rows = mixBakedRows(rows, fetchBakedRows(col, f0 + 1), frac);
            }
            return rows;
        }

        mat3x4 sampleBakedSkin(Attributes attr, float frame) {
            int f0 = int(floor(frame));
            float frac = frame - float(f0);
            return attr.WEIGHTS_0.x * sampleBakedBone(attr.JOINTS_0.x, f0, frac)
                 + attr.WEIGHTS_0.y * sampleBakedBone(attr.JOINTS_0.y, f0, frac)
                 + attr.WEIGHTS_0.z * sampleBakedBone(attr.JOINTS_0.z, f0, frac)
                 + attr.WEIGHTS_0.w * sampleBakedBone(attr.JOINTS_0.w, f0, frac);
        }
    #elif defined(RENDERER_USE_JOINT_TEXTURE)
        sampler2D renderer_JointSampler;
        float renderer_JointCount;

        mat4 getJointMatrix(sampler2D smp, float index){
            int row = int(index);

            vec4 m0 = texelFetch(smp, ivec2(0, row), 0);
            vec4 m1 = texelFetch(smp, ivec2(1, row), 0);
            vec4 m2 = texelFetch(smp, ivec2(2, row), 0);
            vec4 m3 = texelFetch(smp, ivec2(3, row), 0);

            return mat4(m0, m1, m2, m3);
        }
    #else
        mat4 renderer_JointMatrix[ RENDERER_JOINTS_NUM ];
    #endif

    mat4 getSkinMatrix(Attributes attributes){
        #ifdef RENDERER_USE_BAKED_SKIN
            mat3x4 rows = sampleBakedSkin(attributes, renderer_BakedSkinParam.x);
            if (renderer_BakedSkinParam.z > 0.0) {
                rows = mixBakedRows(rows, sampleBakedSkin(attributes, renderer_BakedSkinParam.y), renderer_BakedSkinParam.z);
            }
            mat4 skinMatrix = transpose(mat4(rows[0], rows[1], rows[2], vec4(0.0, 0.0, 0.0, dot(attributes.WEIGHTS_0, vec4(1.0)))));
        #elif defined(RENDERER_USE_JOINT_TEXTURE)
            mat4 skinMatrix =
                attributes.WEIGHTS_0.x * getJointMatrix(renderer_JointSampler, attributes.JOINTS_0.x ) +
                attributes.WEIGHTS_0.y * getJointMatrix(renderer_JointSampler, attributes.JOINTS_0.y ) +
                attributes.WEIGHTS_0.z * getJointMatrix(renderer_JointSampler, attributes.JOINTS_0.z ) +
                attributes.WEIGHTS_0.w * getJointMatrix(renderer_JointSampler, attributes.JOINTS_0.w );
        #else
            mat4 skinMatrix =
                attributes.WEIGHTS_0.x * renderer_JointMatrix[ int( attributes.JOINTS_0.x ) ] +
                attributes.WEIGHTS_0.y * renderer_JointMatrix[ int( attributes.JOINTS_0.y ) ] +
                attributes.WEIGHTS_0.z * renderer_JointMatrix[ int( attributes.JOINTS_0.z ) ] +
                attributes.WEIGHTS_0.w * renderer_JointMatrix[ int( attributes.JOINTS_0.w ) ];
        #endif

        return skinMatrix;
    }

#endif


#endif