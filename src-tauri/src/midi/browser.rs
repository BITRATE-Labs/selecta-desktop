//! Stateless JS boundary around one physical controller. The browser uses
//! its own WASM instance, never the audio render thread or its allocator.
use super::{Gesture, Instant, Key, Model, Preferences, feedback::Panel, packet, profile};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    Detect { name: String },
    Connect { name: String },
    Input { bytes: Vec<u8>, now: f64 },
    Feedback { panel: Box<Panel> },
    Disconnect,
}
#[derive(Default, Serialize)]
pub(super) struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'static str>,
    messages: Vec<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gesture: Option<Gesture>,
}
pub(super) struct Controller {
    decoder: profile::Decoder,
    lights: profile::Lights,
    held: HashSet<Key>,
}
fn messages(lights: &profile::Lights) -> Vec<Vec<u8>> {
    lights.packets().iter().map(|p| p.to_vec()).collect()
}
pub(super) fn request(
    state: &mut Option<Controller>,
    input: &[u8],
    clock: impl FnOnce(f64) -> Instant,
) -> anyhow::Result<Reply> {
    use anyhow::ensure;
    let mut reply = Reply::default();
    match serde_json::from_slice(input)? {
        Request::Detect { name } => reply.model = Model::detect(&name).map(Model::name),
        Request::Connect { name } => {
            *state = None;
            if let Some(model) = Model::detect(&name) {
                reply.model = Some(model.name());
                if let Some(req) = model.state_request() {
                    reply.messages.push(req.to_vec());
                }
                *state = Some(Controller {
                    decoder: model.decoder(),
                    lights: model.lights(),
                    held: HashSet::new(),
                });
            }
        }
        Request::Disconnect => {
            if let Some(mut controller) = state.take() {
                controller.lights.dark();
                reply.messages = messages(&controller.lights);
            }
        }
        Request::Input { bytes, now } => {
            ensure!(
                now.is_finite() && (0.0..1e14).contains(&now),
                "Invalid MIDI timestamp"
            );
            if let Some(c) = state {
                reply.model = Some(c.decoder.model().name());
                if let Some(e) =
                    packet::decode(Some(&mut c.decoder), &mut c.held, "", &bytes, clock(now))
                {
                    reply.gesture = packet::native(&c.decoder, &e.k, &e.wire, e.old, e.down);
                }
            }
        }
        Request::Feedback { mut panel } => {
            if let Some(c) = state {
                ensure!(
                    panel
                        .board
                        .decks
                        .iter()
                        .all(|d| d.leader < panel.board.decks.len())
                        && panel.modes.iter().all(|&m| m < 8)
                        && panel.pages.iter().all(|&p| p < 2)
                        && panel.key.iter().all(|&k| k < 128),
                    "Invalid MIDI panel"
                );
                if panel.jumps == [[0; 8]; 2] {
                    panel.jumps = selecta_desk::JUMPS;
                }
                panel.lead = panel.lead.or(panel.board.tempo_master);
                reply.model = Some(c.decoder.model().name());
                c.lights
                    .draw(*panel, Preferences::default(), c.decoder.sampler());
                reply.messages = messages(&c.lights);
            }
        }
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::time::Duration;

    #[derive(Default)]
    struct Harness(Option<Controller>, Option<Instant>);
    impl Harness {
        fn run(&mut self, v: Value) -> Reply {
            let base = *self.1.get_or_insert_with(Instant::now);
            request(&mut self.0, v.to_string().as_bytes(), |ms| {
                base + Duration::from_secs_f64(ms / 1000.)
            })
            .unwrap()
        }
        fn input(&mut self, bytes: [u8; 3], now: u32) -> Option<Gesture> {
            self.run(json!({"op":"input","bytes":bytes,"now":now}))
                .gesture
        }
    }

    #[test]
    fn browser_models_initialize_lights_and_release_held_keys() {
        for model in ["FLX4", "FLX6", "FLX10"] {
            let mut h = Harness::default();
            let connect = json!({"op":"connect","name":format!("DDJ-{model}")});
            let detected = h.run(json!({"op":"detect","name":format!("DDJ-{model}")}));
            assert_eq!(detected.model, Some(model));
            assert!(h.input([0x90, 11, 127], 0).is_none());
            let init = h.run(connect.clone());
            assert_eq!(init.model, Some(model));
            assert_eq!(init.messages.len(), usize::from(model != "FLX6"));
            for msg in init.messages {
                assert_eq!((msg[0], msg[msg.len() - 1]), (0xf0, 0xf7));
            }
            let play = h.input([0x90, 11, 127], 0).unwrap();
            assert_eq!(play.target, "a.play");
            assert!(play.down);
            assert!(h.input([0x90, 11, 127], 1).is_none());
            assert!(h.input([0x80, 11, 64], 2).is_none());
            assert!(h.input([0x90, 11, 127], 3).unwrap().down);
            let mut board = selecta_engine::Board::default();
            board.decks[0].playing = true;
            let frame = json!({"op":"feedback","panel":{"board":board}});
            let led = h.run(frame.clone());
            assert!(led.messages.contains(&vec![0x90, 11, 127]), "{model}");
            assert!(h.run(frame).messages.is_empty());
            let dark = h.run(json!({"op":"disconnect"}));
            assert!(dark.messages.contains(&vec![0x90, 11, 0]), "{model}");
            assert!(h.input([0x90, 11, 127], 4).is_none());
            h.run(connect);
            assert!(h.input([0x90, 11, 127], 5).unwrap().down);
        }
    }

    #[test]
    fn browser_rejects_stray_ports_malformed_input_and_stale_pairs() {
        let mut h = Harness::default();
        assert!(
            h.run(json!({"op":"connect","name":"Generic MIDI"}))
                .model
                .is_none()
        );
        h.run(json!({"op":"connect","name":"DDJ-FLX10"}));
        for packet in [vec![0x90], vec![0x90, 11, 255], vec![0xf0, 1, 0xf7]] {
            assert!(
                h.run(json!({"op":"input","bytes":packet,"now":0}))
                    .gesture
                    .is_none()
            );
        }
        assert!(h.input([0xb0, 19, 127], 0).is_none());
        assert!(h.input([0xb0, 51, 127], 90).is_none());
        assert!(h.input([0xb0, 19, 127], 100).is_none());
        let fader = h.input([0xb0, 51, 127], 101).unwrap();
        assert!(fader.fine);
        assert_eq!(fader.target, "a.fader");
        assert_eq!(fader.value, 1.);
        assert!(
            request(
                &mut h.0,
                br#"{"op":"input","bytes":[],"now":-1}"#,
                |_| unreachable!()
            )
            .is_err()
        );
    }
}
