use serde::{Deserialize, Serialize};

/// Custom colors have exactly six sRGB digits. Do not pass arbitrary style
/// strings from catalogs, imports or synced settings to the renderer.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Rgb(u32);

impl TryFrom<String> for Rgb {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        text.strip_prefix('#')
            .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|s| u32::from_str_radix(s, 16).ok())
            .map(Self)
            .ok_or("Use a color such as #78eade")
    }
}
impl From<Rgb> for String {
    fn from(color: Rgb) -> Self {
        format!("#{:06x}", color.0)
    }
}

#[cfg(test)]
mod tests {
    use crate::catalog::Ink;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn cue_colors_keep_named_presets_and_accept_six_digit_rgb() {
        for (raw, saved) in [
            ("mint", "mint"),
            ("#007FA2", "#007fa2"),
            ("#000000", "#000000"),
        ] {
            let ink = from_value::<Ink>(json!(raw)).unwrap();
            assert_eq!(to_value(ink).unwrap(), json!(saved));
        }
        for text in [
            "red ",
            "abcdef",
            "#123",
            "#+12345",
            "#fff;{}",
            "#abcdef00",
            "#aabbcg",
        ] {
            assert!(from_value::<Ink>(json!(text)).is_err());
        }
    }
}
