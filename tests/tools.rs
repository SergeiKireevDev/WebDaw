//! The agent tools, called the way MCP and REST call them: what each answers, and how each
//! refuses a bad request.

use daw::app::App;
use daw::store::Store;
use daw::tools::{call, tool_list};
use serde_json::{json, Value};
use std::sync::Arc;

fn app(name: &str) -> Arc<App> {
    let dir = std::env::temp_dir().join(format!("daw-tools-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let a = App::new(name, Store::open(&dir).unwrap(), "http://daw.test");
    let r = call(&a, "apply", &json!({"label":"setup","commands":[
        {"cmd":"set_project","name":"Tool Song","tempo":124},
        {"cmd":"add_track","name":"Drums","instrument":"drums"},
        {"cmd":"add_clip","track":"drums","name":"beat","start":0,"length":"2b","pattern":{"kick":"x...x...x...x...","hat":"x.x.x.x.x.x.x.x."}},
        {"cmd":"add_track","name":"Bass","preset":"saw_bass"},
        {"cmd":"add_clip","track":"bass","name":"line","start":0,"length":"2b","notes":"A1 1.1.0 1/4; C2 1.2.0 1/4 v60; E2 2.1.0 1/2"},
        {"cmd":"add_device","track":"bass","kind":"eq","params":{"low_gain":4}},
        {"cmd":"add_track","name":"Space","kind":"bus"},
        {"cmd":"set_send","track":"bass","target":"space","gain_db":-9},
        {"cmd":"set_automation","track":"bass","target":"volume","points":[["1.1.0",-12],["2.1.0",0]]},
    ]}), "tester").unwrap();
    assert!(r.text.starts_with("ok, revision"), "{}", r.text);
    a
}

fn text(a: &Arc<App>, tool: &str, args: Value) -> String {
    call(a, tool, &args, "tester").unwrap_or_else(|e| panic!("{tool} {args}: {e}")).text
}
fn refusal(a: &Arc<App>, tool: &str, args: Value, want: &str) {
    let e = call(a, tool, &args, "tester").err().unwrap_or_else(|| panic!("{tool} {args} should be refused"));
    assert!(e.contains(want), "{tool} {args}: {e:?} should mention {want:?}");
}

#[test]
fn the_tool_list_documents_every_tool() {
    let list = tool_list();
    let names: Vec<&str> = list.as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    for n in ["get_project", "read", "describe", "apply", "undo", "redo", "transport", "render", "analyze", "screenshot"] {
        assert!(names.contains(&n), "{n}");
    }
    assert!(list.as_array().unwrap().iter().all(|t| t["inputSchema"]["type"] == "object" && !t["description"].as_str().unwrap().is_empty()));
}

#[test]
fn reading_the_song() {
    let a = app("read");
    let s = text(&a, "get_project", json!({}));
    for want in ["Tool Song", "124", "drums", "bass", "space", "beat", "eq"] {
        assert!(s.contains(want), "summary mentions {want}: {s}");
    }
    assert!(text(&a, "read", json!({"id":"bass"})).contains("send"));
    let clip = text(&a, "read", json!({"id":"bass/line"}));
    assert!(clip.contains("A1") && clip.contains("notes"), "{clip}");
    let dev = text(&a, "read", json!({"id":"bass/eq"}));
    assert!(dev.contains("low_gain"), "{dev}");
    assert!(text(&a, "read", json!({"id":"drums/beat"})).contains("kick"));
    refusal(&a, "read", json!({"id":"bas"}), "did you mean \"bass\"");
    refusal(&a, "read", json!({}), "needs \"id\"");
    refusal(&a, "get_project", json!(42), "JSON object");
    assert!(call(&a, "get_project", &Value::Null, "t").is_ok());
}

#[test]
fn describing_commands_devices_and_topics() {
    let a = app("describe");
    let overview = text(&a, "describe", json!({}));
    assert!(overview.contains("add_track") && overview.contains("reverb"));
    assert!(text(&a, "describe", json!({"topic":"commands"})).contains("e.g."));
    assert!(text(&a, "describe", json!({"topic":"devices"})).contains("Presets:"));
    let synth = text(&a, "describe", json!({"topic":"device:synth"}));
    assert!(synth.contains("params:") && synth.contains("presets:") && synth.contains("osc1_wave"));
    assert!(text(&a, "describe", json!({"topic":"reverb"})).contains("params:"));
    let cmd = text(&a, "describe", json!({"topic":"set_clip"}));
    assert!(cmd.contains("fields:") && cmd.contains("example:"));
    refusal(&a, "describe", json!({"topic":"set_cli"}), "did you mean \"set_clip\"");
    refusal(&a, "describe", json!({"topic":"patches:synth"}), "CLAP plugins");
}

#[test]
fn applying_undoing_redoing() {
    let a = app("apply");
    let dry = text(&a, "apply", json!({"dry_run":true,"commands":[{"cmd":"set_project","tempo":90}]}));
    assert!(dry.starts_with("dry run ok"));
    assert_eq!(a.project().tempo, 124.0, "a dry run changes nothing");
    let r = call(&a, "apply", &json!({"commands":[{"cmd":"add_track","name":"Lead"}]}), "tester").unwrap();
    assert!(r.text.contains("lead"), "the result names what was created: {}", r.text);
    let rev = r.json.unwrap()["revision"].as_u64().unwrap();
    refusal(&a, "apply", json!({"expected_revision": rev - 1, "commands":[{"cmd":"set_project","tempo":80}]}), "");
    refusal(&a, "apply", json!({"commands":[{"cmd":"set_project","tempo":80},{"cmd":"nope"}]}), "command 1 failed");
    refusal(&a, "apply", json!({}), "commands");
    assert!(text(&a, "undo", json!({})).contains("revision"));
    assert!(a.project().track("lead").is_none());
    assert!(text(&a, "redo", json!({})).contains("revision"));
    assert!(a.project().track("lead").is_some());
    // someone else's change is in the way of undoing mine, unless all=true
    call(&a, "apply", &json!({"commands":[{"cmd":"set_project","tempo":100}]}), "other").unwrap();
    refusal(&a, "undo", json!({}), "all=true");
    assert!(text(&a, "undo", json!({"all":true})).contains("revision"));
    assert!(text(&a, "redo", json!({})).contains("revision"));
    refusal(&a, "redo", json!({}), "");
}

/// The playback thread publishes the transport a few times a second: ask until it shows `want`.
fn status_shows(a: &Arc<App>, want: &str) -> String {
    for _ in 0..40 {
        let s = text(a, "transport", json!({"action":"status"}));
        if s.contains(want) {
            return s;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    panic!("transport never showed {want:?}: {}", text(a, "transport", json!({"action":"status"})));
}

#[test]
fn transport_controls() {
    let a = app("transport");
    assert!(text(&a, "transport", json!({"action":"status"})).contains("stopped"));
    text(&a, "transport", json!({"action":"seek","position":"2.1.0"}));
    status_shows(&a, "stopped at 2.1");
    text(&a, "transport", json!({"action":"loop","from":"1.1.0","to":"2.1.0"}));
    status_shows(&a, "loop 1.1");
    text(&a, "transport", json!({"action":"loop"}));
    status_shows(&a, "loop off");
    let s = text(&a, "transport", json!({"action":"play","position":"1.1.0"}));
    assert!(s.contains("nobody hears"), "{s}");
    text(&a, "transport", json!({"action":"stop"}));
    refusal(&a, "transport", json!({"action":"loop","from":"2.1.0","to":"1.1.0"}), "after loop start");
    refusal(&a, "transport", json!({"action":"loop","from":"2.1.0"}), "both");
    refusal(&a, "transport", json!({"action":"seek"}), "position");
    refusal(&a, "transport", json!({"action":"rewind"}), "unknown transport action");
    refusal(&a, "transport", json!({}), "action");
}

#[test]
fn rendering_and_analysing() {
    let a = app("render");
    let r = call(&a, "render", &json!({"name":"mix","bit_depth":"16","tail":0.2,"oversample":1}), "tester").unwrap();
    assert!(r.text.contains("renders/mix.wav") && r.text.contains("LUFS"), "{}", r.text);
    let j = r.json.unwrap();
    assert!(std::path::Path::new(j["path"].as_str().unwrap()).exists());
    assert_eq!(j["url"], "/api/projects/render/renders/mix.wav");
    // a stem, another rate, 32-bit float, dry master
    let r = call(&a, "render", &json!({"tracks":["bass"],"sample_rate":44100,"bit_depth":"32f","from":"1.1.0","to":"2.1.0","tail":0,"dry_master":true}), "t").unwrap();
    assert!(r.text.contains("44100 Hz") && r.text.contains("bass"), "{}", r.text);
    refusal(&a, "render", json!({"oversample":3}), "oversample");
    refusal(&a, "render", json!({"sample_rate":4000}), "out of range");
    refusal(&a, "render", json!({"bit_depth":"8"}), "bit_depth");
    refusal(&a, "render", json!({"format":"ogg"}), "format");
    refusal(&a, "render", json!({"tracks":["bas"]}), "did you mean \"bass\"");
    refusal(&a, "render", json!({"tracks":"bass"}), "array");
    refusal(&a, "render", json!({"from":"3.1.0","to":"2.1.0"}), "must be after");
    refusal(&a, "render", json!({"to":"2000.1.0"}), "30 minutes");

    let an = call(&a, "analyze", &json!({"tracks":["drums"],"image":"spectrogram"}), "t").unwrap();
    assert!(an.text.contains("tracks drums") && an.image.as_ref().is_some_and(|png| png.starts_with(b"\x89PNG")));
    let an = call(&a, "analyze", &json!({"image":"waveform","from":0,"to":"2.1.0"}), "t").unwrap();
    assert!(an.text.contains("full mix") && an.image.is_some() && an.json.is_some());
    assert!(call(&a, "analyze", &json!({}), "t").unwrap().image.is_none());
    refusal(&a, "analyze", json!({"image":"sonogram"}), "image must be");
}

#[test]
fn screenshots() {
    let a = app("shots");
    let arr = call(&a, "screenshot", &json!({}), "t").unwrap();
    assert!(arr.text.contains("arrangement") && arr.image.unwrap().starts_with(b"\x89PNG"));
    let roll = call(&a, "screenshot", &json!({"clip":"bass/line"}), "t").unwrap();
    assert!(roll.text.contains("3 notes") && roll.image.unwrap().len() > 1000);
    call(&a, "screenshot", &json!({"clip":"drums/beat"}), "t").unwrap();
    refusal(&a, "screenshot", json!({"clip":"nope"}), "not found");
    refusal(&a, "screnshot", json!({}), "did you mean \"screenshot\"");
}
