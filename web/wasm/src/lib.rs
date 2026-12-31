//! The browser's Rust behind a small C ABI, loaded by an AudioWorklet: the
//! room crate's `Listener` (the page owns the WebSockets and passes binary
//! frames in and out; nothing here touches the network), and the practice
//! desk (`desk_*`, see desk.rs). A Worker loads the same module to read,
//! decode and measure tracks off the audio thread (`work_*`).
mod computer;
mod desk;
#[cfg(target_arch = "wasm32")]
mod midi;
mod virtualdj;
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

/// Keep room for a mixer (48 MB) free, called once per audio callback. Rust
/// grows a page's memory 64 KB at a time, and each time costs the browser up to
/// milliseconds. A join took hundreds of them on the audio thread: on a busy
/// computer it stopped for seconds, and the room paused its deck.
fn reserve() {
    let _ = std::hint::black_box(Vec::<u8>::new()).try_reserve_exact(64 << 20);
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
    reserve();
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
/// A track's overview in `out`, four bytes a bin; empty when unknown.
/// # Safety
/// `id` is a slice passed with `alloc`: a track ID in hex.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn picture(id: *const u8, len: usize) {
    // SAFETY: see the function contract.
    let id = String::from_utf8_lossy(unsafe { slice(id, len) });
    with(|s| {
        let p = s.ear.as_ref().and_then(|e| e.picture(&id));
        text(s, p.unwrap_or_default())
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
/// The last panic's message, kept for the page after the module traps.
static PANIC: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
/// After a trap: why, in `out`.
#[unsafe(no_mangle)]
pub extern "C" fn panicked() {
    let why = PANIC.lock().map(|p| p.clone()).unwrap_or_default();
    with(|s| text(s, why))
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
/// All are slices passed with `alloc`: saved settings, saved demo edits
/// and the saved catalogue as JSON, or empty; the demo rows as JSON.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_open(
    settings: *const u8,
    settings_len: usize,
    edits: *const u8,
    edits_len: usize,
    shelf: *const u8,
    shelf_len: usize,
    demos: *const u8,
    demos_len: usize,
) -> i32 {
    // SAFETY: see the function contract.
    let (settings, edits, shelf, demos) = unsafe {
        (
            slice(settings, settings_len),
            slice(edits, edits_len),
            slice(shelf, shelf_len),
            slice(demos, demos_len),
        )
    };
    std::panic::set_hook(Box::new(|info| {
        if let Ok(mut p) = PANIC.lock() {
            *p = info.to_string();
        }
    }));
    match desk::Desk::open(settings, edits, shelf, demos) {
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
/// Interleaved stereo at 48 kHz. `now` is the audio clock in milliseconds.
#[unsafe(no_mangle)]
pub extern "C" fn desk_render(frames: usize, now: f64) -> *const f32 {
    reserve();
    DESK.with_borrow_mut(|d| match d.as_mut() {
        Some(d) => d.render(frames, now).as_ptr(),
        None => std::ptr::null(),
    })
}
/// Local recording monitor gain. A negative value stops the media element.
#[unsafe(no_mangle)]
pub extern "C" fn desk_preview_level(phones: bool) -> f32 {
    DESK.with_borrow(|d| d.as_ref().map_or(-1., |d| d.preview_level(phones)))
}
/// After `desk_render`, when there is time left: see `PolledRoom::catch_up`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_catch_up() {
    DESK.with_borrow_mut(|d| d.as_mut().map(|d| d.catch_up()));
}
/// # Safety
/// `data` is a slice passed with `alloc`: one frame from a room socket.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_net_receive(
    conn: u32,
    lane: usize,
    data: *const u8,
    len: usize,
    now: f64,
) {
    // SAFETY: see the function contract.
    let data = unsafe { slice(data, len) };
    DESK.with_borrow_mut(|d| d.as_mut().map(|d| d.net_receive(conn, lane, data, now)));
}
#[unsafe(no_mangle)]
pub extern "C" fn desk_net_closed(conn: u32, code: u32) {
    let code = u16::try_from(code).unwrap_or(1006);
    DESK.with_borrow_mut(|d| d.as_mut().map(|d| d.net_closed(conn, code)));
}
thread_local! {
    static NET_CONN: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}
/// The room's next socket action: 0 none, 1 dial (endpoint in `out`),
/// 2 or 3 send on lane 0 or 1 (frame in `out`), 4 close. Its pair is
/// `desk_net_conn`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_net_action() -> i32 {
    use selecta_room::stage::Action;
    let a = DESK.with_borrow_mut(|d| d.as_mut().and_then(desk::Desk::net_action));
    let (kind, conn, bytes) = match a {
        None => return 0,
        Some(Action::Dial(conn, endpoint)) => (1, conn, endpoint.into_bytes()),
        Some(Action::Send(conn, lane, data)) => (2 + lane as i32, conn, data),
        Some(Action::Close(conn)) => (4, conn, vec![]),
    };
    NET_CONN.set(conn);
    with(|s| s.out = bytes);
    kind
}
#[unsafe(no_mangle)]
pub extern "C" fn desk_net_conn() -> u32 {
    NET_CONN.get()
}
/// A listener's ticket to join as the DJ the host accepted, in `out`.
#[unsafe(no_mangle)]
pub extern "C" fn promotion() {
    with(|s| {
        let t = s.ear.as_ref().map(Listener::promotion).unwrap_or_default();
        text(s, t)
    })
}
/// 0 when nothing changed; 1 with settings, 2 with demo edits or 3 with the
/// catalogue in `out`.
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

/// Where the page writes the first frames of a clip of `frames` stereo
/// frames (interleaved f32), or null with the error in `out`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_clip_begin(frames: usize) -> *mut f32 {
    clip_step(|d| d.clip_begin(frames))
}
/// The page wrote `frames` more; where the next go.
#[unsafe(no_mangle)]
pub extern "C" fn desk_clip_fill(frames: usize) -> *mut f32 {
    clip_step(|d| d.clip_fill(frames))
}
fn clip_step(f: impl FnOnce(&mut desk::Desk) -> anyhow::Result<*mut f32>) -> *mut f32 {
    let mut p = std::ptr::null_mut();
    on_desk(|d| {
        p = f(d)?;
        Ok(vec![])
    });
    p
}
/// # Safety
/// All are slices passed with `alloc`: the edit ID in hex, its `wave` and
/// the measurement as JSON (`null` if none).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_clip_end(
    id: *const u8,
    id_len: usize,
    wave: *const u8,
    wave_len: usize,
    analysis: *const u8,
    analysis_len: usize,
) -> i32 {
    // SAFETY: see the function contract.
    let (id, wave, analysis) = unsafe {
        (
            slice(id, id_len),
            slice(wave, wave_len),
            slice(analysis, analysis_len),
        )
    };
    on_desk(|d| {
        let id = selecta_engine::Id::try_from(String::from_utf8_lossy(id).into_owned())?;
        d.clip_end(id, wave, analysis)?;
        Ok(vec![])
    })
}

// The Worker's side: read, decode and measure one track, or make one demo
// study. The last clip stays here until the page copies it out.
thread_local! {
    static WORK: RefCell<Option<std::sync::Arc<selecta_engine::Clip>>> = const { RefCell::new(None) };
}
/// # Safety
/// `bytes` comes from `alloc(len)` and is handed over: the caller must not
/// free it. No copy is made of a large file.
unsafe fn take(bytes: *mut u8, len: usize) -> Vec<u8> {
    // SAFETY: see the function contract; `alloc` made capacity len.max(1).
    unsafe { Vec::from_raw_parts(bytes, len, len.max(1)) }
}
fn work(f: impl FnOnce() -> anyhow::Result<serde_json::Value>) -> i32 {
    work_bytes(f().and_then(|value| Ok(serde_json::to_vec(&value)?)))
}
fn work_bytes(result: anyhow::Result<Vec<u8>>) -> i32 {
    match result {
        Ok(v) => with(|s| {
            s.out = v;
            OK
        }),
        Err(e) => with(|s| {
            text(s, format!("{e:#}"));
            RETRY
        }),
    }
}
/// Parse a picked VirtualDJ data file in a disposable worker.
/// # Safety
/// The caller transfers ownership of the allocated byte buffer, as for take.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn work_virtualdj(kind: u32, bytes: *mut u8, len: usize) -> i32 {
    // SAFETY: The caller transfers exactly one buffer from alloc.
    let data = unsafe { take(bytes, len) };
    work_bytes(virtualdj::parse(kind, &data))
}

/// # Safety
/// `name` is a slice passed with `alloc`; `bytes` as for `take`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn work_scan(
    name: *const u8,
    name_len: usize,
    bytes: *mut u8,
    len: usize,
) -> i32 {
    // SAFETY: see the function contract.
    let (name, bytes) = unsafe { (slice(name, name_len), take(bytes, len)) };
    let name = String::from_utf8_lossy(name).into_owned();
    work(|| {
        Ok(serde_json::json!(selecta_engine::scan_bytes(
            name.as_ref(),
            bytes
        )?))
    })
}
/// # Safety
/// `entry` is a slice passed with `alloc` (the row as JSON); `bytes` as
/// for `take`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn work_decode(
    entry: *const u8,
    entry_len: usize,
    bytes: *mut u8,
    len: usize,
) -> i32 {
    // SAFETY: see the function contract.
    let (entry, bytes) = unsafe { (slice(entry, entry_len), take(bytes, len)) };
    work(|| {
        let entry: selecta_engine::Entry = serde_json::from_slice(entry)?;
        let clip = selecta_engine::decode_bytes(&entry, bytes, &|| true)?;
        Ok(keep(clip))
    })
}
/// Demo study `n`: its row and clip.
#[unsafe(no_mangle)]
pub extern "C" fn work_study(n: usize) -> i32 {
    work(|| {
        let (row, clip) = desk::study(n)?;
        let mut v = keep(std::sync::Arc::new(clip));
        v["row"] = serde_json::json!(row);
        Ok(v)
    })
}
/// Hold the clip for the page; the measurement `Library::measure` makes.
fn keep(clip: std::sync::Arc<selecta_engine::Clip>) -> serde_json::Value {
    use selecta_engine::{Clip, rhythm};
    let n = clip.data.len();
    let analysis = rhythm::detect(&clip.peaks, Clip::peak_stride(n), n);
    WORK.with_borrow_mut(|w| *w = Some(clip));
    serde_json::json!({"frames": n, "analysis": analysis})
}
/// The held clip's interleaved samples (`frames` from the last answer).
#[unsafe(no_mangle)]
pub extern "C" fn work_samples() -> *const f32 {
    WORK.with_borrow(|w| {
        w.as_ref()
            .map_or(std::ptr::null(), |c| c.data.as_ptr().cast())
    })
}
/// The held clip's waveform in `out`; the clip is let go.
#[unsafe(no_mangle)]
pub extern "C" fn work_wave() {
    let wave = WORK
        .with_borrow_mut(Option::take)
        .map(|c| c.measured_wave())
        .unwrap_or_default();
    with(|s| s.out = wave)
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
    /// See `selecta_room::stage::ask_as`.
    ///
    /// # Safety
    /// `key` points at 32 bytes.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn asker(key: *const u8) {
        // SAFETY: see the function contract.
        selecta_room::stage::ask_as(unsafe { *key.cast() });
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
