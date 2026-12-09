# Web DAW

A digital audio workstation that runs as a server. People use it in the browser; agents use
it through MCP, REST or the command line. Both go through the same command bus, so anything
one can do the other can do, and every change is one undoable, attributed step.

One Rust binary (`daw`), no database, no JavaScript build step. A project is a folder.

## Run it

```sh
cargo build --release
./target/release/daw serve --project projects/neon-drive --port 7890
```

The server prints the address and an access token (also stored in `<project>/.token`).
Open `http://127.0.0.1:7890/?token=<token>`, press play.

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
- **Web UI**: arrangement, piano roll, device panels generated from the device registry,
  automation lanes, mixer strip per track, history with actor names, command palette
  (Ctrl+K, which also accepts raw JSON commands), live audio streamed from the server,
  MIDI keyboard input.

## Tests

```sh
cargo test --release                     # 23 tests
node scripts/uitest.mjs "http://127.0.0.1:7899/?token=<token>" target/ui   # 25 browser checks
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
- **Plugin support is CLAP on Linux only.** VST3 and LV2 are not implemented. Plugin state
  blobs and plugin GUIs are not supported: a project stores parameter values. The CLAP host
  has been tested against the test plugins in this repository, not against commercial plugins.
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
