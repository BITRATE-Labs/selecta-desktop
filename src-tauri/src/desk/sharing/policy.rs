use super::*;
use std::collections::HashSet;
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
fn valid_audience(a: &str) -> bool {
    matches!(a, "here" | "room" | "trusted" | "friends")
        || a.strip_prefix("device:").is_some_and(key)
        || a.strip_prefix("guest:")
            .is_some_and(|g| Actor::try_from(g.to_owned()).is_ok_and(|id| id.shared()))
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
            ensure!(valid_audience(a), "Unknown audience");
            ensure!(
                !r.scope.is_empty() && r.scope.len() <= 512 && scopes.insert((&r.scope, a)),
                "Invalid or duplicate sharing rule"
            );
            let p = &r.rights;
            ensure!(
                p.browse || !(p.dj || p.preview || p.download || p.contribute || p.organize),
                "Allow browsing first"
            );
            ensure!(
                !(p.contribute || p.organize) || r.scope.starts_with("mine-"),
                "Only personal playlists can be edited together"
            );
        }
        Ok(())
    }
    /// A download can become available through inheritance, for example
    /// after removing a playlist denial or trusting a device. Check before
    /// publishing or persisting. With no grants even a trust edit is safe.
    pub fn review_downloads(&self, old: &Self) -> bool {
        if !self.rules.iter().any(|r| r.rights.download) {
            return false;
        }
        let previous: HashSet<_> = old
            .rules
            .iter()
            .filter(|r| r.rights.download)
            .map(|r| (&r.scope, &r.audience))
            .collect();
        if self
            .rules
            .iter()
            .any(|r| r.rights.download && !previous.contains(&(&r.scope, &r.audience)))
        {
            return true;
        }
        // Removing a restriction can expose a broader grant in this list
        // or All tracks. Ask conservatively even for a currently absent DJ.
        let scopes: HashSet<_> = self
            .rules
            .iter()
            .filter(|r| r.rights.download)
            .map(|r| r.scope.as_str())
            .collect();
        let kept: HashSet<_> = self.rules.iter().map(|r| (&r.scope, &r.audience)).collect();
        if old.rules.iter().any(|r| {
            !r.rights.download
                && !kept.contains(&(&r.scope, &r.audience))
                && (scopes.contains("all") || scopes.contains(r.scope.as_str()))
        }) {
            return true;
        }
        let membership = |p: &Self| {
            p.friends
                .iter()
                .map(|f| (f.device.clone(), f.trusted))
                .collect::<HashSet<_>>()
        };
        self.rules.iter().any(|r| {
            r.rights.download
                && matches!(r.audience.as_str(), "here" | "room" | "trusted" | "friends")
        }) && membership(self) != membership(old)
    }
    pub fn persistent(&self) -> Self {
        let mut saved = self.clone();
        saved
            .rules
            .retain(|r| r.audience != "here" && !r.audience.starts_with("guest:"));
        saved
    }
    #[cfg(test)]
    pub fn rights(&self, scope: &str, who: Actor, device: Option<&str>) -> Rights {
        self.grant(scope, who, device).unwrap_or_default()
    }
    pub fn grant(&self, scope: &str, who: Actor, device: Option<&str>) -> Option<Rights> {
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
            Some("here"),
            Some("room"),
        ];
        for k in [scope, "all"] {
            for a in audiences.into_iter().flatten() {
                if let Some(r) = self.rules.iter().find(|r| r.scope == k && r.audience == a) {
                    return Some(r.rights.clone());
                }
            }
        }
        None
    }
}
