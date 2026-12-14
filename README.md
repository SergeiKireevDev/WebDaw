# Web DAW

This is a clean-room DAW (Digital audio workstation) implementation for Linux (so it is agentic and headless-friendly).

It currently has a built-in sampler and supports Surge-XT (an open-source and powerful Linux-compatible synth).

Advantages over a classical DAW:
- Agentic-friendly (agent can control headlessly, or user can comment directly in the interface for the agent to execute changes)
- Multiplayer-friendly with host/client setup (host renders and multiple web clients can edit)

Current limitations:
- Lack of supported VSTs (stock filters and effects are implemented, but commercial ones are mostly not supported on Linux)
- UI is mostly in development and probably many features are still missing (happily accepting contributions though!)

![Arrangement and mixer](docs/screenshots/mixer.png)

![Device panels: sampler, saturator, EQ](docs/screenshots/devices.png)

![Piano roll](docs/screenshots/piano-roll.png)

---

> **SLOP Disclaimer:** everything above the line was written by a human. Everything below it
> was written by an AI agent (Claude) while building the project. It is kept accurate to the
> code as far as we know, but read it with that in mind.

---

## Overview

A digital audio workstation that runs as a server. People use it in the browser; agents use
it through MCP, REST or the command line. Both go through the same command bus, so anything
one can do the other can do, and every change is one undoable, attributed step.

One Rust binary (`daw`), no database, no JavaScript build step. A project is a folder.

## Run it

```sh
cargo build --release
./target/release/daw serve --project projects/neon-drive --port 7890
```

A project folder that does not exist yet is created empty. The server prints the address and
an access token (also stored in `<project>/.token`). Open
`http://127.0.0.1:7890/?token=<token>`. To get a song to play, let the example compose one
through the agent tools:

```sh
python3 examples/neon_drive.py --url http://127.0.0.1:7890 --project projects/neon-drive
```

`projects/` and `assets/` are ignored by git: songs, samples and renders stay local. The other
scripts in `examples/` expect sample folders that are not in the repository.

Render without a server:

```sh
./target/release/daw render --project projects/neon-drive --out neon.wav --oversample 2 --bits 24
```

## Connect an agent

| Way in | How |
|---|---|
| MCP over HTTP | `claude mcp add --transport http web-daw "http://127.0.0.1:7890/mcp?actor=claude" --header "Authorization: Bearer <token>"` |
| MCP over stdio | `daw mcp --url http://127.0.0.1:7890 --token <token> --actor my-agent` |
| REST | `POST /api/tool/<name>` with a JSON body and `Authorization: Bearer <token>` |
| Command line | `daw call <tool> '<json>'` |

Ten tools: `get_project`, `read`, `describe`, `apply`, `undo`, `redo`, `transport`, `render`,
`analyze`, `screenshot`. An agent that knows nothing starts with `describe` (or `GET /llms.txt`);
every command documents its fields and carries an example, and errors say what was expected
and suggest the nearest valid name.

```sh
daw call apply '{"commands":[
  {"cmd":"add_track","name":"Bass","preset":"saw_bass"},
  {"cmd":"add_clip","track":"bass","start":"1.1.0","length":"4b","loop":"1b",
   "pattern":{"step":"1/8","A1":"x.x.x.x."}}]}'
daw call render '{}'      # writes a WAV and returns loudness, peaks, band balance
```

`examples/neon_drive.py` composes, mixes and renders a full synthwave track this way.

## What is in it

- **Document and commands**: 23 commands (tracks, devices, clips, notes, automation, sends,
  audio clips). Batches are atomic. Undo is scoped by actor, so a person can undo their own
  edits without undoing an agent's.
- **Engine**: 64-bit float, sample-accurate note timing, latency compensation across the whole
  graph, sidechain, sends and buses, solo and stems, tracks processed in parallel. Renders are
  deterministic: the same project always produces the same file.
- **Devices**: synth (band-limited oscillators, 2× oversampled), drum machine, sampler
  (single file, or multi-sampled with key zones, velocity layers and round robin; a folder of
  WAVs is mapped from the note names and layers in its file names), EQ,
  compressor, reverb, delay, chorus, saturator (4× oversampled), filter, stereo width, gain,
  lookahead limiter.
- **Export**: WAV at 16/24-bit or 32-bit float with TPDF dither, optional 2× or 4× engine
  oversampling, FLAC and MP3 through ffmpeg, stems. Loudness (EBU R128) and true peak are
  measured on every render, and the result is trimmed so true peak never exceeds the master
  limiter's ceiling.
- **Audio tracks**: WAV import, recording from the browser microphone, waveforms, gain,
  offset, transpose, time-stretch with pitch kept, fades, split and mute for comping.
- **Plugins**: CLAP plugins found in `$CLAP_PATH`, `~/.clap`, `/usr/lib/clap`,
  `/usr/local/lib/clap` or `<project>/plugins` appear as devices named `clap:<plugin id>`,
  with their parameters available to commands, automation and the UI. Each plugin instance
  runs in its own child process; one that crashes or hangs is bypassed and the server keeps
  running. `DAW_CLAP_INPROCESS=1` loads plugins into the server instead.
- **Plugin patches**: a plugin's own presets are found through its CLAP preset discovery
  factory and loaded with `"patch"` on `add_track`, `add_device` or `set_device`, by name
  (`"Basses/Bass 2"`, or just `"Bass 2"` when only one patch is called that) or by file path.
  `describe "patches:<kind>"` lists the folders and `describe "patches:<kind> warm pad"`
  searches the names. The plugin loads the file itself; the state it ends up in is saved in
  the project (`plugin-state/`), restored before params on every render, and params set
  afterwards adjust the patch. `"patch": null` returns to the plugin's starting sound.
- **Web UI**: arrangement, piano roll, a purpose-built panel for every device (EQ curve with
  draggable bands over a live before/after spectrum, compressor transfer curve with gain
  reduction history, limiter, filter, reverb tail, delay taps, saturation curve, stereo field,
  synth with envelope and filter editors, drum pads, sampler map; CLAP plugins get a knob per
  parameter). Controls are heard while they move and saved as one undo step on release.
  The mixer is the first tab, with a channel strip per track that follows the track selected
  in the arrangement: one send slot per bus (so a bus reads across
  the mixer as a row, and shows what it receives), output routing, pan, fader and meter.
  The Automation tab opens on every lane of the song, stacked under the arrangement on the
  same time axis; double-click a lane to edit it. History with actor names, command palette
  (Ctrl+K, which also accepts raw JSON commands), live audio streamed from the server,
  MIDI keyboard input.

## Live device data

The WebSocket (`/api/ws`) carries two extra message types that the device panels use. Neither
changes the project.

- `{"type":"probe","devices":[{"id":"bass/eq","fft":true}]}` asks the server to watch devices.
  About 25 times a second it then sends `{"type":"probe","devices":[{id, in, out, gr, corr,
  side, pre, post}]}`: peak level in and out (dB), gain reduction (dB), stereo correlation,
  share of side energy, and with `fft` the spectrum before and after the device (128 points,
  20 Hz to 20 kHz, dB). Send an empty list to stop.
- `{"type":"param","device":"bass/eq","params":{"mid1_freq":900}}` sets parameters on the
  running engine only, so a control can be heard while it is dragged. The next project change
  restores the saved values; commit with `set_device` to keep them.

## Comments

Right-click anything that has a menu (a track, a clip, a spot on a lane, the ruler or the loop,
selected notes, a knob, a device, an automation lane) and choose **Comment…**. The palette
(Ctrl+K) has "Comment on the selection" for the same thing without a menu. The server posts
the comment as JSON to one webhook address and reports back whether it was accepted.

The **Comments** section on the right lists the comments made on the song, newest first, each
with the receiver's reaction. It folds down to a strip at the edge (click its title), which
still counts the comments not yet cleared. The link under a comment
goes back to what it was about: it selects the track and clip that were selected then, sets
the loop and (when the song is not playing) the playhead as they were, opens the tab the
target lives in and picks the target out (the notes are selected again, the knob or device
flashes, the automation lane opens). What has been deleted since is named; the rest is restored.

The address comes from `daw serve --webhook URL`, then `$DAW_WEBHOOK`, then the project's
`.webhook` file. The first comment asks for it if none is set, and the dialog or
`POST /api/webhook {"url": "…"}` changes it (an empty url turns comments off); both write
`.webhook`. Agents can comment too: `POST /api/comment {"text", "target", "context", "actor"}`.

```json
{
  "event": "comment", "id": "c19b0f3a2c41-7", "text": "too loud in the chorus", "author": "human", "time": 1796947200,
  "project": {"name": "Neon Rain", "folder": "neon-rain", "revision": 212},
  "target": {"kind": "clip", "label": "Clip “Bass A” on Bass, 5.1–9.1", "clip": "bass-a", "name": "Bass A",
             "track": "bass", "from": 16, "to": 32, "from_pos": "5.1", "to_pos": "9.1"},
  "context": {"playhead": 18.5, "tab": "roll", "selection": {"track": "bass", "clip": "bass-a", "loop": [16, 32]}},
  "source": "http://127.0.0.1:7890"
}
```

The receiver can react to a comment. The payload's `"reaction": {"url", "key"}` is an address
on this server and a key for that one comment, so the receiver needs no token:
`POST <url> {"reaction": "eyes", "key": "<key>", "actor": "claude"}`. With the token,
`POST /api/comment/<id>/reaction {"reaction", "actor"}` does the same. `eyes` says someone
is looking at it, `cleared` that it has been dealt with; a comment has one reaction at a time,
and open clients show it at once. `GET /api/comments` lists the comments with their target,
context and reaction. The latest 200 are kept, in the project's `.comments.json` (not part of
`project.json`, and ignored by git: it holds the reaction keys).

### Comments answered by Claude

`scripts/comment-bridge.mjs` is a small local server that turns each comment into a prompt for
a Claude Code session in [Oyster](http://127.0.0.1:8080), one session per project (named
"Web DAW comments · <project>"), running Opus 5.5 by default. The bridge sets the
reactions: `eyes` as soon as the session has the comment, and `cleared` when the agent, having
made the change through the DAW API as actor `claude`, reports it with the
`POST /done/<token>` address it was given in its prompt. A comment it could not act on keeps its `eyes`.

```sh
node scripts/comment-bridge.mjs     # prints the webhook address, http://127.0.0.1:7810/hook/<secret>
daw serve --project projects/my-song --webhook "http://127.0.0.1:7810/hook/<secret>"
```

The bridge works out which folder on this machine a comment's project lives in, and gives the
session that path (with its `.token` and the server's address): the port in the comment's
reaction address identifies the `daw serve` process that sent it, whose `--project` argument
and working directory give the folder. Failing that it tries `projects/<folder>`. Either way
the folder's `project.json` must carry the commented song's name.

The secret in the address is what lets a comment through, since a comment ends up as a prompt
for an agent that can edit files; the bridge listens on 127.0.0.1 only. It reads Oyster's token
from `$OYSTER_TOKEN` or `~/oyster/.ui-token`; the header of the script lists the other settings
(port, model, workspace).

`project` and the ids are there to look things up: the receiver is expected to read the
project itself (the folder, or `GET /api/project`) at that revision.

`target.kind` is one of `project`, `track`, `clip`, `notes` (with each note's pitch, start,
length and velocity), `range`, `position`, `param`, `device`, `automation` or `control`.
Positions are in quarter-note beats from the start of the song, as in commands, with the
bar.beat reading beside them. Delivery is one attempt with a 10 second timeout; a failure is
shown in the dialog, which keeps the text.

## Tests

```sh
cargo test --release                     # 23 tests
node scripts/uitest.mjs "http://127.0.0.1:7899/?token=<token>" target/ui   # 97 browser checks
```

The Rust tests measure the audio rather than only exercising code: render determinism,
limiter ceiling, sample-accurate note starts, a latency-compensation null test, oscillator
and saturator aliasing, the loudness meter against a reference, sidechain ducking, stems
summing to the mix, time-stretch pitch and level, split clips nulling against the original,
and CLAP hosting against real plugin binaries (built from `testplugins/clap-test`), including
a plugin that aborts mid-render.

The browser test drives headless Chromium and edits the project it is pointed at. Run it
against a scratch project, never one you care about.

## Limits worth knowing

- **Live playback runs at 1×.** Oversampled rendering and the true-peak trim apply to exports;
  what you hear while editing is the same engine without them.
- **Live audio is streamed from the server**, so playing a MIDI keyboard through a remote
  server has network latency. Local use is fine.
- **Plugin support is CLAP on Linux only.** VST3 and LV2 are not implemented, and plugin GUIs
  are not shown. Plugin state is saved when a patch is loaded, not captured from a running
  plugin, so anything changed outside params and patches is not kept. Patches need a plugin
  with the CLAP preset-load extension; the patch list is shared by all plugins in one file,
  and the web UI does not browse patches yet. The host is tested against the test plugins in
  this repository and has been run with Surge XT 1.3.4, whose 3008 factory and third-party
  patches all load. Surge XT needs its data folder where it looks for it
  (`~/.local/share/surge-xt`, `/usr/share/surge-xt`, or `$XDG_DATA_HOME/surge-xt`), and most
  of its patches do not render identically twice (free-running oscillators and LFOs).
- **Time-stretch is WSOLA.** It keeps pitch and level and suits vocals and sustained material
  at moderate ratios; sharp transients can double at large ratios. It is not a substitute for
  the dedicated stretch engines in commercial DAWs.
- **Recording alignment is estimated** from the browser's reported latency; nudge a take with
  Alt-drag if it sits early or late.
- **MIDI keyboard input plays live** but is not yet recorded into clips.
- **Samples are held in memory as 64-bit float at the engine rate**, so a large multi-sampled
  instrument costs RAM (a 65 MB piano uses about 0.4 GB, and as much again the first time it
  is rendered at 2×). The first load of a big instrument takes a few seconds.
- **The sampler has no loop points, release samples or per-zone envelopes.**
- **Single tempo and time signature per project.**
- **Single user per server.** Several clients can share a session and see each other's edits,
  but there are no accounts or per-user permissions; anyone with the token has full access.
