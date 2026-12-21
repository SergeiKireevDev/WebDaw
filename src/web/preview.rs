//! A private audition is independent of the shared transport and the export path.
use super::{header, ApiError, IntoResponse, Response};
use crate::model::{Project, TrackKind};
use crate::time::{parse_pos, ticks_to_seconds, PPQ};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::{sleep_until, Duration, Instant};

const STRIDE: usize = 128;

fn bad(message: impl Into<String>) -> Response {
    ApiError::bad_request(message).into_response()
}

/// The waveform only needs one maximum per bin. Blocks can start and end
/// mid-bin after seeking and compensating for device latency.
#[derive(Default)]
struct Peaks {
    peak: f32,
    used: usize,
}

impl Peaks {
    fn push(&mut self, frames: &[crate::dsp::Frame], last: bool) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(frames.len().div_ceil(STRIDE) * 4);
        for f in frames {
            self.peak = self.peak.max(f[0].abs().max(f[1].abs()) as f32);
            self.used += 1;
            if self.used == STRIDE {
                bytes.extend_from_slice(&self.peak.to_le_bytes());
                *self = Self::default();
            }
        }
        if last && self.used != 0 {
            bytes.extend_from_slice(&self.peak.to_le_bytes());
        }
        bytes
    }
}

/// `pcm` is for caching short A/B loops. `live` stays just ahead of the
/// listener, so stopping a two-minute song after a second costs about a second.
/// `peaks` is the timeline overview; `sources` measures one slice across all tracks.
pub fn monitor(mut project: Arc<Project>, dir: PathBuf, body: Value) -> Response {
    if body["revision"].as_u64() != Some(project.revision) {
        return ApiError::conflict("The song changed. Refresh the mix and try again.").into_response();
    }
    let mode = body["mode"].as_str().unwrap_or("pcm");
    if !matches!(mode, "live" | "pcm" | "peaks" | "sources") {
        return bad("Unknown monitor mode");
    }
    let solo: Vec<String> = match body.get("solo") {
        None => vec![],
        Some(value) => match serde_json::from_value(value.clone()) {
            Ok(ids) => ids,
            Err(_) => return bad("solo must be a list of source track IDs"),
        },
    };
    if solo.len() > project.tracks.len() || solo.iter().any(|id| {
        !project.track(id).is_some_and(|t| matches!(t.kind, TrackKind::Audio | TrackKind::Instrument))
    }) {
        return bad("Only instrument and audio tracks can be soloed");
    }
    if (!solo.is_empty() && (!matches!(mode, "pcm" | "live") || body.get("variation").is_some()))
        || (mode == "sources" && (body.get("variation").is_some() || body.get("from").is_none())) {
        return bad("Use sources for a specific original slice; solo only its live or PCM audio");
    }
    let peaks = mode == "peaks";
    let live = mode == "live";
    let (lo, hi) = if let Some(cmd) = body.get("variation") {
        if cmd["cmd"] != "vary_slice" {
            return bad("variation must be a vary_slice command");
        }
        match crate::commands::apply_command(Arc::make_mut(&mut project), cmd) {
            Ok(v) => (v["from_tick"].as_i64().unwrap(), v["to_tick"].as_i64().unwrap()),
            Err(e) => return bad(e),
        }
    } else {
        (0, project.length.max(project.content_end()))
    };
    let (a, b) = match (body.get("from"), body.get("to")) {
        (None, None) => (lo, hi),
        (Some(a), Some(b)) if a.is_number() && b.is_number() => {
            let m = project.meter();
            (parse_pos(a, m).unwrap(), parse_pos(b, m).unwrap())
        }
        _ => return bad("Supply both from and to in quarter-note beats"),
    };
    if a < lo || a >= b || b > hi {
        return bad("Select a non-empty range inside the song or take");
    }
    if ticks_to_seconds((b - a) as f64, project.tempo) > 1800.0 {
        return bad("One preview is limited to 30 minutes.");
    }
    let sr = project.sample_rate;
    let spt = sr as f64 * 60.0 / (project.tempo * PPQ as f64);
    let frames = (a as f64 * spt).round() as usize..(b as f64 * spt).round() as usize;
    let count = frames.len();
    if mode == "sources" {
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::task::spawn_blocking(move || {
            let maps = crate::render::source_peaks(project.clone(), &dir, frames, || tx.is_closed());
            if tx.is_closed() { return; }
            // A thumbnail has its own vertical scale. Omit silent sources
            // (including near-zero effect tails below -96 dBFS).
            let mut rows = std::collections::BTreeMap::new();
            for (t, bins) in project.tracks.iter().zip(maps) {
                let peak = bins.iter().copied().fold(0.0, f32::max);
                if peak > 0.000016 {
                    let levels: Vec<u8> = bins.iter().map(|x| (255.0 * x / peak).round() as u8).collect();
                    rows.insert(t.id.as_str(), levels);
                }
            }
            let _ = tx.send(serde_json::to_vec(&rows).unwrap());
        });
        let stream = futures_util::stream::once(rx);
        return Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CACHE_CONTROL, "no-store")
            .header("x-mix-mode", mode)
            .body(axum::body::Body::from_stream(stream)).unwrap();
    }
    let size = if peaks { count.div_ceil(STRIDE) * 4 } else { count * 8 };
    let (tx, rx) = tokio::sync::mpsc::channel(2);
    tokio::task::spawn_blocking(move || {
        let mut bins = Peaks::default();
        let mut left = count;
        crate::render::preview_solo(project, &dir, frames, &solo, |buf| {
            if tx.is_closed() || buf.is_empty() {
                return !tx.is_closed();
            }
            left -= buf.len();
            let bytes = if peaks { bins.push(buf, left == 0) } else { crate::app::stereo_pcm(buf) };
            bytes.is_empty() || tx.blocking_send(bytes).is_ok()
        });
    });
    // Pace the consumer, not the DSP thread. A dropped response closes the
    // bounded channel even when the listener is still in the lead-in.
    let stream = futures_util::stream::unfold((rx, None, 0usize), move |(mut rx, start, sent)| async move {
        let bytes = rx.recv().await?;
        let start = start.unwrap_or_else(Instant::now);
        if live {
            let due = (sent as f64 / sr as f64 - 0.35).max(0.0);
            sleep_until(start + Duration::from_secs_f64(due)).await;
        }
        let sent = sent + bytes.len() / 8;
        Some((Ok::<_, std::convert::Infallible>(bytes), (rx, Some(start), sent)))
    });
    Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, size)
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-mix-mode", mode)
        .header("x-mix-frames", count)
        .header("x-sample-rate", sr)
        .body(axum::body::Body::from_stream(stream)).unwrap()
}
