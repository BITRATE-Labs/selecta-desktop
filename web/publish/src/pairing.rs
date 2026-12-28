use crate::Result;
use rand::Rng;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

const EXPIRES: Duration = Duration::from_secs(300);
const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DENIED: &str = "Pairing failed. Open Selecta Publisher for a fresh code.";

#[derive(Default)]
pub struct Pairing(Mutex<Slot>);

#[derive(Default)]
enum Slot {
    #[default]
    Empty,
    Waiting {
        code: Zeroizing<String>,
        issued: Instant,
        remaining: u8,
    },
    Active,
}

pub struct Lease<'a> {
    pairing: &'a Pairing,
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.pairing.0.lock() {
            *slot = Slot::Empty;
        }
    }
}

impl Pairing {
    pub fn page(&self, now: Instant) -> Result<Zeroizing<String>> {
        let mut slot = self.0.lock().map_err(|_| DENIED)?;
        let mut page = Zeroizing::new(String::from(
            "<!doctype html><html lang=en><meta charset=utf-8>\
            <meta name=viewport content='width=device-width,initial-scale=1'>\
            <link rel=stylesheet href=/pairing.css>\
            <title>Selecta Publisher</title><main><h1>Selecta Publisher</h1>",
        ));
        if matches!(*slot, Slot::Active) {
            page.push_str("<p>Paired. Disconnect in Selecta before pairing another tab.</p>");
        } else {
            if !matches!(*slot, Slot::Waiting { issued, .. } if now.duration_since(issued) < EXPIRES)
            {
                let mut rng = rand::thread_rng();
                let code = (0..12)
                    .map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char)
                    .collect();
                *slot = Slot::Waiting {
                    code: Zeroizing::new(code),
                    issued: now,
                    remaining: 5,
                };
            }
            let Slot::Waiting { code, .. } = &*slot else {
                return Err(DENIED);
            };
            page.push_str("<p>Enter this code in Selecta to pair this browser.</p><h2><code>");
            page.push_str(code);
            page.push_str("</code></h2><p>Use it once within five minutes. Keep the code private and close this tab after pairing.</p>");
        }
        page.push_str("</main></html>");
        Ok(page)
    }

    pub fn claim(&self, candidate: &str, now: Instant) -> Result<Lease<'_>> {
        let mut slot = self.0.lock().map_err(|_| DENIED)?;
        let Slot::Waiting {
            code,
            issued,
            remaining,
        } = &mut *slot
        else {
            return Err(DENIED);
        };
        if now.duration_since(*issued) >= EXPIRES {
            *slot = Slot::Empty;
            return Err(DENIED);
        }
        if !bool::from(code.as_bytes().ct_eq(candidate.as_bytes())) {
            *remaining -= 1;
            if *remaining == 0 {
                *slot = Slot::Empty;
            }
            return Err(DENIED);
        }
        *slot = Slot::Active;
        Ok(Lease { pairing: self })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_exhausted_and_consumed_codes_never_reopen_a_session() {
        let pairing = Pairing::default();
        let now = Instant::now();
        let get = |at| {
            let page = pairing.page(at).unwrap();
            page.split_once("<code>").unwrap().1[..12].to_owned()
        };
        let code = get(now);
        assert!(pairing.claim(&code, now + EXPIRES).is_err());
        let code = get(now);
        for _ in 0..5 {
            assert!(pairing.claim("invalid", now).is_err());
        }
        assert!(pairing.claim(&code, now).is_err());
        let code = get(now);
        let lease = pairing.claim(&code, now).unwrap();
        assert!(!pairing.page(now).unwrap().contains("<code>"));
        assert!(pairing.claim(&code, now).is_err());
        drop(lease);
        assert!(pairing.claim(&code, now).is_err());
        assert!(pairing.claim(&get(now), now).is_ok());
    }
}
