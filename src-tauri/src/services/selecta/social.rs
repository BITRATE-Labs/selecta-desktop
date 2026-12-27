//! The member’s Selecta friends and the viewers of an owned playlist.
//! These requests carry no invitations to rooms or access to Vault audio.
use super::*;

fn ident<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    let given = text(v, key)?;
    ensure!(id(given), "Invalid Selecta ID");
    Ok(given)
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
    pub(super) fn social(&self, op: &str, v: &Value) -> Result<Value> {
        match op {
            "friend_grant" => self.change_viewer(v),
            "friend_viewers" => {
                let mut body = pagination(v)?;
                body["crateId"] = json!(ident(v, "crateId")?);
                self.post("api/playlists/collaborators", &body)
            }
            _ => self.friends(op, v),
        }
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
