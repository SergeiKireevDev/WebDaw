# Web DAW plan

A server-based digital audio workstation that is fast, renders at professional quality, and can be driven equally by humans (web UI) and agents (MCP, REST, CLI).

Status: phases 1 to 7 built on 2026-12-09, with the gaps listed under "Build status" below. See README.md for how to run it.

## Core idea

The project is a document, and every change is a typed command. The web UI, the MCP server and the HTTP API are all thin clients of the same command bus, so an agent can do anything a human can, and the reverse.

## Architecture

```
Agent ──MCP──┐                      ┌── native audio device (if the server is your own machine)
REST/CLI ────┤                      │
             ▼                      │
   Rust server: state, commands, engine, plugin host, offline render
             │ WebSocket: ops, meters, lossless audio stream
             ▼
   Browser: Canvas/WebGL timeline, piano roll, mixer, agent activity panel
```

- **One Rust binary** holds the engine, project state, command bus, REST, MCP and the static web UI.
- **The engine is native**, not WASM in the browser: full CPU and SIMD, multi-threaded graph processing, real plugins.
- **The browser is a client**: it draws the UI and plays an audio stream from the server.
- **One command registry** generates the MCP tools, the OpenAPI spec and the TypeScript types the UI uses.
- **Projects are folders** (JSON plus audio files), so they work with git.

## Speed

| Area | Approach | Budget |
|---|---|---|
| Audio thread | No allocation, no locks; parameter changes through a lock-free ring buffer | Zero dropouts at a 128-frame buffer |
| Edits | Commands produce patches; the engine receives graph diffs, never a full rebuild | Under 5 ms from command to audible |
| UI rendering | Timeline and piano roll on Canvas/WebGL, virtualised, with cached waveform peaks | 60 fps with 100 tracks and 10k clips |
| UI framework | SolidJS for panels only (fine-grained updates for meters and knobs) | Under 1 s cold start |
| Offline render | Multi-threaded, not tied to real time | Many times faster than real time |

## Professional audio quality

The mix bus is arithmetic; correctly built DAWs cancel to silence against each other. Matching FL Studio or Ableton comes down to the engine properties below and to the instruments and effects.

| Requirement | Approach |
|---|---|
| Precision | 64-bit float mixing, 32-bit float files, 44.1 to 192 kHz |
| Timing | Sample-accurate events and automation, no block-quantised parameter steps |
| Latency compensation | Automatic plugin delay compensation across tracks, sends and buses |
| Aliasing | Band-limited oscillators, 2x to 16x oversampling on every nonlinear device |
| Resampling and stretch | High-order sinc resampling; Signalsmith Stretch (MIT) for time and pitch |
| Export | WAV, AIFF and FLAC at 16/24/32f, with TPDF dither and optional noise shaping |
| Metering | LUFS (EBU R128), true peak, phase correlation |
| Determinism | The same project always renders the same file, bit for bit |

**Plugins are the largest quality lever.** The server hosts CLAP, VST3 and LV2 plugins, plus SFZ and SoundFont sample libraries. Plugin windows cannot be shown in a browser, so each plugin gets a generated parameter panel; agents drive the same parameter list.

**Quality is tested, not claimed.** CI runs null tests against reference renders, aliasing measurements per device, and golden-file comparisons on every change.

## Agent interface

A small tool set, rather than one tool per action:

| Tool | Purpose |
|---|---|
| `get_project` | Compact text summary (tracks, clips, devices, tempo map) with stable readable IDs such as `track:bass` |
| `read` | Detail for one entity; notes come back as dense text (`C2 1.1.0 1/8 v96`) |
| `describe` | Schema and examples for any command or device, fetched on demand |
| `apply` | A batch of commands as one transaction and one undo step, with `dry_run` and an expected revision; returns a diff |
| `undo` / `redo` | Scoped per actor, so an agent cannot undo the human's work |
| `transport` | Play, stop, loop, seek |
| `render` | Bounce a range, track or stem to a file |
| `analyze` | The agent's ears: LUFS, peak, clipping, spectrum bands, key and tempo, spectrogram or waveform image |
| `screenshot` | An image of the arrangement or piano roll |

Conventions:

- Musical time (`bar.beat.tick`) is accepted everywhere alongside seconds.
- Errors say what to fix ("track:bas not found; did you mean track:bass?").
- The same surface is exposed as REST (`POST /api/commands`, `GET /api/project`, SSE `/api/events`) with OpenAPI and an `llms.txt`, plus a `daw` CLI.
- Token auth on every interface; Origin checks on the HTTP side.

## Human interface

- Timeline, piano roll, mixer and device panels, all dispatching the same commands agents use.
- Command palette and full keyboard control.
- Agent activity panel: what each agent changed, per-change undo, and an optional "propose, then accept" mode.
- Undo history labelled by actor.

## Monitoring audio

- Playback streams losslessly from the server into an AudioWorklet with a small jitter buffer: roughly 30 to 100 ms on a good connection, fine for mixing and arranging.
- If the server runs on your own machine, it can output straight to the audio device (PipeWire/JACK) at normal DAW latency.
- **Limitation:** playing a MIDI keyboard live through a remote server will feel laggy. The later fix is compiling the same engine to WASM for local preview of built-in devices; hosted plugins stay server-only.

## Phases

| # | Phase | Contents | Done when |
|---|---|---|---|
| 1 | Core | Rust document model, command bus, undo, revisions, project-folder persistence | Commands round-trip through save and load under headless tests |
| 2 | Engine v0 | Graph, sampler, one synth, sample-accurate scheduler, delay compensation, offline render, quality test harness | A MIDI project renders to a deterministic WAV; null and aliasing tests run in CI |
| 3 | Agent surface | MCP, REST and CLI generated from the registry; `render` and `analyze` | An agent composes and bounces an 8-bar loop with no UI |
| 4 | Web UI and streaming | Timeline, piano roll, mixer, device panels, live sync, audio stream to the browser | A human and an agent edit the same project and both see and hear the result |
| 5 | Plugin hosting | CLAP first, then VST3 and LV2, each sandboxed in its own process | A third-party instrument and effect load, automate, and render offline |
| 6 | Audio tracks | Import, recording, time-stretch, comping, peak caching | A recorded vocal is edited, stretched and mixed with MIDI tracks |
| 7 | Devices and mastering | EQ, compressor, reverb, delay, limiter, automation lanes, sends and buses, mastering-grade export | A full track is mixed and exported to a loudness target using built-ins only |
| 8 | Later | WASM local preview, multi-user sessions, MIDI controllers | Not scheduled |

## Build status (2026-12-09)

| # | Phase | State | Built | Not built |
|---|---|---|---|---|
| 1 | Core | Done | Document model, 23 commands, atomic batches, revisions, actor-scoped undo, project-folder persistence | |
| 2 | Engine v0 | Done | Parallel graph, synth, drums, sampler, sample-accurate scheduling, latency compensation, deterministic offline render, audio-quality tests | |
| 3 | Agent surface | Done | 10 tools over MCP (HTTP and stdio), REST and CLI; `/llms.txt`, `/openapi.json`; render, analyze, screenshot | |
| 4 | Web UI and streaming | Done | Arrangement, piano roll, device panels, mixer strips, history, command palette, live sync, audio streamed to an AudioWorklet | |
| 5 | Plugin hosting | Partly | CLAP on Linux: scan, parameters, notes, automation, latency, sidechain input; each instance sandboxed in a child process with crash and hang isolation | VST3, LV2, plugin state blobs, plugin GUIs. Tested only against this repository's own test plugins: no third-party CLAP plugin was available on the build machine |
| 6 | Audio tracks | Mostly | WAV import and upload, browser recording, waveform peaks (cached), gain, offset, transpose, WSOLA time-stretch, fades, split and mute for comping | Take lanes and a comping UI; a higher-grade stretch engine (the plan named Signalsmith Stretch; WSOLA was written instead) |
| 7 | Devices and mastering | Done | EQ, compressor, reverb, delay, chorus, saturator, filter, width, limiter; sends and buses; automation lanes in API and UI; dithered export, stems, loudness and true-peak measurement with a true-peak ceiling | |
| 8 | Later | Small part | MIDI keyboard input (live playing only); several clients can share one session | WASM local preview, accounts and permissions, MIDI recording into clips |

The phase 5 "done when" (a third-party instrument and effect load, automate and render offline) is met for the test plugins only, and the phase 6 one (a recorded vocal edited, stretched and mixed) was exercised with Chromium's synthetic microphone, not a real voice.

Measured on the test track (72 bars, 11 tracks, 2:48): a 24-bit render at 2x oversampling takes about 10 s (16x real time) and is bit-identical from run to run; integrated loudness -11.9 LUFS, true peak -1.00 dBTP.

The agent surface comes before the UI on purpose: it forces the command set to be complete, and the UI then reuses it.

## Assumptions to confirm

1. **Single user, self-hosted first**, with token auth, on your machine or a box you control. Multi-tenant hosting needs per-user engine isolation and is a large separate step.
2. **Linux server first.** Commercial plugins are mostly Windows and macOS builds; on Linux the practical set is CLAP and LV2 natives plus whatever vendors ship for Linux.
3. **MIDI and synth composition before audio recording** (phase 6), since that is where agents are most useful.
4. **VST3 licensing** needs checking before distributing a VST3 host; CLAP and LV2 have no such constraint.

## Risks

- **Scope**: built-in devices at professional quality are years of work; plugin hosting in phase 5 is what makes the DAW usable before then.
- **Remote latency**: live playing through a remote server is poor until the WASM preview exists.
- **Plugin stability**: third-party plugins crash; process sandboxing adds complexity and some overhead.
