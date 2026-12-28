//! Windows AAC-LC, 48 kHz stereo. All COM objects live on the audio worker.
use anyhow::{Context, Result, ensure};
use std::{ffi::c_void, mem::ManuallyDrop, ptr};
use windows::{
    Win32::{
        Foundation::{FreeLibrary, HMODULE},
        Media::MediaFoundation::*,
        System::{Com::*, LibraryLoader::*},
    },
    core::{HRESULT, Interface, s, w},
};

pub(super) const CONFIG: [u8; 2] = [0x11, 0x90];
pub(super) const FRAMES: usize = 1024;

// Load on first use. A missing Media Feature Pack must not stop the desk
// itself from loading on Windows N.
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}
struct Library(HMODULE);
impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            let _ = FreeLibrary(self.0);
        }
    }
}
type Create = unsafe extern "system" fn(*mut *mut c_void) -> HRESULT;
type Allocate = unsafe extern "system" fn(u32, *mut *mut c_void) -> HRESULT;
type Startup = unsafe extern "system" fn(u32, u32) -> HRESULT;
type Shutdown = unsafe extern "system" fn() -> HRESULT;
struct Platform {
    media_type: Create,
    sample: Create,
    buffer: Allocate,
    shutdown: Shutdown,
    _library: Library,
    _apartment: Apartment,
}
impl Drop for Platform {
    fn drop(&mut self) {
        unsafe {
            let _ = (self.shutdown)();
        }
    }
}
impl Platform {
    fn start() -> Result<Self> {
        // SAFETY: These are the exact signatures of the mfplat exports. The
        // library outlives every use, including shutdown on the same thread.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let apartment = Apartment;
            let library = Library(LoadLibraryExW(
                w!("mfplat.dll"),
                None,
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )?);
            macro_rules! load {
                ($name:literal, $ty:ty) => {{
                    let address = GetProcAddress(library.0, s!($name))
                        .context("Missing Media Foundation export")?;
                    std::mem::transmute::<unsafe extern "system" fn() -> isize, $ty>(address)
                }};
            }
            let start = load!("MFStartup", Startup);
            let shutdown = load!("MFShutdown", Shutdown);
            let media_type = load!("MFCreateMediaType", Create);
            let sample = load!("MFCreateSample", Create);
            let buffer = load!("MFCreateMemoryBuffer", Allocate);
            start(MF_VERSION, MFSTARTUP_LITE).ok()?;
            Ok(Self {
                media_type,
                sample,
                buffer,
                shutdown,
                _library: library,
                _apartment: apartment,
            })
        }
    }
    fn kind(&self, pcm: bool) -> Result<IMFMediaType> {
        unsafe {
            let mut raw = ptr::null_mut();
            (self.media_type)(&mut raw).ok()?;
            let t = IMFMediaType::from_raw(raw);
            t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
            t.SetGUID(
                &MF_MT_SUBTYPE,
                if pcm {
                    &MFAudioFormat_PCM
                } else {
                    &MFAudioFormat_AAC
                },
            )?;
            t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
            t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, 48_000)?;
            t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
            if pcm {
                t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 48_000 * 4)?;
                t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)?;
            }
            Ok(t)
        }
    }
    fn storage(&self, size: u32) -> Result<(IMFSample, IMFMediaBuffer)> {
        unsafe {
            let mut raw = ptr::null_mut();
            (self.sample)(&mut raw).ok()?;
            let sample = IMFSample::from_raw(raw);
            (self.buffer)(size, &mut raw).ok()?;
            let buffer = IMFMediaBuffer::from_raw(raw);
            sample.AddBuffer(&buffer)?;
            Ok((sample, buffer))
        }
    }
}

// Some Windows encoders accept higher stereo rates than the documented
// 192 kbps. Fall back only on a type rejection, never on a device failure.
fn negotiate(mut set: impl FnMut(u32) -> windows::core::Result<()>) -> windows::core::Result<u32> {
    for kbps in [320, 256, 192] {
        match set(kbps) {
            Ok(()) => return Ok(kbps),
            Err(e) if e.code() == MF_E_INVALIDMEDIATYPE => continue,
            Err(e) => return Err(e),
        }
    }
    Err(MF_E_INVALIDMEDIATYPE.into())
}

pub(super) struct Encoder {
    pub(super) kbps: u32,
    // Drop the transform before shutting down Media Foundation and COM.
    mft: IMFTransform,
    platform: Platform,
    frames: i64,
}
impl Encoder {
    pub fn new() -> Result<Self> {
        let platform = Platform::start()?;
        unsafe {
            let mft: IMFTransform = CoCreateInstance(&AACMFTEncoder, None, CLSCTX_INPROC_SERVER)?;
            mft.SetInputType(0, &platform.kind(true)?, 0)?;
            let output = platform.kind(false)?;
            let kbps = negotiate(|rate| {
                let bytes = rate * 125;
                output.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, bytes)?;
                mft.SetOutputType(0, &output, 0)?;
                let actual = mft
                    .GetOutputCurrentType(0)?
                    .GetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND)?;
                if actual != bytes {
                    return Err(MF_E_INVALIDMEDIATYPE.into());
                }
                Ok(())
            })?;
            let mut setup = [0; 64];
            let mut n = 0;
            mft.GetOutputCurrentType(0)?
                .GetBlob(&MF_MT_USER_DATA, &mut setup, Some(&mut n))?;
            ensure!(n >= 14 && setup[12..14] == CONFIG, "Unexpected AAC format");
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            Ok(Self {
                mft,
                platform,
                frames: 0,
                kbps,
            })
        }
    }

    pub fn encode(
        &mut self,
        pcm: &[[f32; 2]; FRAMES],
        mut send: impl FnMut(u64, Vec<u8>),
    ) -> Result<()> {
        self.submit(pcm)?;
        while let Some((frame, data)) = self.output()? {
            send(frame, data);
        }
        Ok(())
    }

    fn submit(&mut self, pcm: &[[f32; 2]; FRAMES]) -> Result<()> {
        let ticks = |frames: i64| frames * 10_000_000 / 48_000;
        unsafe {
            const SIZE: u32 = std::mem::size_of::<[[i16; 2]; FRAMES]>() as u32;
            let (sample, input) = self.platform.storage(SIZE)?;
            let (mut bytes, mut capacity) = (ptr::null_mut(), 0);
            input.Lock(&mut bytes, Some(&mut capacity), None)?;
            if bytes.is_null() || capacity < SIZE {
                input.Unlock()?;
                anyhow::bail!("Invalid AAC input buffer");
            }
            // The fixed-size input contains exactly 4096 bytes of stereo PCM.
            for (i, x) in pcm.iter().flatten().enumerate() {
                bytes
                    .cast::<i16>()
                    .add(i)
                    .write_unaligned((x.clamp(-1., 1.) * 32767.).round() as i16);
            }
            input.Unlock()?;
            input.SetCurrentLength(SIZE)?;
            sample.SetSampleTime(ticks(self.frames))?;
            sample.SetSampleDuration(ticks(self.frames + FRAMES as i64) - ticks(self.frames))?;
            self.mft.ProcessInput(0, &sample, 0)?;
            self.frames += FRAMES as i64;
        }
        Ok(())
    }

    fn output(&self) -> Result<Option<(u64, Vec<u8>)>> {
        unsafe {
            let (sample, _) = self.platform.storage(8192)?;
            let mut slot = [MFT_OUTPUT_DATA_BUFFER {
                pSample: ManuallyDrop::new(Some(sample)),
                ..Default::default()
            }];
            let result = self.mft.ProcessOutput(0, &mut slot, &mut 0);
            let output = ManuallyDrop::take(&mut slot[0].pSample);
            ManuallyDrop::drop(&mut slot[0].pEvents);
            match result {
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                r => r?,
            }
            let sample = output.context("No AAC sample")?;
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut at, mut capacity, mut len) = (ptr::null_mut(), 0, 0);
            buffer.Lock(&mut at, Some(&mut capacity), Some(&mut len))?;
            let data = if len == 0 || len > capacity || at.is_null() {
                Vec::new()
            } else {
                std::slice::from_raw_parts(at, len as usize).to_vec()
            };
            buffer.Unlock()?;
            ensure!(!data.is_empty(), "Invalid AAC output buffer");
            let frame = (sample.GetSampleTime()? * 48_000 + 5_000_000) / 10_000_000;
            Ok(Some((frame.max(0) as u64, data)))
        }
    }
}

#[test]
fn prefers_320_and_only_retries_unsupported_audio_formats() {
    use windows::Win32::Foundation::E_FAIL;
    for (limit, expected) in [
        (320, vec![320]),
        (256, vec![320, 256]),
        (192, vec![320, 256, 192]),
    ] {
        let mut tried = Vec::new();
        let rate = negotiate(|kbps| {
            tried.push(kbps);
            if kbps <= limit {
                Ok(())
            } else {
                Err(MF_E_INVALIDMEDIATYPE.into())
            }
        })
        .unwrap();
        assert_eq!(rate, limit);
        assert_eq!(tried, expected);
    }
    assert_eq!(
        negotiate(|_| Err(MF_E_INVALIDMEDIATYPE.into()))
            .unwrap_err()
            .code(),
        MF_E_INVALIDMEDIATYPE
    );
    assert_eq!(
        negotiate(|rate| {
            assert_eq!(rate, 320);
            Err(E_FAIL.into())
        })
        .unwrap_err()
        .code(),
        E_FAIL
    );
}

#[cfg(test)]
#[test]
fn windows_encodes_stereo_at_the_declared_rate_and_cadence() {
    let mut aac = Encoder::new().unwrap();
    let (mut bytes, mut packets) = (0, 0);
    for b in 0..100 {
        // Exercise both stereo channels. Some Windows encoders spend fewer
        // bits on a duplicated mono signal even at the same negotiated rate.
        let pcm = std::array::from_fn(|i| {
            let t = (b * FRAMES + i) as f32;
            [(t * 0.06).sin() * 0.5, (t * 0.09).sin() * 0.5]
        });
        aac.encode(&pcm, |at, data| {
            assert_eq!(at, packets * FRAMES as u64);
            bytes += data.len();
            packets += 1;
        })
        .unwrap();
    }
    let kbps = bytes as f64 * 8. / (packets as f64 * FRAMES as f64 / 48.);
    assert!(
        packets >= 96 && (kbps - f64::from(aac.kbps)).abs() < 6.,
        "{packets} packets at {kbps} kbit/s"
    );
}
