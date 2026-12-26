//! A new file whose zeros take no space. Everyone else sees an ordinary file:
//! only the drive leaves the silent parts out. Copying it brings them back.
//! A drive that can't do that, such as exFAT, stores the zeros. It must get
//! them while it is silent: written past a hole, the first sound would wait for
//! the drive to fill all of it.
use std::{
    fs::File,
    io::{self, Seek, SeekFrom, Write},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

/// Pretend that the drive can't leave zeros out.
#[cfg(test)]
pub(super) static STORED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(super) struct Sparse {
    file: File,
    at: u64,
    end: u64,
    /// Bytes the drive already has, on a drive that stores zeros. The part
    /// past `end` is zeros.
    stored: Option<Arc<AtomicU64>>,
}
/// Stores zeros past the end, before anyone knows how many are needed. What
/// was too much is cut off when the file closes.
pub(super) struct Ahead {
    file: File,
    stored: Arc<AtomicU64>,
}
impl Ahead {
    pub(super) fn fill(&mut self, to: u64) -> io::Result<()> {
        let mut at = self.stored.load(Ordering::Relaxed);
        if at < to {
            self.file.seek(SeekFrom::Start(at))?;
        }
        while at < to {
            let n = (to - at).min(32 * 1024);
            self.file.write_all(&[0; 32 * 1024][..n as usize])?;
            at += n;
            self.stored.store(at, Ordering::Relaxed);
        }
        Ok(())
    }
}
impl Sparse {
    /// The second part is for drives that store zeros.
    pub(super) fn new(file: File) -> io::Result<(Self, Option<Ahead>)> {
        #[cfg(windows)]
        // SAFETY: an open file handle, no buffers, and one writable u32.
        let sparse = unsafe {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::{IO::DeviceIoControl, Ioctl::FSCTL_SET_SPARSE};
            let mut returned = 0;
            DeviceIoControl(
                file.as_raw_handle(),
                FSCTL_SET_SPARSE,
                std::ptr::null(),
                0,
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
            ) != 0
        };
        #[cfg(not(windows))]
        let sparse = true;
        #[cfg(test)]
        let sparse = sparse && !STORED.load(Ordering::Relaxed);
        let ahead = if sparse {
            None
        } else {
            Some(Ahead {
                file: file.try_clone()?,
                stored: Arc::default(),
            })
        };
        let new = Self {
            file,
            at: 0,
            end: 0,
            stored: ahead.as_ref().map(|a| a.stored.clone()),
        };
        Ok((new, ahead))
    }
}
impl Write for Sparse {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let there = self.stored.as_ref().map(|s| s.load(Ordering::Relaxed));
        let n = if self.at == self.end
            && there.is_none_or(|there| self.at + bytes.len() as u64 <= there)
            && bytes.iter().all(|b| *b == 0)
        {
            bytes.len()
        } else {
            self.file.seek(SeekFrom::Start(self.at))?;
            self.file.write(bytes)?
        };
        self.at += n as u64;
        self.end = self.end.max(self.at);
        if let Some(stored) = &self.stored {
            stored.fetch_max(self.at, Ordering::Relaxed);
        }
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        if self.file.metadata()?.len() < self.end {
            self.file.set_len(self.end)?;
        }
        self.file.flush()
    }
}
impl Drop for Sparse {
    fn drop(&mut self) {
        if let Some(stored) = &self.stored
            && stored.load(Ordering::Relaxed) > self.end
        {
            // The file's header already says where the audio ends.
            let _ = self.file.set_len(self.end);
        }
    }
}
impl Seek for Sparse {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
            SeekFrom::End(n) => self.end.checked_add_signed(n),
        };
        self.at = at.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}
