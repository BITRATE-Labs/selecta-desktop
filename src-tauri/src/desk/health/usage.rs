//! What Selecta takes of this computer, with its window and the helpers it
//! started. Listing every process costs milliseconds, so this runs only
//! while someone looks.
#[derive(Default)]
pub(super) struct Usage {
    /// Processor time of each process, in 100 ns.
    pub time: std::collections::HashMap<u32, u64>,
    /// Memory that is Selecta's alone, as Task Manager counts it.
    pub bytes: u64,
}
impl Usage {
    /// Processor time since `before`. One that came or went counts for nothing.
    pub fn since(&self, before: &Self) -> u64 {
        self.time
            .iter()
            .filter_map(|(id, t)| Some(t.saturating_sub(*before.time.get(id)?)))
            .sum()
    }
}
#[cfg(not(windows))]
pub(super) fn usage() -> Option<Usage> {
    None
}
#[cfg(windows)]
pub(super) fn usage() -> Option<Usage> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };
    let mut all = vec![];
    let mut row = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: a correctly sized row, and a handle this function closes.
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if list == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut more = Process32FirstW(list, &mut row);
        while more != 0 {
            all.push((row.th32ProcessID, row.th32ParentProcessID));
            more = Process32NextW(list, &mut row);
        }
        CloseHandle(list);
    }
    let own = std::process::id();
    let mut out = Usage::default();
    let (made, time, bytes) = read(own)?;
    out.time.insert(own, time);
    out.bytes = bytes;
    let mut family = vec![(own, made)];
    let mut next = 0;
    while let Some(&(parent, made)) = family.get(next) {
        next += 1;
        for &(id, _) in all.iter().filter(|p| p.1 == parent && p.0 != parent) {
            // Windows reuses numbers: a child is younger than its parent.
            if let Some((born, time, bytes)) = read(id).filter(|c| c.0 >= made)
                && out.time.insert(id, time).is_none()
            {
                out.bytes += bytes;
                family.push((id, born));
            }
        }
    }
    Some(out)
}
/// When a process began, its processor time and its memory.
#[cfg(windows)]
fn read(id: u32) -> Option<(u64, u64, u64)> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::{
            ProcessStatus::{
                K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2,
            },
            Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };
    let mut t = [FILETIME::default(); 4];
    let [made, ended, kernel, user] = &mut t;
    let mut m = PROCESS_MEMORY_COUNTERS_EX2::default();
    // SAFETY: writable values of the sizes given, and a handle closed here.
    let ok = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id);
        if process.is_null() {
            return None;
        }
        let ok = GetProcessTimes(process, made, ended, kernel, user) != 0;
        let mut memory = |size: usize| {
            m.cb = size as u32;
            K32GetProcessMemoryInfo(process, (&raw mut m).cast(), size as u32) != 0
        };
        // Before Windows 10 22H2 only the plain counters are known.
        let _ = memory(size_of::<PROCESS_MEMORY_COUNTERS_EX2>())
            || memory(size_of::<PROCESS_MEMORY_COUNTERS>());
        CloseHandle(process);
        ok
    };
    let [made, _, kernel, user] = t.map(super::ticks);
    let bytes = match m.PrivateWorkingSetSize {
        0 => m.WorkingSetSize,
        own => own,
    };
    ok.then_some((made, kernel + user, bytes as u64))
}
