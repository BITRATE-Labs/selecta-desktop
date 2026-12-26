//! Read the subset of TSAF used by djay's modern library records.
//! Format references: github.com/chrisle/djay-connect/blob/main/docs/FORMAT.md
//! and github.com/openwave-studio/opendj/tree/main/crates/plugins/src/djay.
use super::*;

pub enum Value<'a> {
    Text(&'a str),
    Number(f64),
    Object(HashMap<&'a str, Self>),
    Array(Vec<Self>),
    Other,
}

impl<'a> Value<'a> {
    pub fn field(&self, name: &str) -> &Self {
        match self {
            Self::Object(fields) => fields.get(name).unwrap_or(&Self::Other),
            _ => &Self::Other,
        }
    }
    pub fn text(&self) -> Option<&'a str> {
        match self {
            Self::Text(s) if !s.is_empty() => Some(s),
            _ => None,
        }
    }
    pub fn number(&self) -> Option<f64> {
        match self {
            Self::Number(n) if n.is_finite() => Some(*n),
            _ => None,
        }
    }
    pub fn entries(&self) -> &[Self] {
        match self {
            Self::Array(a) => a,
            Self::Other => &[],
            _ => std::slice::from_ref(self),
        }
    }
}

struct Archive<'a> {
    data: &'a [u8],
    offset: usize,
    strings: Vec<&'a str>,
    remaining: usize,
}

pub fn parse(data: &[u8]) -> Result<Value<'_>> {
    ensure!(data.starts_with(b"TSAF"), "Unsupported djay archive");
    let mut archive = Archive {
        data,
        offset: 20,
        strings: Vec::new(),
        remaining: 250_000,
    };
    let value = archive.value(0)?;
    ensure!(matches!(value, Value::Object(_)), "Expected a djay object");
    Ok(value)
}

impl<'a> Archive<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let bytes = self
            .data
            .get(self.offset..self.offset + n)
            .context("Truncated djay record")?;
        self.offset += n;
        Ok(bytes)
    }

    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.offset = self.offset.next_multiple_of(N);
        Ok(self.take(N)?.try_into()?)
    }

    fn string(&mut self) -> Result<&'a str> {
        match self.take(1)?[0] {
            8 => {
                let n = self.data[self.offset..]
                    .iter()
                    .position(|b| *b == 0)
                    .context("Incomplete djay string")?;
                ensure!(n <= 65536, "Oversized djay string");
                let s = std::str::from_utf8(&self.take(n + 1)?[..n])?;
                self.strings.push(s);
                Ok(s)
            }
            5 => {
                let index = self.take(1)?[0] as usize;
                self.strings
                    .get(index)
                    .copied()
                    .context("Invalid djay string reference")
            }
            _ => bail!("Expected a djay string"),
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value<'a>> {
        ensure!(
            depth < 32 && self.remaining > 0,
            "Too many nested djay values"
        );
        self.remaining -= 1;
        let tag = self.take(1)?[0];
        let n = match tag {
            0x2b => {
                self.string()?; // class
                let mut fields = HashMap::new();
                while self.data.get(self.offset) != Some(&0) {
                    let value = self.value(depth + 1)?;
                    // TSAF writes the field name after its value. Some fields are anonymous.
                    if matches!(self.data.get(self.offset), Some(5 | 8)) {
                        fields.insert(self.string()?, value);
                    }
                }
                self.offset += 1;
                return Ok(Value::Object(fields));
            }
            0x0a..=0x0c | 0x19 | 0x1a => {
                let count = u32::from_le_bytes(self.fixed()?) as usize;
                ensure!(
                    count <= self.remaining && count <= self.data.len() - self.offset,
                    "Invalid djay array length"
                );
                let mut entries = Vec::new();
                for _ in 0..count {
                    entries.push(self.value(depth + 1)?);
                }
                return Ok(Value::Array(entries));
            }
            5 | 8 => {
                self.offset -= 1;
                return Ok(Value::Text(self.string()?));
            }
            0x21 => {
                let url = self.string()?;
                ensure!(self.take(1)? == [0], "Invalid djay URL");
                return Ok(Value::Text(url));
            }
            0x02 => {
                self.take(1)?;
                return Ok(Value::Other);
            }
            0x15 => {
                let len = u32::from_le_bytes(self.fixed()?) as usize;
                self.take(len)?;
                self.offset = self.offset.next_multiple_of(4);
                return Ok(Value::Other);
            }
            0x0d | 0x2d => 1.,
            0x0e | 0x2e => 0.,
            0x0f => self.take(1)?[0] as f64,
            0x10 => u16::from_le_bytes(self.fixed()?) as f64,
            0x11 => u32::from_le_bytes(self.fixed()?) as f64,
            0x12 => i64::from_le_bytes(self.fixed()?) as f64,
            0x13 => f32::from_le_bytes(self.fixed()?) as f64,
            0x14 | 0x30 => f64::from_le_bytes(self.fixed()?),
            _ => bail!("Unsupported djay field type"),
        };
        Ok(Value::Number(n))
    }
}
