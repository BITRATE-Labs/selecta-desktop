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
fn token_shape(s: &str) -> bool {
    s.len() <= 1024
        && s.split('.').count() == 2
        && s.split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| LETTERS.contains(&b)))
}
/// Where the member approves a sealed request in the browser.
fn approval(site: &Site, path: &str, token: &str) -> Result<Url> {
    let mut page = site.web.join(path)?;
    page.query_pairs_mut()
        .append_pair("request", token)
        .append_pair("return", "desktop");
    Ok(page)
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
            && token_shape(token),
        "Selecta returned an invalid sign-in"
    );
    Ok(Pending {
        device: Zeroizing::new(device.to_owned()),
        page: approval(site, "library/keys/connect", token)?,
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
impl Session {
    /// What the service would still add to this key, and the page where the
    /// member allows it. None when it would add nothing.
    fn offer(
        &self,
        client: &Client,
        rev: u64,
        asked: &[&str],
    ) -> Result<Option<(Vec<String>, Url)>> {
        let target = self.site.api.join("api/key/more")?;
        let reply = self.call(client, rev, &target, Some(&json!({"scopes":asked})))?;
        let scopes: Vec<String> = serde_json::from_value(reply["scopes"].clone())
            .map_err(|_| anyhow::anyhow!("Selecta returned an invalid request"))?;
        if scopes.is_empty() {
            return Ok(None);
        }
        let token = reply["token"].as_str().unwrap_or_default();
        ensure!(
            token_shape(token) && scopes.iter().all(|s| asked.contains(&s.as_str())),
            "Selecta returned an invalid request"
        );
        let page = approval(&self.site, "library/keys/allow", token)?;
        Ok(Some((scopes, page)))
    }
    /// The permissions this sign-in could still get. An older service knows
    /// none, and no failure here may spoil reading the account.
    pub(super) fn more(&self, client: &Client, rev: u64) -> Vec<String> {
        let mut missing = SCOPES.to_vec();
        missing.retain(|s| !client.allows(s));
        if missing.is_empty() {
            return Vec::new();
        }
        let offer = self.offer(client, rev, &missing);
        offer
            .ok()
            .flatten()
            .map_or_else(Vec::new, |(scopes, _)| scopes)
    }
    /// Only the member's click on this page adds anything to the key.
    pub(super) fn allow_page(&self, v: &Value) -> Result<Url> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        let asked = v["scopes"]
            .as_array()
            .filter(|asked| !asked.is_empty())
            .and_then(|asked| {
                let known = |s: &Value| SCOPES.into_iter().find(|k| s == k);
                asked.iter().map(known).collect::<Option<Vec<_>>>()
            })
            .context("Unknown Selecta permission")?;
        let (_, page) = self
            .offer(client, rev, &asked)?
            .context("Your Selecta account can’t allow this.")?;
        Ok(page)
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
