//! The in-app monitor reads the same pixels as the Spout receiver.
use super::*;
use windows_sys::Win32::System::Memory::{
    FILE_MAP_WRITE, MEMORY_MAPPED_VIEW_ADDRESS, MapViewOfFile, UnmapViewOfFile,
};

/// Memory that Selecta's window reads the small picture from. Handing pictures
/// over one by one takes a processor thread. First come the number of the
/// newest picture, its width and height (u32 each), then two places that
/// pictures go to in turns, RGBA.
enum Shown {
    Mapped(MEMORY_MAPPED_VIEW_ADDRESS),
    #[cfg(test)]
    Lab(*mut u8),
}
// The page only reads. The venue lock serializes native writes, replacement
// and unmapping. No WebView2 object leaves its UI thread.
unsafe impl Send for Shown {}
impl Shown {
    fn map(handle: windows_sys::Win32::Foundation::HANDLE, size: usize) -> Win<Self> {
        let view = unsafe { MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, size) };
        if view.Value.is_null() {
            return Err(windows::core::Error::from_thread());
        }
        Ok(Self::Mapped(view))
    }
    fn address(&self) -> *mut u8 {
        match self {
            Self::Mapped(view) => view.Value.cast(),
            #[cfg(test)]
            Self::Lab(at) => *at,
        }
    }
}
impl Drop for Shown {
    fn drop(&mut self) {
        match self {
            Self::Mapped(view) => unsafe {
                UnmapViewOfFile(*view);
            },
            #[cfg(test)]
            Self::Lab(_) => {}
        }
    }
}
// At most one native mapping per venue, even after a window reload.
static SHOWN: [Mutex<Option<Shown>>; 2] = [Mutex::new(None), Mutex::new(None)];
const HEAD: usize = 16;
fn small_size(venue: usize) -> usize {
    let (w, h) = SIZES[venue];
    (w as u32 / SMALL * (h as u32 / SMALL) * 4) as usize
}
/// `at` holds `HEAD` and two pictures, starts with zeros and is never freed.
#[cfg(test)]
pub(in crate::desk::stage) unsafe fn show_in(venue: usize, at: *mut u8) {
    *SHOWN[venue].lock() = Some(Shown::Lab(at));
}
/// Gives the page in this window its memory for a venue, by an event.
pub(in crate::desk::stage) fn share(window: &tauri::WebviewWindow, venue: usize) -> Result<()> {
    window.with_webview(move |platform| {
        let post = || unsafe {
            let env: ICoreWebView2Environment12 = platform.environment().cast()?;
            let page: ICoreWebView2_17 = platform.controller().CoreWebView2()?.cast()?;
            let size = HEAD + 2 * small_size(venue);
            let memory = env.CreateSharedBuffer(size as u64)?;
            let mut handle = windows::Win32::Foundation::HANDLE::default();
            memory.FileMappingHandle(&mut handle)?;
            // The handle belongs to WebView2. Our own mapping survives Close.
            let next = Shown::map(handle.0, size)?;
            let whose = CoTaskMemPWSTR::from(json!(VENUES[venue]).to_string().as_str());
            page.PostSharedBufferToScript(
                &memory,
                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                *whose.as_ref().as_pcwstr(),
            )?;
            *SHOWN[venue].lock() = Some(next);
            memory.Close()?;
            Win::Ok(())
        };
        if let Err(e) = post() {
            selecta_room::logs::line(&format!("spout: no picture in the window: {e}"));
        }
    })?;
    Ok(())
}

/// The staging texture must stay mapped for the duration of this call.
pub(super) unsafe fn frame(venue: usize, w: u32, h: u32, m: &D3D11_MAPPED_SUBRESOURCE) {
    let (wide, high) = SIZES[venue];
    if (w, h) != (wide as u32 / SMALL, high as u32 / SMALL) || m.RowPitch < w * 4 {
        return;
    }
    let slot = SHOWN[venue].lock();
    let Some(shown) = slot.as_ref() else { return };
    let at = shown.address();
    unsafe {
        let head = at.cast::<u32>();
        let number = head.read().wrapping_add(1);
        let to = at.add(HEAD + number as usize % 2 * small_size(venue));
        let to = std::slice::from_raw_parts_mut(to, small_size(venue));
        for (y, row) in to.chunks_exact_mut(w as usize * 4).enumerate() {
            let from = m.pData.cast::<u8>().add(y * m.RowPitch as usize);
            let from = std::slice::from_raw_parts(from, row.len());
            // Blue comes first on the card.
            let pixels = row.as_chunks_mut::<4>().0.iter_mut();
            for (to, [b, g, r, a]) in pixels.zip(from.as_chunks::<4>().0) {
                *to = [*r, *g, *b, *a];
            }
        }
        head.add(1).write(w);
        head.add(2).write(h);
        // Last, as the page takes it for the word that all is there.
        AtomicU32::from_ptr(head).store(number, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Memory::{CreateFileMappingW, PAGE_READWRITE},
    };

    #[test]
    fn page_and_sender_keep_independent_views_when_a_window_reloads() {
        let origin = unsafe {
            CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                std::ptr::null(),
                PAGE_READWRITE,
                0,
                4096,
                std::ptr::null(),
            )
        };
        assert!(!origin.is_null());
        let first = Shown::map(origin, 4096).unwrap();
        let second = Shown::map(origin, 4096).unwrap();
        unsafe {
            CloseHandle(origin);
            first.address().write(23);
            assert_eq!(second.address().read(), 23);
        }
        drop(first);
        unsafe {
            second.address().write(31);
            assert_eq!(second.address().read(), 31);
        }
    }
}
