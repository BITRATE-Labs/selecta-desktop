use anyhow::{Context, Result, ensure};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use rand::{RngCore, rngs::OsRng};
use selecta_engine::{Actor, Id};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};
use zeroize::Zeroizing;

const KEY_FILE: &str = "room-device.key";
const STORAGE_CONTEXT: &str = "selecta-desktop/room-device/v1";
const DOMAIN: &[u8] = b"selecta-desktop/room-peer-proof/v1\0";

pub(super) struct Identity(SigningKey);

impl Identity {
    pub(super) fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root)?;
        let path = root.join(KEY_FILE);
        if !path.try_exists()? {
            let mut seed = Zeroizing::new([0u8; 32]);
            OsRng.try_fill_bytes(&mut *seed)?;
            let sealed = crate::protected::dpapi(&*seed, STORAGE_CONTEXT, true)?;
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            temp.write_all(&sealed)?;
            temp.as_file().sync_all()?;
            // Concurrent opens must all use the first key successfully installed.
            if let Err(err) = temp.persist_noclobber(&path)
                && err.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(err.error.into());
            }
        }
        ensure!(
            path.metadata()?.len() <= 32768,
            "Invalid room device key file"
        );
        let seed = crate::protected::dpapi(&fs::read(path)?, STORAGE_CONTEXT, false)?;
        Ok(Self(SigningKey::from_bytes(seed.as_slice().try_into()?)))
    }

    pub(super) fn public(&self) -> String {
        hex::encode(self.0.verifying_key().as_bytes())
    }

    /// This app to a room it asks to play in. See `selecta_room::stage::ask_as`.
    pub(super) fn asker(&self) -> [u8; 32] {
        Sha256::new()
            .chain_update(b"selecta-desktop/asker/v1\0")
            .chain_update(self.0.as_bytes())
            .finalize()
            .into()
    }

    /// What other DJs know a linked row by that nobody has read. It is the same
    /// in every room, so a playlist can keep it, and tells nothing of the row.
    pub(super) fn row(&self, key: &str) -> Id {
        let hash = Sha256::new()
            .chain_update(b"selecta-desktop/unread-row/v1\0")
            .chain_update(self.0.as_bytes())
            .chain_update(key);
        Id(hash.finalize().into())
    }

    pub(super) fn sign(
        &self,
        challenge: &str,
        verifier: &str,
        signer_role: Actor,
        verifier_role: Actor,
    ) -> Result<String> {
        let message = message(
            &self.0.verifying_key(),
            challenge,
            verifier,
            signer_role,
            verifier_role,
        )
        .context("Invalid room challenge or peer")?;
        Ok(hex::encode(self.0.sign(&message).to_bytes()))
    }
}

pub(super) fn challenge() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}

fn decode<const N: usize>(value: &str) -> Option<[u8; N]> {
    if value.len() != N * 2 || value.bytes().any(|b| b.is_ascii_uppercase()) {
        return None;
    }
    let mut bytes = [0; N];
    hex::decode_to_slice(value, &mut bytes).ok()?;
    Some(bytes)
}

fn message(
    signer: &VerifyingKey,
    challenge: &str,
    verifier: &str,
    signer_role: Actor,
    verifier_role: Actor,
) -> Option<Vec<u8>> {
    let peer = VerifyingKey::from_bytes(&decode(verifier)?).ok()?;
    if peer == *signer || peer.is_weak() || !signer_role.shared() || !verifier_role.shared() {
        return None;
    }
    let roles = format!(
        "{}\0{}",
        String::from(signer_role),
        String::from(verifier_role)
    );
    Some(
        [
            DOMAIN,
            &decode::<32>(challenge)?,
            signer.as_bytes(),
            peer.as_bytes(),
            roles.as_bytes(),
        ]
        .concat(),
    )
}

pub(super) fn verify(
    public: &str,
    challenge: &str,
    signature: &str,
    verifier: &str,
    signer_role: Actor,
    verifier_role: Actor,
) -> bool {
    let (Some(key), Some(proof)) = (
        decode(public).and_then(|bytes| VerifyingKey::from_bytes(&bytes).ok()),
        decode(signature),
    ) else {
        return false;
    };
    message(&key, challenge, verifier, signer_role, verifier_role).is_some_and(|message| {
        key.verify_strict(&message, &Signature::from_bytes(&proof))
            .is_ok()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proof_is_bound_to_the_peer_challenge_and_device() {
        let device = Identity(SigningKey::from_bytes(&[7; 32]));
        let other = Identity(SigningKey::from_bytes(&[8; 32]));
        let nonce = challenge();
        let signer = device.public();
        let verifier = other.public();
        let host = Actor::Host;
        let dj = Actor::Dj(2);
        let proof = device.sign(&nonce, &verifier, host, dj).unwrap();
        assert!(verify(&signer, &nonce, &proof, &verifier, host, dj));
        assert!(!verify(&signer, &nonce, &proof, &verifier, dj, host));
        assert!(!verify(
            &signer,
            &nonce,
            &proof,
            &verifier,
            host,
            Actor::Dj(3)
        ));
        let stranger = Identity(SigningKey::from_bytes(&[9; 32])).public();
        assert!(!verify(&signer, &nonce, &proof, &stranger, host, dj));
        assert!(!verify(&stranger, &nonce, &proof, &verifier, host, dj));
        assert!(!verify(&signer, &challenge(), &proof, &verifier, host, dj));
        assert!(!verify(
            &signer.to_uppercase(),
            &nonce,
            &proof,
            &verifier,
            host,
            dj
        ));
        assert!(!verify(&signer, &nonce, "invalid", &verifier, host, dj));
        assert!(
            device
                .sign("arbitrary message", &verifier, host, dj)
                .is_err()
        );
        assert!(device.sign(&nonce, &signer, host, dj).is_err());
        let raw = device.0.sign(&hex::decode(&nonce).unwrap());
        assert!(!verify(
            &signer,
            &nonce,
            &hex::encode(raw.to_bytes()),
            &verifier,
            host,
            dj
        ));
    }
    #[cfg(windows)]
    #[test]
    fn protected_identity_survives_reopen_and_corruption_never_rotates_it() {
        let dir = tempfile::tempdir().unwrap();
        let first = Identity::open(dir.path()).unwrap();
        let second = Identity::open(dir.path()).unwrap();
        assert_eq!(first.public(), second.public());
        let file = dir.path().join(KEY_FILE);
        assert_ne!(fs::read(&file).unwrap(), first.0.as_bytes());
        fs::write(&file, b"damaged").unwrap();
        assert!(Identity::open(dir.path()).is_err());
        assert_eq!(fs::read(file).unwrap(), b"damaged");
    }
}
