//! Offline rendering: faster than real time, deterministic, optionally oversampled.

use crate::dsp::{decimate, Frame};
use crate::engine::Engine;
use crate::model::{Project, TrackKind};
use std::path::Path;
use std::sync::Arc;

#[derive(Clone, Debug)]
pub struct RenderOpts {
    /// Range in ticks.
    pub from: i64,
    pub to: i64,
    /// Extra seconds after `to` so reverb and delay tails ring out.
    pub tail: f64,
    /// Run the whole engine at this multiple of the sample rate, then decimate (1, 2 or 4).
    pub oversample: usize,
    /// Output sample rate; defaults to the project's.
    pub sample_rate: Option<u32>,
    /// If non-empty, only these tracks are audible (stems).
    pub tracks: Vec<String>,
    /// Bypass master effects (for stems meant to be mixed elsewhere).
    pub dry_master: bool,
}

impl RenderOpts {
    pub fn full(project: &Project) -> RenderOpts {
        RenderOpts { from: 0, to: project.length.max(project.content_end()), tail: 2.0, oversample: 2, sample_rate: None, tracks: vec![], dry_master: false }
    }
}

pub struct Rendered {
    pub frames: Vec<Frame>,
    pub sample_rate: u32,
}

pub fn render(project: &Project, dir: &Path, opts: &RenderOpts) -> Rendered {
    let mut proj = project.clone();
    if !opts.tracks.is_empty() {
        for t in proj.tracks.iter_mut() {
            if matches!(t.kind, TrackKind::Instrument | TrackKind::Audio) {
                t.solo = opts.tracks.contains(&t.id);
                if t.solo {
                    t.mute = false;
                }
            }
        }
        // a bus named as a stem keeps everything routed to it
        let buses: Vec<String> = proj.tracks.iter().filter(|t| t.kind == TrackKind::Bus && opts.tracks.contains(&t.id)).map(|t| t.id.clone()).collect();
        for t in proj.tracks.iter_mut() {
            if t.output.as_ref().map(|o| buses.contains(o)).unwrap_or(false) {
                t.solo = true;
            }
        }
    }
    if opts.dry_master {
        for t in proj.tracks.iter_mut().filter(|t| t.kind == TrackKind::Master) {
            t.effects.iter_mut().for_each(|d| d.bypass = true);
        }
    }
    let out_sr = opts.sample_rate.unwrap_or(proj.sample_rate);
    let os = opts.oversample.clamp(1, 4);
    let sr = out_sr as f64 * os as f64;
    let mut engine = Engine::new(sr, dir.to_path_buf());
    engine.sync(Arc::new(proj));
    let spt = engine.samples_per_tick();
    let start = (opts.from as f64 * spt).round() as i64;
    let end = (opts.to as f64 * spt).round() as i64;
    let latency = engine.latency();
    let total = (end - start).max(0) as usize + (opts.tail.max(0.0) * sr) as usize;
    // round up so decimation has whole output samples
    let total = total.div_ceil(os) * os;
    engine.pos = start;
    engine.set_playing(true);
    let mut buf = vec![[0.0; 2]; total + latency];
    // play the range, then stop the transport and let tails ring out
    let play_len = ((end - start).max(0) as usize).min(buf.len());
    let (head, tail) = buf.split_at_mut(play_len);
    for chunk in head.chunks_mut(4096) {
        engine.process(chunk);
    }
    engine.set_playing(false);
    for chunk in tail.chunks_mut(4096) {
        engine.process(chunk);
    }
    // drop the graph's own delay so the file starts exactly at `from`
    let frames = &buf[latency..];
    let frames = if os > 1 { decimate(frames, os) } else { frames.to_vec() };
    Rendered { frames, sample_rate: out_sr }
}
