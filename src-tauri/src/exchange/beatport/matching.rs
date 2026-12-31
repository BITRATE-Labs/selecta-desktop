//! Local recording candidates. A reference can describe a recording but
//! it cannot prove how two local files sound. Resolve that separately.
use super::*;

#[derive(Default, Clone, Hash)]
pub struct References {
    rows: BTreeMap<String, Vec<Fields>>,
}
impl References {
    pub fn from_items(items: &HashMap<String, Exported>) -> Self {
        let mut out = Self::default();
        for row in items.values() {
            let m = &row.fields;
            if let Some(id) = number_id(get(m, "BeatportID"))
                && (get(m, "Location").is_empty() || m.contains_key("BeatportState"))
            {
                let fields = [
                    "BeatportID",
                    "Name",
                    "Mix",
                    "Artist",
                    "Album",
                    "Label",
                    "ISRC",
                    "TotalTime",
                    "AverageBpm",
                ]
                .into_iter()
                .filter_map(|k| m.get(k).map(|v| (k.to_owned(), v.clone())))
                .collect();
                out.rows.entry(id.to_owned()).or_default().push(fields);
            }
        }
        out
    }
    pub fn add_lists(&mut self, choices: &Choices) {
        for info in choices.sets.values().flat_map(|list| &list.items) {
            let fields = Fields::from([
                ("BeatportID".into(), info.id.clone()),
                ("Name".into(), info.title.clone()),
                ("Artist".into(), info.artist.clone()),
                ("ISRC".into(), info.isrc.clone()),
                ("TotalTime".into(), info.seconds.to_string()),
                ("AverageBpm".into(), info.bpm.to_string()),
            ]);
            let rows = self.rows.entry(info.id.clone()).or_default();
            if !rows.contains(&fields) {
                rows.push(fields);
            }
        }
    }
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct Pick {
    pub edit: Id,
    pub anchor: Id,
    pub reason: String,
    pub other_edits: bool,
    pub offset: i32,
    // Only a full comparison can supply a missing artist credit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credit: Option<String>,
}

impl Pick {
    pub fn original(edit: Id) -> Self {
        Self {
            edit,
            anchor: edit,
            reason: "number".into(),
            offset: 0,
            other_edits: false,
            credit: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum Evidence {
    ComparisonOnly,
    Details,
    Code,
    Number,
    Download,
}
impl Evidence {
    pub fn label(self) -> &'static str {
        match self {
            Self::ComparisonOnly => "audio",
            Self::Details => "details",
            Self::Code => "isrc",
            Self::Number | Self::Download => "number",
        }
    }
}

pub struct Candidate {
    pub path: PathBuf,
    pub edit: Option<Id>,
    pub evidence: Evidence,
}
#[derive(Default)]
pub struct Group {
    pub files: BTreeMap<String, Candidate>,
    // A conflicting number on an otherwise similar file disqualifies the
    // metadata-only shortcut. The user can still compare the copies.
    pub contested: bool,
}
pub struct Lookup<'a> {
    refs: &'a References,
    titles: HashMap<String, Vec<&'a str>>,
    assigned: HashSet<Id>,
    choices: &'a Choices,
    pub groups: BTreeMap<String, Group>,
}
pub fn hint(value: &str) -> String {
    words(value)
}
pub fn path_id(path: &Path) -> String {
    path_key(&path.to_string_lossy())
}

fn weak_agreement(a: &Fields, b: &Fields) -> bool {
    let Some((x, y)) = number(a, "TotalTime").zip(number(b, "TotalTime")) else {
        return false;
    };
    if x.min(y) < 3. || (x - y).abs() > 1.01 {
        return false;
    }
    if let Some((x, y)) = number(a, "AverageBpm").zip(number(b, "AverageBpm"))
        && x.min(y) > 30.
        && (x - y).abs() > 1.
    {
        return false;
    }
    // Do not silently combine titles with empty credits, mismatched
    // release information or an unqualified alternate artist.
    ["Album", "Label"]
        .iter()
        .all(|k| get(a, k).is_empty() || get(b, k).is_empty() || equal(a, b, k))
        && !credits(get(b, "Artist")).is_empty()
}
// A WAV named after the song may have no artist tag. Its name and duration
// only decide whether to compare it with an identified copy. It cannot serve
// as the reference or play on its own from an ambiguous provider row.
fn title_only(rows: &[Fields], fields: &Fields) -> bool {
    if !get(fields, "Artist").trim().is_empty()
        || !get(fields, "ISRC").trim().is_empty()
        || !get(fields, "BeatportTag").is_empty()
        || filename(Path::new(get(fields, "Location"))).is_some()
    {
        return false;
    }
    let mut with_credit = fields.clone();
    with_credit.insert("Artist".into(), get(&rows[0], "Artist").into());
    rows.iter()
        .all(|row| compatible(row, &with_credit) && weak_agreement(row, &with_credit))
}

fn evidence(
    rows: &[Fields],
    id: &str,
    fields: &Fields,
    provenance: Option<&str>,
) -> Option<Evidence> {
    if !rows.iter().all(|row| compatible(row, fields)) {
        return None;
    }
    let tag = number_id(get(fields, "BeatportTag"));
    let prefix = filename(Path::new(get(fields, "Location")));
    if [provenance, tag, prefix]
        .into_iter()
        .flatten()
        .any(|key| key != id)
    {
        return None;
    }
    if provenance == Some(id) && fields.contains_key("BeatportQuality") {
        return Some(Evidence::Download);
    }
    if tag.is_some() || prefix.is_some() {
        return Some(Evidence::Number);
    }
    if words(get(fields, "ISRC")).len() == 12 && rows.iter().any(|r| equal(r, fields, "ISRC")) {
        return Some(Evidence::Code);
    }
    rows.iter()
        .all(|r| weak_agreement(r, fields))
        .then_some(Evidence::Details)
}

impl<'a> Lookup<'a> {
    pub fn new(refs: &'a References, choices: &'a Choices) -> Self {
        let mut titles = HashMap::<String, Vec<&str>>::new();
        for (id, rows) in &refs.rows {
            for m in rows {
                let name = title(m);
                if name.is_empty() {
                    continue;
                }
                let ids = titles.entry(name).or_default();
                if ids.last().copied() != Some(id.as_str()) {
                    ids.push(id);
                }
            }
        }
        Self {
            refs,
            titles,
            choices,
            groups: Default::default(),
            assigned: choices.pinned.values().flatten().copied().collect(),
        }
    }

    pub fn add(&mut self, fields: &Fields, edit: Option<Id>) {
        if edit.is_some_and(|i| self.assigned.contains(&i)) {
            return;
        }
        let path = Path::new(get(fields, "Location"));
        if !snapshot::safe_audio(path) {
            return;
        }
        let provenance = edit
            .and_then(|e| self.choices.files.get(&e))
            .map(String::as_str);
        let tag = number_id(get(fields, "BeatportTag"));
        let prefix = filename(path);
        let marked = provenance.or(tag).or(prefix);
        let name = title(fields);
        let Some(ids) = self.titles.get(&name) else {
            return;
        };
        let mut options = Vec::new();
        for &id in ids {
            let rows = &self.refs.rows[id];
            if !rows.iter().all(|row| compatible(row, fields)) {
                if ids.len() == 1 && edit.is_some() && marked.is_none() && title_only(rows, fields)
                {
                    options.push((id, Evidence::ComparisonOnly));
                }
                continue;
            }
            if let Some(strength) = evidence(rows, id, fields, provenance) {
                options.push((id, strength));
            } else if marked.is_some() {
                self.groups.entry(id.into()).or_default().contested = true;
            }
        }
        if options.len() != 1 {
            for (id, _) in options {
                self.groups.entry(id.into()).or_default().contested = true;
            }
            return;
        }
        let (id, strength) = options[0];
        if self.choices.pinned.contains_key(id) {
            return;
        }
        let group = self.groups.entry(id.into()).or_default();
        let key = path_id(path);
        if group.files.len() >= 32 && !group.files.contains_key(&key) {
            group.contested = true;
            return;
        }
        if group
            .files
            .get(&key)
            .is_some_and(|old| old.edit.is_some() && edit.is_none())
        {
            return;
        }
        group.files.insert(
            key,
            Candidate {
                path: path.into(),
                edit,
                evidence: strength,
            },
        );
    }

    pub fn verified(&self, id: &str, file: &Entry) -> Option<Evidence> {
        if self.assigned.contains(&file.id) {
            return None;
        }
        let provenance = self.choices.files.get(&file.id).map(String::as_str);
        let rows = &self.refs.rows[id];
        let fields = local_fields(file);
        evidence(rows, id, &fields, provenance).or_else(|| {
            (provenance.is_none() && title_only(rows, &fields)).then_some(Evidence::ComparisonOnly)
        })
    }
}

// Prefer stereo and an actual lossless codec. The extension and file size
// alone cannot distinguish encrypted, transcoded or mislabeled containers.
pub fn quality(file: &Entry) -> (bool, bool, u32, u32) {
    let m = &file.meta;
    let codec = get(m, "AudioCodec");
    let stereo = number(m, "Channels").unwrap_or(0.) >= 2.;
    let lossless = codec.starts_with("pcm_") || matches!(codec, "flac" | "alac");
    let rate = number(m, "SampleRate").unwrap_or(0.).min(48_000.) as u32;
    let depth = if lossless {
        number(m, "BitsPerSample").unwrap_or(0.).min(24.)
    } else {
        number(m, "BitRate").unwrap_or(0.).min(512.)
    };
    (stereo, lossless, depth as u32, rate)
}
