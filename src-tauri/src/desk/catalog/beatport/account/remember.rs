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
    crate::protected::write(file, &bytes)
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
pub(super) use crate::protected::forget;
