//! Stateless JS boundary around one physical controller. The browser uses
//! its own WASM instance, never the audio render thread or its allocator.
use super::{
    Gesture, Instant, Key, Model, Preferences,
    feedback::Panel,
    packet, profile,
    routing::{Handoff, Layout, Routing},
};
use anyhow::{Context, ensure};
use selecta_desk::jog::Turn;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    Detect {
        name: String,
    },
    Connect {
        name: String,
        layout: Option<Layout>,
    },
    Route {
        edit: Edit,
    },
    Input {
        bytes: Vec<u8>,
        now: f64,
        measure: Option<Turn>,
    },
    Feedback {
        panel: Box<Panel>,
    },
    Disconnect,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Edit {
    Room {
        slots: Option<Vec<usize>>,
    },
    Assign {
        layout: Layout,
    },
    Reset,
    Next {
        side: usize,
    },
    Select {
        side: usize,
        deck: usize,
    },
    Follow {
        side: usize,
        deck: usize,
        from: usize,
    },
}
#[derive(Default, Serialize)]
pub(super) struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'static str>,
    messages: Vec<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<Turn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gesture: Option<Gesture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    routing: Option<Routing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    handoff: Option<Handoff>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sampler: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    channels: Option<super::routing::Channels>,
}
pub(super) struct Controller {
    decoder: profile::Decoder,
    lights: profile::Lights,
    held: HashSet<Key>,
    suppressed: HashSet<Key>,
    routing: Routing,
}
impl Controller {
    fn handoff(&mut self, next: Routing, mut h: Handoff, reply: &mut Reply) {
        h.strips(&self.routing, &next, self.decoder.model().decks());
        if h.release != 0 {
            for k in &self.held {
                if k.status >= 0xb0 || self.decoder.model().continuous(k) {
                    continue;
                }
                let plain = super::flx10::Wire::plain(k.number, 127);
                if let Some(g) = self.decoder.native(k, &plain)
                    && let Some((side, _)) = g.target.split_once('.')
                    && let Some(p) = self.routing.physical(side, true)
                    && h.release & (1 << self.routing.slots[p]) != 0
                {
                    self.suppressed.insert(k.clone());
                }
            }
            self.decoder.reset();
            self.lights.invalidate();
        }
        self.routing = next;
        reply.handoff = Some(h);
        reply.routing = Some(self.routing.clone());
    }
    fn suppressed_input(&mut self, e: &packet::Event) -> bool {
        if !self.suppressed.contains(&e.k) {
            return false;
        }
        if !e.down || !e.old {
            self.suppressed.remove(&e.k);
        }
        !e.down || e.old
    }

    fn connect(model: Model, layout: Option<Layout>, reply: &mut Reply) -> anyhow::Result<Self> {
        let layout = layout.unwrap_or_else(|| Layout::factory(Some(model)));
        layout.validate()?;
        let routing = Routing::new(layout);
        reply.routing = Some(routing.clone());
        reply.model = Some(model.name());
        for req in model.state_request() {
            reply.messages.push(req.to_vec());
        }
        Ok(Self {
            decoder: model.decoder(),
            lights: model.lights(),
            held: HashSet::new(),
            suppressed: HashSet::new(),
            routing,
        })
    }

    fn edit(&mut self, edit: Edit, reply: &mut Reply) -> anyhow::Result<()> {
        let mut next = self.routing.clone();
        let h = match edit {
            Edit::Room { slots } => next.follow_room(Some(self.decoder.model()), slots)?,
            Edit::Assign { layout } => {
                layout.validate()?;
                next.assign(layout)
            }
            Edit::Reset => next.reset(Some(self.decoder.model())),
            Edit::Select { side, deck } => next.select(side, Some(deck))?,
            Edit::Next { side } => next.select(side, None)?,
            Edit::Follow { side, deck, from } => {
                let Some(h) = next.follow(Some(self.decoder.model()), side, deck, from) else {
                    reply.routing = Some(next);
                    return Ok(());
                };
                h
            }
        };
        self.handoff(next, h, reply);
        Ok(())
    }

    fn feedback(&mut self, mut panel: Panel, reply: &mut Reply) -> anyhow::Result<()> {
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
        panel.project(self.routing.slots);
        reply.model = Some(self.decoder.model().name());
        self.lights.active(self.routing.active);
        self.lights
            .draw(panel, Preferences::default(), self.decoder.sampler());
        reply.messages = messages(&self.lights);
        Ok(())
    }

    fn input(&mut self, e: packet::Event, reply: &mut Reply) {
        if self.suppressed_input(&e) {
            return;
        }
        let Some(mut g) = packet::native(&self.decoder, &e.k, &e.wire, e.old, e.down) else {
            return;
        };
        self.routing.resolve_layer(&mut g);
        if let Some((side, name)) = g.target.split_once('.')
            && let Some(p) = self.routing.physical(side, true)
        {
            match name {
                "layer" => {
                    let mut next = self.routing.clone();
                    let h = next.layer(p);
                    self.handoff(next, h, reply);
                    return;
                }
                "leave" => {
                    if self.routing.active[p & 1] == p {
                        reply.handoff = Some(Handoff {
                            release: 1 << self.routing.slots[p],
                            ..Default::default()
                        });
                    }
                    return;
                }
                "layerkey" => return,
                "wheel" | "scan" | "beatwheel" | "bend"
                    if self.suppressed.iter().any(|k| {
                        let w = super::flx10::Wire::plain(k.number, 127);
                        self.decoder
                            .native(k, &w)
                            .is_some_and(|t| t.target == format!("{side}.touch"))
                    }) =>
                {
                    return;
                }
                _ => {}
            }
        }
        self.routing.route(&mut g, true);
        reply.gesture = Some(g);
    }
}
fn messages(lights: &profile::Lights) -> Vec<Vec<u8>> {
    lights.packets().iter().map(|p| p.to_vec()).collect()
}
fn decode_input(
    state: &mut Option<Controller>,
    bytes: &[u8],
    now: f64,
    measure: Option<Turn>,
    clock: impl FnOnce(f64) -> Instant,
    reply: &mut Reply,
) -> anyhow::Result<()> {
    ensure!(
        now.is_finite() && (0.0..1e14).contains(&now),
        "Invalid MIDI timestamp"
    );
    if let Some(mut turn) = measure {
        if let Some(c) = state {
            c.decoder.measure(&mut turn, bytes, clock(now));
        }
        reply.turn = Some(turn);
        return Ok(());
    }
    if let Some(c) = state {
        reply.model = Some(c.decoder.model().name());
        let sampler = c.decoder.sampler();
        if let Some(e) = packet::decode(Some(&mut c.decoder), &mut c.held, "", bytes, clock(now)) {
            c.input(e, reply);
        }
        // The FLX6 selector can switch strip 4 without emitting a gesture.
        if sampler != c.decoder.sampler() {
            reply.sampler = Some(c.decoder.sampler());
        }
    }
    Ok(())
}

pub(super) fn request(
    state: &mut Option<Controller>,
    input: &[u8],
    clock: impl FnOnce(f64) -> Instant,
) -> anyhow::Result<Reply> {
    let mut reply = Reply::default();
    match serde_json::from_slice(input)? {
        Request::Detect { name } => reply.model = Model::detect(&name).map(Model::name),
        Request::Connect { name, layout } => {
            *state = None;
            if let Some(model) = Model::detect(&name) {
                *state = Some(Controller::connect(model, layout, &mut reply)?);
            }
        }
        Request::Route { edit } => {
            let c = state.as_mut().context("Connect a controller first")?;
            c.edit(edit, &mut reply)?;
        }
        Request::Disconnect => {
            if let Some(mut controller) = state.take() {
                controller.lights.dark();
                reply.messages = messages(&controller.lights);
            }
        }
        Request::Input {
            bytes,
            now,
            measure,
        } => decode_input(state, &bytes, now, measure, clock, &mut reply)?,
        Request::Feedback { panel } => {
            if let Some(c) = state {
                c.feedback(*panel, &mut reply)?;
            }
        }
    }
    if let (Some(routing), Some(c)) = (&reply.routing, &*state) {
        reply.channels = Some(routing.channels(Some(c.decoder.model())));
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
        for model in ["FLX2", "FLX4", "FLX6", "FLX10", "GRV6", "400", "1000"] {
            let mut h = Harness::default();
            let connect = json!({"op":"connect","name":format!("DDJ-{model}")});
            let detected = h.run(json!({"op":"detect","name":format!("DDJ-{model}")}));
            assert_eq!(detected.model, Some(model));
            assert!(h.input([0x90, 11, 127], 0).is_none());
            let init = h.run(connect.clone());
            assert_eq!(init.model, Some(model));
            assert_eq!(
                init.messages.len(),
                usize::from(matches!(model, "FLX4" | "FLX10"))
            );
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
