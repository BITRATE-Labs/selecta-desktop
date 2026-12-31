//! One hidden WebView2 page and its composition layer, owned by the venue thread.
use super::*;

/// What is captured, whichever page draws in it.
pub(super) struct Canvas {
    pub(super) root: ContainerVisual,
    compositor: Compositor,
}
impl Canvas {
    pub(super) fn new(size: (i32, i32)) -> Win<Self> {
        let compositor = Compositor::new()?;
        let root = Self::layer(&compositor, size)?;
        Ok(Self { root, compositor })
    }
    fn layer(compositor: &Compositor, (w, h): (i32, i32)) -> Win<ContainerVisual> {
        let layer = compositor.CreateContainerVisual()?;
        let mut size = layer.Size()?;
        (size.X, size.Y) = (w as f32, h as f32);
        layer.SetSize(size)?;
        layer.SetIsVisible(true)?;
        Ok(layer)
    }
}
/// The unseen page and the layer it draws into.
pub(super) struct View {
    _window: Window,
    layer: ContainerVisual,
    page: ICoreWebView2Controller,
    /// The page has its first picture. Before that it is a blank sheet.
    pub(super) drawn: Rc<Cell<bool>>,
    pub(super) gone: Rc<Cell<bool>>,
    casting: Rc<Cell<u64>>,
    rendered: Rc<Cell<(u32, bool)>>,
}
struct Window(HWND);
impl Drop for Window {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.0) };
    }
}
impl Drop for View {
    fn drop(&mut self) {
        let _ = unsafe { self.page.Close() };
        let _ = self
            .layer
            .Parent()
            .and_then(|p| p.Children()?.Remove(&self.layer));
    }
}
impl View {
    fn tell(&self, text: &str) -> Win<()> {
        let text = CoTaskMemPWSTR::from(text);
        unsafe {
            self.page
                .CoreWebView2()?
                .PostWebMessageAsString(*text.as_ref().as_pcwstr())
        }
    }
    pub(super) fn route(&self, shared: &Shared) -> Win<()> {
        if !self.drawn.get() {
            return Ok(());
        }
        let cast = shared.cast.lock().clone();
        let rendering = shared.rendering(cast.as_ref().map(|picture| picture.fps()));
        if self.rendered.get() != rendering {
            let (rate, clear) = rendering;
            self.tell(&format!("render {rate} {}", u8::from(clear)))?;
            self.rendered.set(rendering);
        }
        let id = cast.as_ref().map_or(0, |c| c.id);
        if self.casting.get() != id {
            let command = cast
                .as_ref()
                .map_or_else(|| "cast 0 0".to_owned(), |c| c.command());
            self.tell(&command)?;
            self.casting.set(id);
        }
        Ok(())
    }
    fn configure(&self, w: i32, h: i32) -> Win<ICoreWebView2> {
        unsafe {
            let page = self.page.cast::<ICoreWebView2Controller3>()?;
            // One page pixel is one picture pixel at any Windows scaling.
            page.SetBoundsMode(COREWEBVIEW2_BOUNDS_MODE_USE_RAW_PIXELS)?;
            page.SetShouldDetectMonitorScaleChanges(false)?;
            page.SetRasterizationScale(1.)?;
            page.SetBounds(RECT {
                left: 0,
                top: 0,
                right: w,
                bottom: h,
            })?;
            page.SetIsVisible(true)?;
            let web = page.CoreWebView2()?;
            Ok(web)
        }
    }

    fn listen(&self, web: &ICoreWebView2, shared: &Arc<Shared>) -> Win<()> {
        unsafe {
            let mut token = 0;
            let (drawn, words) = (self.drawn.clone(), shared.clone());
            let (casting, rendered) = (self.casting.clone(), self.rendered.clone());
            web.add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |web, a| {
                    let mut said = PWSTR::null();
                    if let Some(a) = a {
                        a.TryGetWebMessageAsString(&mut said)?;
                    }
                    match take_pwstr(said) {
                        s if s == "drawn" => {
                            // A page that loaded again was told nothing yet.
                            casting.set(0);
                            rendered.set(Default::default());
                            drawn.set(true);
                        }
                        s if s.starts_with("video ") => {
                            let cast = words.cast.lock().clone();
                            if let Some(ack) = cast.and_then(|c| c.receive(&s))
                                && let Some(web) = web
                            {
                                let text = CoTaskMemPWSTR::from(ack.as_str());
                                web.PostWebMessageAsString(*text.as_ref().as_pcwstr())?;
                            }
                        }
                        s => *words.told.lock() = s,
                    }
                    Ok(())
                })),
                &mut token,
            )?;
            let gone = self.gone.clone();
            web.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, a| {
                    let mut ok = Default::default();
                    if let Some(a) = a {
                        a.IsSuccess(&mut ok)?;
                    }
                    if !ok.as_bool() {
                        gone.set(true);
                    }
                    Ok(())
                })),
                &mut token,
            )?;
            let gone = self.gone.clone();
            web.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |web, a| {
                    let mut kind = Default::default();
                    if let Some(a) = a {
                        a.ProcessFailedKind(&mut kind)?;
                    }
                    // Without its graphics process the browser shows nothing
                    // for 6 to 10 seconds. A new browser draws after 1 to 3.
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED
                        && let Some(web) = web
                    {
                        let mut id = 0;
                        web.BrowserProcessId(&mut id)?;
                        end_process(id);
                    }
                    // Any other process comes back without help.
                    if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED
                    ) {
                        gone.set(true);
                    }
                    Ok(())
                })),
                &mut token,
            )?;
            Ok(())
        }
    }

    pub(super) fn open(
        plan: &Plan,
        canvas: &Canvas,
        url: &str,
        data: &Path,
        shared: &Arc<Shared>,
    ) -> Win<Self> {
        let text = |s: &str| CoTaskMemPWSTR::from(s);
        let (w, h) = plan.size();
        unsafe {
            // Never shown, and not a child of Selecta's window, so closing or
            // minimising that one changes nothing here.
            let window = Window(CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("Selecta Stage"),
                WS_POPUP,
                0,
                0,
                w,
                h,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            )?);
            let host = browser(window.0, data, shared)?;
            // Before anything can be seen: an empty page is white otherwise,
            // for a moment at each start and after each fault.
            host.cast::<ICoreWebView2Controller2>()?
                .SetDefaultBackgroundColor(COREWEBVIEW2_COLOR::default())?;
            let layer = Canvas::layer(&canvas.compositor, (w, h))?;
            host.SetRootVisualTarget(&layer)?;
            canvas.root.Children()?.InsertAtTop(&layer)?;
            let view = Self {
                _window: window,
                layer,
                page: host.cast()?,
                drawn: Rc::default(),
                gone: Rc::default(),
                casting: Rc::default(),
                rendered: Rc::default(),
            };
            let web = view.configure(w, h)?;
            view.listen(&web, shared)?;
            web.Navigate(*text(url).as_ref().as_pcwstr())?;
            shared.state.lock().pages += 1;
            Ok(view)
        }
    }
}

fn browser(window: HWND, data: &Path, shared: &Shared) -> Win<ICoreWebView2CompositionController> {
    let text = |s: &str| CoTaskMemPWSTR::from(s);
    unsafe {
        let options: ICoreWebView2EnvironmentOptions =
            CoreWebView2EnvironmentOptions::default().into();
        options.SetAdditionalBrowserArguments(*text(FLAGS).as_ref().as_pcwstr())?;
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            *text(&data.to_string_lossy()).as_ref().as_pcwstr(),
            &options,
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |e, env| {
                let _ = tx.send(e.map(|()| env));
                Ok(())
            })),
        )?;
        let env: ICoreWebView2Environment3 = wait(shared, "browser", &rx)?.cast()?;
        let (tx, rx) = mpsc::channel();
        env.CreateCoreWebView2CompositionController(
            window,
            &CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(
                move |e, c| {
                    let _ = tx.send(e.map(|()| c));
                    Ok(())
                },
            )),
        )?;
        wait(shared, "page", &rx)
    }
}

fn end_process(id: u32) {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess},
    };
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE, 0, id);
        if !process.is_null() {
            TerminateProcess(process, 1);
            CloseHandle(process);
        }
    }
}
