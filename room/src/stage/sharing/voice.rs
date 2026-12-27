//! Only signaling travels through the authenticated, directed DJ mail lane.
//! Never queue media, add to the replay journal or drain catalogue replies.
use super::*;
use serde_json::json;

const MAX_SIGNAL: usize = 16 * 1024;
impl LibraryMail {
    pub(super) fn receive_voice(&mut self, from: Actor, body: String) {
        if body.len() <= MAX_SIGNAL {
            if self.voice.len() == 32 {
                self.voice.pop_front();
            }
            self.voice.push_back((from, body));
        }
    }
}

impl Session {
    pub fn voice_request(&self, v: &Value) -> Result<Value> {
        let room = self.library_generation();
        let me = {
            let s = self.status.lock();
            ensure!(
                room != 0
                    && s.online
                    && s.group.as_ref().is_some_and(|g| g
                        .people
                        .iter()
                        .any(|p| p.role == s.role && p.can_share())),
                "Voice requires an active DJ"
            );
            s.role
        };
        let peers = self.library_peers();
        if let Some(requested) = v.get("room") {
            ensure!(requested.as_u64() == Some(room), "Voice room changed");
        }
        if let Some(to) = v.get("to") {
            let to = serde_json::from_value::<Actor>(to.clone())?;
            ensure!(v["room"] == room && peers.contains(&to), "DJ unavailable");
            let signal = &v["signal"];
            ensure!(
                matches!(
                    signal["kind"].as_str(),
                    Some("hello" | "bye" | "offer" | "answer")
                ),
                "Unknown voice message"
            );
            let body = serde_json::to_string(&json!({"voice_v1": signal}))?;
            ensure!(body.len() <= MAX_SIGNAL, "Voice message too large");
            self.library_action(to, Local::Library(to, body))?;
            return Ok(Value::Null);
        }
        let inbox = std::mem::take(&mut self.library_mail.lock().voice);
        let signals: Vec<_> = inbox
            .into_iter()
            .filter(|(from, _)| peers.contains(from))
            .filter_map(|(from, body)| {
                let value: Value = serde_json::from_str(&body).ok()?;
                Some(json!([from, value.get("voice_v1")?]))
            })
            .collect();
        Ok(json!({"room":room,"me":me,"peers":peers,"signals":signals}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn voice_mail_is_bounded_and_separate() {
        let mut mail = LibraryMail::default();
        for i in 0..48 {
            mail.receive(
                Actor::Dj(i),
                json!({"voice_v1":{"kind":"hello"}}).to_string(),
            );
        }
        mail.receive(
            Actor::Dj(1),
            json!({"voice_v1":"a".repeat(MAX_SIGNAL)}).to_string(),
        );
        mail.receive(Actor::Dj(1), json!({"op":"index"}).to_string());
        assert_eq!(mail.voice.len(), 32);
        assert_eq!(mail.voice.front().unwrap().0, Actor::Dj(16));
        assert_eq!(mail.messages.len(), 1);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "real time: run on an isolated local clock"]
    fn private_voice_roundtrip() -> Result<()> {
        use crate::stage::listen::host::Host;
        let owner = Host::start(Library::default(), Playout::Internet, false)?;
        let guest = Host::join(Library::default(), &owner.invite, "DJ", 20.)?;
        let who = guest.session.status.lock().role;
        let to = owner.session.status.lock().role;
        guest.wait("DJ mail", 20., |s| s.library_peers() == [to])?;
        let mut req =
            json!({"room":guest.session.library_generation(),"to":to,"signal":{"kind":"hello"}});
        guest.session.voice_request(&req)?;
        owner.wait("private hello", 10., |s| {
            !s.library_mail.lock().voice.is_empty()
        })?;
        assert!(owner.session.drain_library().is_empty());
        let got = owner.session.voice_request(&json!({}))?;
        assert_eq!(got["signals"], json!([[who,{"kind":"hello"}]]));
        req["room"] = json!(0);
        assert!(guest.session.voice_request(&req).is_err());
        req["room"] = json!(guest.session.library_generation());
        req["to"] = json!(who);
        assert!(guest.session.voice_request(&req).is_err());
        Ok(())
    }
}
