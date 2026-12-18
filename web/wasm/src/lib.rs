//! The browser's Rust behind a small C ABI, loaded by an AudioWorklet: the
//! room crate's `Listener` (the page owns the WebSockets and passes binary
//! frames in and out; nothing here touches the network), and the practice
//! desk (`desk_*`, see desk.rs).
mod desk;
use selecta_room::stage::listen::Listener;
use std::cell::RefCell;

struct State {
    ear: Option<Listener>,
    out: Vec<u8>,
    audio: Vec<f32>,
}
thread_local! {
    static STATE: RefCell<State> = const { RefCell::new(State { ear: None, out: Vec::new(), audio: Vec::new() }) };
}
const OK: i32 = 0;
const RETRY: i32 = 1;
const ENDED: i32 = 2;

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    STATE.with_borrow_mut(f)
}
fn text(s: &mut State, t: impl Into<Vec<u8>>) {
    s.out = t.into();
}
fn outcome(s: &mut State, r: anyhow::Result<()>) -> i32 {
    match r {
        Ok(()) => OK,
        Err(e) => {
            let ended = s.ear.as_ref().and_then(|e| e.ended());
            if let Some(exit) = ended {
                text(s, serde_json::to_vec(&exit).unwrap_or_default());
                ENDED
            } else {
                text(s, format!("{e:#}"));
                RETRY
            }
        }
    }
}
/// # Safety
/// The caller passes a slice it allocated with `alloc`.
unsafe fn slice<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        // SAFETY: see the function contract.
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}
/// # Safety
/// `ptr` and `len` come from one `alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    // SAFETY: see the function contract.
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) })
}
#[unsafe(no_mangle)]
pub extern "C" fn out_ptr() -> *const u8 {
    with(|s| s.out.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn out_len() -> usize {
    with(|s| s.out.len())
}

/// # Safety
/// Both strings are UTF-8 slices passed with `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn open(
    code: *const u8,
    code_len: usize,
    name: *const u8,
    name_len: usize,
    rate: u32,
) -> i32 {
    // SAFETY: see the function contract.
    let (code, name) = unsafe { (slice(code, code_len), slice(name, name_len)) };
    with(|s| {
        let made = Listener::new(
            &String::from_utf8_lossy(code),
            &String::from_utf8_lossy(name),
            rate,
        );
        match made {
            Ok(ear) => {
                text(s, ear.endpoint());
                s.ear = Some(ear);
                OK
            }
            Err(e) => {
                text(s, format!("{e:#}"));
                RETRY
            }
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn endpoint() {
    with(|s| {
        let e = s.ear.as_ref().map(Listener::endpoint).unwrap_or_default();
        text(s, e)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn restart(now: f64) {
    with(|s| s.ear.as_mut().map(|e| e.restart(now)));
}
/// # Safety
/// `data` is a slice passed with `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn receive(lane: usize, data: *const u8, len: usize, now: f64) -> i32 {
    // SAFETY: see the function contract.
    let data = unsafe { slice(data, len) };
    with(|s| {
        let Some(ear) = s.ear.as_mut() else {
            return RETRY;
        };
        let r = ear.receive(lane, data, now);
        outcome(s, r)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn tick(now: f64) -> i32 {
    with(|s| {
        let Some(ear) = s.ear.as_mut() else { return OK };
        let r = ear.tick(now);
        outcome(s, r)
    })
}
/// # Safety
/// `kind` is a UTF-8 slice passed with `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn react(kind: *const u8, len: usize, now: f64) -> i32 {
    // SAFETY: see the function contract.
    let kind = String::from_utf8_lossy(unsafe { slice(kind, len) });
    act(|e| e.react(&kind, now))
}
#[unsafe(no_mangle)]
pub extern "C" fn request(now: f64) -> i32 {
    act(|e| e.request(now))
}
/// # Safety
/// `name` is a UTF-8 slice passed with `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rename(name: *const u8, len: usize) {
    // SAFETY: see the function contract.
    let name = String::from_utf8_lossy(unsafe { slice(name, len) });
    with(|s| s.ear.as_mut().map(|e| e.rename(&name)));
}
/// For before/after measurements: replay the whole set on join.
#[unsafe(no_mangle)]
pub extern "C" fn replay_all() {
    with(|s| s.ear.as_mut().map(|e| e.exact = true));
}
/// # Safety
/// `network` is a UTF-8 slice passed with `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn problem(network: *const u8, len: usize) {
    // SAFETY: see the function contract.
    let network = String::from_utf8_lossy(unsafe { slice(network, len) }).into_owned();
    let room = selecta_room::stage::PublicRoom {
        room: String::new(),
        key: String::new(),
        name: String::new(),
        dj: String::new(),
        listeners: 0,
        started: 0,
        app: String::new(),
        network,
        requests: false,
    };
    with(|s| text(s, room.problem().unwrap_or_default()))
}
/// A page action. Failure is a message for the page, never a reconnect.
fn act(f: impl FnOnce(&mut Listener) -> anyhow::Result<()>) -> i32 {
    with(|s| match s.ear.as_mut().map(f) {
        Some(Ok(())) => OK,
        Some(Err(e)) => {
            text(s, format!("{e:#}"));
            RETRY
        }
        None => RETRY,
    })
}
/// The lane of the next frame to send, with its bytes in `out`; or -1.
#[unsafe(no_mangle)]
pub extern "C" fn next_outgoing() -> i32 {
    with(|s| match s.ear.as_mut().and_then(Listener::outgoing) {
        Some((lane, data)) => {
            s.out = data;
            lane as i32
        }
        None => -1,
    })
}
/// Render `frames` interleaved stereo frames at the device rate.
#[unsafe(no_mangle)]
pub extern "C" fn render(frames: usize) -> *const f32 {
    with(|s| {
        s.audio.resize(frames * 2, 0.);
        match s.ear.as_mut() {
            Some(ear) => ear.render(&mut s.audio),
            None => s.audio.fill(0.),
        }
        s.audio.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn view() {
    with(|s| {
        let v = s.ear.as_mut().map(|e| e.view()).unwrap_or_default();
        text(s, v.to_string())
    })
}
/// Drain the per-second mixer digests into `out` as JSON.
#[unsafe(no_mangle)]
pub extern "C" fn proofs() {
    with(|s| {
        let p = s
            .ear
            .as_mut()
            .map(|e| std::mem::take(&mut e.witness.proofs))
            .unwrap_or_default();
        text(s, serde_json::to_vec(&p).unwrap_or_default())
    })
}

thread_local! {
    static DESK: RefCell<Option<desk::Desk>> = const { RefCell::new(None) };
}
/// Run `f` on the desk; its bytes, or its error text, go to `out`.
fn on_desk(f: impl FnOnce(&mut desk::Desk) -> anyhow::Result<Vec<u8>>) -> i32 {
    let r = DESK.with_borrow_mut(|d| match d.as_mut() {
        Some(d) => f(d),
        None => Err(anyhow::anyhow!("Open practice first")),
    });
    with(|s| match r {
        Ok(bytes) => {
            s.out = bytes;
            OK
        }
        Err(e) => {
            text(s, format!("{e:#}"));
            RETRY
        }
    })
}
/// # Safety
/// Both are slices passed with `alloc`: saved settings and saved track
/// edits as JSON, or empty.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_open(
    settings: *const u8,
    settings_len: usize,
    edits: *const u8,
    edits_len: usize,
) -> i32 {
    // SAFETY: see the function contract.
    let (settings, edits) = unsafe { (slice(settings, settings_len), slice(edits, edits_len)) };
    match desk::Desk::open(settings, edits) {
        Ok(d) => {
            DESK.with_borrow_mut(|x| *x = Some(d));
            OK
        }
        Err(e) => with(|s| {
            text(s, format!("{e:#}"));
            RETRY
        }),
    }
}
/// # Safety
/// `json` is a slice passed with `alloc`: one `request` from the desktop UI.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_request(json: *const u8, len: usize) -> i32 {
    // SAFETY: see the function contract.
    let json = unsafe { slice(json, len) };
    on_desk(|d| {
        let v = serde_json::from_slice(json)?;
        Ok(serde_json::to_vec(&d.request(v)?)?)
    })
}
/// # Safety
/// `id` is a slice passed with `alloc`: an edit ID in hex.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_waveform(id: *const u8, len: usize) -> i32 {
    // SAFETY: see the function contract.
    let id = String::from_utf8_lossy(unsafe { slice(id, len) }).into_owned();
    on_desk(|d| d.waveform(selecta_engine::Id::try_from(id)?))
}
/// # Safety
/// `json` is a slice passed with `alloc`: a waveform region query.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_part_window(json: *const u8, len: usize) -> i32 {
    // SAFETY: see the function contract.
    let json = unsafe { slice(json, len) };
    on_desk(|d| d.part_window(serde_json::from_slice(json)?))
}
#[unsafe(no_mangle)]
pub extern "C" fn desk_motion() -> i32 {
    on_desk(|d| Ok(serde_json::to_vec(&d.motion())?))
}
/// Interleaved stereo at 48 kHz.
#[unsafe(no_mangle)]
pub extern "C" fn desk_render(frames: usize) -> *const f32 {
    DESK.with_borrow_mut(|d| match d.as_mut() {
        Some(d) => d.render(frames).as_ptr(),
        None => std::ptr::null(),
    })
}
/// 0 when nothing changed; 1 with settings or 2 with track edits in `out`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_store() -> i32 {
    let saved = DESK.with_borrow_mut(|d| d.as_mut().and_then(desk::Desk::store));
    match saved {
        Some((kind, bytes)) => with(|s| {
            s.out = bytes;
            kind
        }),
        None => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn desk_capture() {
    DESK.with_borrow_mut(|d| d.as_mut().map(desk::Desk::capture));
}
/// Events and digests as JSON in `out`; call `desk_master` next.
#[unsafe(no_mangle)]
pub extern "C" fn desk_captured() -> i32 {
    on_desk(|d| {
        let (json, raw) = d.captured()?;
        MASTER.with_borrow_mut(|m| *m = raw);
        Ok(json)
    })
}
thread_local! {
    static MASTER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}
/// The captured master, little-endian f32 pairs, in `out`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_master() {
    let raw = MASTER.with_borrow_mut(std::mem::take);
    with(|s| s.out = raw)
}

// Random bytes for nonces and identities: a ChaCha generator seeded once
// from the page's crypto.getRandomValues. AudioWorklets lack `crypto`.
#[cfg(target_arch = "wasm32")]
mod entropy {
    use rand::{RngCore, SeedableRng, rngs::StdRng};
    use std::cell::RefCell;
    thread_local! {
        static RNG: RefCell<Option<StdRng>> = const { RefCell::new(None) };
    }
    /// # Safety
    /// `seed` points at 32 bytes.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn seed(seed: *const u8) {
        // SAFETY: see the function contract.
        let bytes: [u8; 32] = unsafe { *seed.cast() };
        RNG.with_borrow_mut(|r| *r = Some(StdRng::from_seed(bytes)));
    }
    fn fill(dest: &mut [u8]) -> bool {
        RNG.with_borrow_mut(|r| r.as_mut().map(|r| r.fill_bytes(dest)).is_some())
    }
    fn v02(dest: &mut [u8]) -> Result<(), getrandom::Error> {
        fill(dest)
            .then_some(())
            .ok_or(getrandom::Error::UNSUPPORTED)
    }
    getrandom::register_custom_getrandom!(v02);
    /// # Safety
    /// Called by getrandom 0.3 with a writable buffer.
    #[unsafe(no_mangle)]
    unsafe extern "Rust" fn __getrandom_v03_custom(
        dest: *mut u8,
        len: usize,
    ) -> Result<(), getrandom3::Error> {
        // SAFETY: see the function contract.
        let dest = unsafe { std::slice::from_raw_parts_mut(dest, len) };
        fill(dest)
            .then_some(())
            .ok_or(getrandom3::Error::UNSUPPORTED)
    }
}
