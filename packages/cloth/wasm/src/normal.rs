use crate::{ClothInstance, Vec3};

impl ClothInstance {
    pub(super) fn write_surface(&mut self) {
        let has_tangents = !self.rest_tangents.is_empty();
        self.normals.fill(Vec3::ZERO);
        self.tangents.fill(Vec3::ZERO);
        self.bitangents.fill(Vec3::ZERO);
        for tri in &self.triangles {
            let vertices = tri.map(|v| v as usize);
            let [a, b, c] = vertices.map(|v| self.positions[self.render_map[v] as usize]);
            let e1 = b - a;
            let e2 = c - a;
            let normal = e1.cross(e2) * self.winding;
            for v in vertices {
                let group = self.groups[v] as usize;
                self.normals[group] = self.normals[group] + normal;
            }
            if has_tangents {
                let [uv0, uv1, uv2] = vertices.map(|v| self.uv[v]);
                let (u1, v1) = (uv1[0] - uv0[0], uv1[1] - uv0[1]);
                let (u2, v2) = (uv2[0] - uv0[0], uv2[1] - uv0[1]);
                let det = u1 * v2 - u2 * v1;
                if det.abs() > 1e-12 {
                    let tangent = (e1 * v2 - e2 * v1) * (1.0 / det);
                    let bitangent = (e2 * u1 - e1 * u2) * (1.0 / det);
                    for v in vertices {
                        self.tangents[v] = self.tangents[v] + tangent;
                        self.bitangents[v] = self.bitangents[v] + bitangent;
                    }
                }
            }
        }
        let mut min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
        let mut max = min * -1.0;
        let stride = if has_tangents { 10 } else { 6 };
        for (v, out) in self.output.chunks_exact_mut(stride).enumerate() {
            let p = self.positions[self.render_map[v] as usize];
            let n = self.normals[self.groups[v] as usize].unit_or(Vec3::Y);
            out[..6].copy_from_slice(&[p.x, p.y, p.z, n.x, n.y, n.z]);
            if has_tangents {
                let source = self.tangents[v];
                let mut t = source - n * n.dot(source);
                let w;
                if t.dot(t) > 1e-20 {
                    t = t.unit_or(Vec3::X);
                    w = if n.cross(t).dot(self.bitangents[v]) < 0.0 {
                        -1.0
                    } else {
                        1.0
                    };
                } else {
                    let [x, y, z, sign] = self.rest_tangents[v];
                    let rest = Vec3::new(x, y, z);
                    let axis = if n.x.abs() < 0.9 { Vec3::X } else { Vec3::Y };
                    t = (rest - n * n.dot(rest)).unit_or(n.cross(axis).unit_or(Vec3::X));
                    w = sign;
                }
                out[6..10].copy_from_slice(&[t.x, t.y, t.z, w]);
            }
            min = Vec3::new(min.x.min(p.x), min.y.min(p.y), min.z.min(p.z));
            max = Vec3::new(max.x.max(p.x), max.y.max(p.y), max.z.max(p.z));
        }
        self.bounds = [min.x, min.y, min.z, max.x, max.y, max.z];
    }
}
