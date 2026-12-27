//! The library Worker has its own WASM instance. A single socket, no profile.
use super::*;
use anyhow::{Context, Result, bail};
use selecta_room::stage::computers::{Browser, BrowserStep};

thread_local! {
    static LINK: RefCell<Option<Browser>> = const { RefCell::new(None) };
}

fn step(link: &mut Option<Browser>, op: i32, input: &[u8]) -> Result<(i32, Vec<u8>)> {
    if op == 0 {
        let client = Browser::new(std::str::from_utf8(input)?)?;
        let route = client.endpoint.as_bytes().to_vec();
        *link = Some(client);
        return Ok((0, route));
    }
    let client = link.as_mut().context("This visit has ended")?;
    match op {
        1 => match client.receive(input)? {
            BrowserStep::Send(packet) => Ok((1, packet)),
            BrowserStep::Waiting(label) => Ok((2, label.into_bytes())),
            BrowserStep::Ready => Ok((3, Vec::new())),
            BrowserStep::Reply(packet) => Ok((4, packet)),
        },
        2 => Ok((1, client.request(input)?)),
        _ => bail!("Unknown request"),
    }
}

/// # Safety
/// The Worker passes an allocated slice for this call and frees it afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn computer(op: i32, ptr: *const u8, len: usize) -> i32 {
    // SAFETY: see the function contract.
    let input = unsafe { slice(ptr, len) };
    let (action, out) = LINK.with_borrow_mut(|link| {
        step(link, op, input).unwrap_or_else(|e| {
            *link = None;
            (-1, e.to_string().into_bytes())
        })
    });
    with(|s| text(s, out));
    action
}
