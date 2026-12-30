# opus-decoder 0.1.1

[Upstream source](https://github.com/TadeuszWolfGang/Rusopus/tree/82fe31d5d8e5aa6b94f1fc2e306d39c69f27e6e8/crates/opus-decoder)
from the [published crate](https://crates.io/crates/opus-decoder/0.1.1).
Archive SHA-256 is `15ae32c275dabb0cd2c863460bf349e9abc3568ba2abf0f9eb7b7d2edeeed07e`.

Selecta includes the library sources with a standalone manifest. The
file-writing debug probes in CELT's mod.rs, mdct.rs and bands.rs have
been removed so decoding never attempts to append to a developer log. In
`src/celt/kiss_fft.rs` the decoder caches the four CELT coefficient tables
on first use. Each frequency keeps the original floating-point operations
in the same order so live playback and recorded sets agree. Other sizes
use the original transform.

Run `cargo test -p selecta-engine --test formats celt_tables` to compare
the optimized path with the original. Remove the patch when an upstream
version can pass this comparison at comparable speed.

The crate is distributed here under Apache-2.0. See LICENSE-APACHE and
LICENSE-libopus for the license and upstream notice.
