//! Sign in through the member's own browser. The key is made here and only its
//! digest leaves this computer, so nothing the browser or the site returns can
//! use the account.
use super::*;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/// Everything the desktop can use. The member may untick any in the browser.
const SCOPES: [&str; 8] = [
    "library:read",
    "vault:read",
    "vault:write",
    "playlists:read",
    "playlists:write",
    "friends:read",
    "friends:write",
    "agent:chat",
];
const APPROVAL: Duration = Duration::from_secs(305);

pub(super) struct Pending {
    pub key: Zeroizing<String>,
    device: Zeroizing<String>,
    pub page: Url,
    pub code: String,
    until: Instant,
}
pub(super) enum Answer {
    Waiting,
    Approved,
    Expired,
}

fn mint() -> Zeroizing<String> {
    let mut key = Zeroizing::new(String::with_capacity(43));
    key.push_str("sk_");
    for _ in 0..40 {
        // 64 letters, so masking a byte is unbiased.
        key.push(LETTERS[usize::from(rand::random::<u8>() & 63)].into());
    }
    key
}
pub(super) fn digest(key: &str) -> String {
    hex::encode(Sha256::digest(format!("selecta/api-key/1 {key}")))
}
fn key_shape(s: &str) -> bool {
    s.len() == 43 && s.starts_with("sk_") && s[3..].bytes().all(|b| LETTERS.contains(&b))
}
pub(super) fn start(site: &Site) -> Result<Pending> {
    let key = mint();
    let (status, bytes) = site.send(
        &site.web.join("api/mcp/connect")?,
        Some(&json!({
            "keyHash":digest(&key),"prefix":&key[..11],
            "name":"Selecta for Windows",
            "client":"desktop","scopes":SCOPES,
        })),
        None,
        64 * 1024,
    )?;
    ensure!(
        status == 200,
        "Selecta couldn’t start the sign-in. Try again in a moment."
    );
    let reply: Value = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow::anyhow!("Selecta returned an invalid sign-in"))?;
    let field = |name| reply[name].as_str().unwrap_or_default();
    ensure!(
        field("convexUrl").trim_end_matches('/') == site.cloud,
        "This sign-in points at a different service. Update Selecta."
    );
    let (device, code, token) = (field("deviceCode"), field("userCode"), field("token"));
    ensure!(
        key_shape(device)
            && code.len() == 9
            && code.bytes().enumerate().all(|(i, b)| if i == 4 {
                b == b'-'
            } else {
                b.is_ascii_digit() || b.is_ascii_uppercase()
            })
            && token.len() <= 1024
            && token.split('.').count() == 2
            && token
                .split('.')
                .all(|s| !s.is_empty() && s.bytes().all(|b| LETTERS.contains(&b))),
        "Selecta returned an invalid sign-in"
    );
    let mut page = site.web.join("library/keys/connect")?;
    page.query_pairs_mut()
        .append_pair("request", token)
        .append_pair("return", "desktop");
    Ok(Pending {
        device: Zeroizing::new(device.to_owned()),
        page,
        code: code.to_owned(),
        until: Instant::now() + APPROVAL,
        key,
    })
}
impl Pending {
    pub fn check(&self, site: &Site) -> Result<Answer> {
        let status = site
            .send(
                &site.api.join("api/key/login/status")?,
                None,
                Some(&self.device),
                4096,
            )
            .map(|(status, _)| status);
        Ok(match status {
            _ if Instant::now() >= self.until => Answer::Expired,
            Ok(200) => Answer::Approved,
            Ok(410) => Answer::Expired,
            // Not approved yet, busy or offline. Each is a reason to ask again.
            _ => Answer::Waiting,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_minted_key_has_the_service_shape_and_digest() {
        let key = mint();
        assert!(key_shape(&key) && *key != *mint());
        // From the website's own `hashKey`.
        assert_eq!(
            digest(&format!("sk_{}", "A".repeat(40))),
            "a36d57ea8cb00d1ddfbaec7a1aeb60a9c0483479ce5119d5ba7098e2b37becee"
        );
    }
}
