//! A block shares controls and routing. The sample loop advances transport
//! once per active deck, then mixes the sampler and microphones into the buses.
use super::*;

struct Routing {
    base: [f64; DECKS],
    rates: [f64; DECKS],
    gains: [f32; DECKS],
    enabled: [bool; DECKS],
    fx_bpm: f64,
}

#[derive(Default)]
struct ChannelLevels {
    inputs: [f32; DECKS],
    energy: [f32; DECKS],
}

#[derive(Default)]
struct Frame {
    sum: Stereo,
    cue: Stereo,
    channels: [Stereo; DECKS],
}

impl Frame {
    #[inline]
    fn add(&mut self, i: usize, sample: Stereo, gain: f32, cue: bool, master_fx: Option<Stereo>) {
        for k in 0..2 {
            self.channels[i][k] = sample[k] * gain;
            // The master effect processes each open contribution independently.
            // Private monitoring and the exported channel levels remain pre-master.
            self.sum[k] += master_fx.unwrap_or(self.channels[i])[k];
            if cue {
                self.cue[k] += sample[k];
            }
        }
    }
}

impl Routed {
    /// Return the channel and master signals. A master delay works after
    /// the fader, while a deck delay is heard in the channel cue as well.
    #[inline]
    fn beat_effect(
        self,
        delay: &mut beat_fx::Delay,
        fx: BeatFx,
        routing: &Routing,
        i: usize,
        routed: bool,
    ) -> (Stereo, Stereo) {
        let dry = self.combined();
        if !fx.applies(i) || !routed {
            return (dry, dry);
        }
        let gain = if fx.target == DECKS {
            routing.gains[i]
        } else {
            1.
        };
        let input = self.wet.map(|x| x * gain);
        let wet = delay.process(input, fx, routing.fx_bpm);
        let processed = std::array::from_fn(|k| wet[k] + self.bypass[k] * gain);
        let channel = if fx.target == i { processed } else { dry };
        (channel, processed)
    }
}

impl Mixer {
    pub fn render_local(&mut self, out: &mut [Output], mut input: LineFeed<'_>) -> Levels {
        if out.len() > BLOCK {
            let mut peak = Levels::default();
            for frames in out.chunks_mut(BLOCK) {
                peak.merge(self.render_local(frames, input));
                input = input.offset(frames.len());
            }
            return peak;
        }
        // Match the room clock when a hand releases or a track ends mid-block.
        let split = self.board.motion_span(out.len() as u64) as usize;
        if split < out.len() {
            let (first, rest) = out.split_at_mut(split);
            let mut peak = self.render_local(first, input);
            peak.merge(self.render_local(rest, input.offset(split)));
            return peak;
        }
        if out.is_empty() {
            return Levels::default();
        }
        self.render_span(out, input)
    }

    fn prepare_lines(&mut self, analog: &mut [Deck; DECKS], input: &LineFeed<'_>) {
        let fx_parts = self.board.beat_fx.parts;
        for (i, d) in analog.iter_mut().enumerate() {
            let on = input.replacing(i);
            if self.line_on[i] != on {
                self.line_on[i] = on;
                self.routes[i] = None;
                self.line_eq[i] = Equalizer::default();
                self.voices[i].active = false;
                self.tails[i].clear();
            }
            if on {
                d.playing = true;
                d.jog = Jog::default();
                d.pos = self.frame as f64;
                d.parts = parts::ALL;
                d.part_eq = false;
                d.pad_fx = 0;
                d.match_gain = None;
            }
            self.route(i, d, if on { parts::ALL } else { fx_parts });
        }
    }

    fn prepare_mics(&mut self, input: &mut LineFeed<'_>) -> LocalControls {
        // In a room only the clock's voice reaches the master. The local mic
        // is for these headphones, and for the clock while this DJ speaks.
        let speaker = self.board.mic;
        if self.lockstep {
            input.controls.mic = 0;
        }
        self.mic
            .prepare(input, self.board.beat_fx, speaker.is_some());
        let on_air = LocalControls {
            mic: speaker.map_or(0, |m| m.mode),
            ..external::PLAIN
        };
        self.room_mic.strip.prepare(
            &LineFeed {
                controls: on_air,
                mic: true,
                ..LineFeed::default()
            },
            BeatFx::default(),
            false,
        );
        on_air
    }

    fn prepare_routing(&mut self, analog: &[Deck; DECKS], frames: usize) -> Routing {
        let b = &self.board;
        let fx_parts = b.beat_fx.parts;
        let base = std::array::from_fn::<_, DECKS, _>(|i| b.base_speed(i));
        let rates = std::array::from_fn::<_, DECKS, _>(|i| b.decks[i].velocity(base[i]));
        let fx_bpm = b.beat_fx_bpm();
        let gains = std::array::from_fn::<_, DECKS, _>(|i| b.channel_gain(i));
        let fx = b.fx;
        let enabled = std::array::from_fn::<_, DECKS, _>(|i| {
            let line = self.line_on[i];
            if !line {
                self.tails[i].supply(b, i, frames, &self.voices[i], &self.strips[i]);
            }
            let d = &analog[i];
            if b.beat_fx.applies(i) && d.sounding() && (line || parts::overlaps(d.parts, fx_parts))
            {
                self.beat_delays[i].prepare(d.id, d.rev, d.starts, b.beat_fx.elapsed);
            } else {
                self.beat_delays[i].clear()
            }
            let active = fx.active(d)
                && (line || self.clips[i].is_some() && parts::overlaps(d.parts, fx_parts));
            if active {
                self.strips[i].prepare(fx, d, b.effect_bpm(i));
            } else {
                self.strips[i].clear();
            }
            active
        });
        Routing {
            base,
            rates,
            gains,
            enabled,
            fx_bpm,
        }
    }

    fn render_span(&mut self, out: &mut [Output], mut input: LineFeed<'_>) -> Levels {
        let mut analog = self.board.decks;
        self.prepare_lines(&mut analog, &input);
        let on_air = self.prepare_mics(&mut input);
        let moving = self.board.jog_mask();
        let live = self.board.live_mask();
        let routing = self.prepare_routing(&analog, out.len());
        let mut bus = output::Block::new(&self.board, &self.phones);
        self.processors.prepare(&self.board, &self.phones);
        let mut peak = Levels::default();
        let mut levels = ChannelLevels::default();
        // A block ends at the next control change. Stopped, stationary
        // digital decks need no per-sample processing until that boundary.
        let mut active = [0; DECKS];
        let mut count = 0;
        for (i, d) in self.board.decks.iter().enumerate() {
            if self.line_on[i] || d.playing || !d.jog.empty() || self.settle[i].waits() {
                active[count] = i;
                count += 1;
            } else {
                self.voices[i].active = false;
            }
        }
        for (index, frame) in out.iter_mut().enumerate() {
            if !self.feedback_only && self.frame.is_multiple_of(ahead::PERIOD) {
                self.predict(&routing.rates, &routing.gains, &bus);
            }
            let external = input.frames.get(index);
            let mut mix = Frame::default();
            for &i in &active[..count] {
                self.mix_channel(i, &mut analog[i], external, &routing, &mut levels, &mut mix);
            }
            self.mix_aux(&mut mix, frame, external, &input, on_air, routing.fx_bpm);
            self.write_frame(mix, frame, &mut bus, input.controls.booth);
            peak.merge(frame.peaks());
            self.frame += 1;
        }
        self.board.glide_tempo(out.len() as u64);
        self.board.complete_motion(moving, live, 0, None);
        self.meter_channels(&mut peak, levels, out.len());
        peak.rider_state = self.processors.rider_state(&bus);
        bus.meter(&mut peak);
        self.levels.merge(peak);
        peak
    }

    #[inline]
    fn mix_channel(
        &mut self,
        i: usize,
        analog: &mut Deck,
        external: Option<&ExternalFrame>,
        routing: &Routing,
        levels: &mut ChannelLevels,
        mix: &mut Frame,
    ) {
        let b = &mut self.board;
        let fx_parts = b.beat_fx.parts;
        let gain = routing.gains[i];
        let line = self.line_on[i];
        let d = if line { &*analog } else { &b.decks[i] };
        let mut feed = if line {
            let s = external.map_or([0.; 2], |v| external::clean(v.channels[i]));
            Routed {
                wet: self.line_eq[i].filter(d, s),
                ..Default::default()
            }
        } else {
            self.voices[i].process(
                d,
                &self.clips[i],
                routing.rates[i],
                &mut self.readers[i],
                (b.heard_parts(i, &self.clips[i]), fx_parts),
                b.follower_loop(i).unwrap_or(false),
            )
        };
        let routed = line || d.sounding() && parts::overlaps(d.parts, fx_parts);
        if routed {
            feed.effects(&mut self.strips[i], b.fx, d, i, routing.enabled[i]);
        }
        let (mut sample, processed) =
            feed.beat_effect(&mut self.beat_delays[i], b.beat_fx, routing, i, routed);
        if !line && !self.hard_stops {
            self.settle[i].smooth(d, &mut sample);
        }
        let scratch_gain = if d.jog.pointer {
            let gain = d.jog.pointer_gain();
            sample = sample.map(|x| x * gain);
            gain
        } else {
            1.
        };
        levels.inputs[i] = levels.inputs[i].max(sample[0].abs().max(sample[1].abs()));
        levels.energy[i] += sample[0] * sample[0] + sample[1] * sample[1];
        let master_fx = b.beat_fx.on && b.beat_fx.target == DECKS && gain > 0. && routed;
        mix.add(
            i,
            sample,
            gain,
            self.phones.cue[i],
            master_fx.then(|| processed.map(|x| x * scratch_gain)),
        );
        if line {
            analog.pos += 1.;
        }
        b.decks[i].travel(routing.rates[i], routing.base[i], 1);
    }

    #[inline]
    fn mix_aux(
        &mut self,
        mix: &mut Frame,
        frame: &mut Output,
        external: Option<&ExternalFrame>,
        input: &LineFeed<'_>,
        on_air: LocalControls,
        fx_bpm: f64,
    ) {
        let b = &mut self.board;
        let Frame { sum, cue, .. } = mix;
        frame.sampler = [0.; 2];
        if b.sampler.mask != 0 {
            let (preview, post, contribution) = b.sampler.mix(&self.kit, b.beat_fx, fx_bpm);
            frame.sampler = post;
            for k in 0..2 {
                if self.phones.sampler {
                    cue[k] += preview[k]
                }
                sum[k] += contribution[k]
            }
        }
        frame.mic = 0.;
        if self.mic.on {
            frame.mic = self.mic.mix(
                sum,
                cue,
                external.filter(|_| input.mic).map(|v| v.mic),
                input.controls,
                b.beat_fx,
                fx_bpm,
            );
        }
        if self.room_mic.strip.on {
            let raw = self.room_mic.at(self.frame);
            self.room_mic
                .strip
                .mix(sum, &mut [0.; 2], raw, on_air, BeatFx::default(), fx_bpm);
        }
        b.beat_fx.tick(1);
    }

    #[inline]
    fn write_frame(&mut self, mix: Frame, frame: &mut Output, bus: &mut output::Block, booth: f32) {
        let Frame { sum, cue, channels } = mix;
        let h = &self.phones;
        [
            frame.a, frame.b, frame.c, frame.d, frame.e, frame.f, frame.g, frame.h,
        ] = channels;
        let gain = bus.headroom * self.processors.rider(sum, &self.board.output);
        let sum = sum.map(|x| x * gain);
        frame.master = self.processors.master(sum, bus);
        frame.booth = sum.map(|x| (x * booth).clamp(-1., 1.));
        let monitor = std::array::from_fn(|k| {
            let cue = if h.master {
                frame.master[k] * h.blend + cue[k] * (1. - h.blend)
            } else {
                cue[k]
            };
            h.level * cue
        });
        frame.phones = self.processors.phones(monitor, bus);
    }

    fn meter_channels(&mut self, peak: &mut Levels, levels: ChannelLevels, frames: usize) {
        let ChannelLevels { inputs, energy } = levels;
        // Hardware feedback and the display drain their peaks independently.
        for (light, value) in self.pre_fader.iter_mut().zip(inputs) {
            *light = light.max(value);
        }
        // Integrate squared samples on the audio clock. A short transient
        // should move the peak marker without filling the entire column.
        let frames = frames as f32;
        let weight = -(-frames / (0.080 * RATE as f32)).exp_m1();
        peak.pre_rms = Some(std::array::from_fn(|i| {
            let power = &mut self.meter_power[i];
            *power += (energy[i] / (2. * frames) - *power) * weight;
            if *power < 1e-12 || (inputs[i] == 0. && !self.board.decks[i].playing) {
                *power = 0.;
            }
            power.sqrt()
        }));
        peak.pre_fader = Some(inputs);
    }
}
