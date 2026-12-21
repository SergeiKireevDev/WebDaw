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

A digital audio workstation that runs as a server. People sign in with Google and work in the
browser on projects they own or contribute to; agents use a project through MCP, REST or the
command line with its agent token. Both go through the same command bus, so anything one can do
the other can do, and every change is one undoable, attributed step.

One Rust binary (`daw`). A song is a folder; accounts, sharing and sample libraries are in one
SQLite file beside the songs. The HTTP API is described by `api/openapi.yaml`, from which the
server's routes and the web UI's client types are generated (`node api/generate.mjs`); a
running server serves it at `/openapi.json`, readable at `/docs/api/`.

## Run it

```sh
cargo build --release
(cd ui && npm ci && npm run build)
GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… \
  ./target/release/daw serve --data data --port 7890 --public-url https://daw.example.com
```

- **Sign-in** is Google's OAuth 2.0 flow. Create an OAuth client (type "Web application") in the
  Google Cloud console and add `<public-url>/auth/google/callback` to its authorized redirect
  URIs. The id and secret come from `$GOOGLE_CLIENT_ID` / `$GOOGLE_CLIENT_SECRET` or
  `--oauth-client-id` / `--oauth-client-secret`; the secret can instead be read from a file with
  `$GOOGLE_CLIENT_SECRET_FILE` or `--oauth-client-secret-file` (e.g. a Docker secret).
- **Data** (`--data`, default `./data`): `daw.sqlite` (users, sessions, projects, contributors,
  invitations, sample libraries), `projects/<id>/` (each song, in the folder format below) and
  `samples/<user>/`. A project is loaded when someone opens it and closed after ten idle minutes.
- **Projects** have one owner and any number of editors. The owner adds contributors by email;
  someone who has never signed in is invited and becomes a contributor on first sign-in.
- **Samples**: each person has a library of WAV files; using one in a project copies it into the
  project, so every contributor hears it.

Without Google credentials, sign in through `tools/fake-google`, a stand-in for Google's
sign-in for demos (no passwords: never where real sign-in matters):

```sh
cargo run --release -p fake-google -- --port 8099 --public-url https://fake.example.com &
./target/release/daw serve --public-url https://daw.example.com \
  --oauth-client-id web-daw-demo --oauth-client-secret web-daw-demo-secret \
  --oauth-auth-url https://fake.example.com/o/oauth2/v2/auth \
  --oauth-token-url http://127.0.0.1:8099/token --oauth-userinfo-url http://127.0.0.1:8099/v1/userinfo
```

The auth URL is where browsers go; the token and userinfo URLs are called by the server. Locally,
all three can be `http://127.0.0.1:8099/…` with `--public-url http://127.0.0.1:7890`.

A project folder from before (or one composed with the examples) is brought in with
`daw import projects/neon-drive --owner you@example.com`; it is yours at your next sign-in.

`projects/`, `data/` and `assets/` are ignored by git: songs, samples and renders stay local.

Render a project folder without a server:

```sh
./target/release/daw render --project projects/neon-drive --out neon.wav --oversample 2 --bits 24
```

## Deploy with Docker

Every commit on the default branch that passes CI is published as an image:
`ghcr.io/clems4ever/webdaw:latest` (and `:sha-<commit>`). It holds the server and the web
interface, keeps everything under `/data`, listens on port 7890 and is configured by environment
variables (`DAW_PUBLIC_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET_FILE`; see `daw` without
arguments for the rest).

`docker-compose.yml` runs it behind [Traefik](https://traefik.io) with HTTPS certificates from
Let's Encrypt:

```sh
cp .env.example .env     # set DAW_DOMAIN, ACME_EMAIL and GOOGLE_CLIENT_ID
mkdir -p secrets && printf %s 'the-client-secret' > secrets/google_client_secret
sudo chown 10001 secrets/google_client_secret && sudo chmod 400 secrets/google_client_secret
docker compose up -d
```

The OAuth client secret is a Docker secret: mounted at `/run/secrets/google_client_secret` in the
app's container, never in its environment. The app runs as user 10001, hence the `chown`.

The domain's DNS must point at the machine, with ports 80 and 443 open (Let's Encrypt checks the
domain over port 80). In Google Cloud, register `https://<DAW_DOMAIN>/auth/google/callback` as an
authorized redirect URI of the OAuth client.

**Behind Cloudflare's proxy**, add `docker-compose.cloudflare.yml` (set
`COMPOSE_FILE=docker-compose.yml:docker-compose.cloudflare.yml` in `.env`). Certificates are then
issued through Cloudflare's DNS with an API token (Zone / DNS / Edit) kept as the Docker secret
`secrets/cloudflare_dns_api_token`. Set Cloudflare's SSL/TLS mode to **Full (strict)**. The
server's `Cache-Control` headers tell Cloudflare what it may cache: the built UI files (their names
carry a content hash) for a year, nothing about a person or a project. Do not add a "Cache
Everything" rule that ignores them. Uploads larger than Cloudflare's request limit (100 MB on the
Free and Pro plans) are refused by Cloudflare.

To bring an existing song in:
`docker compose exec daw daw import /path/in/container --owner you@example.com` (copy the folder
into the `daw-data` volume first). Build the image yourself with `docker build -t webdaw .`.

## Connect an agent

Every project has an agent token, shown in its Agents tab (the owner can replace it). For
project `<id>`:

| Way in | How |
|---|---|
| MCP over HTTP | `claude mcp add --transport http web-daw "https://daw.example.com/mcp/<id>?actor=claude" --header "Authorization: Bearer <token>"` |
| MCP over stdio | `daw mcp --url https://daw.example.com --project <id> --token <token> --actor my-agent` |
| REST | `POST /api/projects/<id>/tool/<name>` with a JSON body and `Authorization: Bearer <token>` |
| Command line | `daw call <tool> '<json>' --project <id> --token <token>` |

Ten tools: `get_project`, `read`, `describe`, `apply`, `undo`, `redo`, `transport`, `render`,
`analyze`, `screenshot`. An agent that knows nothing starts with `describe` (or `GET /llms.txt`);
every command documents its fields and carries an example, and errors say what was expected
and suggest the nearest valid name.

```sh
export DAW_TOKEN=<token>
daw call apply --project <id> '{"commands":[
  {"cmd":"add_track","name":"Bass","preset":"saw_bass"},
  {"cmd":"add_clip","track":"bass","start":"1.1.0","length":"4b","loop":"1b",
   "pattern":{"step":"1/8","A1":"x.x.x.x."}}]}'
daw call render --project <id> '{}'      # writes a WAV and returns loudness, peaks, band balance
```

`examples/neon_drive.py` composes, mixes and renders a full synthwave track this way.

## What is in it

- **Document and commands**: 24 commands (tracks, devices, clips, notes, automation, sends,
  audio clips, slice variations). Batches are atomic. Undo is scoped by actor, so a person can undo their own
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

## Full mix and slice branches

Select **Full mix** in the project header (in the menu on phones). Drag across the waveform,
then choose **Comment…** to send the exact range, or **Vary…** to loop it. The instrument
buttons show the signal in that slice, active sources first. Click one or several to solo
and target them, or **Clear** to hear the mix again. Playback, seeking, loops and solos are
private to this browser. The shared transport and saved mixer stay put.

With **Agent · webhook**, type what should change in **Comment**. **Tone** (automated EQ)
and **Melody** (complete pitched notes) start unchecked. A comment alone is enough. You can
also check either or both options, with or without a comment. **Local** uses those options
without an agent. The separate **Comment…** action sends one request to the editing agent;
it doesn't generate takes.

Request 1–8 alternatives (four by default). Keep working while the agent runs. Each fork shows
what actually came back, such as **New audio** or **EQ**. Click to audition in the mix.
**Space** plays or pauses, **L** loops, **0** returns to the original and **1–8** switch takes.
**Apply variation** writes editable clips, notes and automation as one undoable edit, only if the
previewed revision still matches. Other forks stay available. Discarding a fork cancels its
callback without changing the song.

The overview is mapped once on opening; **Refresh waveform** rebuilds it. Edits invalidate
cached audio, not the selection or the whole map. The monitor streams native-rate audio and
caches short phrases (up to 16 seconds, 96 MiB total). Its bounded lead-in chases held notes;
long effect tails and free-running instruments can differ from an export. No preview writes a file.

### Agent proposals

The project's existing webhook receives `mix_branch` events separately from `comment` events.
The receiver posts `{"key":"…","takes":[…]}` to `callback.url` with `callback.key`. Each take
has a short `name` and the relevant fields: `eq` (low, mid and high gains in ±12 dB),
`steps` (1–128 offsets from −8 to 8 in the source pitch collection) or `clips`. A comment in
`text` is the primary instruction. If it cannot be fulfilled, send `error` instead of unrelated
takes. A clip change identifies a whole selected audio clip by `clip` ID and can set `gain_db`,
`transpose`, `stretch`, `offset` or a replacement `path`. A trusted local worker can stage new
WAVs under `audio/branches/<branch-id>/` in the project (set `BRIDGE_DATA` to the server's data
directory for a local bridge). Replacements retain timing, fades and routing, and default to
natural speed and pitch with zero offset and unity gain. The callback key cannot edit the
song, select other tracks or complete another job. Pending and completed branches live in
`.mix-branches.json` beside the project, outside its edit history. See `/docs/api/` for the
project-scoped `branches` and `mix-preview` endpoints.

`scripts/comment-bridge.mjs` handles proposals in a separate Oyster conversation. Set
`BRIDGE_DAW_URL` to the server origin (default `http://127.0.0.1:7890`) and `DAW_PUBLIC_URL`
if the server advertises a different public origin. Use `BRIDGE_HARNESS=pi` for Pi proposals
instead of Claude Code. Only give the webhook address to trusted projects: ordinary comments
are still requests to an editing agent, not proposals.

## Live device data

The project's WebSocket (`/api/projects/<id>/ws`) carries two extra message types that the device panels use. Neither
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

Each project has its own address, kept in its folder's `.webhook` file. The first comment asks
for it if none is set, and the dialog or `POST /api/projects/<id>/webhook {"url": "…"}` changes
it (an empty url turns comments off). Agents can comment too:
`POST /api/projects/<id>/comments {"text", "target", "context", "actor"}`.

```json
{
  "event": "comment", "id": "c19b0f3a2c41-7", "text": "too loud in the chorus", "author": "Ada Lovelace", "time": 1796947200,
  "reaction": {"url": "https://daw.example.com/hooks/projects/k3x9q2m7pa/comments/c19b0f3a2c41-7/reaction", "key": "…"},
  "project": {"id": "k3x9q2m7pa", "name": "Neon Rain", "revision": 212},
  "target": {"kind": "clip", "label": "Clip “Bass A” on Bass, 5.1–9.1", "clip": "bass-a", "name": "Bass A",
             "track": "bass", "from": 16, "to": 32, "from_pos": "5.1", "to_pos": "9.1"},
  "context": {"playhead": 18.5, "tab": "roll", "selection": {"track": "bass", "clip": "bass-a", "loop": [16, 32]}},
  "source": "http://127.0.0.1:7890"
}
```

The receiver can react to a comment. The payload's `"reaction": {"url", "key"}` is an address
on this server and a key for that one comment, so the receiver needs no token:
`POST <url> {"reaction": "eyes", "key": "<key>", "actor": "claude"}`. With the agent token,
`POST /api/projects/<id>/comments/<comment id>/reaction {"reaction", "actor"}` does the same. `eyes` says someone
is looking at it, `cleared` that it has been dealt with; a comment has one reaction at a time,
and open clients show it at once. `GET /api/projects/<id>/comments` lists the comments with their target,
context and reaction. The latest 200 are kept, in the project's `.comments.json` (not part of
`project.json`, and ignored by git: it holds the reaction keys).

A reaction can carry a reply, `"reply": "Lowered the bass by 3 dB in bars 9–16."`, which is shown
under the comment: what was changed, or why nothing was. And every comment is a checkpoint: the
song is saved as it is when the comment is made (in the project's `.checkpoints/`), and
`POST /api/projects/<id>/comments/<comment id>/revert` (the comment's Revert button) puts it back
to that state. Everything changed since then, by anyone, is taken back as one step, which undo
restores. Only the song (`project.json`) is saved, not the sound files beside it.

### One comment bridge for multiple projects

`scripts/comment-bridge.mjs` is a small local server that turns each comment into a prompt for
a Claude Code or Pi session in [Oyster](http://127.0.0.1:8080). Use the same private hook
for all trusted projects in one studio. Project directories, not song titles, identify the
conversations. Each project gets its own editing thread and a separate proposal thread
for Full mix. A project can be renamed without losing either thread. IDs and thread keys
are saved in `BRIDGE_STATE` so restarting the relay does not mix up projects. The bridge sets the
reactions: `eyes` as soon as the session has the comment, and `cleared` when the agent, having
made the change through the DAW API as actor `claude`, reports it with the
`POST /done/<token>` address it was given in its prompt. A comment it could not act on keeps its `eyes`.

```sh
node scripts/comment-bridge.mjs     # prints the webhook address, http://127.0.0.1:7810/hook/<secret>
# Set that same address as the webhook in each participating project.
# Or run a Pi relay with an explicit data root and a private DAW endpoint:
BRIDGE_HARNESS=pi BRIDGE_DATA=/srv/studio/data \
  BRIDGE_DAW_URL=http://127.0.0.1:7890 DAW_PUBLIC_URL=https://daw.example.com \
  node scripts/comment-bridge.mjs
```

The bridge finds a comment's project on this machine through the server that sent it: the
payload's `project.id` and the server's `--data` folder give `<data>/projects/<id>/` (with its
`.token`); the older single-project server is found by its port and `--project` argument. When
the server's public address is not the one the bridge can reach (a proxy, a self-signed
certificate), `BRIDGE_SERVERS=https://daw.example.com=http://127.0.0.1:7890` maps one to the other.
Separate mappings with commas to serve additional DAW processes. With an explicit
`BRIDGE_DATA`, the configured `BRIDGE_DAW_URL` need not be discoverable via Linux `/proc`.
The project ID, exact callback path and local project folder must agree. Neither browser
`source` URLs nor display names are used as fallback destinations. Events in each thread
are queued in order; one busy song does not block the others. Run the loopback integration
checks with `node --test scripts/comment-bridge.test.mjs`.
The agent reports with a summary, `POST /done/<token>` with the text as the body, which becomes
the comment's reply; `POST /reply/<token>` answers a question without clearing the comment.

For a Pi session, the same relay accepts `BRIDGE_HARNESS=pi` (with `BRIDGE_PROVIDER` and
`BRIDGE_MODEL`). It then checks Pi's active model and waits for the prompt to be accepted before
marking the comment seen; comments received while Pi is working are queued as follow-ups.
`BRIDGE_PROJECTS` restricts the relay to a comma-separated list of project folders, and
`BRIDGE_QUIET=1` keeps the secret webhook address out of service logs.

The secret in the address is what lets a comment through, since a comment ends up as a prompt
for an agent that can edit files; the bridge listens on 127.0.0.1 only. It reads Oyster's token
from `$OYSTER_TOKEN` or `~/oyster/.ui-token`; the header of the script lists the other settings
(port, model, workspace).

`project` and the ids are there to look things up: the receiver is expected to read the
project itself (the folder, or `GET /api/projects/<id>/state`) at that revision.

`target.kind` is one of `project`, `track`, `clip`, `notes` (with each note's pitch, start,
length and velocity), `range`, `position`, `param`, `device`, `automation` or `control`.
Positions are in quarter-note beats from the start of the song, as in commands, with the
bar.beat reading beside them. Delivery is one attempt with a 10 second timeout; a failure is
shown in the dialog, which keeps the text.

## Tests

```sh
cargo test --release --workspace         # engine, CLAP hosting, the HTTP API (signing in through tools/fake-google)
cd ui && npm test                        # the web interface, in headless Chromium (see ui/README.md)
```

`tests/api.rs` runs the server end to end: Google sign-in through `tools/fake-google` (redirect,
callback, forged state, unknown code, unverified email, expiry), projects and roles,
invitations claimed on sign-in, agent tokens, sample libraries, the song endpoints, comments
and their keyed reactions, the WebSocket, MCP, the UI's files and `/docs/api/`, and that every
operation of the spec is routed. The audio tests measure the sound rather than only exercising
code: render determinism,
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
