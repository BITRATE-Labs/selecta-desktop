use anyhow::{Context, Result};
fn main() -> Result<()> {
    let path = std::env::args_os()
        .nth(1)
        .context("Supply the destination crate folder")?;
    selecta_engine::demo::generate(std::path::Path::new(&path))
}
