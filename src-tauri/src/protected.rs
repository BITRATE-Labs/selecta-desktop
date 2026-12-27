//! Windows user-scoped storage. Each use supplies an independent context.
#[cfg(windows)]
use anyhow::ensure;
use anyhow::{Context, Result};
use std::{fs, io::Write, path::Path};
#[cfg(windows)]
use zeroize::Zeroize;
use zeroize::Zeroizing;

/// Replace a sealed sign-in file in one step.
pub(crate) fn write(file: &Path, sealed: &[u8]) -> Result<()> {
    let mut temp =
        tempfile::NamedTempFile::new_in(file.parent().context("Missing connection folder")?)?;
    temp.write_all(sealed)?;
    temp.as_file().sync_all()?;
    temp.persist(file)
        .context("Couldn’t save this connection. Check free space.")?;
    Ok(())
}
pub(crate) fn forget(file: &Path) -> Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(e).context("Windows couldn’t forget this sign-in. Check the profile folder.")
        }
        _ => Ok(()),
    }
}

#[cfg(windows)]
pub(crate) fn dpapi(input: &[u8], context: &str, seal: bool) -> Result<Zeroizing<Vec<u8>>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into()?,
        pbData: input.as_ptr().cast_mut(),
    };
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: context.len().try_into()?,
        pbData: context.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: DPAPI reads both input slices synchronously, allocates the
    // output with LocalAlloc and returns its exact size in cbData.
    unsafe {
        let success = if seal {
            CryptProtectData(
                &source,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        ensure!(
            success != 0 && !out.pbData.is_null(),
            "Windows could not access this account's protected data."
        );
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(out.pbData.cast());
        Ok(copy)
    }
}
#[cfg(not(windows))]
pub(crate) fn dpapi(_: &[u8], _: &str, _: bool) -> Result<Zeroizing<Vec<u8>>> {
    anyhow::bail!("Account protection needs Windows.")
}
