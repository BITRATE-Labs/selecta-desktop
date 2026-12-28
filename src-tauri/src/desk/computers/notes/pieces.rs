//! A playlist is still one journal operation. Only a pair that exchanged
//! complete-list cursors sends pieces. Dropping the connection loses the
//! unfinished bytes, never a row or a durable acknowledgement.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD_NO_PAD as B64};

const CHUNK: usize = 720 * 1024;
const BROKEN: &str = "Playlist transfer interrupted. Reconnect to try again.";

pub(in crate::desk::computers) fn cursor(peer: &str) -> String {
    // An older reader may already have acknowledged a skipped playlist.
    format!("lists:{peer}")
}

#[derive(Serialize, Deserialize)]
pub(super) struct Piece {
    offset: usize,
    total: usize,
    body: String,
}

struct Incoming {
    upto: Mark,
    bytes: Vec<u8>,
    total: usize,
}

struct Outgoing {
    upto: Mark,
    bytes: Vec<u8>,
    offset: usize,
}

#[derive(Default)]
pub(in crate::desk::computers) struct Exchange {
    sending: Option<Outgoing>,
    receiving: Option<Incoming>,
}

impl Piece {
    fn validate(&self, page: &Page) -> Result<()> {
        ensure!(
            page.full.as_ref().is_some_and(pages::valid_mark)
                && pages::valid_mark(&page.upto)
                && pages::valid_mark(&page.heard)
                && page.empty()
                && page.upto.0 > 0
                && self.total <= MAX_LIST
                && self.offset < self.total
                && self.body.len() <= CHUNK * 4 / 3,
            BROKEN
        );
        Ok(())
    }
}

impl Exchange {
    fn accept(&mut self, desk: &Desk, id: &str, name: &str, mut page: Page) -> Result<()> {
        page.bytes()?;
        let Some(part) = page.piece.take() else {
            ensure!(self.receiving.is_none(), BROKEN);
            return page.take(desk, id, name);
        };
        part.validate(&page)?;
        let data = B64.decode(&part.body)?;
        let mut buffer = self.receiving.take().unwrap_or_else(|| Incoming {
            upto: page.upto.clone(),
            bytes: Vec::new(),
            total: part.total,
        });
        ensure!(
            buffer.upto == page.upto
                && buffer.total == part.total
                && buffer.bytes.len() == part.offset
                && data.len() == (part.total - part.offset).min(CHUNK),
            BROKEN
        );
        buffer.bytes.extend_from_slice(&data);
        if buffer.bytes.len() < part.total {
            self.receiving = Some(buffer);
            return Ok(());
        }
        let list: lists::SentList = serde_json::from_slice(&buffer.bytes)?;
        ensure!(list.when.here == page.upto.0, BROKEN);
        page.lists.push(list);
        page.take(desk, id, name)
    }

    fn reply(&mut self, desk: &Desk, id: &str, heard: &Mark, full: bool) -> Result<Page> {
        let mut page = if self.sending.is_some() {
            ensure!(full, BROKEN);
            Page::first(desk, id)
        } else {
            let (next, large) = Page::build(desk, id, heard, full)?;
            if let Some(bytes) = large {
                self.sending = Some(Outgoing {
                    upto: next.upto.clone(),
                    bytes,
                    offset: 0,
                });
            }
            next
        };
        if let Some(buf) = self.sending.as_mut() {
            let total = buf.bytes.len();
            let end = (buf.offset + CHUNK).min(total);
            page.upto = buf.upto.clone();
            page.piece = Some(Piece {
                offset: buf.offset,
                total,
                body: B64.encode(&buf.bytes[buf.offset..end]),
            });
            buf.offset = end;
            if end == total {
                self.sending = None;
            }
        }
        Ok(page)
    }

    pub(super) fn turn(
        &mut self,
        desk: &Desk,
        id: &str,
        name: &str,
        page: Page,
    ) -> Result<(Page, bool)> {
        ensure!(desk.paired(id), REMOVED);
        let full = page.full.is_some();
        let heard = page.full.as_ref().unwrap_or(&page.heard).clone();
        let quiet = page.empty();
        self.accept(desk, id, name, page)?;
        let reply = self.reply(desk, id, &heard, full)?;
        let done = quiet && reply.empty() && reply.upto == heard;
        if done {
            desk.computers.sync.done(desk, id, &heard, full);
        }
        Ok((reply, done))
    }
}
