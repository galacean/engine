//! The handle points to a 15-word address table. All buffers belong to this instance;
//! only the collider address can change before destruction. JS refreshes views on memory growth.
mod collision;
mod normal;
mod solver;

use collision::Collider;
use std::ops::{Add, Mul, Sub};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Vec3 {
    x: f32,
    y: f32,
    z: f32,
}

impl Vec3 {
    const ZERO: Self = Self::new(0.0, 0.0, 0.0);
    const X: Self = Self::new(1.0, 0.0, 0.0);
    const Y: Self = Self::new(0.0, 1.0, 0.0);

    #[inline(always)]
    const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }
    #[inline(always)]
    fn dot(self, b: Self) -> f32 {
        self.x * b.x + self.y * b.y + self.z * b.z
    }
    #[inline(always)]
    fn cross(self, b: Self) -> Self {
        Self::new(
            self.y * b.z - self.z * b.y,
            self.z * b.x - self.x * b.z,
            self.x * b.y - self.y * b.x,
        )
    }
    #[inline(always)]
    fn length(self) -> f32 {
        self.dot(self).sqrt()
    }
    #[inline(always)]
    fn unit_or(self, fallback: Self) -> Self {
        let len = self.length();
        if len > 1e-12 {
            self * (1.0 / len)
        } else {
            fallback
        }
    }
    #[inline(always)]
    fn lerp(self, b: Self, t: f32) -> Self {
        self + (b - self) * t
    }
}

impl Add for Vec3 {
    type Output = Self;
    #[inline(always)]
    fn add(self, b: Self) -> Self {
        Self::new(self.x + b.x, self.y + b.y, self.z + b.z)
    }
}
impl Sub for Vec3 {
    type Output = Self;
    #[inline(always)]
    fn sub(self, b: Self) -> Self {
        Self::new(self.x - b.x, self.y - b.y, self.z - b.z)
    }
}
impl Mul<f32> for Vec3 {
    type Output = Self;
    #[inline(always)]
    fn mul(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Pin {
    particle: u32,
    weight: f32,
    previous: Vec3,
    current: Vec3,
}

#[repr(C)]
#[derive(Default)]
struct Params {
    gravity: Vec3,
    wind: Vec3,
    turbulence: f32,
    drag: f32,
    lift: f32,
    damping: f32,
    density: f32,
    stretch_compliance: f32,
    bend_compliance: f32,
    tether_slack: f32,
    margin: f32,
    frequency: f32,
}

#[repr(C)]
pub struct ClothInstance {
    addresses: [u32; 15],
    rest: Vec<Vec3>,
    render_map: Vec<u32>,
    groups: Vec<u32>,
    triangles: Vec<[u32; 3]>,
    stretch: Edges,
    bend: Edges,
    uv: Vec<[f32; 2]>,
    rest_tangents: Vec<[f32; 4]>,
    anchors: Vec<u32>,
    tether_lengths: Vec<f32>,
    pins: Vec<Pin>,
    colliders: Vec<Collider>,
    params: Params,
    output: Vec<f32>,
    bounds: [f32; 6],
    positions: Vec<Vec3>,
    previous: Vec<Vec3>,
    acceleration: Vec<Vec3>,
    rest_area: Vec<f32>,
    inverse_mass: Vec<f32>,
    mass_density: f32,
    normals: Vec<Vec3>,
    tangents: Vec<Vec3>,
    bitangents: Vec<Vec3>,
    winding: f32,
    remainder: f32,
    time: f32,
}

struct Edges {
    pairs: Vec<[u32; 2]>,
    lengths: Vec<f32>,
}

impl Edges {
    fn new(count: usize) -> Self {
        Self {
            pairs: vec![[0; 2]; count],
            lengths: vec![0.0; count],
        }
    }
}

#[no_mangle]
pub extern "C" fn cloth_create_v1(
    particles: usize,
    render_vertices: usize,
    triangles: usize,
    stretch_edges: usize,
    bend_edges: usize,
    has_tangents: u32,
) -> *mut ClothInstance {
    let tangent_count = if has_tangents != 0 {
        render_vertices
    } else {
        0
    };
    let mut c = Box::new(ClothInstance {
        addresses: [0; 15],
        rest: vec![Vec3::ZERO; particles],
        render_map: vec![0; render_vertices],
        groups: vec![0; render_vertices],
        triangles: vec![[0; 3]; triangles],
        stretch: Edges::new(stretch_edges),
        bend: Edges::new(bend_edges),
        uv: vec![[0.0; 2]; render_vertices],
        rest_tangents: vec![[0.0; 4]; tangent_count],
        anchors: vec![u32::MAX; particles],
        tether_lengths: vec![0.0; particles],
        pins: vec![Pin::default(); particles],
        colliders: Vec::new(),
        params: Params::default(),
        output: vec![0.0; render_vertices * 6 + tangent_count * 4],
        bounds: [0.0; 6],
        positions: vec![Vec3::ZERO; particles],
        previous: vec![Vec3::ZERO; particles],
        acceleration: vec![Vec3::ZERO; particles],
        rest_area: vec![0.0; particles],
        inverse_mass: vec![0.0; particles],
        mass_density: 0.0,
        normals: vec![Vec3::ZERO; render_vertices],
        tangents: vec![Vec3::ZERO; tangent_count],
        bitangents: vec![Vec3::ZERO; tangent_count],
        winding: 1.0,
        remainder: 0.0,
        time: 0.0,
    });
    c.addresses = [
        c.rest.as_mut_ptr() as u32,
        c.render_map.as_mut_ptr() as u32,
        c.groups.as_mut_ptr() as u32,
        c.triangles.as_mut_ptr() as u32,
        c.stretch.pairs.as_mut_ptr() as u32,
        c.bend.pairs.as_mut_ptr() as u32,
        c.uv.as_mut_ptr() as u32,
        if tangent_count == 0 {
            0
        } else {
            c.rest_tangents.as_mut_ptr() as u32
        },
        c.anchors.as_mut_ptr() as u32,
        c.tether_lengths.as_mut_ptr() as u32,
        c.pins.as_mut_ptr() as u32,
        0,
        &mut c.params as *mut Params as u32,
        c.output.as_mut_ptr() as u32,
        c.bounds.as_mut_ptr() as u32,
    ];
    Box::into_raw(c)
}

#[no_mangle]
pub extern "C" fn cloth_reserve_colliders(c: &mut ClothInstance, capacity: usize) {
    if capacity > c.colliders.len() {
        c.colliders.resize(capacity, Collider::default());
        c.addresses[11] = c.colliders.as_mut_ptr() as u32;
    }
}

#[no_mangle]
pub extern "C" fn cloth_reset(c: &mut ClothInstance, rest_winding_sign: i32) {
    c.winding = rest_winding_sign.signum() as f32;
    c.positions.copy_from_slice(&c.rest);
    cloth_clear_inertia(c);
    c.time = 0.0;
    c.rest_area.fill(0.0);
    for triangle in &c.triangles {
        let [a, b, d] = triangle.map(|v| c.render_map[v as usize] as usize);
        let share = (c.rest[b] - c.rest[a])
            .cross(c.rest[d] - c.rest[a])
            .length()
            / 6.0;
        for i in [a, b, d] {
            c.rest_area[i] += share;
        }
    }
    c.update_masses();
    for edges in [&mut c.stretch, &mut c.bend] {
        for (pair, length) in edges.pairs.iter().zip(&mut edges.lengths) {
            *length = (c.rest[pair[0] as usize] - c.rest[pair[1] as usize]).length();
        }
    }
    c.write_surface();
}

#[no_mangle]
pub extern "C" fn cloth_clear_inertia(c: &mut ClothInstance) {
    c.previous.copy_from_slice(&c.positions);
    c.remainder = 0.0;
}

#[no_mangle]
pub extern "C" fn cloth_step(
    c: &mut ClothInstance,
    frame_dt: f32,
    pin_count: usize,
    collider_count: usize,
) -> u32 {
    c.advance(frame_dt, pin_count, collider_count)
}

/// # Safety
/// The handle must be a live allocation returned by cloth_create_v1, consumed exactly once.
#[no_mangle]
pub unsafe extern "C" fn cloth_destroy(handle: *mut ClothInstance) {
    drop(Box::from_raw(handle));
}
