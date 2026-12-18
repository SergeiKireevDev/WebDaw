//! The project store (transactions, history, what it reads from the project folder) and the
//! musical time and pitch notation commands use.

use daw::store::Store;
use daw::time::*;
use daw::wav::{encode, BitDepth};
use serde_json::json;
use std::path::PathBuf;

const M: Meter = Meter { num: 4, den: 4 };
const W: Meter = Meter { num: 6, den: 8 };

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("daw-store-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn transactions_are_checked_and_labelled() {
    let dir = tmp("tx");
    let mut s = Store::open(&dir).unwrap();
    assert!(!s.can_undo() && !s.can_redo());
    assert_eq!(s.undo("a", true).unwrap_err(), "nothing to undo");
    assert!(s.redo("a").is_err());
    let e = s.apply(&[], "a", "", false, None).unwrap_err();
    assert!(e.message.contains("no commands"));

    let r = s.apply(&[json!({"cmd":"add_track","name":"Bass"})], "ada", "", false, Some(0)).unwrap();
    assert_eq!(r["revision"], 1);
    // a stale revision is refused, with the way out
    let e = s.apply(&[json!({"cmd":"set_project","tempo":90})], "ada", "", false, Some(0)).unwrap_err();
    assert!(e.message.contains("someone else changed it"), "{}", e.message);
    // a dry run checks without changing
    let r = s.apply(&[json!({"cmd":"set_project","tempo":90})], "ada", "", true, None).unwrap();
    assert_eq!(r["dry_run"], true);
    assert_eq!(s.project.tempo, 120.0);
    // a failing command names its position and changes nothing
    let e = s.apply(&[json!({"cmd":"set_project","tempo":90}), json!({"cmd":"set_track","track":"nope"})], "ada", "", false, None).unwrap_err();
    assert_eq!(e.index, 1);
    assert_eq!(s.project.tempo, 120.0);
    // default labels: the command and what it is about, or how many there were
    s.apply(&[json!({"cmd":"set_track","track":"bass","volume_db":-3})], "ada", "", false, None).unwrap();
    s.apply(&[json!({"cmd":"set_project","tempo":100}), json!({"cmd":"set_project","tempo":101})], "ada", "", false, None).unwrap();
    let labels: Vec<String> = s.history.iter().map(|h| h.label.clone()).collect();
    assert!(labels.iter().any(|l| l == "set_track bass"), "{labels:?}");
    assert!(labels.iter().any(|l| l == "set_project +1 more"), "{labels:?}");
    // redo after undo, then a new edit clears the redo stack
    s.undo("ada", false).unwrap();
    assert!(s.can_redo());
    s.redo("ada").unwrap();
    s.undo("ada", false).unwrap();
    s.apply(&[json!({"cmd":"set_project","tempo":110})], "ada", "", false, None).unwrap();
    assert!(!s.can_redo());
    // and it was all saved
    let again = Store::open(&dir).unwrap();
    assert_eq!(again.project.tempo, 110.0);
}

#[test]
fn the_store_reads_lengths_and_sample_maps_from_the_folder() {
    let dir = tmp("files");
    std::fs::create_dir_all(dir.join("audio")).unwrap();
    std::fs::create_dir_all(dir.join("samples/piano")).unwrap();
    let two_secs: Vec<[f64; 2]> = vec![[0.1, 0.1]; 96000];
    std::fs::write(dir.join("audio/take.wav"), encode(&two_secs, 48000, BitDepth::I16, false)).unwrap();
    for n in ["C3", "C4_v1", "C4_v2", "G4"] {
        std::fs::write(dir.join(format!("samples/piano/{n}.wav")), encode(&two_secs[..4800], 48000, BitDepth::I16, false)).unwrap();
    }
    std::fs::write(dir.join("samples/piano/readme.txt"), "not a sample").unwrap();
    let mut s = Store::open(&dir).unwrap();
    s.apply(&[json!({"cmd":"set_project","tempo":120}), json!({"cmd":"add_track","name":"Vox","kind":"audio"})], "a", "", false, None).unwrap();
    // two seconds at 120 BPM is 4 beats; slower (stretched) or transposed down is longer
    s.apply(&[json!({"cmd":"add_audio_clip","track":"vox","path":"audio/take.wav","start":0})], "a", "", false, None).unwrap();
    assert_eq!(s.project.tracks[0].clips[0].length, 4 * 960);
    s.apply(&[json!({"cmd":"add_audio_clip","track":"vox","path":"audio/take.wav","start":"5.1.0","stretch":2,"offset":1})], "a", "", false, None).unwrap();
    assert_eq!(s.project.tracks[0].clips[1].length, 4 * 960, "one second left, played twice as long");
    s.apply(&[json!({"cmd":"add_audio_clip","track":"vox","path":"audio/missing.wav","start":"9.1.0"})], "a", "", false, None).unwrap();
    assert_eq!(s.project.tracks[0].clips[2].length, 4 * 960, "a missing file gets the default length");

    s.apply(&[json!({"cmd":"add_track","name":"Keys","instrument":"sampler","zones":{"folder":"samples/piano"}})], "a", "", false, None).unwrap();
    let zones = &s.project.track("keys").unwrap().instrument.as_ref().unwrap().zones;
    assert_eq!(zones.len(), 4, "every WAV of the folder, nothing else");
    assert!(zones.iter().any(|z| z.root == 48) && zones.iter().any(|z| z.root == 67));
    s.apply(&[json!({"cmd":"set_device","device":"keys/sampler","zones":{"folder":"samples/piano","match":"C4"}})], "a", "", false, None).unwrap();
    assert_eq!(s.project.track("keys").unwrap().instrument.as_ref().unwrap().zones.len(), 2);
    let e = s.apply(&[json!({"cmd":"set_device","device":"keys/sampler","zones":{"folder":"samples/none"}})], "a", "", false, None).unwrap_err();
    assert!(e.message.contains("samples/none"), "{}", e.message);
}

#[test]
fn positions_and_durations() {
    assert_eq!(parse_pos(&json!(4), M).unwrap(), 3840);
    assert_eq!(parse_pos(&json!(1.5), M).unwrap(), 1440);
    assert_eq!(parse_pos(&json!("3"), M).unwrap(), 2 * 3840);
    assert!(parse_pos(&json!(true), M).unwrap_err().contains("bar.beat.tick"));
    for bad in ["", "1.2.3.4", "x.1", "1.0.0"] {
        assert!(parse_pos_str(bad, M).is_err(), "{bad:?}");
    }
    // 6/8: a bar is six eighths
    assert_eq!(W.ticks_per_bar(), 6 * 480);
    assert_eq!(parse_pos_str("2.1.0", W).unwrap(), 2880);
    assert_eq!(format_pos(2880 + 480, W), "2.2.0");

    assert_eq!(parse_dur(&json!(2), M).unwrap(), 1920);
    assert_eq!(parse_dur(&json!("1/16"), M).unwrap(), 240);
    assert_eq!(parse_dur(&json!("1.5b"), M).unwrap(), 5760);
    assert_eq!(parse_dur(&json!("3"), M).unwrap(), 2880);
    assert_eq!(parse_dur(&json!("1/2t"), M).unwrap(), 1280);
    assert!(parse_dur(&json!(null), M).is_err());
    for bad in ["1/0", "a/4", "1/b", "xb", "quarter"] {
        assert!(parse_dur_str(bad, M).is_err(), "{bad:?}");
    }
    assert_eq!(format_dur(320, M), "1/12", "triplets");
    assert_eq!(format_dur(7, M), "t7", "odd lengths in ticks");
    assert_eq!(format_dur(0, M), "t0");
    assert_eq!(format_dur(3840 * 3, M), "3b");
}

#[test]
fn pitches_and_seconds() {
    assert_eq!(parse_pitch("127").unwrap(), 127);
    assert!(parse_pitch("128").unwrap_err().contains("out of range"));
    assert!(parse_pitch("-1").is_err());
    assert_eq!(parse_pitch("c#-1").unwrap(), 1);
    assert_eq!(parse_pitch("Cbb4").unwrap(), 58);
    assert_eq!(parse_pitch("HAT").unwrap(), 42);
    assert!(parse_pitch("H2").unwrap_err().contains("note name"));
    assert!(parse_pitch("C").is_err());
    assert!(parse_pitch("").is_err());
    assert_eq!(parse_pitch("G9").unwrap(), 127);
    assert!(parse_pitch("G#9").unwrap_err().contains("out of MIDI range"));
    assert_eq!(pitch_from_value(&json!(64)).unwrap(), 64);
    assert!(pitch_from_value(&json!(300)).is_err());
    assert_eq!(pitch_from_value(&json!("E4")).unwrap(), 64);
    assert!(pitch_from_value(&json!([60])).is_err());
    assert_eq!(pitch_name(0), "C-1");
    assert_eq!(ticks_to_seconds(960.0, 60.0), 1.0);
    assert!((seconds_to_ticks(ticks_to_seconds(1234.0, 97.0), 97.0) - 1234.0).abs() < 1e-9);
}
