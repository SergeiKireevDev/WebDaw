# Web DAW interface (TypeScript + React + Mantine)

The browser interface, rewritten from the plain-JavaScript one in `../web` in TypeScript with
[Mantine](https://mantine.dev). It works on desktop and on phones: on a narrow screen one view
fills the screen at a time (arrangement, mixer, devices, clip, automation), switched from a bar at
the bottom, and every editor takes touch gestures.

## Build and serve

```sh
cd ui
npm install
npm run build                      # type-checks, then writes ui/dist
cd ..
./target/release/daw serve --project projects/neon-drive --web ui/dist
```

## Test

```sh
npm run typecheck   # the app and the tests
npm test            # every test, in headless Chromium
npm run coverage    # the same, with a coverage report in coverage/ (fails under 85%)
```

The tests run in a real browser (Vitest browser mode with Playwright), because most of the
interface is canvases and pointer gestures. `npx playwright install chromium` fetches the browser
once. Each test talks to an in-memory stand-in for the server (`test/server.ts`): it answers the
UI's requests from a fixture song (`test/fixtures.ts`), records the commands the UI sends, and
plays the server's side of the WebSocket. CI runs all of this on every change under `ui/`.

## Develop

```sh
./target/release/daw serve --project projects/neon-drive     # the server, on :7890
cd ui && npm run dev                                         # the UI with hot reload, on :5173
```

`npm run dev` forwards `/api`, `/mcp`, `/renders` and the docs to the server (set `DAW_URL` if it
is not on `http://127.0.0.1:7890`). Open `http://localhost:5173/?token=<token>`.

## Layout of the code

| Path | What |
|---|---|
| `src/state/store.ts` | Reactive state (zustand) and the non-reactive `live` values (playhead timing, meters, socket, gestures) |
| `src/state/actions.ts` | Everything that talks to the server: commands, transport, socket, audio, recording, MIDI, clips, comments |
| `src/lib/menu.tsx` | Context menus: right-click, Menu key, or a long press on a touch screen; every menu ends with “Comment…” |
| `src/lib/canvas.ts` | `useRedraw`: redraw a canvas on state changes, resizes, and every frame while playing |
| `src/components/arrange` | Track headers and the arrangement timeline |
| `src/components/mixer`, `devices` | Mixer strips and the device rack with a panel per device |
| `src/components/roll` | Piano roll and the audio clip panel |
| `src/components/auto` | Automation overview and lane editor |
| `public/worklet.js` | Audio worklets: the stream player and the microphone recorder |

## Touch gestures

| Where | Gesture |
|---|---|
| Arrangement | tap selects · drag a selected clip to move it, its edges to resize or trim · drag elsewhere to scroll · pinch to zoom · double-tap a lane to add a clip, a clip to open it |
| Piano roll | tap adds a note · drag a note to move it, its right edge to resize · drag empty space to scroll · pinch to zoom |
| Automation | tap adds a point · drag moves it · press and hold for its menu |
| Anywhere | press and hold for the context menu (what right-click opens on a desktop) |
