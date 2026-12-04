use crate::Vec3;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rotation {
    xyz: Vec3,
    w: f32,
}

impl Rotation {
    fn rotate(self, v: Vec3) -> Vec3 {
        let t = self.xyz.cross(v) * 2.0;
        v + t * self.w + self.xyz.cross(t)
    }
    fn inverse(self) -> Self {
        Self {
            xyz: self.xyz * -1.0,
            w: self.w,
        }
    }
    fn interpolate(self, rhs: Self, t: f32) -> Self {
        let sign = if self.xyz.dot(rhs.xyz) + self.w * rhs.w < 0.0 {
            -1.0
        } else {
            1.0
        };
        let xyz = self.xyz.lerp(rhs.xyz * sign, t);
        let w = self.w + (rhs.w * sign - self.w) * t;
        let inverse_length = 1.0 / (xyz.dot(xyz) + w * w).sqrt();
        Self {
            xyz: xyz * inverse_length,
            w: w * inverse_length,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Pose {
    center: Vec3,
    rotation: Rotation,
    dims: Vec3,
}

impl Pose {
    fn interpolate(self, rhs: Self, t: f32) -> Self {
        Self {
            center: self.center.lerp(rhs.center, t),
            rotation: self.rotation.interpolate(rhs.rotation, t),
            dims: self.dims.lerp(rhs.dims, t),
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct Collider {
    kind: u32,
    friction: f32,
    previous: Pose,
    current: Pose,
}

impl Collider {
    pub(super) fn solve(
        &self,
        positions: &mut [Vec3],
        previous: &[Vec3],
        inverse_mass: &[f32],
        t0: f32,
        t1: f32,
        margin: f32,
    ) {
        let pose = self.previous.interpolate(self.current, t1);
        let old = self.previous.interpolate(self.current, t0);
        let inverse_rotation = pose.rotation.inverse();
        let radius = match self.kind {
            0 => pose.dims.x,
            1 => pose.dims.z + pose.dims.x.max(pose.dims.y),
            2 => pose.dims.length(),
            _ => f32::INFINITY,
        } + margin;
        let radius2 = radius * radius;
        for (i, p) in positions.iter_mut().enumerate() {
            if inverse_mass[i] == 0.0 {
                continue;
            }
            let offset = *p - pose.center;
            if self.kind != 3 && offset.dot(offset) > radius2 {
                continue;
            }
            let local = inverse_rotation.rotate(offset);
            let (distance, normal) = match self.kind {
                0 => sphere(local, pose.dims.x),
                1 => tapered_capsule(local, pose.dims),
                2 => box_contact(local, pose.dims),
                3 => (local.y, Vec3::Y),
                _ => unreachable!(),
            };
            let depth = margin - distance;
            if depth <= 0.0 {
                continue;
            }
            let world_normal = pose.rotation.rotate(normal);
            *p = *p + world_normal * depth;
            if self.friction > 0.0 {
                let contact = local - normal * distance;
                let surface_motion = (pose.center - old.center)
                    + (pose.rotation.rotate(contact) - old.rotation.rotate(contact));
                let relative = (*p - previous[i]) - surface_motion;
                let tangent = relative - world_normal * relative.dot(world_normal);
                let length = tangent.length();
                if length > 0.0 {
                    *p = *p - tangent * (self.friction * depth / length).min(1.0);
                }
            }
        }
    }
}

fn sphere(offset: Vec3, radius: f32) -> (f32, Vec3) {
    let length = offset.length();
    let normal = if length > 0.0 {
        offset * (1.0 / length)
    } else {
        Vec3::X
    };
    (length - radius, normal)
}

fn tapered_capsule(p: Vec3, dims: Vec3) -> (f32, Vec3) {
    let (r0, r1, half) = (dims.x, dims.y, dims.z);
    let delta = r1 - r0;
    let axis = 2.0 * half;
    if delta.abs() >= axis {
        return if delta >= 0.0 {
            sphere(p - Vec3::Y * half, r1)
        } else {
            sphere(p + Vec3::Y * half, r0)
        };
    }
    // In the (radius,y) plane the common tangent has direction (s,c).
    // Its normal (c,-s) touches both spheres at the cap/cone boundaries.
    let s = delta / axis;
    let c = (1.0 - s * s).sqrt();
    let radial = Vec3::new(p.x, 0.0, p.z);
    let rho = radial.length();
    let y = p.y + half;
    let along = rho * s + y * c;
    if along <= 0.0 {
        return sphere(p + Vec3::Y * half, r0);
    }
    if along >= axis * c {
        return sphere(p - Vec3::Y * half, r1);
    }
    (
        rho * c - y * s - r0,
        radial.unit_or(Vec3::X) * c - Vec3::Y * s,
    )
}

fn box_contact(p: Vec3, dims: Vec3) -> (f32, Vec3) {
    let q = Vec3::new(p.x.abs() - dims.x, p.y.abs() - dims.y, p.z.abs() - dims.z);
    let outside = Vec3::new(
        q.x.max(0.0) * p.x.signum(),
        q.y.max(0.0) * p.y.signum(),
        q.z.max(0.0) * p.z.signum(),
    );
    let length = outside.length();
    if length > 0.0 {
        return (length, outside * (1.0 / length));
    }
    if q.x >= q.y && q.x >= q.z {
        (q.x, Vec3::X * p.x.signum())
    } else if q.y >= q.z {
        (q.y, Vec3::Y * p.y.signum())
    } else {
        (q.z, Vec3::new(0.0, 0.0, p.z.signum()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cone_normal_and_containment() {
        let dims = Vec3::new(0.25, 1.25, 1.0);
        let (d, n) = tapered_capsule(Vec3::new(0.5, 0.0, 0.0), dims);
        assert!((n.y + 0.5).abs() < 1e-6);
        let surface = Vec3::new(0.5, 0.0, 0.0) - n * d;
        assert!(tapered_capsule(surface, dims).0.abs() < 1e-6);
        for (r0, r1, center) in [(0.1, 3.0, 1.0), (3.0, 0.1, -1.0)] {
            let p = Vec3::new(0.7, -0.3, 0.0);
            assert_eq!(
                tapered_capsule(p, Vec3::new(r0, r1, 1.0)),
                sphere(p - Vec3::Y * center, 3.0)
            );
        }
    }
    #[test]
    fn abi_stride() {
        assert_eq!(std::mem::size_of::<Collider>(), 22 * 4);
        assert_eq!(std::mem::size_of::<crate::Pin>(), 8 * 4);
        assert_eq!(std::mem::size_of::<crate::Params>(), 16 * 4);
    }
}
