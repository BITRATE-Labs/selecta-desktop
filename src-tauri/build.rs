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
        println!("cargo:rustc-link-lib=d3d11");
        println!("cargo:rustc-link-lib=dxgi");
    }
    tauri_build::build()
}
