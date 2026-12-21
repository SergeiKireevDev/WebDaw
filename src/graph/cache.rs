//! Offline only. A tape holds one signal's f64 stream, in exactly the voice / channel
//! order in which the graph executed. State never needs serializing: a hit replaces
//! that signal for the entire bounce. Failed reads discard the bounce and retry cold.
use super::{Graph, Op, MACROS};
use crate::engine::BLOCK;
use crate::model::{Device, Project, Track};
use blake3::{Hash, Hasher};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

// One replaceable slot per device/signal, not a new file for every knob move.
// Never put user-provided strings in paths. Cache is disposable, not project data.
const MIB: u64 = 1024 * 1024;
const BUDGET: u64 = 2048 * MIB;

// Keep complete device outputs first. Evict old intermediate taps before
// outputs, and never touch other files (including concurrent writers' temps).
pub(crate) fn trim(project: &Path) {
    let dir = project.join(".graph-cache");
    if dir.is_symlink() {
        return;
    }
    let Ok(files) = fs::read_dir(dir) else { return };
    let mut total = 0;
    let mut slots = Vec::new();
    for file in files.flatten() {
        let path = file.path();
        let Some(stem) = path.file_stem().and_then(|n| n.to_str()) else { continue };
        let Some(ext @ ("out" | "tap")) = path.extension().and_then(|n| n.to_str()) else { continue };
        if stem.len() != 64 || !stem.bytes().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        if let Ok(m) = file.metadata() {
            slots.push((ext == "out", m.modified().ok(), m.len(), path));
            total += m.len();
        }
    }
    slots.sort_unstable();
    for (_, _, size, path) in slots {
        if total <= BUDGET {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total -= size;
        }
    }
}
static NEXT: AtomicU64 = AtomicU64::new(1);
#[derive(Default, Serialize, Debug)]
pub struct Stats {
    pub reused: Vec<String>,
    pub rebuilt: Vec<String>,
    pub skipped: Vec<String>,
}
impl Stats {
    pub fn summary(&self) -> String {
        if self.reused.is_empty() && self.rebuilt.is_empty() {
            return String::new();
        }
        format!("DSP: {} signals rendered, {} reused, {} upstream skipped\n", self.rebuilt.len(), self.reused.len(), self.skipped.len())
    }
}

pub(super) enum Tape {
    Off,
    Skip,
    Hit { reader: BufReader<File>, path: PathBuf, digest: Box<Hasher>, ok: bool },
    Write { writer: BufWriter<File>, tmp: PathBuf, path: PathBuf, digest: Box<Hasher>, len: u64 },
}
impl Drop for Tape {
    fn drop(&mut self) {
        if let Self::Write { tmp, .. } = self {
            let _ = fs::remove_file(tmp);
        }
    }
}
impl Tape {
    fn open(path: &Path, key: Hash) -> Option<Self> {
        let mut reader = BufReader::with_capacity(65536, File::open(path).ok()?);
        let mut stored = [0; 32];
        reader.read_exact(&mut stored).ok()?;
        if &stored != key.as_bytes() {
            return None;
        }
        Some(Self::Hit { reader, path: path.to_owned(), digest: Box::new(Hasher::new()), ok: true })
    }
    fn create(path: PathBuf, key: Hash) -> Self {
        let tmp = path.with_extension(format!("{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let Ok(file) = File::create_new(&tmp) else { return Self::Off };
        let mut writer = BufWriter::with_capacity(65536, file);
        if writer.write_all(key.as_bytes()).is_err() {
            let _ = fs::remove_file(tmp);
            return Self::Off;
        }
        Self::Write { writer, tmp, path, digest: Box::new(Hasher::new()), len: 0 }
    }
    pub(super) fn replay(&mut self, dst: &mut [f64]) -> bool {
        match self {
            Self::Skip => true,
            Self::Hit { reader, digest, ok, .. } => {
                let mut scratch = [0; BLOCK * 8];
                let bytes = &mut scratch[..dst.len() * 8];
                *ok &= reader.read_exact(bytes).is_ok();
                digest.update(bytes);
                for (d, b) in dst.iter_mut().zip(bytes.chunks_exact(8)) {
                    *d = f64::from_le_bytes(b.try_into().unwrap());
                }
                true
            }
            _ => false,
        }
    }
    pub(super) fn record(&mut self, src: &[f64]) {
        if let Self::Write { writer, digest, len, path, .. } = self {
            let mut scratch = [0; BLOCK * 8];
            let bytes = &mut scratch[..src.len() * 8];
            for (b, x) in bytes.chunks_exact_mut(8).zip(src) {
                b.copy_from_slice(&x.to_le_bytes());
            }
            *len += bytes.len() as u64;
            let cap = if path.extension().is_some_and(|s| s == "out") { 512 * MIB } else { 128 * MIB };
            if *len > cap || writer.write_all(bytes).is_err() {
                *self = Self::Off;
                return;
            }
            digest.update(bytes);
        }
    }
    fn valid(&mut self) -> bool {
        if let Self::Hit { reader, path, digest, ok } = self {
            let mut footer = [0; 32];
            if !*ok
                || reader.read_exact(&mut footer).is_err()
                || digest.finalize().as_bytes() != &footer
                || !matches!(reader.read(&mut [0]), Ok(0))
            {
                let _ = fs::remove_file(path);
                return false;
            }
        }
        true
    }
    fn publish(&mut self) {
        if let Self::Write { writer, tmp, path, digest, .. } = self {
            if writer.write_all(digest.finalize().as_bytes()).is_ok() && writer.flush().is_ok() {
                let _ = fs::rename(tmp, path);
            }
        }
    }
}

fn hash(v: impl Serialize) -> Hash {
    blake3::hash(&serde_json::to_vec(&v).unwrap())
}
// Graph FX input dependencies follow the actual track routes. Don't assume a
// plugin, an external audio file or a backwards legacy sidechain is repeatable.
// None means 'do not reuse', propagated only to readers of that source.
pub(crate) struct Plan {
    dir: PathBuf,
    clock: Hash,
    pub stats: Stats,
    pub incoming: Vec<Option<Hash>>,
    pub keys: Vec<Option<Hash>>,
}
impl Plan {
    pub fn new(dir: &Path, p: &Project, sr: f64, start: i64, play: usize, total: usize) -> Option<Self> {
        if !dir.join("project.json").is_file() || !p.tracks.iter().flat_map(Track::devices).any(|d| super::default_code(&d.kind).is_some())
        {
            return None;
        }
        let dir = dir.join(".graph-cache");
        if dir.is_symlink() {
            return None;
        }
        fs::create_dir_all(&dir).ok()?;
        let clock = hash(("graph-v2", sr, p.tempo, start, play, total, BLOCK, crate::engine::CHUNK));
        Some(Self { dir, clock, stats: Stats::default(), incoming: vec![Some(clock); p.tracks.len()], keys: vec![None; p.tracks.len()] })
    }
    pub fn feed(&mut self, to: usize, from: Option<Hash>, gain: f64) {
        self.incoming[to] = self.incoming[to].zip(from).map(|(a, b)| hash((a.as_bytes(), b.as_bytes(), gain)));
    }
    pub fn source(&self, i: usize, t: &Track, takes: Option<Hash>) -> Option<Hash> {
        use crate::model::TrackKind::*;
        match t.kind {
            Bus | Master => self.incoming[i],
            Audio => None,
            Instrument => {
                let notes = hash((&t.clips, t.id.as_str()));
                let source = takes.map_or(notes, |h| hash((notes.as_bytes(), h.as_bytes())));
                self.after(t, t.instrument.as_ref()?, Some(source), Some(self.clock))
            }
        }
    }
    pub fn after(&self, t: &Track, d: &Device, input: Option<Hash>, key: Option<Hash>) -> Option<Hash> {
        if d.kind.starts_with("clap:") || d.kind == "sampler" {
            return None;
        }
        let prefix = format!("{}:", d.id);
        let lanes: Vec<_> = t.automation.iter().filter(|l| l.target.starts_with(&prefix)).collect();
        Some(hash((input?.as_bytes(), key?.as_bytes(), d, lanes)))
    }
    pub fn output(&self, t: &Track, pre: Option<Hash>, delay: usize) -> Option<Hash> {
        let lanes: Vec<_> = t.automation.iter().filter(|l| l.target == "volume" || l.target == "pan").collect();
        Some(hash((pre?.as_bytes(), delay, t.volume_db, t.pan, t.mute, lanes)))
    }
    pub fn silence(&self) -> Hash {
        hash("no key")
    }

    pub fn attach(&mut self, g: &mut Graph, t: &Track, d: &Device, input: Option<Hash>, key: Option<Hash>) {
        let parameter = |name: &str| {
            let target = format!("{}:{name}", d.id);
            let lanes: Vec<_> = t.automation.iter().filter(|l| l.target == target).collect();
            hash((d.params.get(name), lanes))
        };
        // Attack/release affect when voice slots are retired. Level is strictly downstream.
        let base = if g.effect {
            self.clock
        } else {
            hash((self.clock.as_bytes(), &t.clips, parameter("attack").as_bytes(), parameter("release").as_bytes()))
        };
        let mut keys: Vec<Option<Hash>> = vec![];
        for n in &g.nodes {
            let mut h = Hasher::new();
            h.update(base.as_bytes());
            h.update(d.kind.as_bytes());
            // An instrument's input is its preloaded sample map; effects have a live stream instead.
            if n.ops.contains(&Op::Take) {
                h.update(b"take-v1");
                h.update(input.expect("take has a map digest").as_bytes());
            }
            if n.ops.contains(&Op::Noise) {
                h.update(&n.noise_seed.to_le_bytes());
            }
            let mut known = true;
            for op in &n.ops {
                let dependency = match *op {
                    Op::Wire(j) => keys[j],
                    Op::Macro(j) => Some(parameter(MACROS[j])),
                    Op::Input => input,
                    Op::Key => key,
                    _ => {
                        h.update(format!("{op:?};").as_bytes());
                        continue;
                    }
                };
                if let Some(fp) = dependency {
                    h.update(fp.as_bytes());
                } else {
                    known = false;
                }
            }
            keys.push(known.then(|| h.finalize()));
        }
        let mut needed = vec![false; g.nodes.len()];
        *needed.last_mut().unwrap() = true;
        g.tapes = (0..g.nodes.len()).map(|_| Tape::Skip).collect();
        // Work backwards: a cached mix means we don't even open its parent files.
        for (i, n) in g.nodes.iter().enumerate().rev() {
            let label = format!("{}:{}", d.id, n.name);
            if !needed[i] {
                self.stats.skipped.push(label);
                continue;
            }
            let path = self.dir.join(hash((&d.id, &n.name)).to_hex().as_str()).with_extension(if n.name == "out" { "out" } else { "tap" });
            if let Some(hit) = keys[i].and_then(|k| Tape::open(&path, k)) {
                self.stats.reused.push(label);
                g.tapes[i] = hit;
            } else {
                self.stats.rebuilt.push(label);
                g.tapes[i] = keys[i].map_or(Tape::Off, |k| Tape::create(path, k));
                for &j in &n.parents {
                    needed[j] = true;
                }
            }
        }
    }
}

impl Graph {
    /// Hash the actual loaded PCM, not a path or mtime. This also distinguishes missing
    /// assets from loaded ones. Only take readers, their children and routed FX depend on it.
    pub(crate) fn take_digest(&self) -> Option<Hash> {
        if !self.nodes.iter().any(|n| n.ops.contains(&Op::Take)) {
            return None;
        }
        let mut h = Hasher::new();
        let mut pcm = |data: &crate::instruments::AudioData, descriptor: Hash| {
            h.update(descriptor.as_bytes());
            h.update(&(data.frames.len() as u64).to_le_bytes());
            let mut bytes = [0; 4096];
            for frames in data.frames.chunks(256) {
                for (b, x) in bytes.chunks_exact_mut(8).zip(frames.iter().flatten()) {
                    b.copy_from_slice(&x.to_le_bytes());
                }
                h.update(&bytes[..frames.len() * 16]);
            }
        };
        if self.zones.is_empty() {
            if let Some(data) = &self.sample {
                pcm(data, hash("root-60"));
            }
        }
        for z in &self.zones {
            pcm(&z.data, hash((z.root, z.lo, z.hi, z.vel_lo, z.vel_hi, z.tune, z.gain)));
        }
        Some(h.finalize())
    }
    pub(crate) fn tapes_valid(&mut self) -> bool {
        self.tapes.iter_mut().all(Tape::valid)
    }
    pub(crate) fn publish(&mut self) {
        for t in &mut self.tapes {
            t.publish();
        }
    }
}
