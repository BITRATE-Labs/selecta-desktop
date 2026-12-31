//! Where a stream can go. Each service takes the same RTMP publish with an
//! address and a key, so this table is the only difference between them.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::LazyLock};
use url::{Host, Url};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    #[default]
    Vrcdn,
    Twitch,
    Youtube,
    Kick,
    Custom,
}

/// What the window reads too: names, addresses and encoder values.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    name: String,
    /// Missing where every channel has an address of its own.
    server: Option<String>,
    keyframe_ms: u32,
}
static TABLE: LazyLock<HashMap<Service, Facts>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/stream-services.json"))
        .expect("streaming services")
});

impl Service {
    fn facts(self) -> &'static Facts {
        &TABLE[&self]
    }
    pub fn name(self) -> &'static str {
        &self.facts().name
    }
    pub fn keyframe_ms(self) -> u32 {
        self.facts().keyframe_ms
    }
    /// An address belongs only to a service without a public one.
    pub fn address(self, typed: Option<&str>) -> Option<Address> {
        match (self.facts().server.as_deref(), typed) {
            (Some(server), None) => Address::parse(server),
            // Kick's dashboard may leave out the application.
            (None, Some(typed)) if self == Self::Kick => Address::parse(typed).or_else(|| {
                Address::parse(&(typed.trim().trim_end_matches('/').to_owned() + "/app"))
            }),
            (None, Some(typed)) => Address::parse(typed),
            _ => None,
        }
    }
}

#[derive(Clone)]
pub struct Address {
    pub url: String,
    pub(super) tls: bool,
    pub(super) host: String,
    pub(super) port: u16,
    pub(super) app: String,
}
impl Address {
    fn parse(typed: &str) -> Option<Self> {
        let typed = typed.trim().trim_end_matches('/');
        let url = Url::parse(typed).ok().filter(|_| typed.len() <= 512)?;
        let tls = match url.scheme() {
            "rtmp" => false,
            "rtmps" => true,
            _ => return None,
        };
        let host = match url.host()? {
            Host::Ipv6(ip) => ip.to_string(),
            host => host.to_string(),
        };
        let mut app = url.path().strip_prefix('/')?.to_owned();
        let port = url.port().unwrap_or(if tls { 443 } else { 1935 });
        if app.is_empty()
            || port == 0
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        if let Some(query) = url.query() {
            app = app + "?" + query;
        }
        Some(Self {
            url: url.into(),
            tls,
            host,
            port,
            app,
        })
    }
}

/// One destination of a session. Never derive Debug or Serialize here.
pub struct Target {
    pub service: Service,
    pub address: Address,
    pub key: Zeroizing<String>,
}

#[test]
fn each_service_resolves_to_its_own_address() {
    let at = |service: Service, typed| {
        service
            .address(typed)
            .map(|a| (a.tls, a.host, a.port, a.app))
    };
    let own = |tls, host: &str, port, app: &str| Some((tls, host.to_owned(), port, app.to_owned()));
    assert_eq!(
        at(Service::Vrcdn, None),
        own(false, "ingest.vrcdn.live", 1935, "live")
    );
    assert_eq!(
        at(Service::Twitch, None),
        own(true, "ingest.global-contribute.live-video.net", 443, "app")
    );
    assert_eq!(
        at(Service::Youtube, None),
        own(true, "a.rtmps.youtube.com", 443, "live2")
    );
    for typed in [
        "rtmps://a.example.org",
        "rtmps://a.example.org:443/",
        " rtmps://a.example.org/app ",
    ] {
        assert_eq!(
            at(Service::Kick, Some(typed)),
            own(true, "a.example.org", 443, "app")
        );
    }
    assert_eq!(
        at(Service::Custom, Some("rtmp://[::1]:1936/club/main?room=2")),
        own(false, "::1", 1936, "club/main?room=2")
    );
    // Nobody can point a named service somewhere else.
    for service in [Service::Vrcdn, Service::Twitch, Service::Youtube] {
        assert!(at(service, Some("rtmp://example.org/live")).is_none());
    }
    for typed in [
        "",
        "example.org/live",
        "https://example.org/live",
        "rtmp://example.org",
        "rtmp:///live",
        "rtmp://example.org:0/live",
        "rtmp://user:word@example.org/live",
        "rtmp://example.org/live#x",
    ] {
        assert!(at(Service::Custom, Some(typed)).is_none(), "{typed}");
    }
    assert!(at(Service::Custom, None).is_none());
}
