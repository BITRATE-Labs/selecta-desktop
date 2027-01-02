//! Read-ahead for the active library pane. Identifiers only,
//! never paths from the WebView. Separate from publishing room previews.
use super::*;
use std::{
    cell::Cell,
    path::Path,
    sync::Weak,
    thread,
    time::{Duration, Instant},
};

/// Available physical memory in bytes, including the cache Windows can release.
pub(super) fn free_memory() -> Option<u64> {
    memory().map(|m| m[0])
}
/// Available and all physical memory, in bytes.
pub(super) fn memory() -> Option<[u64; 2]> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: Windows receives an initialized, correctly sized struct.
        (unsafe { GlobalMemoryStatusEx(&mut status) } != 0)
            .then_some([status.ullAvailPhys, status.ullTotalPhys])
    }
    #[cfg(not(windows))]
    None
}
// These hints only throttle background work. Never block a manual load.
pub(super) fn headroom(mib: u64) -> bool {
    free_memory().is_none_or(|free| free >= mib * 1024 * 1024)
}

/// Only fixed, removable or RAM disks. Background work must not wake a
/// network mount.
pub(in crate::desk) fn local_drive(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
            return false;
        };
        let root = [letter as u16, 58, 92, 0];
        // SAFETY: NUL-terminated drive root.
        matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6)
    }
    #[cfg(not(windows))]
    {
        path.is_absolute()
    }
}
/// The disk that holds this path, or the nearest folder above it that is
/// still there.
pub(in crate::desk) fn volume(path: &Path) -> Option<u64> {
    let there = path.ancestors().find(|p| p.symlink_metadata().is_ok())?;
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
        };
        let file = std::fs::OpenOptions::new()
            .access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(there)
            .ok()?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: an open handle and one writable struct, both alive here.
        let read = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
        (read != 0 && info.dwVolumeSerialNumber != 0).then(|| info.dwVolumeSerialNumber.into())
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        there.metadata().ok().map(|m| m.dev())
    }
}
pub(in crate::desk) fn local_file(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
            FILE_ATTRIBUTE_RECALL_ON_OPEN,
        };
        // Browsing must not fetch a cloud placeholder either.
        local_drive(path)
            && path.metadata().is_ok_and(|m| {
                m.is_file()
                    && m.file_attributes()
                        & (FILE_ATTRIBUTE_OFFLINE
                            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                            | FILE_ATTRIBUTE_RECALL_ON_OPEN)
                        == 0
            })
    }
    #[cfg(not(windows))]
    {
        path.is_file()
    }
}

struct Plan {
    serial: u64,
    epochs: Vec<u64>,
    keys: Vec<String>,
    session: Weak<LiveMutex>,
}
#[derive(Default)]
struct State {
    pending: Option<Plan>,
    running: bool,
}
#[derive(Default)]
pub(super) struct Queue {
    state: Mutex<State>,
    serial: AtomicU64,
}
impl Queue {
    pub(super) fn busy(&self) -> bool {
        self.state.lock().running
    }
    fn take(&self) -> Option<Plan> {
        let mut state = self.state.lock();
        let plan = state.pending.take();
        state.running = plan.is_some();
        plan
    }
}
impl Desk {
    pub(super) fn queue_local(self: &Arc<Self>, v: &Value) -> Result<()> {
        let keys: Vec<String> = field(v, "keys")?;
        ensure!(
            keys.len() <= 3 && keys.iter().all(|key| key.len() <= 160),
            "Invalid preview list"
        );
        let serial = field(v, "serial")?;
        let epochs: Vec<u64> = if v.get("epochs").is_some() {
            field(v, "epochs")?
        } else {
            vec![field(v, "epoch")?; keys.len()]
        };
        ensure!(epochs.len() == keys.len(), "Incomplete library preview");
        let session = {
            let mode = self.mode.lock();
            mode.session().ok().map(|s| Arc::downgrade(&s.live))
        };
        let mut state = self.preload.state.lock();
        if serial <= self.preload.serial.load(Ordering::Acquire) {
            return Ok(());
        }
        self.preload.serial.store(serial, Ordering::Release);
        state.pending = session.filter(|_| !keys.is_empty()).map(|session| Plan {
            serial,
            epochs,
            keys,
            session,
        });
        if state.running || state.pending.is_none() {
            return Ok(());
        }
        state.running = true;
        let weak = Arc::downgrade(self);
        if let Err(e) = thread::Builder::new()
            .name("local-read-ahead".into())
            .spawn(move || worker(weak))
        {
            state.running = false;
            state.pending = None;
            return Err(e.into());
        }
        Ok(())
    }

    fn read_plan(&self, plan: Plan) {
        let check = || {
            let mode = self.mode.lock();
            mode.session()
                .is_ok_and(|s| plan.session.ptr_eq(&Arc::downgrade(&s.live)))
        };
        let last = Cell::new(Instant::now());
        let stopped = Cell::new(false);
        let current = || {
            if self.preload.serial.load(Ordering::Acquire) != plan.serial || stopped.get() {
                return false;
            }
            if last.get().elapsed() >= Duration::from_millis(60) {
                last.set(Instant::now());
                stopped.set(!check() || !headroom(650));
            }
            !stopped.get()
        };
        let mut earlier = Vec::with_capacity(3);
        // What is known of the whole plan keeps what it reads later.
        let rows = plan.keys.iter().zip(&plan.epochs);
        let mut ids: Vec<Option<Id>> = rows
            .clone()
            .map(|(key, epoch)| match epoch {
                0 => Id::try_from(key.clone()).ok(),
                _ => self.native.known(*epoch, key),
            })
            .collect();
        for (n, (key, epoch)) in rows.enumerate() {
            if !current() || !check() || !headroom(1200) {
                break;
            }
            let row = if *epoch != 0 {
                self.preload_native(*epoch, key, &current)
            } else {
                Id::try_from(key.clone())
                    .map_err(anyhow::Error::from)
                    .and_then(|id| self.lib.lookup(id))
            };
            let Ok(row) = row else { continue };
            ids[n] = Some(row.id);
            let wanted: Vec<Id> = ids.iter().flatten().copied().collect();
            // Ten minutes, or for the first track what fits in a quarter of
            // the free memory: a long mix takes seconds to decode.
            let longest = free_memory()
                .filter(|_| earlier.is_empty())
                .map_or(0, |free| (free / 32) as usize)
                .clamp(MAX_AHEAD, MAX_FRAMES);
            if !earlier.contains(&row.id)
                && local_file(&row.path)
                && self
                    .lib
                    .preload_while(&row, longest, &wanted, &current)
                    .is_ok()
            {
                earlier.push(row.id);
            }
        }
    }
}

fn worker(weak: Weak<Desk>) {
    selecta_room::scheduler::background();
    while let Some(desk) = weak.upgrade() {
        let Some(plan) = desk.preload.take() else {
            break;
        };
        desk.read_plan(plan);
    }
}
