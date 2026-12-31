//! The member’s Selecta friends and the viewers of an owned playlist.
//! The playlist and friend playback grants are separate from downloads.
use super::*;

fn ident<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    let given = text(v, key)?;
    ensure!(id(given), "Invalid Selecta ID");
    Ok(given)
}

fn link_request(v: &Value) -> Result<Value> {
    let action = text(v, "action")?;
    ensure!(
        matches!(action, "create" | "revoke"),
        "Choose a link action"
    );
    let revision = v["expectedRevision"]
        .as_u64()
        .context("Refresh the playlist.")?;
    Ok(json!({"crateId":ident(v, "crateId")?, "expectedRevision":revision, "action":action}))
}
fn valid_link_code(code: &str) -> bool {
    code.len() == 32
        && code
            .bytes()
            .all(|c| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&c))
}

fn friend_code(input: &str) -> Result<&str> {
    let pasted = input.trim();
    let code = if let Some(tail) = pasted.strip_prefix("https://trackselecta.com/friend/") {
        tail.split(['?', '#'])
            .next()
            .unwrap_or_default()
            .trim_end_matches('/')
    } else {
        pasted
    };
    ensure!(id(code), "Paste a friend link from trackselecta.com.");
    Ok(code)
}

impl Session {
    pub(in crate::services) fn friend_audio(&self, target: &Value) -> Result<(String, Vec<u8>)> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        let mut body = target.clone();
        ensure!(body.is_object(), "Choose a friend’s track");
        body["index"] = json!(0);
        let info = self.call(
            client,
            rev,
            &self.site.api.join("api/friends/vault/info")?,
            Some(&body),
        )?;
        let ext = text(&info, "ext")?;
        ensure!(
            matches!(ext, "wav" | "flac" | "mp3"),
            "Friend playback supports WAV, FLAC and MP3"
        );
        let size = info["sizeBytes"]
            .as_u64()
            .filter(|n| (1..=192 * 1024 * 1024).contains(n))
            .context("This track is too large for friend playback")? as usize;
        let chunk = info["chunkSizeBytes"]
            .as_u64()
            .filter(|n| (1..=1024 * 1024).contains(n))
            .context("Invalid audio format")? as usize;
        let url = self.site.api.join("api/friends/vault/play")?;
        let mut audio = Vec::with_capacity(size);
        while audio.len() < size {
            body["index"] = json!(audio.len() / chunk);
            let (status, bytes) =
                self.site
                    .send(&url, Some(&body), Some(&client.key), 4 * 1024 * 1024)?;
            ensure!(self.state.lock().rev == rev, "The Selecta account changed.");
            if status != 200 {
                return Err(Refusal::read(status, &bytes).into());
            }
            ensure!(
                !bytes.is_empty()
                    && bytes.len() <= size - audio.len()
                    && (bytes.len().is_multiple_of(chunk) || bytes.len() == size - audio.len()),
                "Friend playback was interrupted."
            );
            audio.extend_from_slice(&bytes);
        }
        Ok((ext.into(), audio))
    }
    pub(super) fn social(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "friend_room_update" => self.post("api/friends/rooms/update", &v["args"]),
            "friend_room_list" => self.post("api/friends/rooms/list", &json!({})),
            "friend_room_identify" => self.post("api/friends/rooms/identify", &v["args"]),
            "friend_room_request" => self.post("api/friends/rooms/request", &v["args"]),
            "friend_grant" => self.change_viewer(v),
            "friend_playlist_link" => self.playlist_link(v),
            "friend_viewers" => {
                let mut body = pagination(v)?;
                body["crateId"] = json!(ident(v, "crateId")?);
                self.post("api/playlists/collaborators", &body)
            }
            _ => self.shared_music(op, v),
        }
    }
    fn shared_music(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "friend_track_identify" => self.post(
                "api/friends/tracks/identify",
                &json!({
                    "code":friend_code(text(v, "code")?)?
                }),
            ),
            "friend_track_grants" => self.post("api/friends/tracks/grants", &v["args"]),
            "friend_track_share" => self.post("api/friends/tracks/share", &v["args"]),
            "friend_track_dismiss" => self.post("api/friends/tracks/dismiss", &v["args"]),
            "friend_track_revoke" => self.post("api/friends/tracks/revoke", &v["args"]),
            "friend_vault_state" => self.post("api/friends/vault/state", &json!({})),
            "friend_vault_set" => self.post("api/friends/vault/set", &v["args"]),
            "friend_vault_refresh" => self.post("api/friends/vault/refresh", &v["args"]),
            "friend_vault_list" => self.post("api/friends/vault/list", &v["args"]),
            "friend_vault_match" => self.post("api/friends/vault/match", &v["args"]),
            _ => self.friends(op, v),
        }
    }
    fn playlist_link(&self, v: &Value) -> Result<Value> {
        let body = link_request(v)?;
        let reply = self.post("api/playlists/inviteLink", &body)?;
        if body["action"] == "revoke" {
            let count = reply["revoked"]
                .as_u64()
                .context("Check the playlist links.")?;
            return Ok(json!({"revoked":count}));
        }
        let code = text(&reply, "code")?;
        ensure!(valid_link_code(code), "Check the playlist link.");
        let mut url = self.site.web.join("share/playlist")?;
        url.set_fragment(Some(code));
        Ok(json!({"url":url.as_str()}))
    }

    /// Only the owner can change access. A member who is no longer a friend
    /// must still appear in the list and be removable.
    fn change_viewer(&self, v: &Value) -> Result<Value> {
        let who = ident(v, "memberId")?;
        let source = ident(v, "crateId")?;
        let revision = v["expectedRevision"]
            .as_u64()
            .context("Refresh the playlist.")?;
        let share = v["share"]
            .as_bool()
            .context("Choose whether to share this playlist.")?;
        let mut body =
            json!({"crateId":source,"expectedRevision":revision,"memberId":who,"role":null});
        if share {
            let people = self.friends("friends", &Value::Null)?;
            let known = people["friends"]
                .as_array()
                .is_some_and(|all| all.iter().any(|p| p["memberId"] == who));
            ensure!(known, "Choose a current Selecta friend.");
            body["role"] = json!("viewer");
        }
        self.post("api/playlists/grant", &body)
    }
    /// Every friends route answers with the whole state.
    fn friends(&self, op: &str, v: &Value) -> Result<Value> {
        let (path, body) = match op {
            "friend_request" => {
                let code = friend_code(text(v, "code")?)?;
                ("request", json!({"code":code}))
            }
            "friend_accept" => ("accept", json!({"requestId":ident(v,"requestId")?})),
            "friend_decline" => ("decline", json!({"requestId":ident(v,"requestId")?})),
            "friend_remove" => ("remove", json!({"memberId":ident(v,"memberId")?})),
            "friends" => ("state", json!({})),
            _ => bail!("Unknown Selecta request"),
        };
        self.post(&format!("api/friends/{path}"), &body)
            .map_err(|e| match e.downcast_ref::<Refusal>() {
                Some(r) if r.status == 404 && op == "friend_request" => {
                    anyhow::anyhow!("That friend link doesn’t work. Ask for a new one.")
                }
                _ => e,
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn playlist_invitations_only_grant_view_access() {
        let mut request = json!({"crateId":"test-list", "expectedRevision":3,"action":"create","role":"editor","redirect":"ignored"});
        assert_eq!(
            link_request(&request).unwrap(),
            json!({"crateId":"test-list","expectedRevision":3,"action":"create"})
        );
        request["action"] = json!("edit");
        assert!(link_request(&request).is_err());
        request["action"] = json!("revoke");
        assert!(link_request(&request).is_ok());
        request["expectedRevision"] = json!(-1);
        assert!(link_request(&request).is_err());
        assert!(valid_link_code(&"7".repeat(32)));
        assert!(!valid_link_code(&"O".repeat(32)));
        assert!(!valid_link_code("../untrusted"));
    }
    #[test]
    fn pasted_friend_links_are_limited_to_the_website() {
        assert_eq!(
            friend_code(" https://trackselecta.com/friend/test-code?from=app ").unwrap(),
            "test-code"
        );
        assert_eq!(friend_code("test-code").unwrap(), "test-code");
        for bad in [
            "",
            "https://other.invalid/friend/test-code",
            "https://trackselecta.com/friend/test-code/extra",
        ] {
            assert!(friend_code(bad).is_err());
        }
    }
}
