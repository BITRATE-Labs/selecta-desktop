//! CSV columns are part of the recording export format. Keep the header,
//! deck columns, effects and output processing in the same order as the rows.
use super::*;

impl History {
    pub fn export(&self, path: &Path) -> Result<()> {
        ensure!(
            self.has_timeline(),
            "Wait for the recording timeline to load."
        );
        let mut f = BufWriter::new(File::create(path)?);
        write_header(&mut f)?;
        for row in &self.rows {
            write_mix(&mut f, row, &self.inspect(row.at))?;
        }
        f.flush()?;
        if let Some(notes) = &self.notes {
            fs::write(
                path.with_extension("room.json"),
                serde_json::to_vec_pretty(notes)?,
            )?;
        }
        self.export_actions(path)?;
        self.export_entries(path)
    }

    fn export_actions(&self, path: &Path) -> Result<()> {
        let mut moves = BufWriter::new(File::create(path.with_extension("actions.csv"))?);
        writeln!(
            moves,
            "frame_48000,seconds,change_id,who,side,control,value,SHA256,edit_revision,cue,drop,bpm,grid,quantized,color_fx,color,beat_fx,beat_target,beat_enabled,beat_length,beat_depth,sampler_level,sampler_mask,semitones,key_pad,fx_pad,touch,reverse,slip,parts,fx_parts,part_eq,paired_side,paired_SHA256,paired_revision,paired_parts,sample_SHA256,sample_in,sample_out,tempo_master,input"
        )?;
        for e in &self.events {
            write_action(&mut moves, e)?;
        }
        moves.flush()?;
        Ok(())
    }

    fn export_entries(&self, path: &Path) -> Result<()> {
        let mut entries = BufWriter::new(File::create(path.with_extension("entries.csv"))?);
        writeln!(
            entries,
            "deck,SHA256,first_frame,end_exclusive,seconds,recorder"
        )?;
        for p in &self.entries {
            writeln!(
                entries,
                "{},{},{},{},{:.9},{:?}",
                NAMES[p.side],
                p.id,
                p.start,
                p.end,
                (p.end - p.start) as f64 / HZ,
                self.info.actor
            )?;
        }
        entries.flush()?;
        Ok(())
    }
}

fn write_header(f: &mut impl Write) -> Result<()> {
    write!(f, "frame_48000,seconds,frames,change_id")?;
    for name in NAMES {
        write!(
            f,
            ",Deck{name}_SHA256,Deck{name}_position,Deck{name}_play,Deck{name}_low,Deck{name}_mid,Deck{name}_high,Deck{name}_fader,Deck{name}_trim,Deck{name}_assign,Deck{name}_color"
        )?;
    }
    for (columns, field) in [
        ("color_fx,cross,master_gain", "peak_post"),
        ("master_peak,visible_frame", "on_air"),
        (
            "beat_fx,beat_target,beat_enabled,beat_length,beat_depth,sampler_level,sampler_mask,sampler_peak_post",
            "parts",
        ),
        ("fx_parts", "part_eq"),
    ] {
        write!(f, ",{columns}")?;
        for name in NAMES {
            write!(f, ",Deck{name}_{field}")?;
        }
    }
    writeln!(
        f,
        ",tempo_master,limiter_reduction_db,compressor_reduction_db,limiter_ceiling_dbfs,master_low_db,master_mid_db,master_high_db,compressor_enabled,threshold_db,ratio,attack_ms,release_ms,makeup_db,recovery_ms"
    )?;
    Ok(())
}

fn write_mix(f: &mut impl Write, r: &Row, view: &Inspection) -> Result<()> {
    let b = &view.sound;
    write!(f, "{},{:.8},{},{}", r.at, r.at as f64 / HZ, r.n, r.seq)?;
    for d in &b.decks {
        write!(
            f,
            ",{},{:.3},{},{},{},{},{},{},{},{}",
            d.id, d.pos, d.playing, d.low, d.mid, d.high, d.fader, d.trim, d.assign, d.color
        )?;
    }
    write!(f, ",{},{},{}", b.fx.name(), b.cross, b.master)?;
    write_levels(f, r, view)?;
    write_effects(f, r, b)?;
    write_output(f, r, b)
}

fn write_levels(f: &mut impl Write, r: &Row, view: &Inspection) -> Result<()> {
    let b = &view.sound;
    for peak in r.levels.channels() {
        write!(f, ",{peak}")?;
    }
    write!(
        f,
        ",{},{}",
        r.levels.master,
        view.displayed
            .map_or_else(String::new, |s| s.at.to_string())
    )?;
    for peak in r.levels.channels() {
        write!(f, ",{}", b.master > 0. && peak > 0.)?;
    }
    Ok(())
}

fn write_effects(f: &mut impl Write, r: &Row, b: &Board) -> Result<()> {
    let fx = b.beat_fx;
    write!(
        f,
        ",{},{},{},{},{},{},{},{}",
        fx.name(),
        fx.destination(),
        fx.on,
        fx.beats(),
        fx.depth,
        b.sampler.level,
        b.sampler.mask,
        r.levels.sampler
    )?;
    for d in &b.decks {
        write!(f, ",{}", d.parts)?;
    }
    write!(f, ",{}", fx.parts)?;
    for d in &b.decks {
        write!(f, ",{}", d.part_eq)?;
    }
    Ok(())
}

fn write_output(f: &mut impl Write, r: &Row, b: &Board) -> Result<()> {
    let m = b.output;
    writeln!(
        f,
        ",{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
        b.tempo_master.map_or("", |i| NAMES[i]),
        r.levels.limiting,
        r.levels.compression,
        if m.legacy { 0. } else { m.ceiling },
        m.eq.low,
        m.eq.mid,
        m.eq.high,
        m.compressor,
        m.threshold,
        m.ratio,
        m.attack_ms,
        m.release_ms,
        m.makeup,
        m.recovery_ms
    )?;
    Ok(())
}

fn write_action(moves: &mut impl Write, e: &Event) -> Result<()> {
    let c = e.change;
    let d = e.board.decks[c.side];
    let fx = e.board.beat_fx;
    let known = |v: f64| {
        if d.no_tempo {
            String::new()
        } else {
            v.to_string()
        }
    };
    write!(
        moves,
        "{},{:.8},{},{:?},{},{:?},{},{},{},{},{},{},{},{},{},{}",
        e.at,
        e.at as f64 / HZ,
        e.seq,
        e.who,
        NAMES[c.side],
        c.op,
        c.value,
        d.id,
        d.rev,
        d.marks.cue,
        d.marks.drop,
        known(d.marks.bpm),
        known(d.marks.grid),
        c.next_beat,
        e.board.fx.name(),
        d.color
    )?;
    writeln!(
        moves,
        ",{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
        fx.name(),
        fx.destination(),
        fx.on,
        fx.beats(),
        fx.depth,
        e.board.sampler.level,
        e.board.sampler.mask,
        d.semitones(),
        d.key_pad,
        d.pad_fx,
        d.jog.touch,
        d.jog.reverse,
        d.jog.slip,
        d.parts,
        fx.parts,
        d.part_eq,
        c.partner.map_or("", |_| NAMES[c.partner_side()]),
        c.partner
            .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                .id
                .to_string()),
        c.partner
            .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                .rev
                .to_string()),
        c.partner
            .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                .parts
                .to_string()),
        c.cut.map_or_else(String::new, |cut| cut.source.to_string()),
        c.cut.map_or_else(String::new, |cut| cut.start.to_string()),
        c.cut.map_or_else(String::new, |cut| cut.end.to_string()),
        e.board.tempo_master.map_or("", |i| NAMES[i]),
        c.input.label()
    )?;
    Ok(())
}
