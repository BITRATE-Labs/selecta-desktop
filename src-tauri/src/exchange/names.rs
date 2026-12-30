//! Read a title or an artist the way `src/recording-match.ts` and the website
//! do. All three pass Tests/recording-cases.json.
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use std::collections::BTreeSet;

fn plain(text: &str) -> String {
    let bare: String = DecomposingNormalizerBorrowed::new_nfd()
        .normalize_iter(text.chars())
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect();
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(&bare)
        .to_lowercase()
}

pub fn words(text: &str) -> String {
    plain(text)
        .replace('&', "and")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Whether `text` starts with one of `names` as a whole word.
fn leads(text: &str, names: &[&str]) -> bool {
    names.iter().any(|name| {
        text.strip_prefix(name)
            .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
    })
}
const GUEST: [&str; 3] = ["feat", "ft", "featuring"];

/// The bracketed part at the start of `text`, with its brackets.
fn bracket(text: &str) -> Option<&str> {
    text.starts_with(['(', '['])
        .then(|| text.find([')', ']']))?
        .map(|end| &text[..=end])
}

/// Drop "(feat. Someone)" and "feat. Someone", and a bracket said twice.
fn title(text: &str) -> String {
    let mut out = String::new();
    let mut last = "";
    let mut rest = text;
    while let Some(next) = rest.chars().next() {
        if let Some(part) = bracket(rest) {
            rest = &rest[part.len()..];
            if leads(part[1..].trim_start(), &GUEST) {
                out.push(' ');
            } else if part != last {
                out.push_str(part);
                last = part;
            }
            continue;
        }
        if leads(rest, &GUEST) && out.chars().next_back().is_none_or(char::is_whitespace) {
            let end = rest
                .char_indices()
                .find(|(at, c)| {
                    matches!(c, '(' | '[')
                        || (c.is_whitespace()
                            && rest[at + c.len_utf8()..].starts_with(['-', '–'])
                            && rest[at + c.len_utf8()..]
                                .chars()
                                .nth(1)
                                .is_some_and(char::is_whitespace))
                })
                .map_or(rest.len(), |(at, _)| at);
            rest = &rest[end..];
            continue;
        }
        if !next.is_whitespace() {
            last = "";
        }
        out.push(next);
        rest = &rest[next.len_utf8()..];
    }
    out
}

fn placeholder(key: &str) -> bool {
    matches!(
        key,
        "unknown" | "unknowntitle" | "untitled" | "streamingtrack"
    ) || ["track", "rekordboxtrack"].iter().any(|name| {
        key.strip_prefix(name)
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    })
}

/// The title with its version. "Original Mix" is the only version left out.
pub fn title_key(name: &str, mix: &str) -> String {
    let mut key = words(&title(&plain(name)));
    let version = words(&title(&plain(mix)));
    if !key.ends_with(&version) {
        key.push_str(&version);
    }
    let key = key.strip_suffix("originalmix").unwrap_or(&key);
    if placeholder(key) {
        return String::new();
    }
    key.to_owned()
}

/// Each credited name, without a store's "(UK)" or "(2)" after it.
pub fn artist_keys(artist: &str) -> BTreeSet<String> {
    let mut text = String::new();
    for word in plain(artist).split_whitespace() {
        let store = word.trim_end_matches([',', ';']);
        let code = store.strip_prefix('(').and_then(|s| s.strip_suffix(')'));
        if !text.is_empty()
            && code.is_some_and(|s| {
                (2..=3).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase())
                    || !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
            })
        {
            text.push_str(&word[store.len()..]);
            continue;
        }
        let joins = ["feat", "ft", "featuring", "vs", "x", "and"]
            .contains(&word.strip_suffix('.').unwrap_or(word));
        // A joining word stands between two names.
        text.push_str(if joins && !text.is_empty() { "," } else { " " });
        if !joins || text == " " {
            text.push_str(word);
        }
    }
    text.split([',', ';', '&', '+', '/'])
        .map(words)
        .filter(|name| {
            !name.is_empty()
                && !["unknown", "various"].iter().any(|none| {
                    name.strip_prefix(none)
                        .is_some_and(|rest| matches!(rest, "" | "artist" | "artists"))
                })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_read_the_same_way_on_every_side() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../Tests/recording-cases.json")).unwrap();
        let text = |v: &serde_json::Value| v.as_str().unwrap().to_owned();
        for case in cases["titles"].as_array().unwrap() {
            let (name, mix) = (text(&case[0]), text(&case[1]));
            assert_eq!(title_key(&name, &mix), text(&case[2]), "{name} / {mix}");
        }
        for case in cases["artists"].as_array().unwrap() {
            let keys: Vec<_> = artist_keys(&text(&case[0])).into_iter().collect();
            let expected: Vec<_> = case[1].as_array().unwrap().iter().map(text).collect();
            assert_eq!(keys, expected, "{}", case[0]);
        }
    }
}
