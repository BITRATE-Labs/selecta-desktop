use super::*;
use matching::{Candidate, Evidence, Group, Lookup, Pick, References, quality};
use recording::Signature;
use std::hash::{DefaultHasher, Hash, Hasher};
use worker::{Cache, Decisions};

struct Checked {
    file: Entry,
    strength: Evidence,
    stamp: String,
}

/// How long a finished matching stands for the same library. A drive that
/// came back changes nothing in the library itself.
const STANDS: Duration = Duration::from_secs(300);

fn digest(value: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}
/// The same sum in any order. These come from hash maps.
fn unordered<T: Hash>(items: impl IntoIterator<Item = T>) -> u64 {
    items
        .into_iter()
        .fold(0, |sum, item| sum.wrapping_add(digest(item)))
}

impl Pass<'_> {
    // Bring the exact selected file into the library. A read-only row in
    // the linked collection is only a hint until its bytes are available.
    fn checked(
        &self,
        lookup: &Lookup,
        id: &str,
        option: &Candidate,
        bp: &beatport::Choices,
        cache: &mut Cache,
    ) -> Result<Checked> {
        let path = &option.path;
        ensure!(
            available_file(path) && path.parent().is_some_and(directory),
            "Unavailable recording"
        );
        let stamp = exchange::stamp(path)?;
        let cached = option
            .edit
            .filter(|e| bp.stamps.get(e) == Some(&stamp))
            .and_then(|e| self.desk.lib.lookup(e).ok())
            .filter(|e| {
                e.path == *path
                    && e.meta.contains_key("AudioCodec")
                    && e.meta.contains_key("Channels")
            })
            .or_else(|| {
                cache
                    .verified
                    .get(path)
                    .filter(|(s, row)| s == &stamp && option.edit.is_none_or(|id| row.id == id))
                    .map(|(_, row)| row.clone())
            });
        let mut file = if let Some(e) = cached {
            e
        } else {
            let _guard = purchases::stable_reader(path)?;
            let current = self.cancellable();
            let mut entry = scan_while(path, &current)?;
            ensure!(
                option.edit.is_none_or(|e| e == entry.id),
                "The recording changed"
            );
            let frames = verified_frames_while(&entry, &current)?;
            if let Some(sec) = entry
                .meta
                .get("TotalTime")
                .and_then(|s| s.parse::<f64>().ok())
            {
                ensure!(
                    sec <= 0. || (frames as f64 / HZ - sec).abs() <= 1.,
                    "Incomplete recording"
                );
            } else {
                entry
                    .meta
                    .insert("TotalTime".into(), (frames as f64 / HZ).to_string());
            }
            cache
                .verified
                .insert(path.clone(), (stamp.clone(), entry.clone()));
            entry
        };
        if let Some(number) = beatport::file_id(&file) {
            beatport::name_from_file(&mut file, &number);
        }
        ensure!(exchange::stamp(path)? == stamp, "Recording changed");
        let strength = lookup
            .verified(id, &file)
            .context("Check recording details")?;
        Ok(Checked {
            file,
            strength,
            stamp,
        })
    }

    fn compare(
        &self,
        cache: &mut Cache,
        a: &Entry,
        b: &Entry,
        base: &mut Option<Signature>,
    ) -> Result<Option<i32>> {
        let key = format!("v1:{}:{}", a.id, b.id);
        if let Some(existing) = cache.pairs.get(&key) {
            return Ok(*existing);
        }
        let current = self.cancellable();
        if base.is_none() {
            *base = Some(Signature::read(a, &current)?);
        }
        let candidate = Signature::read(b, &current)?;
        let result = base.as_ref().unwrap().alignment(&candidate, &current)?;
        self.check()?;
        self.runtime().progress.lock().compared += 1;
        cache.pairs.insert(key, result);
        Ok(result)
    }

    fn select_recording(
        &self,
        lookup: &Lookup,
        id: &str,
        group: &Group,
        bp: &beatport::Choices,
        cache: &mut Cache,
    ) -> Result<Option<(Pick, Entry)>> {
        let prior = bp.automatic.get(id);
        // The normal source reader already handles a single numbered
        // Rekordbox row lazily. Do not bulk-decode a whole DJ collection.
        if group
            .files
            .values()
            .all(|c| c.evidence == Evidence::ComparisonOnly)
            || group.contested
            || (prior.is_none()
                && group.files.len() == 1
                && group
                    .files
                    .values()
                    .all(|p| p.edit.is_none() && p.evidence >= Evidence::Number))
        {
            return Ok(None);
        }
        let mut entries = vec![];
        let mut seen = HashSet::new();
        for option in group.files.values() {
            self.check()?;
            match self.checked(lookup, id, option, bp, cache) {
                Ok(e) => {
                    if seen.insert(e.file.id) {
                        entries.push(e);
                    }
                }
                Err(_) => {
                    self.check()?;
                    if option.evidence != Evidence::ComparisonOnly {
                        return Ok(None);
                    }
                }
            }
        }
        // A previously identified reference remains the comparison point.
        // An unavailable anchor cannot be replaced by another file on name alone.
        entries.sort_by_key(|e| {
            (
                prior.is_none_or(|p| p.anchor != e.file.id),
                std::cmp::Reverse(e.strength),
                // Preserve the first equally credible file as the reference.
                // Quality only affects the result after comparing the audio.
            )
        });
        let Some(anchor) = entries.first() else {
            return Ok(None);
        };
        if anchor.strength == Evidence::ComparisonOnly {
            return Ok(None);
        }
        if let Some(old) = prior
            && old.anchor != anchor.file.id
        {
            return Ok(None);
        }
        let mut best = anchor;
        let mut offset = 0;
        let mut verified = false;
        let mut conflict = false;
        let mut base = None;
        for other in entries.iter().skip(1) {
            let result = self.compare(cache, &anchor.file, &other.file, &mut base);
            self.check()?;
            if let Ok(Some(shift)) = result {
                verified = true;
                if !bp.original_only && quality(&other.file) > quality(&best.file) {
                    best = other;
                    offset = shift;
                }
            } else {
                // A catalog number or recording code can disambiguate a
                // differently named export. Two equally plausible edits cannot.
                if anchor.strength <= other.strength {
                    return Ok(None);
                }
                conflict = true;
            }
        }
        if entries
            .iter()
            .any(|v| exchange::stamp(&v.file.path).ok().as_ref() != Some(&v.stamp))
        {
            return Ok(None);
        }
        let reason = if verified && !bp.original_only {
            "audio"
        } else {
            best.strength.label()
        };
        let pick = Pick {
            edit: best.file.id,
            anchor: anchor.file.id,
            reason: reason.into(),
            other_edits: conflict,
            offset,
            credit: (anchor.file.id != best.file.id
                && (best.strength == Evidence::ComparisonOnly
                    || prior.is_some_and(|p| p.edit == best.file.id && p.credit.is_some())))
            .then(|| anchor.file.artist.clone()),
        };
        Ok(Some((pick, best.file.clone())))
    }

    pub(super) fn decide(&self, cache: &mut Cache, focused_only: bool) -> Result<()> {
        let desk = self.desk;
        let mut generation = desk.generation.load(Ordering::Acquire);
        let native = desk.native.state.lock().clone();
        let (bp, mut refs) = {
            let data = desk.data.lock();
            let cat = &data.catalog;
            let refs = if let Some(edition) = &native {
                edition.references.clone()
            } else if let Some(xml) = cat.linked.as_ref().filter(|r| !r.native) {
                References::from_items(&xml.items)
            } else {
                References::default()
            };
            (cat.beatport.clone(), refs)
        };
        refs.add_lists(&bp);
        if refs.is_empty() {
            return Ok(());
        }
        let rt = self.runtime();
        let files = desk.lib.list();
        // Most library changes do not touch a recording: a playlist edit, a
        // play, a finished upload. Matching everything again costs seconds.
        let inputs = digest((
            self.epoch,
            native.as_ref().map(Arc::as_ptr),
            &refs,
            unordered(files.iter().map(|f| (f.id, beatport::local_fields(f)))),
            (
                &bp.automatic,
                &bp.pinned,
                unordered(&bp.review),
                unordered(&bp.unavailable),
                unordered(&bp.stamps),
                bp.original_only,
            ),
        ));
        if cache
            .matched
            .is_some_and(|(prior, at)| prior == inputs && at.elapsed() < STANDS)
        {
            return Ok(());
        }
        rt.phase("comparing");
        let mut lookup = Lookup::new(&refs, &bp);
        if let Some(edition) = &native {
            for (n, row) in edition.index.items.values().enumerate() {
                if n.is_multiple_of(256) {
                    self.check()?;
                }
                // A projected file already has an exact library entry below.
                // Its former path can still be in the last snapshot when a
                // duplicate replaces an unplugged drive.
                if row.issue.is_empty() && !row.fields.contains_key("BeatportEdit") {
                    lookup.add(&row.fields, None);
                }
            }
        }
        for (n, file) in files.iter().enumerate() {
            if n.is_multiple_of(256) {
                self.check()?;
            }
            if !bp.unavailable.contains(&file.id) {
                lookup.add(&beatport::local_fields(file), Some(file.id));
            }
        }
        let mut choices = Decisions {
            automatic: bp.automatic.clone(),
            review: bp.review.clone(),
        };
        let mut dirty = false;
        let mut last = Instant::now();
        let mut rows = vec![];
        let mut pending = lookup.groups.iter().collect::<Vec<_>>();
        let mut priority = None;
        while !pending.is_empty() {
            let focus = rt.focus.lock().clone();
            if priority.as_ref() != Some(&focus) {
                pending.sort_by_cached_key(|(id, _)| std::cmp::Reverse(focus.provider(id)));
                priority = Some(focus.clone());
            }
            let (id, group) = pending.pop().unwrap();
            if focused_only && focus.provider(id) == usize::MAX {
                break;
            }
            if bp.pinned.contains_key(id) {
                continue;
            }
            let result = self.select_recording(&lookup, id, group, &bp, cache)?;
            match result {
                Some((pick, entry)) => {
                    dirty |= choices.review.remove(id);
                    if choices.automatic.get(id) != Some(&pick)
                        || desk.lib.lookup(pick.edit).is_err()
                    {
                        rows.push(entry);
                        choices.automatic.insert(id.clone(), pick);
                        dirty = true;
                    }
                }
                None => {
                    // Keep an offline identity blocked until that exact file
                    // returns. A changed file must not inherit the prior choice.
                    let known = choices.automatic.get(id);
                    // A weak suggestion beside a different catalog number
                    // stays in Possible copies. It has no ID fallback to
                    // block. A real conflict with a previous match, a code
                    // or multiple candidates must ask for a decision.
                    let unresolved = group.files.len() > 1
                        || (group.contested
                            && (known.is_some()
                                || group.files.values().any(|c| c.evidence >= Evidence::Code)));
                    if unresolved && known.is_none_or(|old| !bp.unavailable.contains(&old.edit)) {
                        dirty |= choices.review.insert(id.clone());
                    } else if known.is_none_or(|old| bp.unavailable.contains(&old.edit)) {
                        dirty |= choices.review.remove(id);
                    }
                }
            }
            // Make the selected track available without waiting for every
            // comparison in a large collection. An intervening edit restarts
            // the pass instead of being overwritten by a later batch.
            if dirty
                && !focused_only
                && !pending.is_empty()
                && (focus.provider(id) == 0 || last.elapsed() >= Duration::from_secs(12))
            {
                self.commit(
                    std::mem::take(&mut rows),
                    Some(choices.clone()),
                    None,
                    Some(generation),
                )?;
                generation += 1;
                cache.rebind = true;
                if desk.data.lock().catalog.linked.is_some() {
                    generation += 1;
                }
                self.rebind(cache)?;
                if desk.generation.load(Ordering::Acquire) != generation {
                    return Ok(());
                }
                dirty = false;
                last = Instant::now();
            }
        }
        if dirty {
            self.commit(rows, Some(choices), None, Some(generation))?;
            cache.rebind = true;
        } else if !focused_only {
            cache.matched = Some((inputs, Instant::now()));
        }
        Ok(())
    }
}
