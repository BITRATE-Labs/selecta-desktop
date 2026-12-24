use selecta_engine::take::History;
fn main() {
    let dir = std::env::args_os().nth(1).unwrap();
    let begin = std::time::Instant::now();
    let h = History::open(std::path::Path::new(&dir)).unwrap();
    let ids: std::collections::HashSet<_> = h
        .events
        .iter()
        .flat_map(|e| e.board.decks.iter().filter(|d| d.ready()).map(|d| d.id))
        .collect();
    println!(
        "history {:?}, {} events {} rows {} screens {} entries {} tracks",
        begin.elapsed(),
        h.events.len(),
        h.rows.len(),
        h.screens.len(),
        h.entries.len(),
        ids.len()
    );

    let mut entries = h.entries.clone();
    entries.sort_by_key(|e| e.start);
    let mut end = 0;
    for e in entries {
        if e.start > end + 60 * 48000 || end == 0 {
            println!("break {} to {}", end / 48000, e.start / 48000);
        }
        end = end.max(e.end);
    }
    println!("last {}", end / 48000);
}
