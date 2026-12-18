//! Optional read-only access, scoped to this account, feed and signing key.
//! Neither the distribution ZIP nor a room carries credentials.
use super::*;
use zeroize::Zeroizing;

pub(super) fn access(url: &Url) -> Result<Option<Zeroizing<String>>> {
    let (pinned, key) = production().context("No update channel in this build")?;
    ensure!(pinned == *url, "Unexpected update address");
    let local = std::env::var_os("LOCALAPPDATA").context("Missing Windows profile")?;
    read(
        &PathBuf::from(local).join("Selecta").join("UpdateAccess"),
        url,
        &key,
    )
}

fn read(dir: &Path, url: &Url, key: &[u8; 32]) -> Result<Option<Zeroizing<String>>> {
    let id = hex::encode(key);
    let file = dir.join(format!("{id}.dpapi"));
    if !file.try_exists()? {
        return Ok(None);
    }
    let context = format!("selecta-desktop/updates/v1/{url}#{id}");
    let bytes = crate::protected::dpapi(&read_small(&file, 8192)?, &context, false)?;
    ensure!(bytes.len() == 32, "Invalid update access");
    Ok(Some(Zeroizing::new(hex::encode(&*bytes))))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn update_permission_is_scoped_to_its_url_and_signing_key() {
        let dir = tempfile::tempdir().unwrap();
        let url = Url::parse("https://example.invalid/stable/channel.json").unwrap();
        let key = [91; 32];
        let id = hex::encode(key);
        let context = format!("selecta-desktop/updates/v1/{url}#{id}");
        let grant = crate::protected::dpapi(&[24; 32], &context, true).unwrap();
        fs::write(dir.path().join(format!("{id}.dpapi")), &*grant).unwrap();
        assert_eq!(
            read(dir.path(), &url, &key).unwrap().unwrap().as_str(),
            hex::encode([24; 32])
        );
        assert!(read(dir.path(), &url, &[23; 32]).unwrap().is_none());
        assert!(read(dir.path(), &url.join("/other/channel.json").unwrap(), &key).is_err());
    }
}
