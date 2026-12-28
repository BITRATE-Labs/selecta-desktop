fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=src/headset/steam.cpp");
        println!("cargo:rerun-if-changed=vendor/openvr-2.18.4/openvr.h");
        cc::Build::new()
            .cpp(true)
            .std("c++17")
            .include("vendor/openvr-2.18.4")
            .file("src/headset/steam.cpp")
            .compile("headset");
        let spout = "vendor/spout-2.007.018";
        println!("cargo:rerun-if-changed=src/desk/stage/spout.cpp");
        println!("cargo:rerun-if-changed={spout}");
        cc::Build::new()
            .cpp(true)
            .std("c++17")
            .warnings(false)
            .include(spout)
            .file("src/desk/stage/spout.cpp")
            .files(
                [
                    "DX",
                    "Copy",
                    "DirectX",
                    "FrameCount",
                    "SenderNames",
                    "SharedMemory",
                    "Utils",
                ]
                .map(|part| format!("{spout}/Spout{part}.cpp")),
            )
            .compile("spout");
        // Spout's message boxes, never shown here, import from version 6 of
        // this library. Test programs have no manifest that asks for it.
        println!("cargo:rustc-link-arg=/DELAYLOAD:comctl32.dll");
        // Programs here that leave Spout out have nothing to load late.
        println!("cargo:rustc-link-arg=/IGNORE:4199");
        println!("cargo:rustc-link-lib=delayimp");
        println!("cargo:rustc-link-lib=d3d11");
        println!("cargo:rustc-link-lib=dxgi");
    }
    // Keep the common-controls dependency and use the same heap as the room clock.
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("../Scripts/windows.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build desktop resources");
}
