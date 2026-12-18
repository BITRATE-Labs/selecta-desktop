use super::*;
mod group;
mod vault;
use parking_lot::Mutex;
use std::sync::Arc;
use zeroize::Zeroizing;

struct Client {
    origin: Url,
    key: Zeroizing<String>,
    vault: bool,
    library: bool,
}
enum Connection {
    Fixture,
    Member(Client),
}
#[derive(Default)]
struct State {
    rev: u64,
    connection: Option<Arc<Connection>>,
}
pub(super) struct Session(Mutex<State>);
impl Session {
    pub(super) fn new(lab: bool) -> Self {
        Self(Mutex::new(State {
            rev: 0,
            connection: lab.then(|| Arc::new(Connection::Fixture)),
        }))
    }
    pub(super) fn active(&self) -> bool {
        self.0.lock().connection.is_some()
    }
    pub(super) fn handle(&self, mode: &Mode, v: &Value) -> Result<Value> {
        let status = || {
            let state = self.0.lock();
            let vault = match state.connection.as_deref() {
                Some(Connection::Member(c)) => c.vault,
                Some(Connection::Fixture) => {
                    matches!(mode,Mode::Lab(folder) if folder.join("groups.json").is_file())
                }
                None => false,
            };
            json!({"configured":state.connection.is_some(),"vault":vault,"lab":!matches!(mode,Mode::Online)})
        };
        match text(v, "op")? {
            "status" => return Ok(status()),
            "cancel_download" => {
                self.0.lock().rev += 1;
                return Ok(Value::Null);
            }
            "disconnect" => {
                let mut state = self.0.lock();
                state.rev += 1;
                state.connection = None;
                drop(state);
                return Ok(status());
            }
            "connect" => {
                ensure!(matches!(mode, Mode::Online), "Test profiles stay offline");
                let rev = {
                    let mut state = self.0.lock();
                    state.rev += 1;
                    state.connection = None;
                    state.rev
                };
                let mut client = Client {
                    origin: origin(text(v, "origin")?)?,
                    key: Zeroizing::new(text(v, "key")?.to_string()),
                    vault: false,
                    library: false,
                };
                let info = client.read("api/key/context", None, None)?;
                scopes(&info)?;
                client.library = info["scopes"]
                    .as_array()
                    .is_some_and(|s| s.iter().any(|v| v == "library:read"));
                client.vault = info["scopes"]
                    .as_array()
                    .is_some_and(|s| s.iter().any(|v| v == "vault:read"));
                let mut state = self.0.lock();
                ensure!(rev == state.rev, "Connection changed");
                state.connection = Some(Arc::new(Connection::Member(client)));
                drop(state);
                return Ok(status());
            }
            _ => {}
        }
        let (connection, rev) = {
            let s = self.0.lock();
            (
                s.connection.clone().context("Connect to Selecta first")?,
                s.rev,
            )
        };
        let arg = |k| -> Result<&str> {
            let given = text(v, k)?;
            ensure!(id(given), "Invalid Selecta ID");
            Ok(given)
        };
        let (op, data, file) = match text(v, "op")? {
            "list" | "groups" | "group" => {
                let cursor = &v["cursor"];
                ensure!(
                    cursor.is_null() || cursor.as_str().is_some_and(|n| n.len() <= 8192),
                    "Select the first page again"
                );
                let mut data = json!({"paginationOpts":{"numItems":20,"cursor":cursor}});
                let path = match text(v, "op")? {
                    "groups" => "api/playlists/listGroups",
                    "group" => {
                        data["groupId"] = json!(arg("groupId")?);
                        "api/playlists/listGroup"
                    }
                    _ => {
                        let kind = text(v, "kind")?;
                        ensure!(
                            matches!(kind, "owned" | "shared"),
                            "Choose owned or shared playlists"
                        );
                        data["kind"] = json!(kind);
                        "api/playlists/list"
                    }
                };
                (path, Some(data), None)
            }
            "get" => (
                "api/playlists/get",
                Some(json!({"crateId":arg("crateId")?})),
                None,
            ),
            "track" => ("api/track", None, Some(arg("fileId")?)),
            _ => bail!("This connection can read playlists and track identities only"),
        };
        let result = match (mode, connection.as_ref()) {
            (Mode::Lab(folder), Connection::Fixture) => match op {
                "api/playlists/listGroups" => fixture(folder, "groups.json")?,
                "api/playlists/listGroup" if v["groupId"] == "test-group" => {
                    fixture(folder, "group-page.json")?
                }
                "api/playlists/get" if v["crateId"] == "test-list" => {
                    fixture(folder, "group-set.json")?
                }
                "api/playlists/list" if v["kind"] == "owned" => {
                    json!({"page":[],"continueCursor":"","isDone":true})
                }
                "api/playlists/list" => fixture(folder, "playlist-list.json")?,
                "api/playlists/get" if v["crateId"] == "playlist-a" => {
                    fixture(folder, "playlist.json")?
                }
                "api/track" if file == Some("file-1") => fixture(folder, "track-1.json")?,
                "api/track" if file == Some("file-2") => fixture(folder, "track-2.json")?,
                _ => Value::Null,
            },
            (Mode::Online, Connection::Member(client)) if file.is_some() && !client.library => {
                Value::Null
            }
            (Mode::Online, Connection::Member(client)) => client.read(op, data, file)?,
            _ => bail!("Test profiles stay offline"),
        };
        ensure!(
            rev == self.0.lock().rev,
            "The Selecta connection changed. Open the playlist again."
        );
        if file.is_some() && !result.is_null() {
            // Only the identities are needed. Do not expose remote paths,
            // private analysis, cues or account data to the webview.
            return Ok(json!({
                "file":{"_id":result["file"]["_id"],"audioSha":result["file"]["audioSha"]},
                "entry":if result["entry"].is_null(){Value::Null}else{json!({"fileId":result["entry"]["fileId"],"fileSha":result["entry"]["fileSha"]})}
            }));
        }
        Ok(result)
    }
}

fn origin(value: &str) -> Result<Url> {
    let base = value.trim_end_matches('/');
    let deployment = base
        .strip_prefix("https://")
        .and_then(|t| t.strip_suffix(".convex.site"))
        .context("Enter the HTTPS Selecta service address")?;
    ensure!(
        (1..=63).contains(&deployment.len())
            && !deployment.starts_with('-')
            && !deployment.ends_with('-')
            && deployment
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "Check the Selecta service address"
    );
    Ok(Url::parse(base)?)
}
fn scopes(v: &Value) -> Result<()> {
    let scopes = v["scopes"]
        .as_array()
        .context("Verify your Selecta member key")?;
    ensure!(
        scopes.iter().any(|q| q.as_str() == Some("playlists:read")),
        "This key needs read access to playlists"
    );
    Ok(())
}
impl Client {
    fn read(&self, path: &str, input: Option<Value>, file: Option<&str>) -> Result<Value> {
        let mut target = self.origin.join(path)?;
        if let Some(value) = file {
            target.query_pairs_mut().append_pair("fileId", value);
        }
        let body = input.map(|v| serde_json::to_vec(&v)).transpose()?;
        let (status, bytes) =
            crate::https::bytes(&target, body.as_deref(), Some(&self.key), 12_000_000)?;
        let bytes = Zeroizing::new(bytes);
        match status {
            200 => serde_json::from_slice(&bytes).context("Selecta returned incomplete data"),
            404 if matches!(path, "api/track" | "api/playlists/get") => Ok(Value::Null),
            401 | 403 => bail!("Check your Selecta member key and read permissions"),
            429 => bail!("Selecta is busy. Try again in a moment."),
            _ => bail!("Selecta could not complete this request ({status})"),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_scope_and_service_origin_are_specific() {
        assert!(origin("https://example-only.convex.site").is_ok());
        for bad in [
            "http://example.convex.site",
            "https://example.convex.site/api",
            "https://.convex.site",
            "https://invalid.example.convex.site",
            "https://x@other.convex.site",
        ] {
            assert!(origin(bad).is_err());
        }
        assert!(
            scopes(&json!({"scopes":["playlists:read","library:read"],"canContribute":false}))
                .is_ok()
        );
        assert!(scopes(&json!({"scopes":["playlists:read","vault:read"]})).is_ok());
        assert!(scopes(&json!({"scopes":["vault:read"]})).is_err());
        let s = Session::new(false);
        assert!(s.handle(&Mode::Offline, &json!({"op":"connect"})).is_err());
        assert!(!s.active());
    }
}
