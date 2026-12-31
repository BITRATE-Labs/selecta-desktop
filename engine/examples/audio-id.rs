//! Print the website's audio identity for each file, to compare the two, and
//! how long this computer's own name for the sound takes.
use selecta_engine::{audio_id, scan};
use std::time::Instant;
fn main() {
    for path in std::env::args().skip(1) {
        match audio_id::audio_facts(path.as_ref(), &|| true) {
            Ok(facts) => println!("{path}\t{}", serde_json::to_string(&facts).unwrap()),
            Err(e) => println!("{path}\t{e:#}"),
        }
        let Ok(entry) = scan(path.as_ref()) else {
            continue;
        };
        let start = Instant::now();
        if audio_id::sound(&entry.path, entry.id, &|| true).is_ok() {
            println!("{path}\t{} ms", start.elapsed().as_millis());
        }
    }
}
