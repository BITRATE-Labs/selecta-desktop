//! What a recording costs on disk, for silence and for a busy four-deck mix.
//! Blocks of 96 frames, as in a room, and 21 painted screens and two moves a second, like a real take.
use selecta_engine::{take::*, *};
use std::{fs, path::Path, sync::Arc};

fn allocated(path: &Path) -> u64 {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCompressedFileSizeW(name: *const u16, high: *mut u32) -> u32;
        }
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut high = 0;
        // SAFETY: a nul-terminated path and one writable u32.
        let low = unsafe { GetCompressedFileSizeW(name.as_ptr(), &mut high) };
        (u64::from(high) << 32) | u64::from(low)
    }
    #[cfg(not(windows))]
    fs::metadata(path).unwrap().len()
}

/// MB an hour by file, and in all.
fn cost(name: &str, seconds: u64, busy: bool) -> f64 {
    let dir = std::env::temp_dir().join(format!("selecta-size-{name}-{}", std::process::id()));
    let mut live = Live::default();
    if busy {
        for i in 0..4 {
            live.mix.board.decks[i] = Deck {
                id: Id([i as u8 + 1; 32]),
                length: (seconds as usize + 2) * RATE as usize,
                fader: 0.6,
                playing: true,
                ..Default::default()
            };
            let mut x = i as u32 + 7;
            let audio = (0..(seconds as usize + 2) * RATE as usize)
                .map(|_| {
                    x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    [(x >> 8) as f32 / (1 << 24) as f32 - 0.5; 2].map(|v| v * 0.4)
                })
                .collect();
            live.mix.clips[i] = Some(Arc::new(Clip::new(Id([i as u8 + 1; 32]), audio)));
        }
    }
    live.recorder = Some(Recorder::start(dir.clone(), true, true, Actor::Solo, &live.mix).unwrap());
    let mut out = [Output::default(); 96];
    for block in 0..seconds * 500 {
        if busy && block % 250 == 0 {
            let side = (block / 250 % 4) as usize;
            let change = Change::new(side, Op::Fader, 0.5 + (block % 2000) as f64 / 5000.)
                .on(&live.mix.board.decks[side]);
            let mut board = live.mix.board;
            board.apply(Actor::Solo, change).unwrap();
            let event = Event {
                at: live.mix.frame,
                seq: live.mix.seq + 1,
                who: Actor::Solo,
                change,
                board,
            };
            let clips = live.mix.clips.clone();
            live.mix.queue(Prepared { event, clips }).unwrap();
        }
        live.render(&mut out);
        if block % 24 == 0 {
            let screen = Screen {
                at: live.mix.frame,
                sampled: live.mix.frame,
                board: live.mix.board,
                phones: live.mix.phones,
                levels: live.mix.levels.take(),
            };
            live.recorder.as_mut().unwrap().screen(screen);
        }
        // Far faster than real time. Do not outrun the disk.
        while live.recorder.as_ref().unwrap().backlog() > 4 * RATE as u64 {
            std::thread::yield_now();
        }
    }
    live.recorder.take().unwrap().close().unwrap();
    let hourly = |n: u64| n as f64 * 3600. / seconds as f64 / 1e6;
    let mut total = 0;
    for file in fs::read_dir(&dir).unwrap() {
        let file = file.unwrap();
        let size = allocated(&file.path());
        total += size;
        println!(
            "{name} {:16} {:9.1} MB/h",
            file.file_name().display(),
            hourly(size)
        );
    }
    println!("{name} total {:9.1} MB/h", hourly(total));
    fs::remove_dir_all(dir).unwrap();
    hourly(total)
}

#[test]
fn silence_costs_almost_nothing() {
    assert!(cost("silence", 600, false) < 5.);
}
#[test]
fn a_busy_mix_costs_little_more_than_its_sound() {
    assert!(cost("busy", 60, true) < 1700.);
}
