//! How fast does Surge XT render single notes on this machine?
//!
//!     cargo run --release --example surge_bench -- [patches|random] [THREADS] [RENDERS_PER_THREAD] [SECONDS]
//!
//! Each render is one note (pitch 48..72, held for two thirds of the clip) at 44.1 kHz stereo,
//! from either a factory/third-party patch or a parameter set drawn uniformly over every
//! parameter Surge exposes. Every thread owns one plugin instance and reuses it.

use daw::clap_host::{self, ClapInstance};
use daw::dsp::Frame;
use daw::instruments::Instrument;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const KIND: &str = "clap:org.surge-synth-team.surge-xt";
const SR: f64 = 44100.0;
const BLOCK: usize = 512;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn patches() -> Vec<PathBuf> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut out = Vec::new();
    let mut stack = vec![PathBuf::from(&home).join(".local/share/surge-xt/patches_factory"), PathBuf::from(&home).join(".local/share/surge-xt/patches_3rdparty")];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "fxp") {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

#[derive(Default)]
struct Stats {
    setup: Vec<f64>,
    render: Vec<f64>,
    silent: usize,
    create: f64,
}

fn worker(id: u64, mode: &str, n: usize, secs: f64, all: &[PathBuf]) -> Stats {
    let mut st = Stats::default();
    let mut rng = Rng(0x9E3779B97F4A7C15 ^ (id + 1).wrapping_mul(0xD1B54A32D192ED03));
    let t = Instant::now();
    let mut inst = ClapInstance::new(KIND, SR).expect("Surge XT");
    st.create = t.elapsed().as_secs_f64();
    let spec = clap_host::spec(KIND).expect("spec");
    // BENCH_RANDOM=all also draws the enumerated parameters; BENCH_SKIP is a comma list of
    // prefixes of parameter names to leave alone.
    let all_kinds = std::env::var("BENCH_RANDOM").is_ok_and(|v| v == "all");
    let skip: Vec<String> = std::env::var("BENCH_SKIP").map(|v| v.split(',').filter(|s| !s.is_empty()).map(|s| s.to_lowercase()).collect()).unwrap_or_default();
    let keep = |name: &str| { let n = name.to_lowercase(); !skip.iter().any(|s| n.starts_with(s.as_str())) };
    let frames = (secs * SR) as usize;
    let off_at = frames * 2 / 3;
    let mut buf = vec![[0.0f64; 2] as Frame; BLOCK];
    let wait = Duration::from_micros(std::env::var("BENCH_WAIT_US").ok().and_then(|s| s.parse().ok()).unwrap_or(10_000));
    let settle: usize = std::env::var("BENCH_SETTLE").ok().and_then(|s| s.parse().ok()).unwrap_or(8);
    for _ in 0..n {
        let t = Instant::now();
        let mut label = String::new();
        if mode == "random" {
            for p in spec.params.iter().filter(|p| keep(p.name) && (all_kinds || p.options.is_empty())) {
                let v = p.min + rng.unit() * (p.max - p.min);
                inst.set_param(p.name, if p.options.is_empty() { v } else { v.round() });
            }
        } else {
            let file = &all[(rng.next() % all.len() as u64) as usize];
            label = file.file_name().unwrap().to_string_lossy().into_owned();
            let before = inst.param_values();
            if let Err(e) = inst.load_preset_file(file) {
                eprintln!("{e}");
                continue;
            }
            // Once audio is running, Surge loads a patch on a background thread and mutes the
            // engine until it is done, so keep the audio callback turning until the parameter
            // values change (or 250 ms pass: the same patch drawn twice changes nothing).
            let waited = Instant::now();
            loop {
                inst.process(&mut buf[..BLOCK]);
                if (inst.param_values() != before && waited.elapsed() >= wait) || waited.elapsed() > Duration::from_millis(250) {
                    break;
                }
                std::thread::sleep(Duration::from_micros(100));
            }
        }
        for _ in 0..settle {
            inst.process(&mut buf[..BLOCK]);
        }
        st.setup.push(t.elapsed().as_secs_f64());

        let pitch = 48 + (rng.next() % 25) as u8;
        let t = Instant::now();
        inst.note_on(pitch, 100);
        let (mut done, mut released, mut energy) = (0usize, false, 0.0f64);
        while done < frames {
            let len = BLOCK.min(frames - done);
            if !released && done >= off_at {
                inst.note_off(pitch);
                released = true;
            }
            for f in buf[..len].iter_mut() {
                *f = [0.0, 0.0];
            }
            inst.process(&mut buf[..len]);
            for f in &buf[..len] {
                energy += f[0] * f[0] + f[1] * f[1];
            }
            done += len;
        }
        st.render.push(t.elapsed().as_secs_f64());
        let rms = (energy / (2.0 * frames as f64)).sqrt();
        if std::env::var_os("BENCH_VERBOSE").is_some() {
            eprintln!("{:7.2} ms  rms {:8.5}  pitch {pitch}  {label}", st.render.last().unwrap() * 1e3, rms);
        }
        if rms.is_nan() || rms <= 1e-3 {
            st.silent += 1; // below -60 dBFS, or not finite
        }
    }
    st
}

fn pct(v: &mut [f64], q: f64) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[((v.len() - 1) as f64 * q) as usize]
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let mode = a.first().map(|s| s.as_str()).unwrap_or("patches").to_string();
    let threads: usize = a.get(1).and_then(|s| s.parse().ok()).unwrap_or(1);
    let n: usize = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(100);
    let secs: f64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(3.0);
    let all = patches();
    assert!(clap_host::find(KIND).is_some(), "Surge XT is not installed");
    assert!(mode == "random" || !all.is_empty(), "no Surge patches found");

    if mode == "list" {
        for p in &clap_host::spec(KIND).expect("spec").params {
            println!("{}\t{}\t{}\t{}\t{}", p.name, p.min, p.max, p.default, p.options.len());
        }
        return;
    }
    let t = Instant::now();
    let stats: Vec<Stats> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..threads).map(|i| { let (m, all) = (&mode, &all); s.spawn(move || worker(i as u64, m, n, secs, all)) }).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let wall: Duration = t.elapsed();

    let mut render: Vec<f64> = stats.iter().flat_map(|s| s.render.iter().copied()).collect();
    let mut setup: Vec<f64> = stats.iter().flat_map(|s| s.setup.iter().copied()).collect();
    let silent: usize = stats.iter().map(|s| s.silent).sum();
    let create = stats.iter().map(|s| s.create).sum::<f64>() / threads as f64;
    let count = render.len();
    let mean = render.iter().sum::<f64>() / count as f64;
    let smean = setup.iter().sum::<f64>() / setup.len() as f64;
    println!(
        "{mode:8} threads={threads:2} renders={count:5} clip={secs}s | render ms mean={:.1} p50={:.1} p90={:.1} p99={:.1} | setup ms mean={:.2} | create {:.0} ms | {:.0}x realtime/core | {:.0} sounds/s | silent {:.1}%",
        mean * 1e3,
        pct(&mut render, 0.5) * 1e3,
        pct(&mut render, 0.9) * 1e3,
        pct(&mut render, 0.99) * 1e3,
        smean * 1e3,
        create * 1e3,
        secs / mean,
        count as f64 / wall.as_secs_f64(),
        100.0 * silent as f64 / count as f64,
    );
    let _ = pct(&mut setup, 0.5);
}
