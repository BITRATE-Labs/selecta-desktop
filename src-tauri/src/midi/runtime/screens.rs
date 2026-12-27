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
// In HID media mode the screen reads byte 29 instead of MIDI CC 0x49.
// E1's 1..24 codes already follow the same alternating major/minor cycle.
// Bit 7 asks for Camelot. That was measured on the DDJ-1000's jog screens, and
// the community FLX10 mapping shows Camelot with it set. See docs/DDJ-FLX10.md.
fn screen_key(key: u8, semitones: i8, camelot: bool) -> u8 {
    if !(1..=24).contains(&key) {
        return 0x80;
    }
    let code = 1 + (i16::from(key) - 1 + 2 * i16::from(semitones)).rem_euclid(24) as u8;
    if camelot { 0x80 | code } else { code }
}
fn state(i: usize, b: &Board, key: u8, camelot: bool) -> Packet {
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
        p[29] = screen_key(key, d.semitones(), camelot);
        p[32..35].copy_from_slice(&[0xad, 5, 0]);
        time(&mut p[5..9], d.pos.clamp(0., d.length as f64));
        time(&mut p[9..13], d.length as f64);
        let bpm = (b.tempo(i).unwrap_or(0.) * 16.).round().clamp(0., 4095.) as u16;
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
    for quality in [78, 55, 35, 20, 10] {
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
// Selecta packs square roots of sample peaks and band RMS. Decode those
// before quantizing to 5-bit height. A limiter can pin the sample peak for
// an entire drop, so let sustained energy carry most of the contour.
fn wave_word(bins: &[[u8; 4]]) -> u16 {
    let mut peak = 0f32;
    let mut power = [0f32; 3];
    for &[p, low, mid, high] in bins {
        peak = peak.max((f32::from(p) / 255.).powi(2));
        for (sum, v) in power.iter_mut().zip([low, mid, high]) {
            *sum += (f32::from(v) / 255.).powi(4);
        }
    }
    let [low, mid, high] = power.map(|v| (v / bins.len() as f32).sqrt());
    let rms = (low * low + mid * mid + high * high).sqrt();
    let height = (31. * (0.35 * peak + 0.65 * (1.5 * rms).min(1.))).round() as u16;
    if height == 0 {
        return 0;
    }
    // One RGB value per column. Match the desk's blue bass, orange mids
    // and white highs. Keep hue independent of brightness and height.
    let rgb = [
        low + 7. * mid + 7. * high,
        4. * low + 4. * mid + 7. * high,
        7. * low + mid + 7. * high,
    ];
    let max = rgb.into_iter().fold(0f32, f32::max);
    let [r, g, b] = if max > 0. {
        rgb.map(|v| (v * 7. / max).round() as u16)
    } else {
        [7; 3]
    };
    (r << 13) | (g << 10) | (b << 7) | (height << 2)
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
            let bins = peaks.as_chunks::<4>().0;
            let first = (start + j) * bins.len() / count;
            let end = ((start + j + 1) * bins.len() / count).max(first + 1);
            let v = wave_word(&bins[first..end]);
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
    track: Option<(Id, u64)>,
    key: u8,
    packets: Vec<Packet>,
    sent: usize,
    first_wave: usize,
    last_position: Option<usize>,
}
impl DeckUpload {
    fn update(&mut self, i: usize, b: &Board, desk: &Desk, refresh: bool) {
        let d = &b.decks[i];
        let id = d.ready().then_some(d.id);
        let track = id.map(|id| (id, d.rev));
        if self.track == track {
            // Analysis and manual key changes can arrive after the first load.
            if refresh
                && let Some(id) = id
                && let Some(entries) = desk.lib.entries.try_read()
            {
                self.key = entries.get(&id).map_or(0, |e| feedback::key(&e.key));
            }
            return;
        }
        self.track = track;
        self.sent = 0;
        let wave = id
            .and_then(|key| desk.waveform(key).ok())
            .unwrap_or_default();
        // Four of the six bytes for each bin.
        let peaks = &wave[..wave.len() / 6 * 4];
        let entry = id.and_then(|key| desk.lib.lookup(key).ok());
        self.key = entry.as_ref().map_or(0, |e| feedback::key(&e.key));
        let art = entry
            .and_then(|entry| embedded_cover(&entry.path))
            .and_then(|raw| thumbnail(&raw))
            .unwrap_or_default();
        self.packets = encode(i, d.length, peaks, &art);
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
// A control check draws its own decks. An empty deck state clears that screen's
// waveform and cover, so forget the uploads and send them again afterwards.
fn check(decks: &mut [DeckUpload; 4], p: &feedback::Panel) -> [Packet; 4] {
    *decks = Default::default();
    std::array::from_fn(|i| state(i, &p.board, p.key[i], p.notation().hid))
}
fn slice(
    desk: &Desk,
    decks: &mut [DeckUpload; 4],
    refresh: bool,
    mut send: impl FnMut(&Packet) -> Result<()>,
) -> Result<()> {
    let camelot = !desk.pads.lock().classic;
    let board = desk
        .mode
        .lock()
        .session()
        .ok()
        .map(|s| s.live.lock().mix.board)
        .unwrap_or_default();
    for (i, deck) in decks.iter_mut().enumerate() {
        deck.update(i, &board, desk, refresh);
        send(&state(i, &board, deck.key, camelot))?;
        if let Some(window) = deck.scroll(board.decks[i].pos) {
            send(&window)?;
        }
    }
    // Interleave the decks and return to current transport data each slice.
    let end = Instant::now() + Duration::from_millis(20);
    for _ in 0..32 {
        for deck in &mut *decks {
            if let Some(p) = deck.packets.get(deck.sent) {
                send(p)?;
                deck.sent += 1;
            }
        }
        if Instant::now() >= end {
            break;
        }
    }
    Ok(())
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
        let refresh = now >= next;
        if refresh {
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
        if let Some(p) = desk.midi.test_lights(&mut Default::default()) {
            for packet in check(&mut decks, &p) {
                write(&device, &packet)?;
            }
            drop(desk);
            thread::sleep(Duration::from_millis(32).saturating_sub(now.elapsed()));
            continue;
        }
        slice(&desk, &mut decks, refresh, |p| write(&device, p))?;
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
    use selecta_desk::Mode;
    use selecta_engine::{Change, Entry, scan};
    use selecta_room::{Faults, Session, stage::Relay};

    fn tone(path: std::path::PathBuf, step: f64) -> Entry {
        let mut wav = b"RIFF".to_vec();
        let bytes = 48000 * 2 * 20u32;
        wav.extend((36 + bytes).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav.extend(48000u32.to_le_bytes());
        wav.extend(96000u32.to_le_bytes());
        wav.extend(b"\x02\0\x10\0data");
        wav.extend(bytes.to_le_bytes());
        wav.extend((0..bytes / 2).flat_map(|i| {
            let v = (f64::from(i) * step).sin() * 20000.;
            (v as i16).to_le_bytes()
        }));
        std::fs::write(&path, wav).unwrap();
        let mut entry = scan(&path).unwrap();
        entry.tagged = true;
        entry
    }
    /// What the controller has after a second of the display loop: per deck
    /// the announced waveform columns and how many of them have a height.
    fn screens(desk: &Desk) -> [(u16, usize); 4] {
        let mut decks: [DeckUpload; 4] = Default::default();
        let mut shown = [(0, 0); 4];
        for turn in 0..30 {
            slice(desk, &mut decks, turn % 6 == 0, |p| {
                let deck = &mut shown[(p[0] >> 4) as usize - 1];
                match p[1] {
                    0x35 => *deck = (u16::from_le_bytes([p[2], p[3]]), 0),
                    // Bulk packets end past the entries. A playhead window is
                    // sent only after them.
                    0x36 => {
                        deck.1 += p[14..52]
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .filter(|w| w[0] & 0x7c > 0)
                            .count();
                    }
                    _ => (),
                }
                Ok(())
            })
            .unwrap();
            thread::sleep(Duration::from_millis(10));
        }
        shown
    }
    #[test]
    fn every_loaded_deck_gets_its_waveform_alone_and_from_a_friend() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let songs: Vec<_> = (0..4)
            .map(|i| {
                tone(
                    dir.path().join(format!("{i}.wav")),
                    0.02 + 0.01 * f64::from(i),
                )
            })
            .collect();
        let desk = |name: &str| Desk::new(dir.path().join(name), dir.path().into(), "jogs".into());
        let turn = |desk: &Desk| {
            let live = Arc::downgrade(&desk.mode.lock().session().unwrap().live);
            thread::spawn(move || {
                let mut block = [selecta_engine::Output::default(); 240];
                let start = Instant::now();
                let mut at = Duration::ZERO;
                while let Some(l) = live.upgrade() {
                    l.lock().render(&mut block);
                    drop(l);
                    at += Duration::from_millis(5);
                    thread::sleep(at.saturating_sub(start.elapsed()));
                }
            });
        };
        let wait = |desk: &Desk, what: &str, ready: &dyn Fn(&Session) -> bool| {
            let start = Instant::now();
            while !ready(desk.mode.lock().session().unwrap()) {
                assert!(start.elapsed().as_secs() < 60, "{what}");
                thread::sleep(Duration::from_millis(5));
            }
        };
        let load = |desk: &Desk, side: usize| {
            let e = &songs[side];
            let mode = desk.mode.lock();
            mode.session()
                .unwrap()
                .request(Change::select(side, e.id, e.marks, 0))
        };
        let loaded = |s: &Session| {
            let b = s.live.lock().mix.board;
            (0..4).all(|i| b.decks[i].ready() && b.decks[i].id == songs[i].id)
        };
        let full = |shown: [(u16, usize); 4]| {
            for (count, drawn) in shown {
                assert!(count == 3000 && drawn >= 2900, "{shown:?}");
            }
        };

        let host = desk("host")?;
        assert!(host.midi.prefs().jog_media, "a new computer sends pictures");
        for e in &songs {
            host.lib.entries.write().insert(e.id, e.clone());
        }
        for side in 0..4 {
            load(&host, side)?;
        }
        wait(&host, "loaded alone", &loaded);
        full(screens(&host));

        let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?;
        let invite = relay.invite();
        thread::spawn(move || relay.run(Duration::from_secs(1)));
        let enter = |desk: &Desk, name: &str| -> Result<()> {
            let session = Session::room(desk.lib.clone(), &invite, name, Faults::default())?;
            *desk.mode.lock() = Mode::Active(session);
            turn(desk);
            wait(desk, "joined", &|s| s.status.lock().online);
            Ok(())
        };
        enter(&host, "Host")?;
        // Half of the tracks load before the friend comes, half after.
        load(&host, 0)?;
        load(&host, 1)?;
        let guest = desk("guest")?;
        enter(&guest, "Guest")?;
        load(&host, 2)?;
        load(&host, 3)?;
        wait(&guest, "loaded by the friend", &loaded);
        full(screens(&guest));
        full(screens(&host));
        Ok(())
    }
    #[test]
    fn limited_peaks_keep_dynamics_and_match_the_desk_palette() {
        // Three similarly limited peaks, very different sustained energy.
        let peaks = [
            255, 60, 0, 0, 255, 160, 0, 0, 255, 0, 160, 0, 255, 0, 0, 160,
        ];
        let packets = encode(0, 1280, &peaks, &[]);
        let words: [u16; 4] = std::array::from_fn(|i| {
            u16::from_le_bytes(packets[4][14 + i * 2..16 + i * 2].try_into().unwrap())
        });
        let height = |n: u16| (n >> 2) & 31;
        let rgb = |n: u16| [n >> 13, (n >> 10) & 7, (n >> 7) & 7];
        assert!(height(words[0]) + 6 < height(words[1]), "{words:?}");
        assert!(height(words[1]) < 31);
        let [bass, mid, high] = [words[1], words[2], words[3]].map(rgb);
        assert!(bass[2] > bass[0] && bass[2] > bass[1]);
        assert!(mid[0] > mid[1] && mid[1] > mid[2]);
        assert_eq!(high, [7; 3]);
        assert_eq!(&encode(0, 320, &[0; 4], &[])[4][14..16], &[0, 0]);
    }
    #[test]
    fn highly_detailed_cover_fits_the_jog_transfer() {
        let mut seed = 919u32;
        let rgb = image::RgbImage::from_fn(240, 240, |_, _| {
            image::Rgb(std::array::from_fn(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                (seed >> 24) as u8
            }))
        });
        let mut input = Vec::new();
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut Cursor::new(&mut input), image::ImageFormat::Png)
            .unwrap();
        let cover = thumbnail(&input).expect("valid cover should not vanish");
        assert!(cover.len() <= 255 * 122 - 3);
    }
    #[test]
    fn state_carries_key_and_transposition_only_for_loaded_decks() {
        let mut b = Board::default();
        for i in 0..4 {
            let key = feedback::key("4A");
            assert_eq!(state(i, &b, key, true)[29], 0x80);
            b.decks[i].length = 48000;
            assert_eq!(state(i, &b, key, true)[29], 0x92);
            assert_eq!(state(i, &b, feedback::key("Fm"), true)[29], 0x92);
            b.decks[i].key_shift = 1;
            assert_eq!(state(i, &b, key, true)[29], 0x94);
            assert_eq!(state(i, &b, feedback::key("1A"), true)[29], 0x82);
            assert_eq!(state(i, &b, 0, true)[29], 0x80);
            b.decks[i].key_shift = -1;
            assert_eq!(state(i, &b, feedback::key("C"), true)[29], 0x97);
        }
    }
    #[test]
    fn tempo_is_signed_hundredths_of_a_percent() {
        let mut b = Board::default();
        b.decks[0].length = 48000;
        // Serato's own captures carry 0xff70 for -1.44%.
        for (percent, bytes) in [
            (0., [0, 0]),
            (-0.004, [0, 0]),
            (-0.01, [0xff, 0xff]),
            (-1.44, [0x70, 0xff]),
            (0.56, [0x38, 0]),
        ] {
            b.decks[0].pitch = percent;
            assert_eq!(state(0, &b, 0, true)[16..18], bytes, "{percent}");
        }
    }
    #[test]
    fn notation_changes_only_bit_seven_of_the_key_byte() {
        let mut b = Board::default();
        b.decks[0].length = 48000;
        for key in 0..=24 {
            for shift in -12..=12 {
                b.decks[0].key_shift = shift;
                let wheel = state(0, &b, key, true);
                let mut notes = state(0, &b, key, false);
                if key > 0 {
                    assert!((1..=24).contains(&notes[29]));
                    notes[29] |= 0x80;
                }
                assert_eq!(wheel, notes);
            }
        }
    }
    #[test]
    fn a_control_check_makes_loaded_decks_upload_again() {
        let mut decks: [DeckUpload; 4] = Default::default();
        decks[1].track = Some((Id([7; 32]), 1));
        decks[1].packets = encode(1, 48000, &[255; 8], &[]);
        decks[1].sent = decks[1].packets.len();
        let mut p = feedback::Panel {
            key_step: 5,
            ..Default::default()
        };
        p.board.decks[0].length = 48000;
        p.key[0] = 18;
        let packets = check(&mut decks, &p);
        assert_eq!([packets[0][29], packets[1][29]], [18, 0x80]);
        assert!(decks[1].track.is_none() && decks[1].packets.is_empty());
    }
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
            assert_eq!(&wave[..75], &[0x33fc; 75]);
            assert_eq!(&wave[75..150], &[0xffdc; 75]);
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
        assert_eq!(&p[14..18], &[0xfc, 0x33, 0xdc, 0xff]);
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
        assert_eq!(state(0, &board, 0, true)[5..9], [0, 59, 231, 3]);
        board.decks[0].pos = HZ * 60.;
        assert_eq!(state(0, &board, 0, true)[5..9], [1, 0, 0, 0]);
    }
}
