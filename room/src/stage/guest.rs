//! The guest side of one pair of room sockets for a caller that owns the
//! sockets, such as a web page: the desktop guest's challenge, echo, version
//! check and Hello, then sealed frames both ways. Nothing here does I/O.
use super::*;
use crate::link::Cipher;
use socket::{Hello, Unsqueeze};

pub const CONTROL: usize = 0;
pub const AUDIO: usize = 1;

enum Lane {
    Challenge,
    Echo(Cipher, [u8; 32], f64),
    Version(Cipher),
    Open(Cipher),
}

pub(super) struct Guest {
    pub pair: u64,
    lanes: [Lane; 2],
    pub peers: [Option<Build>; 2],
    /// Sealed frames to send, tagged with their lane.
    pub out: VecDeque<(usize, Vec<u8>)>,
    sent: [f64; 2],
    heard: [f64; 2],
    squeeze: Unsqueeze,
    pub handshake_ms: u64,
}

impl Guest {
    pub fn new(now: f64) -> Self {
        Self {
            pair: u64::from_le_bytes(random()),
            lanes: [Lane::Challenge, Lane::Challenge],
            peers: [None, None],
            out: VecDeque::new(),
            sent: [now; 2],
            heard: [now; 2],
            squeeze: Unsqueeze::default(),
            handshake_ms: 0,
        }
    }

    pub fn open(&self, lane: usize) -> bool {
        matches!(self.lanes[lane], Lane::Open(_))
    }

    pub fn seal(&mut self, lane: usize, plain: &[u8], now: f64) -> Result<()> {
        let (Lane::Echo(c, ..) | Lane::Version(c) | Lane::Open(c)) = &mut self.lanes[lane] else {
            bail!("Lane is not open")
        };
        let data = c.seal(plain)?.into_data().to_vec();
        self.out.push_back((lane, data));
        self.sent[lane] = now;
        Ok(())
    }

    /// One binary WebSocket message. Returns what an open lane carried, or
    /// None for a handshake step or a keepalive. `hello` is sent with the
    /// lane's `bulk` set once the clock's version is accepted.
    pub fn receive(
        &mut self,
        lane: usize,
        packet: &[u8],
        now: f64,
        key: [u8; 32],
        hello: &Hello,
    ) -> Result<Option<Vec<u8>>> {
        ensure!(lane < 2, "Unknown lane");
        self.heard[lane] = now;
        let message = || tungstenite::Message::Binary(packet.to_vec().into());
        match std::mem::replace(&mut self.lanes[lane], Lane::Challenge) {
            Lane::Challenge => {
                let challenge: [u8; 32] = packet.try_into().context("Invalid challenge")?;
                let mut c = Cipher::guest(key, challenge);
                let nonce = random::<32>();
                let data = c.seal(&nonce)?.into_data().to_vec();
                self.out.push_back((lane, data));
                self.lanes[lane] = Lane::Echo(c, nonce, now);
            }
            Lane::Echo(mut c, nonce, since) => {
                ensure!(c.open(message())? == nonce, "Host authentication failed");
                self.handshake_ms = (now - since).max(0.) as u64;
                self.lanes[lane] = Lane::Version(c);
                self.seal(lane, &serde_json::to_vec(&Build::default())?, now)?;
            }
            Lane::Version(mut c) => {
                let other: Build =
                    serde_json::from_slice(&c.open(message())?).map_err(|_| Mismatch::Invalid)?;
                Build::default().check(&other, false)?;
                self.lanes[lane] = Lane::Open(c);
                let hello = Hello {
                    bulk: lane == AUDIO,
                    pair: self.pair,
                    ..hello.clone()
                };
                self.seal(lane, &serde_json::to_vec(&hello)?, now)?;
                self.peers[lane] = Some(other);
                if let [Some(a), Some(b)] = &self.peers {
                    ensure!(a == b, "The clock changed while joining. Try again.");
                }
            }
            Lane::Open(mut c) => {
                let bytes = c.open(message())?;
                self.lanes[lane] = Lane::Open(c);
                if !bytes.is_empty() {
                    return Ok(Some(if lane == CONTROL {
                        self.squeeze.unpack(bytes)?
                    } else {
                        bytes
                    }));
                }
            }
        }
        Ok(None)
    }

    /// Keepalives both ways: an empty frame after 450 ms of quiet, and an
    /// error after three seconds without hearing from the clock.
    pub fn keepalive(&mut self, now: f64) -> Result<()> {
        for lane in [CONTROL, AUDIO] {
            if self.open(lane) {
                if now - self.sent[lane] >= 450. {
                    self.seal(lane, &[], now)?;
                }
                ensure!(now - self.heard[lane] < 3000., "Room connection lost");
            }
        }
        Ok(())
    }
}
