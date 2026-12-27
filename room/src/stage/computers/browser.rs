//! One visit from the owner's page. The page supplies a single WebSocket.
//! A dropped connection needs fresh approval. No key is saved or returned.
use super::*;

pub struct Browser {
    pub endpoint: String,
    name: String,
    phase: Phase,
    cipher: Option<Cipher>,
    pending: usize,
}
enum Phase {
    Challenge([u8; 32], Exchange),
    Proof([u8; 32], Exchange),
    Exchange(Exchange),
    Greeting,
    Approval,
    Reading,
    Closed,
}

pub enum BrowserStep {
    /// Hand this encrypted packet to the WebSocket.
    Send(Vec<u8>),
    /// Compare this name on the desktop before granting access.
    Waiting(String),
    Ready,
    /// The normal length-prefixed computer message and any file bytes.
    Reply(Vec<u8>),
}
impl Browser {
    pub fn new(code: &str) -> Result<Self> {
        let bits = edge::read(code, CODE).context("Enter the six characters from your computer")?;
        let code = edge::spell(bits, CODE);
        let address = Address::browser(&code);
        Ok(Self {
            endpoint: edge::lookup(address.admission),
            name: format!("Browser {}", edge::spell(u128::from_be_bytes(random()), 4)),
            phase: Phase::Challenge(address.key, Exchange::new(&code)),
            cipher: None,
            pending: 0,
        })
    }
    pub fn receive(&mut self, packet: &[u8]) -> Result<BrowserStep> {
        use BrowserStep::*;
        let phase = std::mem::replace(&mut self.phase, Phase::Closed);

        if let Phase::Challenge(key, exchange) = phase {
            let challenge = packet.try_into().context("Invalid challenge")?;
            let mut cipher = Cipher::guest(key, challenge);
            let proof = random();
            let request = cipher.seal(&proof)?;
            self.phase = Phase::Proof(proof, exchange);
            self.cipher = Some(cipher);
            return Ok(Send(request.into_data().to_vec()));
        }
        let cipher = self.cipher.as_mut().context(INACTIVE)?;
        let plain = cipher
            .open(Message::Binary(packet.to_owned().into()))
            .context(INACTIVE)?;
        let (next, step) = match phase {
            Phase::Reading => {
                let (_, bytes) = split(&plain)?;
                ensure!(self.pending > 0 && bytes.len() <= BLOCK, "Unexpected reply");
                self.pending -= 1;
                (Phase::Reading, Reply(plain))
            }
            phase => Self::handshake(cipher, &self.name, phase, &plain)?,
        };
        self.phase = next;
        Ok(step)
    }

    fn handshake(
        cipher: &mut Cipher,
        name: &str,
        phase: Phase,
        plain: &[u8],
    ) -> Result<(Phase, BrowserStep)> {
        use BrowserStep::*;
        let send = |msg: Message| Send(msg.into_data().to_vec());
        Ok(match phase {
            Phase::Proof(proof, exchange) => {
                ensure!(plain == proof, INACTIVE);
                let packet = cipher.seal(&exchange.sent.to_bytes())?;
                (Phase::Exchange(exchange), send(packet))
            }
            Phase::Exchange(exchange) => {
                exchange.finish(cipher, plain, false)?;
                let hello = Hello {
                    wire: WIRE,
                    name: name.to_owned(),
                };
                (
                    Phase::Greeting,
                    send(cipher.seal(&serde_json::to_vec(&hello)?)?),
                )
            }
            Phase::Greeting => {
                WIRE.agree(serde_json::from_slice::<Hello>(plain)?.wire)?;
                (Phase::Approval, Waiting(name.to_owned()))
            }
            Phase::Approval => return Self::approval(name, plain),
            _ => bail!(INACTIVE),
        })
    }
    fn approval(name: &str, plain: &[u8]) -> Result<(Phase, BrowserStep)> {
        let (json, data) = split(plain)?;
        ensure!(data.is_empty(), "Invalid approval");
        Ok(match serde_json::from_slice(json)? {
            Pair::Wait => (Phase::Approval, BrowserStep::Waiting(name.to_owned())),
            Pair::Allowed => (Phase::Reading, BrowserStep::Ready),
            Pair::Refused => bail!("Your computer declined access"),
            _ => bail!("Invalid approval"),
        })
    }
    pub fn request(&mut self, json: &[u8]) -> Result<Vec<u8>> {
        ensure!(matches!(self.phase, Phase::Reading), "Waiting for approval");
        ensure!(
            self.pending < WINDOW && json.len() <= 1024,
            "Too many requests"
        );
        let msg = seal(self.cipher.as_mut().context(INACTIVE)?, json, &[])?;
        self.pending += 1;
        Ok(msg.into_data().to_vec())
    }
}
