use super::*;
use std::collections::HashSet;
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Rights {
    pub browse: bool,
    pub preview: bool,
    pub dj: bool,
    pub download: bool,
    pub contribute: bool,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Rule {
    pub scope: String,
    pub audience: String,
    #[serde(flatten)]
    pub rights: Rights,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Friend {
    pub device: String,
    pub name: String,
    pub trusted: bool,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Policy {
    pub rules: Vec<Rule>,
    pub friends: Vec<Friend>,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            rules: vec![Rule {
                scope: "all".into(),
                audience: "trusted".into(),
                rights: Rights {
                    browse: true,
                    preview: true,
                    dj: true,
                    ..Default::default()
                },
            }],
            friends: vec![],
        }
    }
}
fn key(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
impl Policy {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.friends.len() <= 512 && self.rules.len() <= 4096,
            "Too many sharing permissions"
        );
        let mut devices = HashSet::new();
        for f in &self.friends {
            ensure!(
                key(&f.device) && f.name.len() <= 512 && devices.insert(&f.device),
                "Invalid or duplicate friend"
            )
        }
        let mut scopes = HashSet::new();
        for r in &self.rules {
            let a = r.audience.as_str();
            ensure!(
                matches!(a, "room" | "trusted" | "friends")
                    || a.strip_prefix("device:").is_some_and(key)
                    || a.strip_prefix("guest:")
                        .is_some_and(|g| Actor::try_from(g.to_owned()).is_ok_and(|id| id.shared())),
                "Unknown audience"
            );
            ensure!(
                !r.scope.is_empty() && r.scope.len() <= 512 && scopes.insert((&r.scope, a)),
                "Invalid or duplicate sharing rule"
            );
            let p = &r.rights;
            ensure!(
                p.browse || !(p.dj || p.preview || p.download || p.contribute),
                "Allow browsing first"
            );
            ensure!(
                !p.contribute || r.scope.starts_with("mine-"),
                "Only personal playlists accept additions"
            );
        }
        Ok(())
    }
    pub fn persistent(&self) -> Self {
        let mut saved = self.clone();
        saved.rules.retain(|r| !r.audience.starts_with("guest:"));
        saved
    }
    pub fn rights(&self, scope: &str, who: Actor, device: Option<&str>) -> Rights {
        let friend = self
            .friends
            .iter()
            .find(|f| Some(f.device.as_str()) == device);
        let guest = format!("guest:{}", String::from(who));
        let individual = device.map(|key| format!("device:{key}"));
        let audiences = [
            Some(guest.as_str()),
            individual.as_deref(),
            friend.filter(|f| f.trusted).map(|_| "trusted"),
            friend.map(|_| "friends"),
            Some("room"),
        ];
        for k in [scope, "all"] {
            for a in audiences.into_iter().flatten() {
                if let Some(r) = self.rules.iter().find(|r| r.scope == k && r.audience == a) {
                    return r.rights.clone();
                }
            }
        }
        Rights::default()
    }
}
