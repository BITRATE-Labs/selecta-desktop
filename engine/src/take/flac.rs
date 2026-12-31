//! A small FLAC encoder: 48 kHz, stereo, 24 bits, blocks of 4096 frames. Any
//! player opens the result. Reading it back is symphonia's job, so a mistake
//! here can't also hide in the check before an original is removed.
use super::RATE;

pub(super) const BLOCK: usize = 4096;
const BITS: u32 = 24;
/// The most the format's common subset allows at 48 kHz.
const ORDER: usize = 12;
const PRECISION: u32 = 14;

pub(super) struct Bits<'a> {
    out: &'a mut Vec<u8>,
    held: u64,
    count: u32,
}
impl<'a> Bits<'a> {
    pub fn new(out: &'a mut Vec<u8>) -> Self {
        Self {
            out,
            held: 0,
            count: 0,
        }
    }
    /// The last of up to 32 bits, highest first.
    pub fn put(&mut self, value: u32, bits: u32) {
        let value = u64::from(value) & ((1 << bits) - 1);
        self.held = self.held << bits | value;
        self.count += bits;
        while self.count >= 8 {
            self.count -= 8;
            self.out.push((self.held >> self.count) as u8);
        }
    }
    fn rice(&mut self, value: i32, k: u32) {
        let v = zigzag(value);
        let mut zeros = v >> k;
        while zeros > 31 {
            self.put(0, 32);
            zeros -= 32;
        }
        self.put(1, zeros + 1);
        self.put(v, k);
    }
    pub fn pad(&mut self) {
        self.put(0, (8 - self.count % 8) % 8);
    }
}
fn zigzag(v: i32) -> u32 {
    (v << 1 ^ v >> 31) as u32
}

const fn table(poly: u16) -> [u16; 256] {
    let mut t = [0; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = (i as u16) << 8;
        let mut bit = 0;
        while bit < 8 {
            c = c << 1 ^ if c & 0x8000 != 0 { poly } else { 0 };
            bit += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
}
/// Both checksums start at the high bit. The 8-bit one sits in the high byte.
fn crc(table: &[u16; 256], bytes: &[u8]) -> u16 {
    bytes
        .iter()
        .fold(0, |c, b| c << 8 ^ table[usize::from((c >> 8) as u8 ^ b)])
}
static CRC8: [u16; 256] = table(0x0700);
static CRC16: [u16; 256] = table(0x8005);

/// The start of a file with this many frames.
pub(super) fn header(frames: u64) -> Vec<u8> {
    let mut out = b"fLaC\x80\0\0\x22".to_vec();
    for _ in 0..2 {
        out.extend((BLOCK as u16).to_be_bytes());
    }
    // Unknown sizes of the smallest and largest block.
    out.extend([0; 6]);
    let format = u64::from(RATE) << 44 | 1 << 41 | u64::from(BITS - 1) << 36 | frames;
    out.extend(format.to_be_bytes());
    // No MD5. Selecta compares every sample itself.
    out.extend([0; 16]);
    out
}

enum Shape {
    Constant,
    Verbatim,
    Predicted {
        coefficients: Vec<i32>,
        shift: u32,
        residual: Vec<i32>,
        rice: Vec<u32>,
    },
}
/// One channel, and how many bits it takes this way.
struct Channel {
    samples: Vec<i32>,
    bits: u32,
    cost: u64,
    shape: Shape,
}
impl Channel {
    fn new(samples: Vec<i32>, bits: u32) -> Self {
        let plain = |shape, cost| Self {
            samples: vec![],
            bits,
            cost,
            shape,
        };
        let mut best = if samples.iter().all(|s| *s == samples[0]) {
            plain(Shape::Constant, 0)
        } else {
            let mut best = plain(Shape::Verbatim, samples.len() as u64 * u64::from(bits));
            for (coefficients, shift) in predictors(&samples, bits) {
                let Some(residual) = residual(&samples, &coefficients, shift) else {
                    continue;
                };
                let (rice, cost) = partitions(&residual, coefficients.len());
                let cost = cost + coefficients.len() as u64 * u64::from(bits + PRECISION);
                if cost < best.cost {
                    let shape = Shape::Predicted {
                        coefficients,
                        shift,
                        residual,
                        rice,
                    };
                    best = plain(shape, cost);
                }
            }
            best
        };
        best.samples = samples;
        best
    }
    fn write(&self, out: &mut Bits) {
        match &self.shape {
            Shape::Constant => {
                out.put(0, 8);
                out.put(self.samples[0] as u32, self.bits);
            }
            Shape::Verbatim => {
                out.put(1 << 1, 8);
                for s in &self.samples {
                    out.put(*s as u32, self.bits);
                }
            }
            Shape::Predicted {
                coefficients,
                shift,
                residual,
                rice,
            } => {
                let order = coefficients.len();
                out.put((31 + order as u32) << 1, 8);
                for s in &self.samples[..order] {
                    out.put(*s as u32, self.bits);
                }
                out.put(PRECISION - 1, 4);
                out.put(*shift, 5);
                for c in coefficients {
                    out.put(*c as u32, PRECISION);
                }
                // Rice codes with 5-bit parameters.
                out.put(1, 2);
                out.put(rice.len().ilog2(), 4);
                let mut rest = &residual[..];
                for (i, k) in rice.iter().enumerate() {
                    let n = self.samples.len() / rice.len() - if i == 0 { order } else { 0 };
                    let part = rest.split_off(..n).unwrap();
                    out.put(*k, 5);
                    part.iter().for_each(|v| out.rice(*v, *k));
                }
            }
        }
    }
}

/// Linear prediction from the samples before, by orders worth trying.
fn predictors(samples: &[i32], bits: u32) -> Vec<(Vec<i32>, u32)> {
    let n = samples.len();
    let mut found = vec![];
    if n <= ORDER * 4 {
        return found;
    }
    // Fade a quarter at each end, so that the edges don't look like sound.
    let edge = n / 4;
    let windowed: Vec<f64> = samples
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let from = i.min(n - 1 - i);
            let fade = if from < edge {
                0.5 - 0.5 * (std::f64::consts::PI * from as f64 / edge as f64).cos()
            } else {
                1.
            };
            f64::from(*s) * fade
        })
        .collect();
    let alike: Vec<f64> = (0..=ORDER)
        .map(|lag| {
            let (now, before) = (&windowed[lag..], &windowed[..n - lag]);
            now.iter().zip(before).map(|(a, b)| a * b).sum()
        })
        .collect();
    let mut lpc = [0f64; ORDER];
    let mut error = alike[0];
    let mut orders = vec![];
    for i in 0..ORDER {
        if error <= 0. {
            break;
        }
        let sum: f64 = (0..i).map(|j| lpc[j] * alike[i - j]).sum();
        let reflection = (alike[i + 1] - sum) / error;
        let old = lpc;
        lpc[i] = reflection;
        for j in 0..i {
            lpc[j] = old[j] - reflection * old[i - 1 - j];
        }
        error *= 1. - reflection * reflection;
        let each = 0.5 * (error / n as f64).max(1e-9).log2().max(0.);
        let cost = each * n as f64 + ((i + 1) as u32 * (bits + PRECISION)) as f64;
        orders.push((cost, lpc[..=i].to_vec()));
    }
    orders.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (_, lpc) in orders.iter().take(2) {
        let most = lpc.iter().fold(0f64, |m, c| m.max(c.abs()));
        let limit = f64::from(1 << (PRECISION - 1)) - 1.;
        let Some(shift) = (0..16).rev().find(|s| most * f64::from(1 << s) <= limit) else {
            continue;
        };
        let mut carried = 0.;
        let whole = lpc.iter().map(|c| {
            let exact = c * f64::from(1 << shift) + carried;
            let rounded = exact.round().clamp(-limit, limit);
            carried = exact - rounded;
            rounded as i32
        });
        found.push((whole.collect(), shift as u32));
    }
    found
}

/// What the prediction misses. None where that needs more than 32 bits.
fn residual(samples: &[i32], coefficients: &[i32], shift: u32) -> Option<Vec<i32>> {
    let order = coefficients.len();
    let back: Vec<i64> = coefficients.iter().rev().map(|c| i64::from(*c)).collect();
    samples
        .windows(order + 1)
        .map(|w| {
            let sum: i64 = w.iter().zip(&back).map(|(s, c)| i64::from(*s) * c).sum();
            let missed = i64::from(w[order]) - (sum >> shift);
            // One bit less: the sign moves to the end.
            (missed.abs() < 1 << 30).then_some(missed as i32)
        })
        .collect()
}

/// The best parameter for every part of the block, and the bits they take.
fn partitions(residual: &[i32], order: usize) -> (Vec<u32>, u64) {
    let n = residual.len() + order;
    let finest = if n == BLOCK { 6 } else { 0 };
    let mut sums: Vec<(u64, u64)> = vec![];
    let mut rest = residual;
    for i in 0..1usize << finest {
        let count = (n >> finest) - if i == 0 { order } else { 0 };
        let part = rest.split_off(..count).unwrap();
        sums.push((
            count as u64,
            part.iter().map(|v| u64::from(zigzag(*v))).sum(),
        ));
    }
    let mut best = (vec![], u64::MAX);
    loop {
        let mut total = 0;
        let rice = sums.iter().map(|(count, sum)| {
            let near = (sum / count.max(&1)).max(1).ilog2();
            let cost = |k: u32| count * u64::from(k + 1) + (sum >> k);
            let k = (near.saturating_sub(1)..=near + 1)
                .min_by_key(|k| cost(*k))
                .unwrap();
            total += cost(k) + 5;
            k
        });
        let rice: Vec<u32> = rice.collect();
        if total < best.1 {
            best = (rice, total);
        }
        if sums.len() == 1 {
            return best;
        }
        sums = sums
            .chunks(2)
            .map(|p| (p[0].0 + p[1].0, p[0].1 + p[1].1))
            .collect();
    }
}

/// Append one frame: up to `BLOCK` samples of 24 bits.
pub(super) fn frame(number: u32, left: &[i32], right: &[i32], out: &mut Vec<u8>) {
    let n = left.len();
    let mix = |f: fn(i32, i32) -> i32| left.iter().zip(right).map(|(l, r)| f(*l, *r)).collect();
    let l = Channel::new(left.to_vec(), BITS);
    let r = Channel::new(right.to_vec(), BITS);
    let mid = Channel::new(mix(|l, r| (l + r) >> 1), BITS);
    let side = Channel::new(mix(|l, r| l - r), BITS + 1);
    let pairs = [
        (1, &l, &r),
        (8, &l, &side),
        (9, &side, &r),
        (10, &mid, &side),
    ];
    let (layout, a, b) = pairs
        .into_iter()
        .min_by_key(|p| p.1.cost + p.2.cost)
        .unwrap();
    let start = out.len();
    let mut bits = Bits::new(out);
    // Blocks of one size, the size in 16 bits below, 48 kHz.
    bits.put(0xfff8, 16);
    bits.put(0x7a, 8);
    bits.put(layout << 4 | 6 << 1, 8);
    // The number is written like a UTF-8 character of up to 31 bits.
    if number < 0x80 {
        bits.put(number, 8);
    } else {
        let more = (number.ilog2() - 1) / 5;
        bits.put(0xff00 >> (more + 1) & 0xff | number >> (6 * more), 8);
        for i in (0..more).rev() {
            bits.put(0x80 | number >> (6 * i) & 0x3f, 8);
        }
    }
    bits.put(n as u32 - 1, 16);
    let sum = crc(&CRC8, &bits.out[start..]) >> 8;
    bits.put(sum.into(), 8);
    a.write(&mut bits);
    b.write(&mut bits);
    bits.pad();
    let sum = crc(&CRC16, &bits.out[start..]);
    bits.put(sum.into(), 16);
}
