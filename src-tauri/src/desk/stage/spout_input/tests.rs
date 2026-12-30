use super::*;
use crate::desk::stage::tests::start_stage;
use std::io::{BufRead, BufReader};

#[test]
fn spout_input_is_explicit_and_cannot_sample_an_output() {
    let input = Input::default();
    assert!(external("Example camera"));
    for name in [
        "",
        "Selecta",
        "selecta orbit",
        "Not\0a source",
        &"a".repeat(256),
    ] {
        assert!(!external(name));
        assert!(
            input
                .command(&json!({"spoutInput":"connect","name":name}))
                .is_err()
        );
    }
    assert!(
        input
            .command(&json!({"spoutInput":"status"}))
            .unwrap()
            .get("name")
            .is_none()
    );
    assert!(!in_layout(
        &json!({"zones":[{"content":"spout","bypassed":true}]})
    ));
    assert!(!in_layout(
        &json!({"zones":[{"content":"spout","opacity":0}]})
    ));
    assert!(in_layout(&json!({"zones":[{"content":"spout"}]})));
}

fn read_header(link: &Link, key: &str) -> BufReader<TcpStream> {
    let url = url::Url::parse(&link.addr).unwrap();
    let addr = format!("127.0.0.1:{}", url.port().unwrap());
    let mut s = TcpStream::connect(&addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    write!(
        s,
        "GET {}spout HTTP/1.1\r\nHost: {addr}\r\nX-Selecta-Preview: {key}\r\n\r\n",
        url.path()
    )
    .unwrap();
    BufReader::new(s)
}
fn picture(mut r: BufReader<TcpStream>) -> Vec<u8> {
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        assert!(r.read_line(&mut head).unwrap() > 0);
    }
    assert!(head.starts_with("HTTP/1.1 200"));
    for _ in 0..10 {
        let mut count = [0; 4];
        r.read_exact(&mut count).unwrap();
        let len = u32::from_be_bytes(count) as usize;
        assert!(len <= MAX + 4);
        let mut b = vec![0; len];
        r.read_exact(&mut b).unwrap();
        if len >= 4 {
            return b;
        }
    }
    panic!("no picture");
}

#[test]
fn all_venues_restore_spout_layers_hidden_until_a_new_take() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let store = visuals::Store::open(dir.path());
    for (venue, size) in [("simple", [1280, 720]), ("orbit", [1920, 1080])] {
        store.command(
            dir.path(),
            &json!({
                "action":"take","venue":venue,"fadeMs":0,
                "layout":{"size":size,"zones":[{"id":"feed","content":"spout"}]}
            }),
        )?;
        assert!(in_layout(&store.shows().unwrap()[venue]["layout"]));
    }
    let reopened = visuals::Store::open(dir.path()).shows().unwrap();
    for venue in VENUES {
        let layout = &reopened[venue]["layout"];
        assert_eq!(layout["zones"][0]["content"], "spout");
        assert!(!in_layout(layout));
    }
    Ok(())
}

#[test]
fn spout_preview_stays_private_and_program_requires_a_visible_layer() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, link) = start_stage(dir.path());
    let input = &link.shared.spout_input;
    let no_frame = || {
        let mut line = String::new();
        read_header(&link, "wrong").read_line(&mut line).unwrap();
        assert!(line.contains("404"));
    };
    no_frame();
    let feed = Arc::new(Stream::default());
    let pixels = vec![0, 1, 0, 1, 12, 24, 32, 96];
    feed.publish(Some((Arc::new(pixels.clone()), pixels.len())), None);
    input.selected.lock().replace(feed);
    no_frame();
    let preview = input.command(&json!({"spoutInput":"preview"})).unwrap();
    assert_eq!(
        picture(read_header(&link, preview["key"].as_str().unwrap())),
        pixels
    );
    let take = |bypassed| {
        fake.store.command(dir.path(),&json!({"action":"take","venue":"simple","fadeMs":0,
            "layout":{"size":[1280,720],"zones":[{"id":"feed","content":"spout","bypassed":bypassed}]}})).unwrap();
    };
    take(true);
    no_frame();
    take(false);
    assert_eq!(picture(read_header(&link, "")), pixels);
    take(true);
    no_frame();
    input.command(&json!({"spoutInput":"stop"})).unwrap();
    take(false);
    no_frame();
}

#[test]
#[ignore = "uses a graphics card and a short-lived test sender on an otherwise idle Spout bus"]
fn spout_input_preserves_rgba_and_bgra_alpha_on_the_gpu() -> Result<()> {
    use windows::{
        Win32::{
            Foundation::HMODULE,
            Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::Common::*},
        },
        core::Interface,
    };
    unsafe extern "C" {
        fn selecta_spout_open(device: *mut c_void, name: *const c_char) -> *mut c_void;
        fn selecta_spout_send(sender: *mut c_void, picture: *mut c_void) -> bool;
        fn selecta_spout_close(sender: *mut c_void);
    }
    struct TestSender(*mut c_void);
    impl Drop for TestSender {
        fn drop(&mut self) {
            unsafe { selecta_spout_close(self.0) }
        }
    }
    let mut first = [0u8; 256];
    ensure!(
        unsafe { selecta_spout_list(first.as_mut_ptr().cast(), 1) } == 0,
        "A Spout sender is in use"
    );
    let mut device = None;
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
    }?;
    let device = device.unwrap();
    let name = CString::new(format!("Test input {:016x}", rand::random::<u64>()))?;
    let tx = TestSender(unsafe { selecta_spout_open(device.as_raw(), name.as_ptr()) });
    ensure!(!tx.0.is_null(), "Cannot open test sender");
    let rx = Receiver::open(name.to_str()?).unwrap();
    let mut buf = vec![0; MAX + 4];
    for (format, w, h, pixel, expected) in [
        (
            DXGI_FORMAT_B8G8R8A8_UNORM,
            127,
            63,
            [51u8, 34, 17, 96],
            [17, 34, 51, 96],
        ),
        (
            DXGI_FORMAT_R8G8B8A8_UNORM,
            256,
            128,
            [20, 40, 60, 0],
            [20, 40, 60, 0],
        ),
        (
            DXGI_FORMAT_R8G8B8A8_UNORM,
            2048,
            128,
            [20, 40, 60, 192],
            [20, 40, 60, 192],
        ),
    ] {
        let (width, height) = if w > 1920 { (w / 2, h / 2) } else { (w, h) };
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            ..Default::default()
        };
        let pixels = pixel.repeat((w * h) as usize);
        let data = D3D11_SUBRESOURCE_DATA {
            pSysMem: pixels.as_ptr().cast(),
            SysMemPitch: w * 4,
            SysMemSlicePitch: 0,
        };
        let mut texture = None;
        unsafe { device.CreateTexture2D(&desc, Some(&data), Some(&mut texture)) }?;
        let texture = texture.unwrap();
        let start = Instant::now();
        loop {
            ensure!(
                start.elapsed() < Duration::from_secs(4),
                "Timed out receiving {w} x {h}"
            );
            assert!(unsafe { selecta_spout_send(tx.0, texture.as_raw()) });
            if let Ok(Some(n)) = rx.receive(&mut buf)
                && n == 4 + (width * height * 4) as usize
            {
                assert_eq!(u16::from_be_bytes([buf[0], buf[1]]) as u32, width);
                assert_eq!(u16::from_be_bytes([buf[2], buf[3]]) as u32, height);
                assert_eq!(buf[4..8], expected);
                assert_eq!(buf[n - 4..n], expected);
                assert!(buf[4..n].as_chunks::<4>().0.iter().all(|p| *p == expected));
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    assert!(names().contains(&name.to_str()?.to_owned()));
    check_live_preview(name.to_str()?)?;
    drop(tx);
    assert_eq!(rx.receive(&mut buf), Err(OFFLINE));
    Ok(())
}

fn check_live_preview(name: &str) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_fake, link) = start_stage(dir.path());
    let input = &link.shared.spout_input;
    input.command(&json!({"spoutInput":"connect","name":name}))?;
    let key = input.command(&json!({"spoutInput":"preview"}))?;
    let data = picture(read_header(&link, key["key"].as_str().unwrap()));
    assert_eq!(data.len(), 4 + 1024 * 64 * 4);
    assert_eq!(&data[4..8], &[20, 40, 60, 192]);
    assert_eq!(
        input.command(&json!({"spoutInput":"status"}))?["status"],
        "Receiving"
    );
    input.command(&json!({"spoutInput":"stop"}))?;
    Ok(())
}
