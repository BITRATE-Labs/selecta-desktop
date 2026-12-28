use super::*;

// The previous search scored one complete stereo candidate at a time.
fn scalar(a: &Reference, b: &Search) -> [f32; CANDIDATES] {
    let power = a.iter().fold(0., |sum, [l, r]| sum + (l * l + r * r));
    std::array::from_fn(|at| {
        let mut dot = 0.;
        let mut energy = 0.;
        for ([l, r], [u, v]) in a.iter().zip(&b[at..]) {
            dot += l * u + r * v;
            energy += u * u + v * v;
        }
        2. * dot / (power + energy + 1e-10)
    })
}

fn check(a: &Reference, b: &Search) {
    let original = scalar(a, b);
    let grouped = correlations(a, b);
    assert_eq!(grouped.map(f32::to_bits), original.map(f32::to_bits));
    for (left, expected) in [
        (0_usize, 0_usize),
        (93, 9),
        (200, 284),
        (299, 284),
        (300, 284),
        (368, 284),
    ] {
        let base = expected.saturating_sub(SEEK);
        // max_by picks the last equal maximum. Reversing the search keeps
        // the first tied candidate, as the original strict comparison did.
        let (right, _, rho) = original
            .iter()
            .enumerate()
            .rev()
            .filter(|&(at, _)| at + base != left || left.abs_diff(expected) <= 15)
            .map(|(at, &rho)| {
                let error = (base + at).abs_diff(expected) as f32 / SEEK as f32;
                (base + at, rho - 0.20 * error * error, rho)
            })
            .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap())
            .unwrap();
        let picked = choose(&grouped, left, expected);
        assert_eq!(picked.0, right);
        assert_eq!(picked.1.to_bits(), rho.max(0.).to_bits());
    }
}

#[test]
fn grouped_splice_search_matches_the_scalar_search_to_the_bit() {
    let mut seed = 156u32;
    let mut next = |scale: f32| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        scale * (seed as i32 as f32 / i32::MAX as f32)
    };
    for scale in [0., 1e-8, 0.75, 3.] {
        let a = std::array::from_fn(|_| [next(scale), next(scale)]);
        let mut b = std::array::from_fn(|_| [next(scale), next(scale)]);
        check(&a, &b);
        for at in [0, SEEK, SEEK + 15, SEEK + 16, 2 * SEEK] {
            b[at..at + a.len()].copy_from_slice(&a);
            check(&a, &b);
        }
    }
    check(&[[1., -1.]; 2 * SIDE], &[[-1., 1.]; 2 * SIDE + 2 * SEEK]);
}
