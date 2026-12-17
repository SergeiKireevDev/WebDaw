//! The edit commands: every documented example applies, every option does what it says, and
//! every refusal explains itself.

use daw::commands::{apply_command, command_docs, parse_notes, parse_sample_name, safe_path};
use daw::model::{Project, TrackKind};
use serde_json::{json, Value};

const BAR: i64 = 3840;

fn ok(p: &mut Project, c: Value) -> Value {
    apply_command(p, &c).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn err(p: &mut Project, c: Value, want: &str) -> String {
    let e = apply_command(p, &c).expect_err(&format!("{c} should be refused"));
    assert!(e.contains(want), "{c}: error {e:?} should mention {want:?}");
    e
}
fn track<'a>(p: &'a Project, id: &str) -> &'a daw::model::Track {
    p.tracks.iter().find(|t| t.id == id).unwrap_or_else(|| panic!("no track {id}"))
}
fn clip<'a>(p: &'a Project, id: &str) -> &'a daw::model::Clip {
    p.tracks.iter().flat_map(|t| t.clips.iter()).find(|c| c.id == id).unwrap_or_else(|| panic!("no clip {id}"))
}

/// A song with what the documented examples refer to.
fn base() -> Project {
    let mut p = Project::new("test");
    for c in [
        json!({"cmd":"add_track","name":"Bass","preset":"saw_bass"}),
        json!({"cmd":"add_track","name":"Pad","preset":"analog_pad"}),
        json!({"cmd":"add_device","track":"pad","kind":"reverb"}),
        json!({"cmd":"add_track","name":"Drums","instrument":"drums"}),
        json!({"cmd":"add_track","name":"Lead","preset":"supersaw_lead"}),
        json!({"cmd":"add_track","name":"Reverb Bus","kind":"bus"}),
        json!({"cmd":"add_track","name":"Vocals","kind":"audio"}),
        json!({"cmd":"add_clip","track":"bass","name":"verse","start":"1.1.0","length":"4b","notes":"A1 1.1.0 1/8; C2 1.2.0 1/8"}),
        json!({"cmd":"add_clip","track":"drums","name":"beat","start":"1.1.0","length":"2b","pattern":{"kick":"x...x...","hat":"x.x.x.x."}}),
        json!({"cmd":"add_clip","track":"lead","name":"hook","start":"1.1.0","length":"2b"}),
        json!({"cmd":"add_audio_clip","track":"vocals","path":"audio/take1.wav","start":"5.1.0","length":"4b"}),
        json!({"cmd":"set_automation","track":"pad","target":"volume","points":[["1.1.0",-6],["3.1.0",0]]}),
    ] {
        ok(&mut p, c);
    }
    p
}

#[test]
fn every_documented_example_applies() {
    let mut p = base();
    let docs = command_docs();
    assert!(docs.len() >= 20);
    // order matters: removals last
    let mut examples: Vec<(&str, Value)> = docs.iter().map(|d| (d.cmd, serde_json::from_str(d.example).unwrap())).collect();
    examples.sort_by_key(|(c, _)| (c.starts_with("remove"), *c == "remove_track"));
    for (cmd, ex) in examples {
        assert_eq!(ex["cmd"], cmd, "the example of {cmd} runs that command");
        ok(&mut p, ex);
    }
    assert!(docs.iter().all(|d| !d.desc.is_empty() && !d.example.is_empty()));
}

#[test]
fn unknown_commands_and_missing_fields_are_explained() {
    let mut p = base();
    err(&mut p, json!({"cmd":"add_trak","name":"x"}), "add_track");
    err(&mut p, json!({"name":"x"}), "cmd");
    err(&mut p, json!("add_track"), "");
    let e = err(&mut p, json!({"cmd":"add_track"}), "name");
    assert!(e.contains("Example"), "{e}");
    err(&mut p, json!({"cmd":"set_track","track":"bas"}), "bass");
    err(&mut p, json!({"cmd":"set_clip","clip":"bass/vers"}), "bass/verse");
}

#[test]
fn project_settings() {
    let mut p = base();
    ok(&mut p, json!({"cmd":"set_project","name":"Renamed","tempo":90,"time_sig":"3/4","length":"16b"}));
    assert_eq!(p.name, "Renamed");
    assert_eq!(p.tempo, 90.0);
    assert_eq!(p.time_sig, [3, 4]);
    err(&mut p, json!({"cmd":"set_project","tempo":5}), "tempo");
    err(&mut p, json!({"cmd":"set_project","time_sig":"x/4"}), "time");
    err(&mut p, json!({"cmd":"set_project","length":"zero"}), "");
}

#[test]
fn tracks_kinds_routing_and_order() {
    let mut p = base();
    let r = ok(&mut p, json!({"cmd":"add_track","name":"Bass","instrument":"synth"}));
    assert_eq!(r["track"], "bass-2", "ids stay unique");
    ok(&mut p, json!({"cmd":"add_track","name":"Kit","instrument":"drums","preset":"eighties","color":"#123456","volume_db":-3,"pan":-0.5}));
    assert_eq!(track(&p, "kit").volume_db, -3.0);
    ok(&mut p, json!({"cmd":"add_track","name":"Keys","instrument":"sampler"}));
    ok(&mut p, json!({"cmd":"add_track","name":"Group","kind":"bus"}));
    assert_eq!(track(&p, "group").kind, TrackKind::Bus);
    err(&mut p, json!({"cmd":"add_track","name":"X","instrument":"theremin"}), "theremin");
    err(&mut p, json!({"cmd":"add_track","name":"X","kind":"video"}), "video");
    err(&mut p, json!({"cmd":"add_track","name":"X","preset":"no_such_preset"}), "no_such_preset");

    // routing into a bus, and refusing loops and non-buses
    ok(&mut p, json!({"cmd":"set_track","track":"bass","output":"group","name":"Low","color":"#ff0000","mute":true,"solo":true}));
    let b = track(&p, "bass");
    assert_eq!(b.output.as_deref(), Some("group"));
    assert!(b.mute && b.solo && b.name == "Low" && b.color == "#ff0000");
    ok(&mut p, json!({"cmd":"set_track","track":"bass","output":"master"}));
    assert_eq!(track(&p, "bass").output, None, "\"master\" means the default output");
    ok(&mut p, json!({"cmd":"set_track","track":"group","output":"reverb-bus"}));
    err(&mut p, json!({"cmd":"set_track","track":"reverb-bus","output":"group"}), "feedback");
    err(&mut p, json!({"cmd":"set_track","track":"bass","output":"pad"}), "not a bus");
    err(&mut p, json!({"cmd":"set_track","track":"master","output":"group"}), "master");
    err(&mut p, json!({"cmd":"set_track","track":"bass","volume_db":40}), "volume_db");
    err(&mut p, json!({"cmd":"set_track","track":"bass","mute":"yes"}), "mute");

    // moving: never past the master
    ok(&mut p, json!({"cmd":"set_track","track":"bass","index":999}));
    assert_eq!(p.tracks.last().unwrap().kind, TrackKind::Master);
    assert_eq!(p.tracks[p.tracks.len() - 2].id, "bass");
    ok(&mut p, json!({"cmd":"set_track","track":"bass","index":0}));
    assert_eq!(p.tracks[0].id, "bass");
    err(&mut p, json!({"cmd":"set_track","track":"master","index":0}), "master");

    // removing a bus drops what pointed at it
    ok(&mut p, json!({"cmd":"set_send","track":"pad","target":"group","gain_db":-12}));
    ok(&mut p, json!({"cmd":"remove_track","track":"group"}));
    assert!(track(&p, "pad").sends.is_empty());
    err(&mut p, json!({"cmd":"remove_track","track":"master"}), "master");
}

#[test]
fn devices_add_set_remove() {
    let mut p = base();
    let r = ok(&mut p, json!({"cmd":"add_device","track":"bass","kind":"eq","params":{"low_gain":3},"index":0}));
    let id = r["device"].as_str().unwrap().to_string();
    assert_eq!(track(&p, "bass").effects[0].id, id);
    ok(&mut p, json!({"cmd":"set_device","device":id,"params":{"low_gain":-6},"bypass":true}));
    let d = &track(&p, "bass").effects[0];
    assert_eq!(d.params["low_gain"], -6.0);
    assert!(d.bypass);
    err(&mut p, json!({"cmd":"set_device","device":id,"params":{"no_such":1}}), "no_such");
    err(&mut p, json!({"cmd":"set_device","device":id,"params":{"low_gain":1000}}), "low_gain");
    err(&mut p, json!({"cmd":"add_device","track":"bass","kind":"flanger"}), "flanger");
    err(&mut p, json!({"cmd":"add_device","track":"pad","kind":"compressor","sidechain":"nowhere"}), "nowhere");
    // options by name; presets; a patch for a built-in is refused
    ok(&mut p, json!({"cmd":"set_device","device":"bass/synth","params":{"osc1_wave":"square"},"preset":"sub_bass"}));
    err(&mut p, json!({"cmd":"set_device","device":"bass/synth","params":{"osc1_wave":"kazoo"}}), "one of: saw");
    err(&mut p, json!({"cmd":"set_device","device":"bass/synth","preset":"nope"}), "nope");
    // the instrument cannot be removed; effects can
    err(&mut p, json!({"cmd":"remove_device","device":"bass/synth"}), "instrument");
    ok(&mut p, json!({"cmd":"remove_device","device":id}));
    err(&mut p, json!({"cmd":"remove_device","device":id}), "");
}

#[test]
fn sends() {
    let mut p = base();
    ok(&mut p, json!({"cmd":"set_send","track":"lead","target":"reverb-bus","gain_db":-10}));
    ok(&mut p, json!({"cmd":"set_send","track":"lead","target":"reverb-bus","gain_db":-4}));
    assert_eq!(track(&p, "lead").sends.len(), 1, "setting again changes the level");
    assert_eq!(track(&p, "lead").sends[0].gain_db, -4.0);
    err(&mut p, json!({"cmd":"set_send","track":"lead","target":"pad"}), "not a bus");
    err(&mut p, json!({"cmd":"set_send","track":"reverb-bus","target":"reverb-bus"}), "feedback");
    ok(&mut p, json!({"cmd":"remove_send","track":"lead","target":"reverb-bus"}));
    err(&mut p, json!({"cmd":"remove_send","track":"lead","target":"reverb-bus"}), "");
}

#[test]
fn clips_add_split_trim_set_duplicate_paste() {
    let mut p = base();
    // patterns, note strings, arrays and objects
    let r = ok(&mut p, json!({"cmd":"add_clip","track":"bass","start":"9.1.0","length":"2b","loop":"1b",
        "notes":[ "E1 1.1.0 1/8 v90", ["G1", 480, 240, 70], {"pitch":"A1","start":1.5,"length":0.5,"velocity":127} ],
        "pattern":{"step":"1/8","C2":"x.X.o..."}}));
    let id = r["clip"].as_str().unwrap().to_string();
    let c = clip(&p, &id);
    assert_eq!(c.loop_length, Some(BAR));
    assert_eq!(c.notes.len(), 6);
    assert!(c.notes.iter().any(|n| n.velocity == 127) && c.notes.iter().any(|n| n.velocity == 60));
    err(&mut p, json!({"cmd":"add_clip","track":"reverb-bus","start":0,"length":"1b"}), "");
    err(&mut p, json!({"cmd":"add_clip","track":"bass","start":-4,"length":"1b"}), "");
    err(&mut p, json!({"cmd":"add_clip","track":"bass","start":0,"length":"1b","pattern":{"step":0,"C2":"x"}}), "step");
    err(&mut p, json!({"cmd":"add_clip","track":"bass","start":0,"length":"1b","pattern":{"C2":4}}), "string");
    err(&mut p, json!({"cmd":"add_clip","track":"bass","start":0,"length":"1b","pattern":[1]}), "object");

    // split, then trim each half
    let r = ok(&mut p, json!({"cmd":"split_clip","clip":"bass/verse","at":"3.1.0"}));
    assert_eq!(r["left"], "bass/verse");
    let right = r["right"].as_str().unwrap().to_string();
    assert_eq!(clip(&p, "bass/verse").length, 2 * BAR);
    assert_eq!(clip(&p, &right).start, 2 * BAR);
    err(&mut p, json!({"cmd":"split_clip","clip":"bass/verse","at":"9.1.0"}), "");
    ok(&mut p, json!({"cmd":"trim_clip","clip":&right,"start":"3.3.0"}));
    assert_eq!(clip(&p, &right).start, 2 * BAR + 1920);
    err(&mut p, json!({"cmd":"trim_clip","clip":&right,"start":"20.1.0"}), "");

    // set: move, rename, loop on and off, mute, move to another track; audio-only fields refused on notes
    ok(&mut p, json!({"cmd":"set_clip","clip":&id,"start":"12.1.0","length":"1b","name":"riff","loop":null,"muted":true}));
    let c = clip(&p, &id);
    assert!(c.muted && c.loop_length.is_none() && c.name == "riff" && c.start == 11 * BAR);
    ok(&mut p, json!({"cmd":"set_clip","clip":&id,"track":"lead"}));
    assert!(track(&p, "lead").clips.iter().any(|c| c.id == id));
    err(&mut p, json!({"cmd":"set_clip","clip":&id,"track":"vocals"}), "wrong track kind");
    err(&mut p, json!({"cmd":"set_clip","clip":&id,"gain_db":3}), "audio clips");
    err(&mut p, json!({"cmd":"set_clip","clip":&id,"length":0}), "length");
    ok(&mut p, json!({"cmd":"set_clip","clip":"vocals/take1","gain_db":-3,"offset":1.5,"transpose":2,"stretch":1.5,"fade_in":0.1,"fade_out":0.2}));
    let a = clip(&p, "vocals/take1").audio.clone().unwrap();
    assert_eq!((a.gain_db, a.offset, a.transpose, a.stretch, a.fade_in, a.fade_out), (-3.0, 1.5, 2.0, 1.5, 0.1, 0.2));

    // duplicate: to another track, transposed, renamed
    let r = ok(&mut p, json!({"cmd":"duplicate_clip","clip":"bass/verse","start":"20.1.0","track":"lead","transpose":12,"name":"up"}));
    let dup = r["clip"].as_str().unwrap().to_string();
    assert_eq!(clip(&p, &dup).notes[0].pitch, clip(&p, "bass/verse").notes[0].pitch + 12);
    err(&mut p, json!({"cmd":"duplicate_clip","clip":"bass/verse","start":"20.1.0","track":"vocals"}), "wrong track kind");
    err(&mut p, json!({"cmd":"duplicate_clip","clip":"bass/verse","start":-1}), ">= 0");

    // paste: note and audio data, with every check
    let data = serde_json::to_value(clip(&p, "bass/verse")).unwrap();
    let r = ok(&mut p, json!({"cmd":"paste_clip","track":"lead","start":"30.1.0","data":data}));
    assert!(r["clip"].as_str().unwrap().starts_with("lead/"));
    let audio = serde_json::to_value(clip(&p, "vocals/take1")).unwrap();
    ok(&mut p, json!({"cmd":"paste_clip","track":"vocals","start":"30.1.0","data":audio}));
    err(&mut p, json!({"cmd":"paste_clip","track":"bass","start":0,"data":audio}), "wrong track kind");
    err(&mut p, json!({"cmd":"paste_clip","track":"bass","start":0,"data":"nope"}), "data");
    err(&mut p, json!({"cmd":"paste_clip","track":"bass","start":0,"data":{"length":"x"}}), "not a clip");
    let mut bad = audio.clone();
    bad["audio"]["stretch"] = json!(9.0);
    err(&mut p, json!({"cmd":"paste_clip","track":"vocals","start":0,"data":bad}), "out of range");
    let mut esc = audio.clone();
    esc["audio"]["path"] = json!("../../etc/passwd");
    err(&mut p, json!({"cmd":"paste_clip","track":"vocals","start":0,"data":esc}), "");
    err(&mut p, json!({"cmd":"paste_clip","track":"bass","start":0,"data":{"name":" ","length":960,"notes":[{"pitch":200,"start":0,"length":1,"velocity":1}]}}), "out of range");
    let r = ok(&mut p, json!({"cmd":"paste_clip","track":"bass","start":0,"data":{"name":" ","length":960}}));
    assert!(r["clip"].as_str().unwrap().starts_with("bass/clip"), "a blank name becomes \"clip\"");

    ok(&mut p, json!({"cmd":"remove_clip","clip":&dup}));
    err(&mut p, json!({"cmd":"remove_clip","clip":&dup}), "");
}

#[test]
fn notes_add_set_remove_edit() {
    let mut p = base();
    ok(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":"C4+E4+G4 1.1.0 1/2 v80; D4 2.1.0 1/4"}));
    assert_eq!(clip(&p, "lead/hook").notes.len(), 4);
    let r = ok(&mut p, json!({"cmd":"remove_notes","clip":"lead/hook","pitch":"E4"}));
    assert_eq!(r["removed"], 1);
    let r = ok(&mut p, json!({"cmd":"remove_notes","clip":"lead/hook","from":"2.1.0","to":"3.1.0"}));
    assert_eq!(r["removed"], 1);
    let r = ok(&mut p, json!({"cmd":"edit_notes","clip":"lead/hook","transpose":-12,"velocity":50,"velocity_scale":2,"quantize":"1/4","shift":"1/8","length":"1/8","length_scale":2}));
    assert_eq!(r["changed"], 2);
    let n = &clip(&p, "lead/hook").notes[0];
    assert_eq!(n.velocity, 100);
    assert_eq!(n.start, 480);
    assert_eq!(n.length, 960, "set to 1/8, then doubled");
    ok(&mut p, json!({"cmd":"set_notes","clip":"lead/hook","notes":[]}));
    assert!(clip(&p, "lead/hook").notes.is_empty());
    err(&mut p, json!({"cmd":"add_notes","clip":"vocals/take1","notes":"C4 1.1.0 1/4"}), "audio clip");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":"C4 1.1.0"}), "needs pitch");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":"C4 1.1.0 1/4 loud"}), "velocity");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":"H9 1.1.0 1/4"}), "");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":[true]}), "invalid note");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":[{"start":0}]}), "pitch");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":[{"pitch":60}]}), "start");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":[{"pitch":60,"start":0}]}), "length");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":5}), "string or an array");
    err(&mut p, json!({"cmd":"add_notes","clip":"lead/hook","notes":[[60, 0, 0]]}), "zero length");
}

#[test]
fn automation_lanes() {
    let mut p = base();
    ok(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[{"time":"1.1.0","value":-1,"hold":true},["2.1.0",1]]}));
    let lane = track(&p, "pad").automation.iter().find(|l| l.target == "pan").unwrap();
    assert!(lane.points[0].hold);
    ok(&mut p, json!({"cmd":"set_automation","track":"bass","target":"bass/synth:osc1_wave","points":[["1.1.0","square"]]}));
    ok(&mut p, json!({"cmd":"set_automation","track":"bass","target":"bass/synth:cutoff","points":[["1.1.0",200],["2.1.0",8000]]}));
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[["1.1.0",4]]}), "out of range");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[]}), "at least one point");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":"x"}), "array");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[7]}), "invalid automation point");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[{"value":1}]}), "time");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[{"time":0}]}), "value");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"pan","points":[["1.1.0","left"]]}), "number");
    err(&mut p, json!({"cmd":"set_automation","track":"pad","target":"bass/synth:cutoff","points":[["1.1.0",300]]}), "");
    err(&mut p, json!({"cmd":"set_automation","track":"bass","target":"bass/synth:nope","points":[["1.1.0",300]]}), "nope");
    err(&mut p, json!({"cmd":"set_automation","track":"bass","target":"tempo","points":[["1.1.0",300]]}), "");
    ok(&mut p, json!({"cmd":"clear_automation","track":"pad","target":"pan"}));
    let e = err(&mut p, json!({"cmd":"clear_automation","track":"pad","target":"pan"}), "no automation lane");
    assert!(e.contains("volume"), "lists the lanes there are: {e}");
    err(&mut p, json!({"cmd":"clear_automation","track":"lead","target":"pan"}), "(none)");
}

#[test]
fn audio_clips() {
    let mut p = base();
    let r = ok(&mut p, json!({"cmd":"add_audio_clip","track":"vocals","path":"audio/take 2.wav","start":"9.1.0","name":"Take","offset":0.5,"gain_db":-3,"transpose":-2,"stretch":0.5,"fade_in":0.05,"fade_out":0.1}));
    let c = clip(&p, r["clip"].as_str().unwrap());
    assert_eq!(c.length, 4 * 960, "without a length or the file's own: four beats");
    assert_eq!(c.audio.as_ref().unwrap().transpose, -2.0);
    err(&mut p, json!({"cmd":"add_audio_clip","track":"bass","path":"a.wav","start":0}), "not an audio track");
    err(&mut p, json!({"cmd":"add_audio_clip","track":"vocals","path":"../a.wav","start":0}), "");
    err(&mut p, json!({"cmd":"add_audio_clip","track":"vocals","path":"a.wav","start":-1}), "");
    err(&mut p, json!({"cmd":"add_audio_clip","track":"vocals","path":"a.wav","start":0,"stretch":10}), "stretch");
}

#[test]
fn helpers() {
    assert_eq!(parse_sample_name("piano/C4.wav"), (Some(60), None));
    assert_eq!(parse_sample_name("piano/A#3_v2.wav"), (Some(58), Some(2)));
    assert_eq!(parse_sample_name("noise.wav").0, None);
    assert!(safe_path("audio/x.wav").is_ok());
    assert!(safe_path("/etc/passwd").is_err());
    assert!(safe_path("a/../../b").is_err());
    assert!(safe_path("").is_err());
    let m = Project::new("t").meter();
    assert_eq!(parse_notes(&json!("C4 1.1.0 1/4"), m).unwrap()[0].pitch, 60);
}
