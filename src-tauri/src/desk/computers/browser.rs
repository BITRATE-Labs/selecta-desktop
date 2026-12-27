//! One browser visit. This deliberately has no paired computer id, playlist
//! access, sync operations, file writes, or general-purpose desk commands.
use super::*;
use selecta_room::stage::computers::Pairing;
#[cfg(test)]
mod tests;

const MAX_BYTES: u64 = 128 * 1024 * 1024;
const ROWS: usize = 80;
const CHANGED: &str = "Your library changed. Refresh the list.";
const MISSING: &str = "That track is no longer available. Refresh the list.";

impl Desk {
    pub(super) fn browser_request(self: &Arc<Self>, action: &str, v: &Value) -> Result<Value> {
        let mut slot = self.computers.browser.lock();
        match action {
            "browser_offer" => {
                ensure!(slot.is_none(), "End the current browser visit first");
                let weak = Arc::downgrade(self);
                *slot = Some(Offer::browser(move || {
                    let mut source = Source::new();
                    let weak = weak.clone();
                    Box::new(move |v| match weak.upgrade() {
                        Some(desk) => source.reply(&desk, v),
                        None => error("Selecta is closing"),
                    })
                })?);
            }
            "browser_decide" => {
                let offer = slot.as_ref().context("Make a new browser code")?;
                ensure!(
                    matches!(offer.state(), Pairing::Asking { name } if v["name"] == name),
                    "Check the name in your browser"
                );
                offer.decide(field(v, "accept")?)?;
            }
            "browser_stop" => {
                slot.take();
            }
            "browser_view" => {}
            _ => bail!("Unknown browser action"),
        }
        Ok(slot
            .as_ref()
            .map(|o| {
                let status = o.state();
                let code = matches!(status, Pairing::Waiting).then_some(&o.code);
                json!({"pairing":status, "code":code, "seconds":o.seconds_left()})
            })
            .unwrap_or(Value::Null))
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Read {
    List { query: String, offset: usize },
    Track { revision: u32, index: usize },
    Block { transfer: u32, offset: u64 },
}

struct Source {
    generation: Option<u64>,
    revision: u32,
    rows: Vec<Listed>,
    file: Option<(u32, u64, Transfer)>,
    pace: Pace,
}
type Response = (Value, Vec<u8>);
fn error(message: &'static str) -> Response {
    (json!({"op":"error", "message":message}), Vec::new())
}
impl Source {
    fn new() -> Self {
        Self {
            generation: None,
            revision: 0,
            rows: Vec::new(),
            file: None,
            pace: Pace(Instant::now()),
        }
    }
    fn reply(&mut self, desk: &Desk, v: Value) -> Response {
        match serde_json::from_value(v) {
            Ok(Read::List { query, offset }) if query.len() <= 512 => {
                self.list(desk, &query, offset)
            }
            Ok(Read::Track { revision, index }) if revision == self.revision => {
                self.track(desk, index).unwrap_or_else(|_| error(MISSING))
            }
            Ok(Read::Block { transfer, offset }) => self
                .block(desk, transfer, offset)
                .unwrap_or_else(|_| error(MISSING)),
            _ => error("Refresh the list and try again."),
        }
    }
    /// Keep the large list on the source. Its keys and file names never
    /// cross the link. A new list gets a fresh set of row numbers.
    fn list(&mut self, desk: &Desk, query: &str, offset: usize) -> Response {
        let generation = desk.generation.load(Ordering::Acquire);
        if self.generation != Some(generation) {
            self.generation = None;
            self.rows.clear();
            if offset != 0 {
                return error(CHANGED);
            }
            let mut rows = desk.offered().rows;
            rows.retain(|r| r.unavailable.is_empty() && r.key.len() <= 200);
            if rows.len() > MAX_ROWS {
                return error("Too many tracks to browse.");
            }
            self.rows = rows;
            self.revision = rand::random();
            self.generation = Some(generation);
        }
        let query = query.trim().to_lowercase();
        let mut rows = Vec::new();
        let mut total = 0;
        for (index, row) in self.rows.iter().enumerate() {
            if !query.is_empty()
                && ![&row.title, &row.artist, &row.musical_key]
                    .iter()
                    .any(|s| s.to_lowercase().contains(&query))
            {
                continue;
            }
            if total >= offset && rows.len() < ROWS {
                rows.push(
                    json!({"index":index, "title":row.title, "artist":row.artist,
                    "key":row.musical_key, "bpm":row.bpm, "seconds":row.seconds}),
                );
            }
            total += 1;
        }
        if desk.generation.load(Ordering::Acquire) != generation || offset > total {
            return error(CHANGED);
        }
        (
            json!({"op":"list", "revision":self.revision, "rows":rows, "offset":offset, "total":total}),
            Vec::new(),
        )
    }
    fn track(&mut self, desk: &Desk, index: usize) -> Result<Response> {
        self.file = None;
        let row = self.rows.get(index).context(MISSING)?;
        let Original { entry, stamp, .. } = desk.original(&row.key)?;
        let size = entry.path.metadata()?.len();
        if !(1..=MAX_BYTES).contains(&size) {
            return Ok(error("Choose a file up to 128 MB."));
        }
        let extension = entry
            .path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(extension.as_str(), "wav" | "wave" | "flac" | "mp3") {
            return Ok(error("Choose a WAV, FLAC or MP3 file."));
        }
        let transfer = rand::random::<u32>();
        let info = json!({"op":"track","id":entry.id,"size":size,"extension":extension,"transfer":transfer});
        let file = Transfer {
            key: row.key.clone(),
            private: false,
            playlist: false,
            entry,
            stamp,
            size,
            used: Instant::now(),
            clip: None,
        };
        file.check(desk)?;
        self.file = Some((transfer, 0, file));
        Ok((info, Vec::new()))
    }
    fn block(&mut self, desk: &Desk, transfer: u32, offset: u64) -> Result<Response> {
        let (id, next, mut file) = self.file.take().context(MISSING)?;
        ensure!(
            id == transfer && next == offset && file.used.elapsed() < TRANSFER,
            MISSING
        );
        file.check(desk)?;
        let bytes = file.read_block(desk, offset)?;
        self.pace.wait(desk.in_a_set(), bytes.len() as u64);
        file.check(desk)?;
        let end = offset + bytes.len() as u64;
        if end < file.size {
            file.used = Instant::now();
            self.file = Some((id, end, file));
        }
        Ok((json!({"op":"block", "transfer":id, "offset":offset}), bytes))
    }
}
