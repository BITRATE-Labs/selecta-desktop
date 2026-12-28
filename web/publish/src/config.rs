use crate::Result;
use serde::Deserialize;
use std::{ffi::OsString, fs::File, io::Read, sync::Arc};
use url::Url;
use zeroize::Zeroizing;

const INVALID: &str = "Check the Selecta Publisher profile file.";
const MAX_FILE: u64 = 128 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    origin: String,
    profiles: Vec<Profile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    name: String,
    service: String,
    server: Option<String>,
    key: Zeroizing<String>,
}

pub struct Config {
    pub origin: String,
    pub profiles: Vec<Arc<Target>>,
}

// Never derive Debug or Serialize here. The only browser-visible fields are
// copied explicitly after pairing.
pub struct Target {
    pub name: String,
    pub service: String,
    pub server: String,
    pub host: String,
    pub port: u16,
    pub app: String,
    pub tls: bool,
    pub key: Zeroizing<String>,
}

impl Config {
    pub fn read(path: OsString) -> Result<Self> {
        let mut bytes = Zeroizing::new(Vec::with_capacity(MAX_FILE as usize + 1));
        File::open(path)
            .and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut bytes))
            .map_err(|_| "Could not read the Selecta Publisher profile file.")?;
        if bytes.len() > MAX_FILE as usize {
            return Err(INVALID);
        }
        Self::parse(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
    }

    fn parse(bytes: &[u8]) -> Result<Self> {
        let settings: Settings = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        let url = Url::parse(&settings.origin).map_err(|_| INVALID)?;
        let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if url.origin().ascii_serialization() != settings.origin
            || !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || !(1..=16).contains(&settings.profiles.len())
        {
            return Err(INVALID);
        }
        let mut profiles: Vec<Arc<Target>> = Vec::new();
        for profile in settings.profiles {
            if profiles.iter().any(|p| p.name == profile.name) {
                return Err(INVALID);
            }
            profiles.push(Arc::new(profile.into_target()?));
        }
        Ok(Self {
            origin: settings.origin,
            profiles,
        })
    }
}

impl Profile {
    fn validate_fields(&self) -> Result<()> {
        if !(1..=64).contains(&self.name.encode_utf16().count())
            || self.name.trim() != self.name
            || self.name.contains("://")
            || self.name.as_str() == self.key.as_str()
            || self.key.as_str() == "<replace>"
            || self.name.chars().any(char::is_control)
            || !(1..=2048).contains(&self.key.len())
            || !self.key.bytes().all(|b| b.is_ascii_graphic())
            || self.key.contains("://")
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn into_target(self) -> Result<Target> {
        self.validate_fields()?;
        let server = match (self.service.as_str(), self.server) {
            ("VRCDN", None) => "rtmp://ingest.vrcdn.live/live".to_owned(),
            ("Twitch", None) => "rtmps://ingest.global-contribute.live-video.net/app".to_owned(),
            ("Custom", Some(s)) => s.trim_end_matches('/').to_owned(),
            _ => return Err(INVALID),
        };
        let url = server_url(&server)?;
        let tls = url.scheme() == "rtmps";
        let host = match url.host().ok_or(INVALID)? {
            url::Host::Ipv6(ip) => ip.to_string(),
            host => host.to_string(),
        };
        Ok(Target {
            name: self.name,
            service: self.service,
            host,
            port: url.port().unwrap_or(if tls { 443 } else { 1935 }),
            app: url.path()[1..].to_owned(),
            server,
            tls,
            key: self.key,
        })
    }
}

fn server_url(server: &str) -> Result<Url> {
    let url = Url::parse(server).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "rtmp" | "rtmps")
        || !url.has_host()
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !(2..=256).contains(&url.path().len())
        || server.len() > 512
        || url.as_str() != server
    {
        return Err(INVALID);
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(origin: &str, server: &str) -> Result<Config> {
        let test = serde_json::json!({
            "origin": origin,
            "profiles": [{"name":"Test", "service":"Custom", "server":server, "key":"unused"}]
        });
        Config::parse(test.to_string().as_bytes())
    }

    #[test]
    fn built_in_services_have_fixed_endpoints_and_unique_display_names() {
        let mut settings = serde_json::json!({
            "origin": "https://example.org",
            "profiles": [
                {"name":"One","service":"Twitch","key":"unused"},
                {"name":"Two","service":"VRCDN","key":"unused"}
            ]
        });
        let parse = |value: &serde_json::Value| Config::parse(value.to_string().as_bytes());
        let config = parse(&settings).unwrap();
        let twitch = &config.profiles[0];
        let vrcdn = &config.profiles[1];
        assert!(twitch.tls);
        assert_eq!(twitch.port, 443);
        assert_eq!(twitch.app, "app");
        assert_eq!(twitch.host, "ingest.global-contribute.live-video.net");
        assert!(!vrcdn.tls);
        assert_eq!(vrcdn.port, 1935);
        assert_eq!(vrcdn.app, "live");
        assert_eq!(vrcdn.host, "ingest.vrcdn.live");
        for invalid in ["One", "unused", "rtmp://example.org", ""] {
            settings["profiles"][1]["name"] = invalid.into();
            assert!(parse(&settings).is_err());
        }
        settings["profiles"][1]["name"] = "Two".into();
        settings["profiles"][0]["server"] = "rtmp://example.org/live".into();
        assert!(parse(&settings).is_err());
    }

    #[test]
    fn permits_only_a_canonical_secure_or_loopback_origin() {
        for origin in [
            "*",
            "null",
            "https://example.org/",
            "https://a@example.org",
            "http://example.org",
        ] {
            assert!(config(origin, "rtmp://example.org/live").is_err());
        }
        for origin in [
            "https://example.org",
            "http://localhost:1234",
            "http://127.0.0.1",
        ] {
            assert!(config(origin, "rtmp://example.org/live").is_ok());
        }
    }

    #[test]
    fn custom_server_is_an_ingest_url_without_auth_or_query() {
        for server in [
            "http://example.org/live",
            "rtmps://example.org",
            "rtmp://example.org/live?a",
            "rtmp://example.org/live#x",
            "rtmp://a@example.org/live",
            "rtmp://example.org:0/live",
        ] {
            assert!(config("https://example.org", server).is_err());
        }
        let cfg = config("https://example.org", "rtmps://example.org/live/").unwrap();
        let target = &cfg.profiles[0];
        assert!(target.tls);
        assert_eq!(target.port, 443);
        assert_eq!(target.app, "live");
    }
}
