use super::*;

// Cross-check the master transfer curve at both knees, including gain
// reduction still decaying from a previous block. Keep the scalar equations
// here independent of any linear-domain shortcuts in the renderer.
#[test]
fn compressor_matches_the_decibel_curve_during_attack_and_release() {
    let mut board = Board {
        master: 1.,
        output: MasterBus::performance(),
        ..Board::default()
    };
    board.output.upward = false;
    for threshold in [-42., -13.7, -3., -1., 0.] {
        board.output.threshold = threshold;
        for (ms, makeup) in [(25., 0.), (160., 2.5), (1500., 12.)] {
            board.output.release_ms = ms;
            board.output.makeup = makeup;
            let mut strip = Block::new(&board, &Phones::default());
            for db in [-150., -3.2, -3.001, -3., -2.999, 0., 2.999, 3., 10.] {
                check_compressor(&mut strip, linear(threshold + db));
            }
            check_compressor(&mut strip, 0.);
        }
    }
}

fn check_compressor(strip: &mut Block, sample: f32) {
    let over = 20. * sample.max(1e-10).log10() - strip.params.threshold;
    let knee = if over <= -3. {
        0.
    } else if over < 3. {
        (over + 3.).powi(2) / 12.
    } else {
        over
    };
    let target = knee * strip.slope;
    let floor = (0.5 / f64::from(strip.release)) as u32;
    for old in [
        0.,
        f32::from_bits(floor),
        f32::from_bits(floor + 1),
        1e-7,
        2.,
    ] {
        let rate = if target > old {
            strip.attack
        } else {
            strip.release
        };
        let want = old + rate * (target - old);
        let mut state = old;
        let (out, _) = process([sample; 2], &mut state, &mut Upward::default(), strip);
        assert_eq!(state.to_bits(), want.to_bits());
        let scaled = sample * linear(strip.params.makeup - want);
        assert_eq!(out.map(f32::to_bits), [scaled.to_bits(); 2]);
    }
}

#[test]
fn upward_matches_the_decibel_curve_across_the_threshold() {
    let mut board = Board {
        output: MasterBus::performance(),
        ..Board::default()
    };
    board.output.upward = true;
    for threshold in [-54., -36., -0.1, 0.] {
        board.output.lift_threshold = threshold;
        let mut strip = Block::new(&board, &Phones::default());
        for offset in [-65., -2., -0.001, 0., 0.001, 0.2, 12.] {
            let x = linear(threshold + offset);
            let energy = x * x;
            let db = 10. * energy.log10();
            let gate = ((db + 76.) / 16.).clamp(0., 1.);
            let target =
                ((threshold - db) * strip.lift_slope).clamp(0., strip.params.lift_max) * gate;
            let want = strip.raise * target;
            let mut up = Upward {
                energy,
                ..Upward::default()
            };
            let gain = up.gain([x; 2], &mut strip);
            assert_eq!(up.boost.to_bits(), want.to_bits());
            assert_eq!(gain.to_bits(), linear(want).to_bits());
        }
    }
}

#[test]
fn band_meters_capture_each_sample_and_keep_processor_history() {
    use sha2::{Digest, Sha256};
    let mut board = Board {
        output: MasterBus::performance(),
        ..Board::default()
    };
    let mut dsp = Processors::default();
    let mut digest = Sha256::new();
    let mut seed = 243u32;
    let mut seen = [false; 3];
    for block in 0..80 {
        board.output.multiband = !(25..31).contains(&block);
        board.output.limiter = !(49..54).contains(&block);
        let mut strip = Block::new(&board, &Phones::default());
        let mut bands = [[0f32; 3]; 3];
        let scale = [8., 0., 0.0001, 0.2, 2.][block / 16];
        for _ in 0..257 {
            let dry = std::array::from_fn(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                scale * (0.45 + seed as i32 as f32 / i32::MAX as f32)
            });
            let gain = dsp.rider(dry, &board.output) * strip.headroom;
            let sample = dsp.master(dry.map(|x| x * gain), &mut strip);
            for x in sample {
                digest.update(x.to_le_bytes());
            }
            for (peak, band) in bands.iter_mut().zip(dsp.split.bands) {
                peak[0] = peak[0].max(band.gain.boost);
                peak[1] = peak[1].max(band.compression);
                peak[2] = peak[2].max(-20. * band.limiter.gain.max(1e-9).log10());
            }
        }
        let mut levels = Levels::default();
        strip.meter(&mut levels);
        if let Some(measured) = levels.bands {
            for (i, row) in measured.into_iter().enumerate() {
                assert_eq!(row.map(f32::to_bits), bands[i].map(f32::to_bits));
                seen[i] |= row[2] > 0.;
            }
        }
        digest.update(serde_json::to_vec(&levels).unwrap());
        digest.update(serde_json::to_vec(&dsp.checkpoint()).unwrap());
    }
    assert_eq!(seen, [true; 3]);
    println!(
        "Sample, meter and checkpoint digest {:x}",
        digest.finalize()
    );
}
