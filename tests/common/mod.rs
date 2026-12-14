//! Shared CLAP host checks, run once with plugins in-process and once sandboxed.
#![allow(dead_code)]

use daw::commands::apply_command;
use daw::model::Project;
use daw::render::{render, RenderOpts};
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;

pub fn project(cmds: Value) -> Project {
    let mut p = Project::new("test");
    for c in cmds.as_array().unwrap() {
        apply_command(&mut p, c).unwrap_or_else(|e| panic!("{c}: {e}"));
    }
    p
}

pub fn opts(p: &Project) -> RenderOpts {
    RenderOpts { from: 0, to: 3840, tail: 0.25, oversample: 1, sample_rate: None, tracks: vec![], dry_master: false, ..RenderOpts::full(p) }
}

pub fn peak(frames: &[[f64; 2]]) -> f64 {
    frames.iter().fold(0.0f64, |m, f| m.max(f[0].abs()).max(f[1].abs()))
}

/// Build the test plugins, install them in a temp CLAP_PATH, and run the host checks.
/// Returns the base project commands for further tests.
pub fn host_checks() -> Value {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let target = root.join("target/clap-test");
    let status = Command::new(env!("CARGO")).current_dir(root).args(["build", "--release", "-p", "clap-test", "--target-dir"]).arg(&target).status().expect("cargo");
    assert!(status.success(), "building the test plugin failed");
    let dir = std::env::temp_dir().join(format!("daw-clap-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::copy(target.join("release/libclap_test.so"), dir.join("test.clap")).unwrap();
    std::env::set_var("CLAP_PATH", &dir);
    // the sine plugin's patch library: "<level> <octave>" files
    let presets = dir.join("presets");
    std::fs::create_dir_all(presets.join("Bright")).unwrap();
    std::fs::write(presets.join("Bright/Up.tsp"), "0.25 1").unwrap();
    std::fs::write(presets.join("Low.tsp"), "0.8 -1").unwrap();
    std::fs::write(presets.join("notes.txt"), "not a preset").unwrap();
    std::env::set_var("CLAP_TEST_PRESETS", &presets);

    // discovery
    let kinds: Vec<&str> = daw::clap_host::plugins().iter().map(|p| p.kind).collect();
    assert!(kinds.contains(&"clap:dev.webdaw.test-gain") && kinds.contains(&"clap:dev.webdaw.test-sine"), "found {kinds:?}");
    let gain = daw::devices::spec("clap:dev.webdaw.test-gain").unwrap();
    assert!(!gain.instrument);
    assert_eq!(gain.params.len(), 1);
    assert_eq!((gain.params[0].name, gain.params[0].min, gain.params[0].max, gain.params[0].default), ("gain", 0.0, 4.0, 1.0));
    assert!(daw::devices::spec("clap:dev.webdaw.test-sine").unwrap().instrument);
    let doc = daw::summary::describe("device:clap:dev.webdaw.test-gain").unwrap();
    assert!(doc.contains("gain") && doc.contains("Test Gain"), "{doc}");

    // validation goes through the same path as built-in devices
    let mut p = project(json!([{"cmd":"add_track","name":"Lead","preset":"saw_bass"}]));
    let err = apply_command(&mut p, &json!({"cmd":"add_device","track":"lead","kind":"clap:dev.webdaw.test-gain","params":{"gain":9}})).unwrap_err();
    assert!(err.contains("out of range"), "{err}");
    let err = apply_command(&mut p, &json!({"cmd":"add_device","track":"lead","kind":"clap:nope"})).unwrap_err();
    assert!(err.contains("unknown device kind"), "{err}");

    // effect: gain 0.5 through a plugin that delays by 32 samples and reports it.
    // With latency compensation the result is exactly half the dry render, sample for sample.
    let base = json!([
        {"cmd":"set_project","tempo":120},
        {"cmd":"add_track","name":"Lead","preset":"saw_bass","volume_db":-12},
        {"cmd":"add_track","name":"Other","preset":"saw_bass","volume_db":-12},
        {"cmd":"add_clip","track":"lead","start":"1.1.0","length":"1b","notes":"A2 1.1.0 1/4; E3 1.2.0 1/4; A3 1.3.0 1/2"},
        {"cmd":"add_clip","track":"other","start":"1.1.0","length":"1b","notes":"C4 1.1.0 1/2; G4 1.3.0 1/2"},
    ]);
    let dry = project(base.clone());
    let mut wet = project(base.clone());
    let res = apply_command(&mut wet, &json!({"cmd":"add_device","track":"lead","kind":"clap:dev.webdaw.test-gain","params":{"gain":1.0}})).unwrap();
    assert!(wet.track("lead").unwrap().effects[0].id.ends_with("test-gain"), "device id from the plugin name: {res:?}");
    let a = render(&dry, Path::new("."), &opts(&dry));
    let b = render(&wet, Path::new("."), &opts(&wet));
    assert_eq!(a.frames.len(), b.frames.len());
    assert!(peak(&a.frames) > 0.05);
    // unity gain: plugin on one track, the other track untouched; the mix must null against dry
    let diff = a.frames.iter().zip(&b.frames).fold(0.0f64, |m, (x, y)| m.max((x[0] - y[0]).abs()).max((x[1] - y[1]).abs()));
    assert!(diff < 1e-6, "plugin latency is not compensated: residual {diff}");

    // the gain parameter reaches the plugin
    let mut solo_dry = project(base.clone());
    apply_command(&mut solo_dry, &json!({"cmd":"remove_track","track":"other"})).unwrap();
    let mut solo_wet = solo_dry.clone();
    apply_command(&mut solo_wet, &json!({"cmd":"add_device","track":"lead","kind":"clap:dev.webdaw.test-gain","params":{"gain":0.5}})).unwrap();
    let a = render(&solo_dry, Path::new("."), &opts(&solo_dry));
    let b = render(&solo_wet, Path::new("."), &opts(&solo_wet));
    let diff = a.frames.iter().zip(&b.frames).fold(0.0f64, |m, (x, y)| m.max((x[0] * 0.5 - y[0]).abs()));
    assert!(diff < 1e-6, "gain 0.5 residual {diff}");

    // instrument: A4 from the sine plugin is 440 Hz, and its level param scales the output
    let sine = |level: f64| {
        let p = project(json!([
            {"cmd":"set_project","tempo":120},
            {"cmd":"add_track","name":"Sine","instrument":"clap:dev.webdaw.test-sine"},
            {"cmd":"set_device","device":"sine/test-sine","params":{"level":level}},
            {"cmd":"add_clip","track":"sine","start":"1.1.0","length":"1b","notes":"A4 1.1.0 1b"},
        ]));
        render(&p, Path::new("."), &opts(&p))
    };
    let r = sine(0.5);
    let sr = r.sample_rate as usize;
    let win = &r.frames[sr / 4..sr / 4 + sr];
    let crossings = win.windows(2).filter(|w| w[0][0] < 0.0 && w[1][0] >= 0.0).count();
    assert!((439..=441).contains(&crossings), "expected 440 Hz, counted {crossings} cycles in one second");
    let quiet = sine(0.25);
    let ratio = peak(&quiet.frames) / peak(&r.frames);
    assert!((ratio - 0.5).abs() < 1e-3, "level param: ratio {ratio}");
    // note off is delivered: silence after the note ends (2 s at 120 BPM)
    assert!(peak(&r.frames[2 * sr + 64..]) < 1e-9, "sine keeps sounding after note off");

    patch_checks(&dir);
    base
}

/// A plugin's own presets: found through its discovery factory, loaded by the plugin, saved
/// into the project as plugin state, and restored before params on every render.
fn patch_checks(tmp: &Path) {
    const SINE: &str = "clap:dev.webdaw.test-sine";
    // The plugin declares a default of 0 for "level" but starts at 0.5. The spec carries the
    // value it starts with, so a new device is not silenced by its declared defaults.
    assert_eq!(daw::devices::spec(SINE).unwrap().params[0].default, 0.5);
    let fresh = project(json!([
        {"cmd":"add_track","name":"Sine","instrument":SINE},
        {"cmd":"add_clip","track":"sine","start":"1.1.0","length":"1b","notes":"A4 1.1.0 1b"},
    ]));
    let r = render(&fresh, Path::new("."), &opts(&fresh));
    assert!((peak(&r.frames) - 0.5).abs() < 1e-3, "a new plugin device should sound as the plugin starts: peak {}", peak(&r.frames));

    // discovery: only files with the declared extension, named by their path in the library
    let names: Vec<String> = daw::clap_host::presets(SINE).iter().map(|p| p.name.clone()).collect();
    assert_eq!(names, ["Bright/Up", "Low"]);
    let doc = daw::summary::describe(&format!("patches:{SINE}")).unwrap();
    assert!(doc.contains("2 patches") && doc.contains("Bright (1)"), "{doc}");
    let doc = daw::summary::describe(&format!("patches:{SINE} up")).unwrap();
    assert!(doc.contains("Bright/Up") && !doc.contains("Low"), "{doc}");
    assert!(daw::summary::describe(&format!("device:{SINE}")).unwrap().contains("patches: 2"));

    // loading needs the plugin, so it goes through the store
    let mut p = Project::new("t");
    let err = apply_command(&mut p, &json!({"cmd":"add_track","name":"Sine","instrument":SINE,"patch":"Up"})).unwrap_err();
    assert!(err.contains("running server"), "{err}");

    let dir = tmp.join("patch-project");
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = daw::store::Store::open(&dir).unwrap();
    let apply = |store: &mut daw::store::Store, cmd: Value| store.apply(&[cmd], "test", "", false, None).map_err(|e| e.message);
    apply(&mut store, json!({"cmd":"add_track","name":"Sine","instrument":SINE,"patch":"up"})).unwrap();
    apply(&mut store, json!({"cmd":"add_clip","track":"sine","start":"1.1.0","length":"1b","notes":"A4 1.1.0 1b"})).unwrap();
    let dev = store.project.track("sine").unwrap().instrument.clone().unwrap();
    assert_eq!(dev.patch.as_deref(), Some("Bright/Up"));
    assert_eq!(dev.params["level"], 0.25, "the device shows the patch's param values");
    let state = dev.state.clone().expect("the plugin state is saved in the project");
    assert!(dir.join(&state).is_file() && state.starts_with("plugin-state/"), "{state}");

    // the octave shift exists only in the state: A4 one octave up is 880 Hz, at the patch's level
    let cycles = |p: &Project| {
        let r = render(p, &dir, &opts(p));
        let sr = r.sample_rate as usize;
        let win = &r.frames[sr / 4..sr / 4 + sr];
        (win.windows(2).filter(|w| w[0][0] < 0.0 && w[1][0] >= 0.0).count(), peak(&r.frames))
    };
    let (hz, level) = cycles(&store.project);
    assert!((878..=882).contains(&hz), "patch state not restored: {hz} Hz");
    assert!((level - 0.25).abs() < 1e-3, "patch level {level}");
    assert!(daw::summary::project_summary(&store.project).contains("patch=\"Bright/Up\"\n"), "no params changed since the patch: {}", daw::summary::project_summary(&store.project));

    // params adjust the patch without undoing it
    apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","params":{"level":0.5}})).unwrap();
    let (hz, level) = cycles(&store.project);
    assert!((878..=882).contains(&hz) && (level - 0.5).abs() < 1e-3, "{hz} Hz at {level}");
    assert!(daw::summary::project_summary(&store.project).contains("patch=\"Bright/Up\" (level=0.5)"));

    // a project reopened from disk renders the same
    let reopened = daw::store::Store::open(&dir).unwrap();
    assert_eq!(cycles(&reopened.project), (hz, level));

    // switching patch, by full name; then back to the plugin's own starting sound
    apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","patch":"Low"})).unwrap();
    let (hz, level) = cycles(&store.project);
    assert!((219..=221).contains(&hz) && (level - 0.8).abs() < 1e-3, "{hz} Hz at {level}");
    apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","patch":null})).unwrap();
    let dev = store.project.track("sine").unwrap().instrument.clone().unwrap();
    assert!(dev.state.is_none() && dev.patch.is_none());
    let (hz, level) = cycles(&store.project);
    assert!((439..=441).contains(&hz) && (level - 0.5).abs() < 1e-3, "{hz} Hz at {level}");
    store.undo("test", false).unwrap();
    assert_eq!(store.project.track("sine").unwrap().instrument.as_ref().unwrap().patch.as_deref(), Some("Low"));

    // a preset file outside the library, by path; and errors that say what exists
    std::fs::write(dir.join("mine.tsp"), "0.1 2").unwrap();
    apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","patch":"mine.tsp"})).unwrap();
    assert!((1758..=1762).contains(&cycles(&store.project).0));
    let err = apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","patch":"brigh"})).unwrap_err();
    assert!(err.contains("no patch") && err.contains("Bright/Up"), "{err}");
    let err = apply(&mut store, json!({"cmd":"add_track","name":"S","patch":"Low"})).unwrap_err();
    assert!(err.contains("built-in device"), "{err}");
    std::fs::write(dir.join("broken.tsp"), "loud").unwrap();
    let err = apply(&mut store, json!({"cmd":"set_device","device":"sine/test-sine","patch":"broken.tsp"})).unwrap_err();
    assert!(err.contains("could not load"), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}
