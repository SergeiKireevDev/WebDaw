//! CLAP hosting with each plugin in its own child process (the default for `daw serve`).

mod common;

use common::*;
use daw::commands::apply_command;
use daw::render::render;
use serde_json::json;
use std::path::{Path, PathBuf};

#[test]
fn hosts_clap_plugins_in_child_processes() {
    daw::clap_host::use_sandbox(PathBuf::from(env!("CARGO_BIN_EXE_daw")));
    // the same behaviour as in-process: discovery, validation, latency compensation, notes, params
    let base = host_checks();
    assert!(daw::clap_host::sandboxed());

    // a healthy pass-through plugin leaves the audio alone
    let dry = project(base.clone());
    let mut wet = project(base);
    apply_command(&mut wet, &json!({"cmd":"add_device","track":"lead","kind":"clap:dev.webdaw.test-crash"})).unwrap();
    let a = render(&dry, Path::new("."), &opts(&dry));
    let b = render(&wet, Path::new("."), &opts(&wet));
    let diff = |x: &[[f64; 2]], y: &[[f64; 2]]| x.iter().zip(y).fold(0.0f64, |m, (p, q)| m.max((p[0] - q[0]).abs()).max((p[1] - q[1]).abs()));
    assert!(diff(&a.frames, &b.frames) < 1e-6);

    // now make it abort() inside process(): this test process must survive, the render must
    // finish, and the crashed effect must be bypassed rather than silencing the track
    apply_command(&mut wet, &json!({"cmd":"set_device","device":"lead/test-crash","params":{"crash":1}})).unwrap();
    let c = render(&wet, Path::new("."), &opts(&wet));
    assert_eq!(c.frames.len(), a.frames.len());
    assert!(peak(&c.frames) > 0.05, "the track went silent after the plugin crashed");
    assert!(diff(&a.frames, &c.frames) < 1e-6, "a crashed effect should pass audio through unchanged");

    // and a later render with the plugin healthy again works (a fresh child is started)
    apply_command(&mut wet, &json!({"cmd":"set_device","device":"lead/test-crash","params":{"crash":0}})).unwrap();
    let d = render(&wet, Path::new("."), &opts(&wet));
    assert!(diff(&a.frames, &d.frames) < 1e-6);
}
