//! All drawing is done on a private memory bitmap on one worker thread.
//! No desktop window or headset controller is read by this renderer.
mod transport;
use super::{Frame, HEIGHT, Options, WIDTH};
use anyhow::{Result, ensure};
use selecta_engine::{Deck, HZ, beat};
use std::{collections::HashMap, mem::size_of, ptr::null_mut};
use transport::{beat_number, deck_key, on_air};
use windows_sys::Win32::{Foundation::RECT, Graphics::Gdi::*};
const BG: u32 = 0x080e16;
const PANEL: u32 = 0x131f2b;
const DIM: u32 = 0x9aafc0;
const WHITE: u32 = 0xf1f6ff;
const MINT: u32 = 0x6af4ce;
const GOLD: u32 = 0xffbd58;
const RED: u32 = 0xff6d79;
const COLOR: [u32; 4] = [0x48ddf4, 0xffaf64, 0xc4a2ff, 0x55edaf];

#[derive(Clone, Copy)]
struct WaveArea {
    left: i32,
    w: i32,
    top: i32,
    h: i32,
    start: f64,
    span: f64,
}

impl WaveArea {
    fn screen(self, frame: f64) -> i32 {
        self.left + ((frame - self.start) * self.w as f64 / self.span).round() as i32
    }
}

fn peak_levels(peaks: &[[u8; 4]]) -> [i32; 4] {
    let mut levels = [0u8; 4];
    for p in peaks {
        for (a, b) in levels.iter_mut().zip(p) {
            *a = (*a).max(*b)
        }
    }
    levels.map(i32::from)
}

struct Timing {
    remaining: Option<u64>,
    time: String,
    bar: String,
    tempo: String,
    drop: String,
}

fn drop_label(d: &Deck, until: Option<f64>) -> String {
    if d.looping() {
        "Loop".into()
    } else if let Some(v) = until.filter(|v| *v > 0. && *v < 1.) {
        let beats = (v * 4.).ceil() as u32;
        if beats == 1 {
            "1 beat".into()
        } else {
            format!("{beats} beats")
        }
    } else if let Some(v) = until.filter(|v| *v > 0. && *v <= 128.) {
        let n = v.ceil() as u32;
        if n == 1 {
            "1 bar".into()
        } else {
            format!("{n} bars")
        }
    } else {
        String::new()
    }
}

fn long_drop_label(d: &Deck, drop: String) -> String {
    if drop.is_empty() || d.looping() {
        drop
    } else {
        format!("Drop in {drop}")
    }
}

fn timing(f: &Frame, i: usize) -> Timing {
    let d = &f.board.decks[i];
    let speed = f.board.base_speed(i);
    let remaining =
        (speed > 0.).then(|| ((d.length as f64 - d.pos).max(0.) / (HZ * speed)).ceil() as u64);
    let time = if let Some(remaining) = remaining {
        format!("−{:02}:{:02}", remaining / 60, remaining % 60)
    } else {
        "Stopped".to_owned()
    };
    let bar = if let Some(position) = beat_number(d) {
        format!(
            "{}.{}",
            position.div_euclid(4) + 1,
            position.rem_euclid(4) + 1
        )
    } else {
        String::new()
    };
    let bpm = f.board.tempo(i);
    let tempo = match bpm {
        None => "–".into(),
        Some(bpm) if (bpm - bpm.round()).abs() < 0.05 => format!("{bpm:.0}"),
        Some(bpm) => format!("{bpm:.1}"),
    };
    let until = f
        .board
        .until_drop(i)
        .zip(bpm)
        .filter(|_| d.has_grid != Some(false))
        .map(|(x, bpm)| x / (4. * beat(bpm)));
    Timing {
        remaining,
        time,
        bar,
        tempo,
        drop: drop_label(d, until),
    }
}

struct Text {
    x: i32,
    y: i32,
    width: i32,
    size: i32,
    color: u32,
    value: String,
}
pub(super) struct Canvas {
    dc: HDC,
    bitmap: HBITMAP,
    original: HGDIOBJ,
    memory: *mut u32,
    fonts: HashMap<i32, HFONT>,
    text: Vec<Text>,
}
impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.original);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
            for f in self.fonts.values() {
                DeleteObject(*f);
            }
        }
    }
}
fn swap(c: u32) -> u32 {
    ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)
}
impl Canvas {
    pub fn new() -> Result<Self> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: WIDTH as i32,
                biHeight: -(HEIGHT as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        // DIB storage and its HDC are confined to this thread. Negative
        // height requests top-down rows, matching the RGBA preview and GPU.
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            ensure!(!dc.is_null(), "No display context");
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if bitmap.is_null() || bits.is_null() {
                DeleteDC(dc);
                anyhow::bail!("No monitor bitmap")
            }
            let original = SelectObject(dc, bitmap);
            SetBkMode(dc, TRANSPARENT as i32);
            Ok(Self {
                dc,
                bitmap,
                original,
                memory: bits.cast(),
                fonts: HashMap::new(),
                text: Vec::with_capacity(48),
            })
        }
    }
    fn pixels(&mut self) -> &mut [u32] {
        // The native row stride is exactly WIDTH*4 at 32 bits per pixel.
        // All GDI calls have completed before a new CPU pass starts.
        unsafe { std::slice::from_raw_parts_mut(self.memory, WIDTH * HEIGHT) }
    }
    fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: u32) {
        let left = x.max(0) as usize;
        let right = (x + w).clamp(0, WIDTH as i32) as usize;
        if left >= right {
            return;
        }
        let raw = self.pixels();
        for j in y.max(0)..(y + h).min(HEIGHT as i32) {
            let base = j as usize * WIDTH;
            raw[base + left..base + right].fill(color);
        }
    }
    fn label(
        &mut self,
        x: i32,
        y: i32,
        width: i32,
        size: i32,
        color: u32,
        value: impl Into<String>,
    ) {
        self.text.push(Text {
            x,
            y,
            width,
            size,
            color,
            value: value.into(),
        })
    }
    fn finish(&mut self, dest: &mut Vec<u8>) {
        let font_name: Vec<u16> = "Segoe UI".encode_utf16().chain([0]).collect();
        let mut utf16 = Vec::with_capacity(128);
        for item in self.text.drain(..) {
            let font = *self.fonts.entry(item.size).or_insert_with(|| unsafe {
                CreateFontW(
                    -item.size,
                    0,
                    0,
                    0,
                    FW_SEMIBOLD as i32,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    OUT_DEFAULT_PRECIS as u32,
                    CLIP_DEFAULT_PRECIS as u32,
                    ANTIALIASED_QUALITY as u32,
                    DEFAULT_PITCH as u32,
                    font_name.as_ptr(),
                )
            });
            utf16.clear();
            utf16.extend(item.value.encode_utf16().take(240));
            let mut rect = RECT {
                left: item.x,
                top: item.y,
                right: item.x + item.width,
                bottom: item.y + item.size * 3 / 2,
            };
            unsafe {
                let old = SelectObject(self.dc, font);
                SetTextColor(self.dc, swap(item.color));
                DrawTextW(
                    self.dc,
                    utf16.as_ptr(),
                    utf16.len() as i32,
                    &mut rect,
                    DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS,
                );
                SelectObject(self.dc, old);
            }
        }
        unsafe {
            GdiFlush();
        }
        dest.resize(WIDTH * HEIGHT * 4, 0);
        for (&pixel, bytes) in self.pixels().iter().zip(dest.as_chunks_mut::<4>().0) {
            bytes.copy_from_slice(&(swap(pixel) | 0xff000000).to_le_bytes());
        }
    }
    fn meter(&mut self, x: i32, y: i32, width: i32, peak: f32) {
        let n = 22;
        let level = 1. + peak.max(0.0001).log10() * 0.5;
        for j in 0..n {
            let color = if j as f32 >= level * n as f32 {
                0x28394a
            } else if j >= 21 {
                RED
            } else if j >= 18 {
                GOLD
            } else {
                MINT
            };
            self.rect(x + j * width / n, y, width / n - 3, 26, color)
        }
    }

    fn bands(&mut self, area: WaveArea, d: &Deck, peaks: &[[u8; 4]]) {
        if peaks.is_empty() || d.length == 0 {
            return;
        }
        let WaveArea {
            left,
            w,
            top,
            h,
            start,
            span,
        } = area;
        let mid = top + h / 2;
        let bin = |x: i32| {
            ((start + span * x as f64 / w as f64) / d.length as f64 * peaks.len() as f64)
                .floor()
                .max(0.) as usize
        };
        for x in 0..w {
            if start + span * x as f64 / (w as f64) < 0. {
                continue;
            }
            let lo = bin(x);
            let hi = bin(x + 1).max(lo + 1).min(peaks.len());
            if lo >= hi {
                continue;
            }
            let [peak, bass, body, air] = peak_levels(&peaks[lo..hi]);
            let amp = peak * (h - 6) / 510;
            let sum = (bass + body + air).max(1);
            for (height, color) in [
                (amp, 0x408add),
                (amp * (body + air) / sum, 0xf39848),
                (amp * air / sum, 0xe0edff),
            ] {
                self.rect(left + x, mid - height, 1, 2 * height, color)
            }
        }
    }

    fn beat_grid(&mut self, area: WaveArea, d: &Deck, period: f64, cfg: Options) {
        let WaveArea {
            left,
            w,
            top,
            h,
            start,
            ..
        } = area;
        let first = ((start - d.marks.grid) / period).ceil() as i64;
        let beats = if d.has_grid == Some(false) {
            0..0
        } else {
            first..first + cfg.beats as i64 + 1
        };
        for n in beats {
            let pt = d.marks.grid + n as f64 * period;
            let x = area.screen(pt);
            if (left..left + w).contains(&x) && pt >= 0. && pt <= d.length as f64 {
                self.rect(
                    x,
                    top,
                    if n % 4 == 0 { 4 } else { 2 },
                    if n % 4 == 0 { h / 3 } else { h / 7 },
                    DIM,
                );
            }
        }
    }

    fn wave(&mut self, top: i32, h: i32, d: &Deck, peaks: &[[u8; 4]], cfg: Options) {
        let left = 136;
        let w = 1348;
        self.rect(left, top, w, h, BG);
        let period = beat(d.marks.bpm);
        let span = cfg.beats as f64 * period;
        let start = d.pos - span * 0.25;
        let area = WaveArea {
            left,
            w,
            top,
            h,
            start,
            span,
        };
        self.bands(area, d, peaks);
        self.beat_grid(area, d, period, cfg);
        for (mark, color) in [(d.marks.cue, MINT), (d.marks.drop, GOLD)] {
            let x = area.screen(mark);
            if (left..left + w).contains(&x) {
                self.rect(x, top, 3, h, color);
                self.rect(x, top, 22, 8, color)
            }
        }
        self.rect(left + w / 4 - 2, top, 4, h, WHITE);
        for i in 0..12 {
            self.rect(left + w / 4 - 12 + i, top + i, 24 - i * 2, 1, WHITE)
        }
    }

    fn status(&mut self, f: &Frame, i: usize, y: i32, h: i32, center: i32, channel: f32) {
        let d = &f.board.decks[i];
        let duos = h > 200;
        let live = on_air(f, i, channel);
        let status = if live {
            "LIVE"
        } else if d.playing {
            "PLAY"
        } else {
            "IDLE"
        };
        let line = center + if duos { 100 } else { 64 };
        if live {
            self.rect(43, line, 82, 36, MINT);
        }
        self.label(55, line + 1, 77, 25, if live { BG } else { DIM }, status);
        if f.separate && f.phones.cue[i] {
            self.rect(46, y + h - 44, 76, 32, GOLD);
            self.label(58, y + h - 44, 70, 24, BG, "CUE")
        }
    }

    fn song(&mut self, f: &Frame, i: usize, y: i32, duos: bool, cfg: Options, channel: f32) {
        let d = &f.board.decks[i];
        let color = COLOR[i];
        let title_size = match (duos, cfg.large) {
            (true, true) => 67,
            (true, false) => 58,
            (false, true) => 49,
            (false, false) => 42,
        };
        let Timing {
            remaining,
            time,
            bar,
            tempo,
            drop,
        } = timing(f, i);
        let number = if cfg.large { 42 } else { 36 };
        let title = &f.songs[i].0;
        let key = deck_key(&f.keys[i], d.semitones(), !f.classic);
        let time_color = if !d.looping() && remaining.is_some_and(|s| s < 30) {
            RED
        } else {
            WHITE
        };
        let badge = if duos { 847 } else { 598 };
        self.label(136, y + 7, badge - 150, title_size, WHITE, title);
        self.sync_badge(f, i, badge, y + if duos { 31 } else { 17 });
        if duos {
            self.label(979, y + 19, 130, 46, WHITE, key);
            self.label(138, y + 100, 545, number, DIM, &f.songs[i].1);
            self.label(1120, y + 16, 168, 50, color, tempo);
            self.label(1300, y + 16, 186, 50, time_color, time);
            self.label(704, y + 100, 158, number, WHITE, bar);
            self.label(874, y + 100, 355, number, GOLD, long_drop_label(d, drop));
            self.meter(1250, y + 114, 232, channel);
        } else {
            self.label(726, y + 12, 96, number, WHITE, key);
            self.label(826, y + 12, 140, number, color, tempo);
            self.label(982, y + 12, 140, number, WHITE, bar);
            self.label(1130, y + 12, 178, number, GOLD, drop);
            self.label(1317, y + 12, 170, number, time_color, time);
        }
    }

    fn draw_row(&mut self, f: &Frame, i: usize, y: i32, h: i32, cfg: Options) {
        let d = &f.board.decks[i];
        let duos = h > 200;
        let color = COLOR[i];
        let channel = f.levels.channels()[i];
        self.rect(26, y, 1484, h, PANEL);
        self.rect(26, y, 6, h, color);
        let center = y + if duos { 28 } else { 10 };
        self.label(
            60,
            center,
            68,
            if duos { 72 } else { 56 },
            color,
            (i + 1).to_string(),
        );
        if !d.ready() {
            self.label(
                145,
                y + h / 2 - 25,
                1140,
                44,
                DIM,
                if d.id == Default::default() {
                    "Empty deck"
                } else {
                    "Loading…"
                },
            );
            return;
        }
        self.status(f, i, y, h, center, channel);
        self.song(f, i, y, duos, cfg, channel);
        let offset = if duos { 162 } else { 68 };
        self.wave(y + offset, h - offset - 26, d, &f.peaks(i), cfg);
        self.progress(d, y + h - 17, color);
        if !duos {
            self.rect(1490, y + 11, 9, h - 22, 0x324356);
            let level = (1. + channel.max(0.0001).log10() * 0.5).clamp(0., 1.);
            let n = (level * (h - 22) as f32) as i32;
            self.rect(
                1490,
                y + h - 11 - n,
                9,
                n,
                if channel >= 1. { RED } else { MINT },
            )
        }
    }
    fn header(&mut self, f: &Frame) {
        for i in 0..4 {
            for line in 0..34 {
                self.rect(35 + 13 * i + (34 - line) / 4, 28 + line, 7, 1, MINT)
            }
        }
        self.label(103, 19, 152, 37, WHITE, "Selecta");
        self.label(
            262,
            25,
            224,
            30,
            if f.waiting { GOLD } else { MINT },
            &f.state,
        );
        self.clock(f);
        if f.board.mic.is_some() {
            self.rect(775, 27, 64, 35, RED);
            self.label(783, 27, 55, 25, BG, "MIC");
        }
        if let Some(seconds) = f.recording {
            self.rect(857, 35, 16, 16, RED);
            self.label(
                883,
                23,
                137,
                30,
                WHITE,
                format!("{:02}:{:02}", seconds / 60, seconds % 60),
            );
        }
        self.label(1030, 25, 128, 28, DIM, "MASTER");
        self.meter(1166, 32, 340, f.levels.master);
    }

    pub fn render(&mut self, f: &Frame, cfg: Options, dest: &mut Vec<u8>) {
        self.pixels().fill(BG);
        self.header(f);
        let rows = cfg.rows();
        let h = if rows.len() == 4 { 174 } else { 348 };
        for (j, &i) in rows.iter().enumerate() {
            self.draw_row(f, i, 88 + h * j as i32, h - 10, cfg);
        }
        self.label(
            32,
            801,
            510,
            31,
            if f.separate { GOLD } else { DIM },
            if f.separate {
                "Headphone cue"
            } else {
                "One stereo output"
            },
        );
        if f.separate {
            self.meter(310, 809, 300, f.levels.phones);
        }
        if rows.len() == 4 {
            for (x, width, title) in [
                (726, 92, "Key"),
                (826, 132, "BPM"),
                (982, 140, "Bar.beat"),
                (1130, 162, "To drop"),
                (1317, 175, "Time left"),
            ] {
                self.label(x, 805, width, 26, DIM, title);
            }
        } else {
            self.other_decks(f, rows);
            self.label(979, 805, 125, 26, DIM, "Key");
            self.label(1120, 805, 160, 26, DIM, "BPM");
            self.label(1300, 805, 185, 26, DIM, "Time left");
        }
        self.finish(dest);
    }
}

#[cfg(test)]
mod tests;
