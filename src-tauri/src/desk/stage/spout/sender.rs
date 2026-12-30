//! Spout owns its named sender, capture frames and thumbnail textures.
use super::*;

pub(super) type Graphics = (ID3D11Device, ID3D11DeviceContext);

/// A local preview reads the same texture without opening a named sender.
pub(super) struct Sender {
    spout: Option<Spout>,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    corner: ID3D11Texture2D,
    small: Option<Small>,
    /// When the last small picture was made.
    shrunk: Instant,
    venue: usize,
    #[cfg(test)]
    dead: Cell<bool>,
}

pub(in crate::desk::stage) struct Spout {
    handle: *mut c_void,
    _name: Claim,
}
/// This name in Spout, against other copies of Selecta.
pub(super) struct Claim(windows_sys::Win32::Foundation::HANDLE);
impl Drop for Claim {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}
impl Claim {
    pub(super) fn take(name: &str) -> Win<Self> {
        use windows_sys::Win32::{
            Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
            System::Threading::CreateMutexA,
        };
        let name = CString::new(format!("Selecta sends {name}")).unwrap_or_default();
        let (claim, old) = unsafe {
            let claim = CreateMutexA(std::ptr::null(), 0, name.as_ptr().cast());
            (Self(claim), GetLastError() == ERROR_ALREADY_EXISTS)
        };
        if old {
            return Err(windows::core::Error::new(E_ABORT, TAKEN));
        }
        Ok(claim)
    }
}
struct Small {
    levels: ID3D11Texture2D,
    view: ID3D11ShaderResourceView,
    staging: ID3D11Texture2D,
    waiting: bool,
}
impl Drop for Spout {
    fn drop(&mut self) {
        unsafe { selecta_spout_close(self.handle) }
    }
}

impl Spout {
    pub(in crate::desk::stage) fn open(name: &str, device: &ID3D11Device) -> Win<Self> {
        let claim = Claim::take(name)?;
        let name = CString::new(name).map_err(|_| windows::core::Error::from(E_FAIL))?;
        let handle = unsafe { selecta_spout_open(device.as_raw(), name.as_ptr()) };
        if handle.is_null() {
            return Err(E_FAIL.into());
        }
        Ok(Self {
            handle,
            _name: claim,
        })
    }

    pub(in crate::desk::stage) fn send(&self, picture: &ID3D11Texture2D) -> bool {
        unsafe { selecta_spout_send(self.handle, picture.as_raw()) }
    }
}
impl Sender {
    pub(super) fn capture(&self, canvas: &Canvas, size: (i32, i32)) -> Win<Capture> {
        #[cfg(test)]
        if self.dead.get() {
            return Err(windows::core::Error::new(E_FAIL, "The device is dead"));
        }
        Capture::start(&canvas.root, &self.device, size)
    }

    #[cfg(test)]
    pub(super) fn lose(&self) {
        self.dead.set(true);
    }

    pub(super) fn lost(&self, _shared: &Shared) -> bool {
        let lost = unsafe { self.device.GetDeviceRemovedReason() }.is_err();
        #[cfg(test)]
        let lost = lost | (self.dead.get() || _shared.lose.swap(false, Ordering::AcqRel));
        lost
    }

    fn create_device() -> Win<Graphics> {
        let (mut device, mut context) = (None, None);
        // Only a test chooses. Otherwise it is Windows' choice, as in OBS.
        let card = match std::env::var("SELECTA_SPOUT_CARD") {
            Ok(n) if cfg!(test) => Some(adapter(n.parse().unwrap_or(0))?),
            _ => None,
        };
        let card = card.map(|c| c.cast::<IDXGIAdapter>()).transpose()?;
        unsafe {
            D3D11CreateDevice(
                card.as_ref(),
                if card.is_some() {
                    D3D_DRIVER_TYPE_UNKNOWN
                } else {
                    D3D_DRIVER_TYPE_HARDWARE
                },
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            let (Some(device), Some(context)) = (device, context) else {
                return Err(E_FAIL.into());
            };
            // Windows copies captured pictures on its own threads.
            let _ = device
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            Ok((device, context))
        }
    }

    // Loading the driver can take hundreds of milliseconds. Keep acknowledging
    // the live encoder while Direct3D starts. Only the multithreaded device
    // crosses threads. Spout, the page and capture stay on the venue thread.
    fn device(shared: &Shared) -> Win<Graphics> {
        if shared.cast.lock().is_none() {
            return Self::create_device();
        }
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("stage-device".into())
            .spawn(move || {
                let _ = tx.send(Self::create_device().map(Some));
            })
            .map_err(|_| windows::core::Error::new(E_FAIL, "Cannot start the graphics device"))?;
        wait(shared, "graphics device", &rx)
    }

    pub(super) fn sharing(&self) -> bool {
        self.spout.is_some()
    }

    pub(super) fn open(
        plan: &Plan,
        shared: &Shared,
        graphics: &mut Option<Graphics>,
        sharing: bool,
    ) -> Win<Self> {
        let (device, context) = match graphics {
            Some(pair) if unsafe { pair.0.GetDeviceRemovedReason() }.is_ok() => pair.clone(),
            _ => {
                let pair = Self::device(shared)?;
                shared.state.lock().devices += 1;
                *graphics = Some(pair.clone());
                pair
            }
        };
        unsafe {
            let used = device.cast::<IDXGIDevice>()?.GetAdapter()?.GetDesc()?;
            let spout = sharing
                .then(|| Spout::open(plan.name(), &device))
                .transpose()?;
            let mut state = shared.state.lock();
            state.card = String::from_utf16_lossy(&used.Description)
                .trim_end_matches('\0')
                .into();
            state.senders += u32::from(sharing);
            drop(state);
            let corner = readable(&device, 1, 1);
            Ok(Self {
                spout,
                corner: corner?,
                device,
                context,
                small: None,
                shrunk: Instant::now(),
                venue: plan.index(),
                #[cfg(test)]
                dead: Cell::default(),
            })
        }
    }
    /// Without its graphics process the browser shows nothing, and Windows
    /// hands over that nothing as a picture. The page itself always fills its
    /// first pixel, so one without it is not sent and the last one stays.
    pub(super) fn drawn(&self, picture: &ID3D11Texture2D) -> Win<bool> {
        let first = D3D11_BOX {
            right: 1,
            bottom: 1,
            back: 1,
            ..Default::default()
        };
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            let c = &self.context;
            c.CopySubresourceRegion(&self.corner, 0, 0, 0, 0, picture, 0, Some(&first));
            c.Map(&self.corner, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
            let alpha = m.pData.cast::<[u8; 4]>().read()[3];
            c.Unmap(&self.corner, 0);
            Ok(alpha != 0)
        }
    }
    pub(super) fn send(&mut self, picture: &ID3D11Texture2D, shared: &Shared) -> Win<bool> {
        // Recheck the route after the capture wait. A private thumbnail must
        // not open a Spout connection, even for the last frame of a switch.
        let sent = match &self.spout {
            Some(spout) if shared.share.load(Ordering::Acquire) => spout.send(picture),
            Some(_) => return Ok(false),
            None => true,
        };
        let looked = *shared.looked.lock();
        if sent
            && let Some((at, rate)) = looked
            && at.elapsed() < RETRY
            && self.shrunk.elapsed() > RETRY * 3 / 4 / rate
        {
            self.shrunk = Instant::now();
            // Selecta's own window goes without rather than stop the sender.
            let _ = self.shrink(picture);
        }
        Ok(sent)
    }
    /// Halves the picture on the card and reads the result one picture
    /// later, so nothing here waits for the card.
    fn shrink(&mut self, picture: &ID3D11Texture2D) -> Win<()> {
        let mut d = D3D11_TEXTURE2D_DESC::default();
        unsafe { picture.GetDesc(&mut d) };
        if self.small.is_none() {
            self.small = Some(Small::new(&self.device, d)?);
        }
        let Some(s) = &mut self.small else {
            return Ok(());
        };
        let (w, h) = (d.Width / SMALL, d.Height / SMALL);
        unsafe {
            if s.waiting {
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                self.context.Map(
                    &s.staging,
                    0,
                    D3D11_MAP_READ,
                    D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32,
                    Some(&mut m),
                )?;
                preview::frame(self.venue, w, h, &m);
                self.context.Unmap(&s.staging, 0);
            }
            let c = &self.context;
            c.CopySubresourceRegion(&s.levels, 0, 0, 0, 0, picture, 0, None);
            c.GenerateMips(&s.view);
            c.CopySubresourceRegion(&s.staging, 0, 0, 0, 0, &s.levels, SMALL.ilog2(), None);
        }
        s.waiting = true;
        Ok(())
    }
}
fn texture(device: &ID3D11Device, d: D3D11_TEXTURE2D_DESC) -> Win<ID3D11Texture2D> {
    let mut t = None;
    unsafe { device.CreateTexture2D(&d, None, Some(&mut t))? };
    t.ok_or_else(|| E_FAIL.into())
}
fn readable(device: &ID3D11Device, width: u32, height: u32) -> Win<ID3D11Texture2D> {
    texture(
        device,
        D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..Default::default()
        },
    )
}
impl Small {
    fn new(device: &ID3D11Device, picture: D3D11_TEXTURE2D_DESC) -> Win<Self> {
        let levels = texture(
            device,
            D3D11_TEXTURE2D_DESC {
                MipLevels: SMALL.ilog2() + 1,
                BindFlags: (D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).0 as u32,
                MiscFlags: D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32,
                Usage: D3D11_USAGE_DEFAULT,
                CPUAccessFlags: 0,
                ..picture
            },
        )?;
        let staging = readable(device, picture.Width / SMALL, picture.Height / SMALL)?;
        let mut view = None;
        unsafe { device.CreateShaderResourceView(&levels, None, Some(&mut view))? };
        Ok(Self {
            levels,
            view: view.ok_or(E_FAIL)?,
            staging,
            waiting: false,
        })
    }
}

/// Windows' copies of the finished visual, as they are composed.
pub(super) struct Capture {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
}
impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}
impl Capture {
    fn start(root: &ContainerVisual, device: &ID3D11Device, size: (i32, i32)) -> Win<Self> {
        let item = GraphicsCaptureItem::CreateFromVisual(root)?;
        let device: IDirect3DDevice =
            unsafe { CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)? }
                .cast()?;
        let pool = Direct3D11CaptureFramePool::Create(
            &device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            3,
            windows::Graphics::SizeInt32 {
                Width: size.0,
                Height: size.1,
            },
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        let capture = Self { pool, session };
        // Older Windows has neither of the first two. The picture is the same.
        let _ = capture.session.SetIsCursorCaptureEnabled(false);
        let _ = capture.session.SetIsBorderRequired(false);
        // The default is a little longer than a frame at 60 and drops some.
        let _ = capture
            .session
            .SetMinUpdateInterval(TimeSpan { Duration: 10_000 });
        // The event only wakes `turn`, on this thread. `newest` does the work.
        capture
            .pool
            .FrameArrived(&TypedEventHandler::new(|_, _| Ok(())))?;
        capture.session.StartCapture()?;
        Ok(capture)
    }
    /// With the frame, as Windows draws in its picture again once that is gone.
    pub(super) fn newest(&self) -> Option<(Direct3D11CaptureFrame, ID3D11Texture2D)> {
        let newest = std::iter::from_fn(|| self.pool.TryGetNextFrame().ok()).last()?;
        let surface = newest.Surface().ok()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast().ok()?;
        let picture = unsafe { access.GetInterface().ok()? };
        Some((newest, picture))
    }
}
