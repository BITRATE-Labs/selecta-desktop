//! DDJ-FLX10 interface 5. Packet layout references (Veezuhz and Loui1979):
//! github.com/Veezuhz/Mixxx_FLX10_Controller_Mapping, flx10_screen_daemon.py
//! and PioneerDDJFLX10-screen.js. Only transient deck data, no flash writes.
use super::*;
use hidapi::{HidApi, HidDevice};
use image::{ImageReader, codecs::jpeg::JpegEncoder, imageops::FilterType};
use selecta_engine::{Board, HZ, Id, embedded_cover};
use std::io::Cursor;

type Packet = [u8; 128];
const HEARTBEAT: &[u8] = &[0xf0, 0, 0x40, 5, 0, 0, 4, 1, 0, 0x50, 0x31, 0xf7];
fn packet(i: usize, cmd: u8) -> Packet {
    let mut p = [0; 128];
    p[0] = (i as u8 + 1) << 4;
    p[1] = cmd;
    p
}
fn time(dst: &mut [u8], frames: f64) {
    let ms = (frames * 1000. / HZ).round().clamp(0., 15_359_999.) as u32;
    dst[0] = (ms / 60000) as u8;
    dst[1] = (ms / 1000 % 60) as u8;
    dst[2..4].copy_from_slice(&((ms % 1000) as u16).to_le_bytes());
}
fn state(i: usize, b: &Board) -> Packet {
    let d = &b.decks[i];
    let mut p = packet(i, 0x27);
    p[2..5].copy_from_slice(&[0xb4, 0x88, 1]);
    p[20] = 14;
    p[25] = 0x80;
    p[29] = 0x80;
    p[30] = 13;
    p[31] = [2, 1, 4, 3][i];
    p[32..35].fill(0xff);
    if d.ready() {
        p[19] = 7;
        p[32..35].copy_from_slice(&[0xad, 5, 0]);
        time(&mut p[5..9], d.pos.clamp(0., d.length as f64));
        time(&mut p[9..13], d.length as f64);
        let bpm = (b.bpm(i) * 16.).round().clamp(0., 4095.) as u16;
        p[13] = (bpm >> 4) as u8;
        p[14] = (bpm << 4) as u8;
        p[15] = 1;
        let pitch = if d.marks.bpm > 0. {
            ((b.base_speed(i) - 1.) * 10000.).round() as i16
        } else {
            0
        };
        p[16..18].copy_from_slice(&pitch.to_le_bytes());
    }
    p
}
fn thumbnail(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() > 2_000_000 {
        return None;
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 << 20);
    reader.limits(limits);
    let rgb = reader
        .decode()
        .ok()?
        .resize_to_fill(240, 240, FilterType::Triangle)
        .into_rgb8();
    for quality in [78, 55, 35] {
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, quality)
            .encode_image(&rgb)
            .ok()?;
        if jpeg.len() <= 255 * 122 - 3 {
            return Some(jpeg);
        }
    }
    None
}
fn encode(i: usize, length: usize, peaks: &[u8], jpeg: &[u8]) -> Vec<Packet> {
    let mut init = packet(i, 0x30);
    init[2] = 1;
    init[4] = 1;
    time(&mut init[6..10], length as f64);
    let mut out = vec![init];
    if !jpeg.is_empty() && jpeg.len() <= 255 * 122 - 3 {
        let mut data = vec![jpeg.len() as u8, (jpeg.len() >> 8) as u8, 0];
        data.extend_from_slice(jpeg);
        for (n, chunk) in data.chunks(122).enumerate() {
            let mut p = packet(i, 0x33);
            p[2] = (n + 1) as u8;
            p[4] = data.len().div_ceil(122) as u8;
            p[6..6 + chunk.len()].copy_from_slice(chunk);
            out.push(p);
        }
    }
    let size = (length as f64 * 150. / HZ).round() as usize;
    // A wrapped 16-bit count puts the playhead in the wrong place.
    let count = if peaks.len() < 4 || size > 65535 {
        0
    } else {
        size
    };
    let mut header = packet(i, 0x35);
    header[2..4].copy_from_slice(&(count as u16).to_le_bytes());
    out.extend([header; 3]);
    for start in (0..count).step_by(19) {
        let mut p = packet(i, 0x36);
        p[6] = 19;
        p[10..14].copy_from_slice(&(start as u32).to_le_bytes());
        for j in 0..19.min(count - start) {
            let offset = (start + j) * (peaks.len() / 4) / count * 4;
            let [height, low, mid, high] = peaks[offset..offset + 4].try_into().unwrap_or([0u8; 4]);
            let color = |v: u8| u16::from(v >> 5);
            let v = (color(low) << 13)
                | (color(mid) << 10)
                | (color(high) << 7)
                | (u16::from(height >> 3) << 2);
            p[14 + j * 2..16 + j * 2].copy_from_slice(&v.to_le_bytes());
        }
        out.push(p);
    }
    out
}
fn connect() -> Result<HidDevice> {
    let api = HidApi::new()?;
    let mut devices = api.device_list().filter(|d| {
        d.vendor_id() == 0x2b73
            && d.product_id() == 0x0041
            && d.path()
                .to_string_lossy()
                .to_ascii_lowercase()
                .contains("&mi_05")
    });
    let device = devices.next().context("FLX10 display unavailable")?;
    ensure!(devices.next().is_none(), "Multiple FLX10 displays detected");
    Ok(device.open_device(&api)?)
}
fn write(device: &HidDevice, p: &Packet) -> Result<()> {
    let mut report = [0u8; 129]; // unnumbered HID output report
    report[1..].copy_from_slice(p);
    // hidapi's native Windows backend returns zero for synchronous completion.
    ensure!(
        matches!(device.write(&report)?, 0 | 129),
        "Incomplete jog display report"
    );
    Ok(())
}
#[derive(Default)]
struct DeckUpload {
    id: Option<Id>,
    packets: Vec<Packet>,
    sent: usize,
    first_wave: usize,
    last_position: Option<usize>,
}
impl DeckUpload {
    fn update(&mut self, i: usize, b: &Board, desk: &Desk) {
        let d = &b.decks[i];
        let id = d.ready().then_some(d.id);
        if self.id == id {
            return;
        }
        self.id = id;
        self.sent = 0;
        let peaks = id
            .and_then(|key| desk.waveform(key).ok())
            .unwrap_or_default();
        let art = id
            .and_then(|key| desk.lib.lookup(key).ok())
            .and_then(|entry| embedded_cover(&entry.path))
            .and_then(|raw| thumbnail(&raw))
            .unwrap_or_default();
        self.packets = encode(i, d.length, &peaks, &art);
        self.first_wave = self
            .packets
            .iter()
            .position(|p| p[1] == 0x36)
            .unwrap_or(self.packets.len());
        self.last_position = None;
    }
    // The last bulk packet points at the end of the track. Reposition after
    // upload, then send a window at the actual playhead, including on seek.
    fn scroll(&mut self, position: f64) -> Option<Packet> {
        if self.sent != self.packets.len() || self.first_wave >= self.packets.len() {
            return None;
        }
        let waves = &self.packets[self.first_wave..];
        let at = ((position * 150. / HZ) as usize).min(waves.len() * 19 - 1);
        if self.last_position == Some(at) {
            return None;
        }
        self.last_position = Some(at);
        let mut p = waves[at / 19];
        p[10..14].copy_from_slice(&(at as u32).to_le_bytes());
        let skip = (at % 19) * 2;
        p.copy_within(14 + skip..52, 14);
        p[52 - skip..52].fill(0);
        if let Some(next) = waves.get(at / 19 + 1) {
            p[52 - skip..52].copy_from_slice(&next[14..14 + skip]);
        }
        Some(p)
    }
}
fn enabled(desk: &Desk) -> bool {
    let prefs = desk.midi.prefs();
    let s = desk.midi.runtime.lock();
    !s.exiting
        && prefs.automatic
        && prefs.feedback
        && prefs.jog_media
        && s.lights
        && s.model == Some(Model::Flx10)
}
fn run(weak: &Weak<Desk>) -> Result<()> {
    let device = connect()?;
    if let Some(desk) = weak.upgrade() {
        desk.midi.runtime.lock().screen_error = false;
    }
    let mut decks: [DeckUpload; 4] = Default::default();
    let mut next = Instant::now();
    while let Some(desk) = weak.upgrade() {
        if !enabled(&desk) {
            break;
        }
        let now = Instant::now();
        if now >= next {
            let mut out = desk.midi.out.lock();
            if out.lights.model() != Model::Flx10 {
                break;
            }
            let Some((_, port)) = out.connection.as_mut() else {
                break;
            };
            port.send(HEARTBEAT).map_err(|e| anyhow::anyhow!("{e}"))?;
            next = now + Duration::from_millis(200);
        }
        let board = desk
            .mode
            .lock()
            .session()
            .ok()
            .map(|s| s.live.lock().mix.board)
            .unwrap_or_default();
        for (i, deck) in decks.iter_mut().enumerate() {
            deck.update(i, &board, &desk);
            write(&device, &state(i, &board))?;
            if let Some(window) = deck.scroll(board.decks[i].pos) {
                write(&device, &window)?;
            }
        }
        // Interleave the decks and return to current transport data each slice.
        let end = Instant::now() + Duration::from_millis(20);
        for _ in 0..32 {
            for deck in &mut decks {
                if let Some(p) = deck.packets.get(deck.sent) {
                    write(&device, p)?;
                    deck.sent += 1;
                }
            }
            if Instant::now() >= end {
                break;
            }
        }
        drop(desk);
        thread::sleep(Duration::from_millis(32).saturating_sub(now.elapsed()));
    }
    Ok(())
}
pub(super) fn start(desk: &Arc<Desk>) {
    let weak = Arc::downgrade(desk);
    thread::spawn(move || {
        while let Some(desk) = weak.upgrade() {
            if desk.midi.runtime.lock().exiting {
                break;
            }
            let active = enabled(&desk);
            drop(desk);
            if active {
                let result = run(&weak);
                if let Some(desk) = weak.upgrade() {
                    desk.midi.runtime.lock().screen_error = result.is_err();
                }
                if let Err(e) = result {
                    crate::logs::line(&format!("midi: FLX10 jog displays: {e}"));
                    thread::sleep(Duration::from_secs(5));
                }
            }
            thread::sleep(Duration::from_millis(400));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deck_packets_keep_waveform_phase_and_channel_order() {
        for i in 0..4 {
            let packets = encode(i, 48000, &[255, 255, 0, 0, 128, 0, 0, 255], &[]);
            assert!(packets.iter().all(|p| p[0] == (i as u8 + 1) * 16));
            assert_eq!(packets[0][6..10], [0, 1, 0, 0]);
            assert_eq!(packets[1][2..4], [150, 0]);
            let mut wave = Vec::new();
            for p in packets.iter().filter(|p| p[1] == 0x36) {
                assert_eq!(
                    u32::from_le_bytes(p[10..14].try_into().unwrap()) as usize,
                    wave.len()
                );
                wave.extend(
                    p[14..52]
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .copied()
                        .map(u16::from_le_bytes),
                );
            }
            assert_eq!(&wave[..75], &[0xe07c; 75]);
            assert_eq!(&wave[75..150], &[0x03c0; 75]);
            assert_eq!(&wave[150..], &[0; 2]);
        }
    }
    #[test]
    fn playhead_window_crosses_packet_boundaries_and_follows_a_backspin() {
        let mut d = DeckUpload {
            packets: encode(0, 48000, &[255, 255, 0, 0, 128, 0, 0, 255], &[]),
            first_wave: 4,
            ..Default::default()
        };
        assert!(d.scroll(0.).is_none());
        d.sent = d.packets.len();
        let p = d.scroll(74. * HZ / 150.).unwrap();
        assert_eq!(&p[14..18], &[0x7c, 0xe0, 0xc0, 3]);
        assert!(d.scroll(74. * HZ / 150.).is_none());
        assert_eq!(d.scroll(0.).unwrap()[10..14], [0; 4]);
    }
    #[test]
    fn artwork_roundtrips_with_a_short_first_packet() {
        let source = image::RgbImage::from_pixel(480, 300, image::Rgb([12u8, 145, 226]));
        let mut bytes = Vec::new();
        JpegEncoder::new(&mut bytes).encode_image(&source).unwrap();
        let cover = thumbnail(&bytes).unwrap();
        assert_eq!(
            image::load_from_memory(&cover)
                .unwrap()
                .to_rgb8()
                .dimensions(),
            (240, 240)
        );
        for data in [&cover[..119], &cover[..120], &cover[..]] {
            let packets = encode(1, 48000, &[], data);
            let mut combined = vec![];
            for (i, p) in packets.iter().filter(|p| p[1] == 0x33).enumerate() {
                assert_eq!(p[2], i as u8 + 1);
                assert_eq!(p[4] as usize, (data.len() + 3).div_ceil(122));
                combined.extend_from_slice(&p[6..]);
            }
            assert_eq!(
                u16::from_le_bytes([combined[0], combined[1]]) as usize,
                data.len()
            );
            assert_eq!(&combined[3..3 + data.len()], data);
        }
        assert!(thumbnail(b"broken").is_none());
        assert!(
            !encode(0, 0, &[], &[])
                .iter()
                .any(|p| matches!(p[1], 0x33 | 0x36))
        );
    }
    #[test]
    fn screen_position_never_overflows_at_second_rollover() {
        let mut board = Board::default();
        board.decks[0].length = 48000 * 70;
        board.decks[0].pos = HZ * 59.999;
        assert_eq!(state(0, &board)[5..9], [0, 59, 231, 3]);
        board.decks[0].pos = HZ * 60.;
        assert_eq!(state(0, &board)[5..9], [1, 0, 0, 0]);
    }
}
