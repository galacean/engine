use crate::{ClothInstance, Edges, Vec3};

impl ClothInstance {
    pub(super) fn update_masses(&mut self) {
        self.mass_density = self.params.density;
        for (inverse, area) in self.inverse_mass.iter_mut().zip(&self.rest_area) {
            *inverse = 1.0 / (area * self.mass_density).max(1e-9);
        }
    }

    pub(super) fn advance(&mut self, dt: f32, pin_count: usize, collider_count: usize) -> u32 {
        if !(dt > 0.0) || !dt.is_finite() {
            return 0;
        }
        let h = 1.0 / self.params.frequency;
        let duration = dt.min(16.0 * h);
        let accumulated = self.remainder + duration;
        let steps = ((accumulated / h) as usize).min(16);
        if steps == 0 {
            self.remainder = accumulated;
            return 0;
        }
        if self.params.density != self.mass_density {
            self.update_masses();
        }
        for pin in &self.pins[..pin_count] {
            if pin.weight >= 1.0 {
                self.inverse_mass[pin.particle as usize] = 0.0;
            }
        }
        let h2 = h * h;
        let damping = self.params.damping.max(0.0);
        let stretch_alpha = self.params.stretch_compliance.max(0.0) / h2;
        let bend_alpha = self.params.bend_compliance.max(0.0) / h2;
        let tether_slack = self.params.tether_slack.max(0.0);
        let margin = self.params.margin.max(0.0);
        let retention = (-damping * h).exp();
        let mut t0 = 0.0;
        for i in 0..steps {
            let t1 = (((i + 1) as f32 * h - self.remainder) / duration).clamp(0.0, 1.0);
            self.acceleration.fill(self.params.gravity);
            if self.params.drag != 0.0 || self.params.lift != 0.0 {
                self.add_aerodynamics(h);
            }
            predict(
                &mut self.positions,
                &mut self.previous,
                &self.acceleration,
                retention,
                h2,
            );
            for pin in &self.pins[..pin_count] {
                let id = pin.particle as usize;
                let target = pin.previous.lerp(pin.current, t1);
                if pin.weight >= 1.0 {
                    self.positions[id] = target;
                } else if pin.weight > 0.0 {
                    // Weight parametrizes a mass-independent spring. At the reference
                    // step (240 Hz), a 0.5 anchor corrects half its positional error.
                    let alpha = (1.0 - pin.weight) / (pin.weight * 240.0 * 240.0 * h2);
                    self.positions[id] = self.positions[id].lerp(target, 1.0 / (1.0 + alpha));
                }
            }
            solve_edges(
                &mut self.positions,
                &self.inverse_mass,
                &self.stretch,
                stretch_alpha,
            );
            solve_edges(
                &mut self.positions,
                &self.inverse_mass,
                &self.bend,
                bend_alpha,
            );

            for (id, &anchor) in self.anchors.iter().enumerate() {
                if anchor == u32::MAX || self.inverse_mass[id] == 0.0 {
                    continue;
                }
                let base = self.positions[anchor as usize];
                let offset = self.positions[id] - base;
                let limit = self.tether_lengths[id] * (1.0 + tether_slack);
                let distance2 = offset.dot(offset);
                if distance2 > limit * limit {
                    self.positions[id] = base + offset * (limit / distance2.sqrt());
                }
            }
            for collider in &self.colliders[..collider_count] {
                collider.solve(
                    &mut self.positions,
                    &self.previous,
                    &self.inverse_mass,
                    t0,
                    t1,
                    margin,
                );
            }
            t0 = t1;
            self.time += h;
        }
        self.remainder = (accumulated - steps as f32 * h).max(0.0);
        for pin in &self.pins[..pin_count] {
            if pin.weight >= 1.0 {
                let id = pin.particle as usize;
                self.inverse_mass[id] = 1.0 / (self.rest_area[id] * self.mass_density).max(1e-9);
            }
        }
        self.write_surface();
        steps as u32
    }

    fn add_aerodynamics(&mut self, h: f32) {
        for triangle in &self.triangles {
            let [a, b, c] = triangle.map(|v| self.render_map[v as usize] as usize);
            let [p, q, r] = [self.positions[a], self.positions[b], self.positions[c]];
            let area_normal = (q - p).cross(r - p);
            let mut wind = self.params.wind;
            if self.params.turbulence != 0.0 {
                let center = (p + q + r) * (1.0 / 3.0);
                wind = wind + tri_noise_3d(center, self.time) * self.params.turbulence;
            }
            let displacement =
                (p - self.previous[a]) + (q - self.previous[b]) + (r - self.previous[c]);
            let relative = wind - displacement * (1.0 / (3.0 * h));
            let rel_dot_area = relative.dot(area_normal);
            if rel_dot_area == 0.0 {
                continue;
            }
            let speed = relative.length();
            if speed == 0.0 {
                continue;
            }
            // Dynamic pressure (air density 1) times projected triangle area, shared by three particles.
            let pressure = speed * rel_dot_area.abs() / 12.0;
            let direction = relative * (1.0 / speed);
            let force = if self.params.lift != 0.0 {
                let twice_area = area_normal.length();
                if twice_area == 0.0 {
                    continue;
                }
                let normal = area_normal * (1.0 / twice_area);
                let facing = normal * rel_dot_area.signum();
                let lift_axis = (facing - direction * facing.dot(direction)).unit_or(Vec3::ZERO);
                (direction * self.params.drag + lift_axis * self.params.lift) * pressure
            } else {
                direction * (self.params.drag * pressure)
            };
            for id in [a, b, c] {
                self.acceleration[id] = self.acceleration[id] + force * self.inverse_mass[id];
            }
        }
    }
}

#[inline(always)]
fn tri_wave(x: f32) -> f32 {
    let f = x - x.floor();
    1.0 - 4.0 * (f - 0.5).abs()
}

#[inline(always)]
fn tri_noise_3d(p: Vec3, t: f32) -> Vec3 {
    let f1 = 0.28;
    let f2 = 0.71;
    let o1 = Vec3::new(
        tri_wave(p.y * f1 + p.z * 0.19 + t * 0.35),
        tri_wave(p.z * f1 - p.x * 0.23 + t * 0.43),
        tri_wave(p.x * f1 + p.y * 0.17 - t * 0.31),
    );
    let o2 = Vec3::new(
        tri_wave(p.x * 0.53 - p.y * f2 + p.z * 0.41 + t * 0.89),
        tri_wave(p.y * 0.47 + p.z * f2 - p.x * 0.37 - t * 0.73),
        tri_wave(p.z * 0.61 - p.x * f2 - p.y * 0.29 + t * 0.97),
    );
    o1 * 0.65 + o2 * 0.35
}

fn solve_edges(positions: &mut [Vec3], inverse_mass: &[f32], edges: &Edges, alpha: f32) {
    for (pair, &rest) in edges.pairs.iter().zip(&edges.lengths) {
        let [a, b] = pair.map(|i| i as usize);
        let [wa, wb] = [inverse_mass[a], inverse_mass[b]];
        let delta = positions[b] - positions[a];
        let length = delta.length();
        if length == 0.0 || wa + wb == 0.0 {
            continue;
        }
        // One GS visit per substep: accumulated XPBD lambda starts at zero.
        let correction = delta * ((length - rest) / (length * (wa + wb + alpha)));
        positions[a] = positions[a] + correction * wa;
        positions[b] = positions[b] - correction * wb;
    }
}

fn predict(
    positions: &mut [Vec3],
    previous: &mut [Vec3],
    acceleration: &[Vec3],
    retention: f32,
    h2: f32,
) {
    #[cfg(not(target_feature = "simd128"))]
    let start = 0;
    #[cfg(target_feature = "simd128")]
    let start = {
        use std::arch::wasm32::*;
        let particles = positions.len() / 4 * 4;
        let keep = f32x4_splat(retention);
        let step = f32x4_splat(h2);
        // A block of four repr(C) xyz triples contains exactly three unaligned SIMD vectors.
        unsafe {
            let pos = positions.as_mut_ptr() as *mut v128;
            let prev = previous.as_mut_ptr() as *mut v128;
            let acc = acceleration.as_ptr() as *const v128;
            for i in 0..particles / 4 * 3 {
                let p = v128_load(pos.add(i));
                let velocity = f32x4_mul(f32x4_sub(p, v128_load(prev.add(i))), keep);
                let next = f32x4_add(
                    f32x4_add(p, velocity),
                    f32x4_mul(v128_load(acc.add(i)), step),
                );
                v128_store(prev.add(i), p);
                v128_store(pos.add(i), next);
            }
        }
        particles
    };
    for i in start..positions.len() {
        let p = positions[i];
        positions[i] = p + (p - previous[i]) * retention + acceleration[i] * h2;
        previous[i] = p;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cloth_create_v1, cloth_reset};

    #[test]
    fn reset_lumps_incident_area_and_floors_degenerate_mass() {
        let mut cloth = unsafe { Box::from_raw(cloth_create_v1(5, 5, 3, 0, 0, 0)) };
        cloth.rest.copy_from_slice(&[
            Vec3::ZERO,
            Vec3::X,
            Vec3::Y,
            Vec3::new(-4.0, 0.0, 0.0),
            Vec3::ZERO,
        ]);
        cloth.render_map.copy_from_slice(&[0, 1, 2, 3, 4]);
        cloth
            .triangles
            .copy_from_slice(&[[0, 1, 2], [0, 2, 3], [0, 0, 4]]);
        cloth.params.density = 6.0;
        cloth_reset(&mut cloth, 1);
        assert!((cloth.inverse_mass[0] - 0.2).abs() < 1e-6);
        assert!((cloth.inverse_mass[1] - 1.0).abs() < 1e-6);
        assert!((cloth.inverse_mass[3] - 0.25).abs() < 1e-6);
        assert!(cloth.inverse_mass[4].is_finite());
        assert!(cloth.output.iter().all(|x| x.is_finite()));
    }

    #[test]
    fn cross_edge_bending_uses_its_own_compliance_and_substep_size() {
        let mut cloth = unsafe { Box::from_raw(cloth_create_v1(4, 4, 2, 0, 1, 0)) };
        cloth
            .rest
            .copy_from_slice(&[Vec3::ZERO, Vec3::X, Vec3::Y, Vec3::new(1.0, 1.0, 0.0)]);
        cloth.render_map.copy_from_slice(&[0, 1, 2, 3]);
        cloth.triangles.copy_from_slice(&[[0, 1, 2], [1, 3, 2]]);
        cloth.bend.pairs[0] = [0, 3];
        cloth.params.density = 6.0;
        for frequency in [120.0, 240.0] {
            cloth.params.frequency = frequency;
            for compliance in [0.0, 0.0001] {
                cloth.params.bend_compliance = compliance;
                cloth_reset(&mut cloth, 1);
                cloth.positions[3] = Vec3::new(2.0, 2.0, 0.0);
                crate::cloth_clear_inertia(&mut cloth);
                crate::cloth_step(&mut cloth, 1.0 / frequency, 0, 0);
                // Both opposite vertices have unit mass. Initial stretch is one rest length.
                let alpha = compliance * frequency * frequency;
                let expected = 2.0_f32.sqrt() * (1.0 + alpha / (2.0 + alpha));
                assert!(
                    ((cloth.positions[3] - cloth.positions[0]).length() - expected).abs() < 1e-5
                );
            }
        }
    }

    #[test]
    fn non_positive_dt_skips_cleanly_and_frequency_increase_stays_finite() {
        let mut cloth = unsafe { Box::from_raw(cloth_create_v1(1, 1, 0, 0, 0, 0)) };
        cloth.rest[0] = Vec3::ZERO;
        cloth.render_map[0] = 0;
        cloth.params.density = 1.0;
        cloth.params.frequency = 30.0;
        cloth.params.gravity = Vec3::new(0.0, -9.81, 0.0);
        cloth_reset(&mut cloth, 1);

        assert_eq!(crate::cloth_step(&mut cloth, 0.0, 0, 0), 0);
        assert_eq!(crate::cloth_step(&mut cloth, -0.016, 0, 0), 0);
        assert_eq!(crate::cloth_step(&mut cloth, f32::NAN, 0, 0), 0);

        // Accumulate remainder at 30 Hz, then raise frequency to 240 Hz so remainder >= h.
        assert_eq!(crate::cloth_step(&mut cloth, 1.0 / 60.0, 0, 0), 0);
        cloth.params.frequency = 240.0;
        assert_eq!(crate::cloth_step(&mut cloth, 0.0, 0, 0), 0);
        let ran = crate::cloth_step(&mut cloth, 1.0 / 1000.0, 0, 0);
        assert!(ran > 0 && ran <= 16);
        assert!(cloth.positions[0].x.is_finite() && cloth.positions[0].y.is_finite());
        assert!(cloth.output.iter().all(|x| x.is_finite()));
    }
}
