//! Refresh material is scoped to the Windows user and the client ID.
//! A portable profile and a rehearsal never persist a grant.
use super::*;
fn dpapi(input: &[u8], client: &str, seal: bool) -> Result<Zeroizing<Vec<u8>>> {
    let context = format!("selecta-desktop/beatport/v1/{client}");
    crate::protected::dpapi(input, &context, seal)
        .context("Windows couldn’t open the remembered Beatport connection. Sign in again.")
}
pub(super) fn save(file: &Path, client: &str, refresh: &str) -> Result<()> {
    let bytes = dpapi(refresh.as_bytes(), client, true)?;
    write(file, &bytes)
}
pub(super) fn write(file: &Path, bytes: &[u8]) -> Result<()> {
    let mut temp =
        tempfile::NamedTempFile::new_in(file.parent().context("Missing connection folder")?)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(file)
        .context("Couldn’t save this connection. Check free space.")?;
    Ok(())
}
pub(super) fn read(file: &Path, client: &str) -> Result<Zeroizing<String>> {
    ensure!(file.metadata()?.len() <= 32768, "Sign in again.");
    let bytes = fs::read(file)?;
    let raw = dpapi(&bytes, client, false).or_else(|original| {
        // The previous release protected grants with this name. The next
        // refresh writes the new context without changing account scope.
        let previous = format!("second-rise/beatport/v1/{client}");
        crate::protected::dpapi(&bytes, &previous, false).map_err(|_| original)
    })?;
    Ok(Zeroizing::new(std::str::from_utf8(&raw)?.to_owned()))
}
pub(super) fn forget(file: &Path) -> Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(e).context("Windows couldn’t forget this sign-in. Check the profile folder.")
        }
        _ => Ok(()),
    }
}
