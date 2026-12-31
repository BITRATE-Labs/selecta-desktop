//! Traktor Kontrol controllers over USB HID. Input reports become the channel
//! messages in kontrol.rs. The lamps share one output report.
use crate::midi::kontrol::{self as map, Kind};
use anyhow::{Context, Result, ensure};
use hidapi::{HidApi, HidDevice};
use std::{
    ffi::CString,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};
use windows_sys::{
    Win32::Devices::DeviceAndDriverInstallation::{
        CM_GET_DEVICE_INTERFACE_LIST_PRESENT, CM_Get_Device_Interface_List_SizeW,
        CM_Get_Device_Interface_ListW, CR_SUCCESS,
    },
    core::GUID,
};

#[derive(Clone, Copy)]
enum Dial {
    Browse,
    Loop,
    Move,
}
/// Where every control sits. Bytes include the report number. Bits and halves
/// of a byte count from the lowest.
struct Layout {
    device: &'static str,
    /// Length of input reports 1, 2 and 3. Windows pads the shorter ones.
    sizes: [usize; 3],
    lamps: usize,
    /// Report 1: byte, bit, status, note.
    buttons: &'static [(u8, u8, u8, u8)],
    /// Report 1: byte and bit of each pad, on each side.
    pads: [[(u8, u8); 8]; 2],
    /// Report 1: byte, upper half, side, dial.
    dials: &'static [(u8, bool, u8, Dial)],
    /// Report 2: byte, status, control. All are 12-bit.
    positions: &'static [(u8, u8, u8)],
    /// Report and byte.
    wheels: [(u8, u8); 2],
    /// The part of the wheel's word that counts, and its counts in a turn.
    wheel_mask: u32,
    turn: i64,
}

const L: u8 = map::HAND;
const R: u8 = map::HAND + 1;
const S2: Layout = Layout {
    device: "vid_17cc&pid_1710&mi_03",
    sizes: [20, 39, usize::MAX],
    lamps: 62,
    buttons: &[
        (1, 5, L, map::SHIFT),
        (4, 7, R, map::SHIFT),
        (8, 6, L, map::TOUCH),
        (8, 7, R, map::TOUCH),
        (1, 0, L, map::REVERSE),
        (1, 1, L, map::SLIP),
        (1, 3, map::DESK, map::BACK),
        (1, 6, L, map::HOT_CUES),
        (1, 7, L, map::SAMPLES),
        (2, 0, L, map::SYNC),
        (2, 1, L, map::LOCK),
        (2, 2, L, map::CUE),
        (2, 3, L, map::PLAY),
        (3, 4, map::DESK, map::FX),
        (3, 5, map::DESK, map::FX + 1),
        (3, 6, map::DESK, map::FX + 2),
        (3, 7, map::DESK, map::FX + 3),
        (4, 0, map::STRIP, map::PHONES),
        (4, 1, map::STRIP + 1, map::PHONES),
        (4, 2, R, map::REVERSE),
        (4, 3, R, map::SLIP),
        (4, 5, map::DESK, map::BACK),
        (5, 0, R, map::HOT_CUES),
        (5, 1, R, map::SAMPLES),
        (5, 2, R, map::SYNC),
        (5, 3, R, map::LOCK),
        (5, 4, R, map::CUE),
        (5, 5, R, map::PLAY),
        (7, 0, L, map::LOAD),
        (7, 2, L, map::LOOP),
        (7, 3, R, map::LOAD),
        (7, 5, R, map::LOOP),
    ],
    pads: [
        [
            (2, 4),
            (2, 5),
            (2, 6),
            (2, 7),
            (3, 0),
            (3, 1),
            (3, 2),
            (3, 3),
        ],
        [
            (5, 6),
            (5, 7),
            (6, 0),
            (6, 1),
            (6, 2),
            (6, 3),
            (6, 4),
            (6, 5),
        ],
    ],
    dials: &[
        (9, false, L, Dial::Browse),
        (9, true, L, Dial::Move),
        (10, false, L, Dial::Loop),
        (10, true, R, Dial::Browse),
        (11, false, R, Dial::Move),
        (11, true, R, Dial::Loop),
    ],
    positions: &[
        (1, map::HAND_AXIS, map::TEMPO),
        (3, map::STRIP_AXIS, map::FADER),
        (5, map::DESK_AXIS, map::CROSS),
        (7, map::STRIP_AXIS + 1, map::FADER),
        (9, map::HAND_AXIS + 1, map::TEMPO),
        (11, map::STRIP_AXIS, map::TRIM),
        (13, map::STRIP_AXIS, map::HIGH),
        (15, map::STRIP_AXIS, map::MID),
        (17, map::STRIP_AXIS, map::LOW),
        (19, map::STRIP_AXIS, map::COLOR),
        // 21 is Main and 27 headphone level. Both act inside the controller.
        (23, map::DESK_AXIS, map::SAMPLER),
        (25, map::DESK_AXIS, map::BLEND),
        (29, map::STRIP_AXIS + 1, map::TRIM),
        (31, map::STRIP_AXIS + 1, map::HIGH),
        (33, map::STRIP_AXIS + 1, map::MID),
        (35, map::STRIP_AXIS + 1, map::LOW),
        (37, map::STRIP_AXIS + 1, map::COLOR),
    ],
    wheels: [(1, 12), (1, 16)],
    wheel_mask: 0x3ff,
    turn: 600,
};
const S4: Layout = Layout {
    device: "vid_17cc&pid_1720&mi_03",
    sizes: [23, 79, 60],
    lamps: 95,
    buttons: &[
        (6, 1, L, map::SHIFT),
        (15, 1, R, map::SHIFT),
        (6, 2, map::DESK, map::DECKS),
        (6, 3, map::DESK, map::DECKS + 2),
        (15, 2, map::DESK, map::DECKS + 1),
        (15, 3, map::DESK, map::DECKS + 3),
        (17, 4, L, map::TOUCH),
        (17, 5, R, map::TOUCH),
        (1, 0, L, map::LEADER),
        (1, 1, L, map::LOAD),
        (2, 0, map::DESK, map::BACK),
        (2, 4, L, map::REVERSE),
        (2, 5, L, map::SLIP),
        (5, 0, L, map::PLAY),
        (5, 1, L, map::CUE),
        (5, 2, L, map::HOT_CUES),
        (5, 4, L, map::SAMPLES),
        (6, 4, L, map::VINYL),
        (6, 7, L, map::SYNC),
        (7, 5, L, map::LOOP),
        (8, 2, map::STRIP + 2, map::PHONES),
        (8, 3, map::STRIP, map::PHONES),
        (8, 6, map::STRIP + 1, map::PHONES),
        (8, 7, map::STRIP + 3, map::PHONES),
        (9, 0, map::DESK, map::FX + 4),
        (9, 1, map::DESK, map::FX + 2),
        (9, 5, map::DESK, map::FX + 1),
        (9, 6, map::DESK, map::FX + 3),
        (9, 7, map::DESK, map::FX),
        (10, 0, map::DESK, map::BACK),
        (11, 0, R, map::LEADER),
        (11, 1, R, map::LOAD),
        (11, 4, R, map::REVERSE),
        (11, 5, R, map::SLIP),
        (13, 0, R, map::PLAY),
        (13, 2, R, map::HOT_CUES),
        (13, 4, R, map::SAMPLES),
        (15, 0, R, map::VINYL),
        (15, 4, R, map::SYNC),
        (15, 5, R, map::CUE),
        (16, 2, R, map::LOOP),
    ],
    pads: [
        [
            (4, 5),
            (4, 4),
            (4, 7),
            (4, 6),
            (4, 3),
            (4, 2),
            (4, 1),
            (4, 0),
        ],
        [
            (14, 5),
            (14, 4),
            (14, 7),
            (14, 6),
            (14, 3),
            (14, 2),
            (14, 1),
            (14, 0),
        ],
    ],
    dials: &[
        (20, false, L, Dial::Move),
        (20, true, L, Dial::Loop),
        (21, false, L, Dial::Browse),
        (21, true, R, Dial::Move),
        (22, false, R, Dial::Loop),
        (22, true, R, Dial::Browse),
    ],
    // Main, booth and both headphone knobs act inside the controller.
    positions: &[
        (1, map::DESK_AXIS, map::CROSS),
        (3, map::STRIP_AXIS, map::FADER),
        (5, map::STRIP_AXIS + 1, map::FADER),
        (7, map::STRIP_AXIS + 2, map::FADER),
        (9, map::STRIP_AXIS + 3, map::FADER),
        (11, map::HAND_AXIS + 1, map::TEMPO),
        (13, map::HAND_AXIS, map::TEMPO),
        (15, map::STRIP_AXIS + 2, map::TRIM),
        (17, map::STRIP_AXIS, map::TRIM),
        (19, map::STRIP_AXIS + 1, map::TRIM),
        (21, map::STRIP_AXIS + 3, map::TRIM),
        (39, map::STRIP_AXIS + 2, map::HIGH),
        (41, map::STRIP_AXIS + 2, map::MID),
        (43, map::STRIP_AXIS + 2, map::LOW),
        (45, map::STRIP_AXIS, map::HIGH),
        (47, map::STRIP_AXIS, map::MID),
        (49, map::STRIP_AXIS, map::LOW),
        (51, map::STRIP_AXIS + 1, map::HIGH),
        (53, map::STRIP_AXIS + 1, map::MID),
        (55, map::STRIP_AXIS + 1, map::LOW),
        (57, map::STRIP_AXIS + 3, map::HIGH),
        (59, map::STRIP_AXIS + 3, map::MID),
        (61, map::STRIP_AXIS + 3, map::LOW),
        (63, map::STRIP_AXIS + 2, map::COLOR),
        (65, map::STRIP_AXIS, map::COLOR),
        (67, map::STRIP_AXIS + 1, map::COLOR),
        (69, map::STRIP_AXIS + 3, map::COLOR),
    ],
    wheels: [(3, 12), (3, 40)],
    wheel_mask: u32::MAX,
    turn: 2880,
};
fn layout(kind: Kind) -> &'static Layout {
    match kind {
        Kind::S2Mk3 => &S2,
        Kind::S4Mk3 => &S4,
    }
}

const TOP: u16 = 4095;
/// Readings this close to the middle are the notch.
const NOTCH: u16 = 26;
/// A knob at rest still wavers by this much.
const JITTER: u16 = 2;
/// The desk's default counts for one turn of a wheel.
const COUNTS: i64 = 3600;

/// A 12-bit reading as the 14 bits of a paired message.
fn position(raw: u16, control: u8) -> u16 {
    if matches!(control, map::FADER | map::BLEND | map::SAMPLER) {
        return (u32::from(raw) * 16383 / u32::from(TOP)) as u16;
    }
    // Both tempo faders read highest at the top, which is the slow end.
    let raw = if control == map::TEMPO {
        TOP - raw
    } else {
        raw
    };
    let (low, high) = (2048 - NOTCH, 2048 + NOTCH);
    if raw < low {
        (u32::from(raw) * 8191 / u32::from(low)) as u16
    } else if raw > high {
        8192 + (u32::from(raw - high) * 8191 / u32::from(TOP - high)) as u16
    } else {
        8192
    }
}

pub(super) struct Parser {
    layout: &'static Layout,
    // None until the controller has reported once. Its first report says
    // where dials, knobs and wheels are, not that somebody moved them.
    keys: Option<[u8; 23]>,
    positions: Option<Vec<u16>>,
    wheels: [Option<u32>; 2],
    turned: [i64; 2],
}
impl Parser {
    pub(super) fn new(kind: Kind) -> Self {
        Self {
            layout: layout(kind),
            keys: None,
            positions: None,
            wheels: [None; 2],
            turned: [0; 2],
        }
    }
    pub(super) fn read(&mut self, report: &[u8], send: &mut dyn FnMut([u8; 3])) {
        let Some(&id @ 1..=3) = report.first() else {
            return;
        };
        if report.len() < self.layout.sizes[usize::from(id) - 1] {
            return;
        }
        if id == 1 {
            let mut now = [0; 23];
            for (byte, value) in now.iter_mut().zip(report) {
                *byte = *value;
            }
            let before = self.keys.replace(now);
            self.press(before.unwrap_or_default(), now, send);
            if let Some(before) = before {
                self.dial(before, now, send);
            }
        } else if id == 2 {
            self.moved(report, send);
        }
        self.wheel(id, report, send);
    }
    fn press(&self, before: [u8; 23], now: [u8; 23], send: &mut dyn FnMut([u8; 3])) {
        let layout = self.layout;
        let on = |keys: &[u8; 23], byte: u8, bit: u8| keys[usize::from(byte)] >> bit & 1 != 0;
        let change = |byte, bit| {
            let down = on(&now, byte, bit);
            (on(&before, byte, bit) != down).then_some(down)
        };
        let shift = [L, R].map(|side| {
            let held = |b: &(u8, u8, u8, u8)| on(&now, b.0, b.1);
            let mut keys = layout.buttons.iter();
            keys.any(|b| (b.2, b.3) == (side, map::SHIFT) && held(b))
        });
        for &(byte, bit, status, note) in layout.buttons {
            if let Some(down) = change(byte, bit) {
                send([status, note, u8::from(down) * 127]);
            }
        }
        for (side, pads) in layout.pads.iter().enumerate() {
            for (&(byte, bit), slot) in pads.iter().zip(0..) {
                let status = map::HAND + side as u8;
                match change(byte, bit) {
                    Some(true) if shift[side] => send([status, map::SHIFT_PADS + slot, 127]),
                    Some(true) => send([status, map::PADS + slot, 127]),
                    // Shift can change under a held pad. Only the address that
                    // was pressed has something to let go.
                    Some(false) => {
                        send([status, map::PADS + slot, 0]);
                        send([status, map::SHIFT_PADS + slot, 0]);
                    }
                    None => {}
                }
            }
        }
    }
    fn dial(&self, before: [u8; 23], now: [u8; 23], send: &mut dyn FnMut([u8; 3])) {
        for &(byte, upper, side, dial) in self.layout.dials {
            let half = |b: &[u8; 23]| b[usize::from(byte)] >> (u8::from(upper) * 4) & 15;
            let steps = (half(&now).wrapping_sub(half(&before)) & 15) as i8;
            let steps = if steps > 8 { steps - 16 } else { steps };
            let (back, ahead) = match dial {
                Dial::Browse => {
                    if steps != 0 {
                        send([map::DESK_AXIS, map::BROWSE, (64 + steps) as u8]);
                    }
                    continue;
                }
                Dial::Loop => (map::HALF, map::DOUBLE),
                Dial::Move => (map::JUMP_BACK, map::JUMP_AHEAD),
            };
            // Each notch is a press of its own, so MIDI Learn can take it.
            let note = if steps < 0 { back } else { ahead };
            for _ in 0..steps.unsigned_abs() {
                send([side, note, 127]);
                send([side, note, 0]);
            }
        }
    }
    fn moved(&mut self, report: &[u8], send: &mut dyn FnMut([u8; 3])) {
        let read = |at: u8| {
            let at = usize::from(at);
            u16::from_le_bytes([report[at], report[at + 1]]).min(TOP)
        };
        let Some(before) = &mut self.positions else {
            self.positions = Some(self.layout.positions.iter().map(|p| read(p.0)).collect());
            return;
        };
        for (&(byte, status, control), last) in self.layout.positions.iter().zip(before) {
            let now = read(byte);
            let end = matches!(now, 0 | TOP) && now != *last;
            if now.abs_diff(*last) <= JITTER && !end {
                continue;
            }
            *last = now;
            let v = position(now, control);
            send([status, control, (v >> 7) as u8]);
            send([status, control + 32, (v & 127) as u8]);
        }
    }
    fn wheel(&mut self, id: u8, report: &[u8], send: &mut dyn FnMut([u8; 3])) {
        let layout = self.layout;
        for (side, &(from, at)) in layout.wheels.iter().enumerate() {
            if from != id {
                continue;
            }
            let at = usize::from(at);
            let word = [report[at], report[at + 1], report[at + 2], report[at + 3]];
            let now = u32::from_le_bytes(word) & layout.wheel_mask;
            let Some(before) = self.wheels[side].replace(now) else {
                continue;
            };
            // The shortest way round the counter.
            let span = i64::from(layout.wheel_mask) + 1;
            let steps = (i64::from(now) - i64::from(before) + span / 2).rem_euclid(span) - span / 2;
            // No hand turns a wheel half round between two reports.
            if steps.abs() > layout.turn / 2 {
                continue;
            }
            let counts = |steps: i64| (steps * COUNTS).div_euclid(layout.turn);
            let mut left = counts(self.turned[side] + steps) - counts(self.turned[side]);
            self.turned[side] += steps;
            while left != 0 {
                let part = left.clamp(-63, 63);
                left -= part;
                send([map::STRIP_AXIS + side as u8, map::WHEEL, (64 + part) as u8]);
            }
        }
    }
}
/// Connected controllers. Only reads the list of device names Windows keeps.
pub(super) fn devices() -> Vec<(String, Kind)> {
    // GUID_DEVINTERFACE_HID
    const HID: GUID = GUID::from_u128(0x4d1e55b2_f16f_11cf_88cb_001111000030);
    let mut size = 0;
    // SAFETY: every pointer is valid for the call, and Windows writes at most
    // the length passed with the buffer.
    let list = unsafe {
        let present = CM_GET_DEVICE_INTERFACE_LIST_PRESENT;
        if CM_Get_Device_Interface_List_SizeW(&mut size, &HID, std::ptr::null(), present)
            != CR_SUCCESS
        {
            return vec![];
        }
        let mut list = vec![0u16; size as usize];
        if CM_Get_Device_Interface_ListW(&HID, std::ptr::null(), list.as_mut_ptr(), size, present)
            != CR_SUCCESS
        {
            return vec![];
        }
        list
    };
    list.split(|c| *c == 0)
        .filter_map(|path| {
            let path = String::from_utf16(path).ok()?;
            Some((path.clone(), recognize(&path)?))
        })
        .collect()
}
fn recognize(path: &str) -> Option<Kind> {
    let path = path.to_ascii_lowercase();
    let device = path.split('#').nth(1)?;
    [Kind::S2Mk3, Kind::S4Mk3]
        .into_iter()
        .find(|k| layout(*k).device == device)
}
fn open(path: &str) -> Result<HidDevice> {
    Ok(HidApi::new()?.open_path(&CString::new(path)?)?)
}

/// Reads until it is dropped.
pub(super) struct Input(Arc<AtomicBool>);
impl Drop for Input {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}
/// `lost` turns true when the controller stops answering.
pub(super) fn listen(
    path: &str,
    kind: Kind,
    lost: Arc<AtomicBool>,
    mut send: impl FnMut(&[u8]) + Send + 'static,
) -> Result<Input> {
    let device = open(path)?;
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    thread::Builder::new()
        .name("kontrol".into())
        .spawn(move || {
            let mut parser = Parser::new(kind);
            let mut report = [0; 128];
            while !stopped.load(Ordering::Acquire) {
                match device.read_timeout(&mut report, 100) {
                    Ok(n) => parser.read(&report[..n], &mut |m| send(&m)),
                    Err(_) => {
                        lost.store(true, Ordering::Release);
                        break;
                    }
                }
            }
        })
        .context("Controller input")?;
    Ok(Input(stop))
}

pub(super) struct Lamps {
    device: HidDevice,
    report: Vec<u8>,
    changed: bool,
}
impl Lamps {
    pub(super) fn open(path: &str, kind: Kind) -> Result<Self> {
        let mut report = vec![0; layout(kind).lamps];
        report[0] = 0x80;
        Ok(Self {
            device: open(path)?,
            report,
            changed: false,
        })
    }
    pub(super) fn set(&mut self, packet: &[u8]) {
        if let &[_, lamp, value] = packet
            && lamp > 0
            && let Some(byte) = self.report.get_mut(usize::from(lamp))
        {
            *byte = value;
            self.changed = true;
        }
    }
    pub(super) fn show(&mut self) -> Result<()> {
        if std::mem::take(&mut self.changed) {
            // The Windows backend returns zero for a write that finished at
            // once, and the longest report's length for one it waited for.
            let n = self.device.write(&self.report)?;
            ensure!(n == 0 || n >= self.report.len(), "Incomplete light report");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
