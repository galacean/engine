#ifndef SKIN_INCLUDED
#define SKIN_INCLUDED

#ifdef RENDERER_HAS_SKIN
    #ifdef RENDERER_USE_JOINT_TEXTURE
        sampler2D renderer_JointSampler;
        vec4 getJointRow(int joint, int row) {
            return texelFetch(renderer_JointSampler, ivec2(row, joint), 0);
        }
    #else
        vec4 renderer_JointMatrix[RENDERER_JOINTS_NUM * 3];
        vec4 getJointRow(int joint, int row) {
            return renderer_JointMatrix[joint * 3 + row];
        }
    #endif

    vec4 blendJointRow(ivec4 joints, vec4 weights, int row) {
        return weights.x * getJointRow(joints.x, row) +
               weights.y * getJointRow(joints.y, row) +
               weights.z * getJointRow(joints.z, row) +
               weights.w * getJointRow(joints.w, row);
    }

    mat4 getSkinMatrix(Attributes attributes) {
        ivec4 joints = ivec4(attributes.JOINTS_0);
        vec4 r0 = blendJointRow(joints, attributes.WEIGHTS_0, 0);
        vec4 r1 = blendJointRow(joints, attributes.WEIGHTS_0, 1);
        vec4 r2 = blendJointRow(joints, attributes.WEIGHTS_0, 2);
        return mat4(
            vec4(r0.x, r1.x, r2.x, 0.0),
            vec4(r0.y, r1.y, r2.y, 0.0),
            vec4(r0.z, r1.z, r2.z, 0.0),
            vec4(r0.w, r1.w, r2.w, dot(attributes.WEIGHTS_0, vec4(1.0)))
        );
    }
#endif

#endif
