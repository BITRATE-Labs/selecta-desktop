//! The private, portable part of a track. Positions use the engine's source
//! frames. A filename, a tag or a note is never part of this document.
use super::*;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Preparation {
    version: u8,
    marks: Marks,
    has_grid: bool,
    tagged: bool,
    pinned: BTreeSet<Field>,
    cues: Vec<Cue>,
    hidden: BTreeSet<String>,
    styles: Vec<Style>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    phrases: Option<Vec<PhraseOverride>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    primary_drop: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    phrase_anchor: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Style {
    key: String,
    art: CueStyle,
}

/// The account refuses a whole track over a field it doesn't know. The flag's
/// side and the line's weight stay on this device until it stores them.
fn known(art: CueStyle) -> CueStyle {
    CueStyle::new(art.ink, art.icon)
}

const TIMING: [Field; 3] = [Field::Grid, Field::Cue, Field::Drop];

impl Preparation {
    pub fn capture(entry: &Entry, edits: Option<&Edits>) -> Self {
        let empty = Edits::default();
        let edits = edits.unwrap_or(&empty);
        let mut styles: Vec<_> = edits
            .styles
            .iter()
            .map(|(key, &art)| Style {
                key: key.clone(),
                art: known(art),
            })
            .collect();
        styles.sort_unstable_by(|a, b| a.key.cmp(&b.key));
        Self {
            version: 1,
            marks: entry.marks,
            has_grid: entry.has_grid,
            tagged: entry.tagged,
            pinned: TIMING.into_iter().filter(|f| edits.keeps(*f)).collect(),
            cues: edits
                .cues
                .iter()
                .cloned()
                .map(|cue| Cue {
                    art: cue.art.map(known),
                    ..cue
                })
                .collect(),
            hidden: edits.hidden.clone(),
            styles,
            phrases: edits.phrases.clone(),
            primary_drop: edits.primary_drop,
            phrase_anchor: edits.phrase_anchor,
        }
    }
    pub fn validate(&self, length: u64) -> Result<()> {
        ensure!(
            self.version == 1 && self.pinned.iter().all(|f| TIMING.contains(f)),
            "Unsupported track preparation"
        );
        self.marks.validate(length as usize)?;
        let mut keys = std::collections::HashSet::new();
        for cue in &self.cues {
            ensure!(
                !cue.key.is_empty()
                    && keys.insert(&cue.key)
                    && cue.at < length
                    && cue.end.is_none_or(|end| end > cue.at && end <= length)
                    && cue.slot.is_none_or(|slot| slot < 16),
                "Invalid saved cue"
            );
        }
        for edit in self.phrases.iter().flatten() {
            edit.validate(length)?;
        }
        for position in [self.primary_drop, self.phrase_anchor]
            .into_iter()
            .flatten()
        {
            ensure!(position < length, "Invalid saved phrase");
        }
        Ok(())
    }
    pub fn apply(self, entry: &mut Entry, edits: &mut Edits, length: u64) -> Result<()> {
        self.validate(length)?;
        // Expand old all-field pins before replacing only the timing choices.
        let metadata = [Field::Title, Field::Artist, Field::Key]
            .into_iter()
            .filter(|f| edits.keeps(*f));
        edits.pinned = metadata.chain(self.pinned).collect();
        edits.manual = !edits.pinned.is_empty();
        entry.marks = self.marks;
        entry.has_grid = self.has_grid;
        entry.tagged = self.tagged;
        edits.cues = self.cues;
        edits.hidden = self.hidden;
        edits.styles = self.styles.into_iter().map(|s| (s.key, s.art)).collect();
        edits.phrases = self.phrases;
        edits.primary_drop = self.primary_drop;
        edits.phrase_anchor = self.phrase_anchor;
        Ok(())
    }
}
