fn main() {
    // Use the same heap as the desktop for the clock and the room rehearsals.
    // A departing deck can free many buffers while other DJs are playing.
    println!("cargo:rerun-if-changed=../Scripts/windows.manifest");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let root = env!("CARGO_MANIFEST_DIR");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-bins=/MANIFESTINPUT:{root}/../Scripts/windows.manifest");
    }
}
