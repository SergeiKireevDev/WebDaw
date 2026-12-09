// Drives the web UI in headless Chromium over the DevTools protocol (no test framework needed).
// Usage: node scripts/uitest.mjs <url-with-token> <output-dir>
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';

const [url, outDir = 'target/ui'] = process.argv.slice(2);
if (!url) { console.error('usage: node scripts/uitest.mjs <url> [out-dir]'); process.exit(2); }
mkdirSync(outDir, { recursive: true });
const candidates = [process.env.CHROME, `${homedir()}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`, '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
const chromePath = candidates.find((p) => existsSync(p));
if (!chromePath) { console.error('no Chromium found; set CHROME=/path/to/chrome'); process.exit(2); }
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, '--no-sandbox', '--window-size=1500,950', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--user-data-dir=/tmp/daw-uitest-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const created = [];
let cleanup = async () => {};
const problems = [];

try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Chromium did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  };
  const send = (method, params = {}) => new Promise((res, rej) => { pending.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.data, 'base64')); };
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const click = async (x, y, count = 1) => { await mouse('mousePressed', x, y, { clickCount: count }); await mouse('mouseReleased', x, y, { clickCount: count }); };
  const drag = async (x0, y0, x1, y1) => { await mouse('mousePressed', x0, y0); for (let i = 1; i <= 6; i++) await mouse('mouseMoved', x0 + (x1 - x0) * i / 6, y0 + (y1 - y0) * i / 6); await mouse('mouseReleased', x1, y1); };
  const rect = (sel) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failed = true; };

  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(1800);
  const state = () => evaluate(`fetch('/api/project', { headers: { Authorization: 'Bearer ' + localStorage.getItem('daw-token') } }).then((r) => r.json())`);

  const post = (path, body) => evaluate(`fetch(${JSON.stringify(path)}, { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('daw-token'), 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
  cleanup = async () => { while (created.length) await post('/api/commands', { actor: 'uitest', label: 'remove test track', commands: [{ cmd: 'remove_track', track: created.pop() }] }); };
  let p = (await state()).project;
  check('page loads with the project', !!p && (await evaluate(`document.querySelectorAll('.th').length`)) === p.tracks.length, `${p.tracks.length} tracks`);
  check('token is removed from the address bar', !(await evaluate('location.href')).includes('token='));
  check('websocket connected', await evaluate(`document.querySelector('#conn').classList.contains('ok')`));
  await shot('1-arrangement');

  // add a synth track with the button
  await evaluate(`document.querySelector('[data-add="synth"]').click()`); await sleep(500);
  let p2 = (await state()).project;
  check('“+ Synth” adds a track', p2.tracks.length === p.tracks.length + 1);
  const newTrack = p2.tracks[p2.tracks.length - 2];
  if (p2.tracks.length === p.tracks.length + 1) created.push(newTrack.id);
  // the new lane may be below the fold in a large project: scroll it into view first
  await evaluate(`(() => { const a = document.querySelector('#arrange'); a.scrollTop = a.scrollHeight; })()`); await sleep(150);
  const tl = await rect('#timeline');
  const rowY = tl.y + 24 + (p2.tracks.length - 2) * 56 + 28;
  // double-click its lane to create a clip
  await click(tl.x + 60, rowY, 1); await click(tl.x + 60, rowY, 2); await sleep(600);
  p2 = (await state()).project;
  const clip = p2.tracks.find((t) => t.id === newTrack.id).clips[0];
  check('double-click creates a clip', !!clip, clip && clip.id);

  // draw two notes in the piano roll
  const roll = await rect('#roll-wrap');
  await click(roll.x + 54 + 20, roll.y + 60); await sleep(350);
  await click(roll.x + 54 + 120, roll.y + 90); await sleep(450);
  p2 = (await state()).project;
  let notes = p2.tracks.find((t) => t.id === newTrack.id).clips[0].notes;
  check('clicking the piano roll adds notes', notes.length === 2, `${notes.length} notes`);
  // drag the first note one beat to the right
  if (notes.length) {
    const before = notes[0].start;
    await drag(roll.x + 54 + 8, roll.y + 60, roll.x + 54 + 8 + 90, roll.y + 60); await sleep(450);
    p2 = (await state()).project; notes = p2.tracks.find((t) => t.id === newTrack.id).clips[0].notes;
    check('dragging a note moves it', notes.some((n) => n.start === before + 960), JSON.stringify(notes.map((n) => n.start)));
  }
  // Cmd+drag on a note's right edge sets a length that is off the grid
  {
    const n1 = notes.find((n) => n.start === 1200) || notes[notes.length - 1];
    const endX = roll.x + 54 + (n1.start + n1.length) / 960 * 90 - 2;
    await mouse('mousePressed', endX, roll.y + 90);
    for (let i = 1; i <= 5; i++) await mouse('mouseMoved', endX + i * 2.6, roll.y + 90, { modifiers: 4 });
    await mouse('mouseReleased', endX + 13, roll.y + 90, { modifiers: 4 }); await sleep(450);
    p2 = (await state()).project; notes = p2.tracks.find((t) => t.id === newTrack.id).clips[0].notes;
    const n2 = notes.find((n) => n.start === n1.start && n.pitch === n1.pitch);
    check('Cmd+drag resizes a note off the grid', !!n2 && n2.length > n1.length && n2.length % 120 !== 0, n2 ? `${n1.length} → ${n2.length} ticks` : 'note lost');
    // right-click removes it
    const before = notes.length;
    await mouse('mousePressed', roll.x + 54 + n1.start / 960 * 90 + 5, roll.y + 90, { button: 'right', buttons: 2 });
    await mouse('mouseReleased', roll.x + 54 + n1.start / 960 * 90 + 5, roll.y + 90, { button: 'right', buttons: 2 }); await sleep(450);
    p2 = (await state()).project; notes = p2.tracks.find((t) => t.id === newTrack.id).clips[0].notes;
    check('right-click removes a note', notes.length === before - 1, `${before} → ${notes.length} notes`);
    // Ctrl+click (trackpad right-click on a Mac) removes one too
    const n3 = notes[0];
    if (n3) {
      await mouse('mousePressed', roll.x + 54 + n3.start / 960 * 90 + 5, roll.y + 60, { modifiers: 2 });
      await mouse('mouseReleased', roll.x + 54 + n3.start / 960 * 90 + 5, roll.y + 60, { modifiers: 2 }); await sleep(450);
      p2 = (await state()).project;
      check('Ctrl+click removes a note', p2.tracks.find((t) => t.id === newTrack.id).clips[0].notes.length === notes.length - 1);
    }
  }
  // timeline ruler: click places the playhead, drag loops the span, double-click clears
  {
    const v = await evaluate(`({ ppb: window.__daw.view.ppb, scrollX: window.__daw.view.scrollX })`);
    const X = (beats) => tl.x + beats * v.ppb - v.scrollX;
    await click(X(8), tl.y + 10); await sleep(500);
    check('clicking the timeline ruler moves the playhead', (await evaluate('window.__daw.transport.tick')) === 8 * 960);
    await drag(X(10), tl.y + 10, X(14), tl.y + 10); await sleep(600);
    const loop = await evaluate('window.__daw.transport.loop');
    const srv = (await state()).transport;
    check('dragging on the timeline ruler loops that span', !!loop && loop[0] === 10 * 960 && loop[1] === 14 * 960 && !!srv.loop_range && srv.loop_range[1] === 14 * 960, JSON.stringify([loop, srv.loop_range]));
    check('a playhead outside the new loop jumps to its start', (await evaluate('window.__daw.transport.tick')) === 10 * 960);
    await shot('2a-timeline-loop');
    await click(X(12), tl.y + 10, 1); await click(X(12), tl.y + 10, 2); await sleep(500);
    check('double-click on the timeline ruler clears the loop', !(await evaluate('window.__daw.transport.loop')) && !(await state()).transport.loop_range);
  }
  // piano-roll ruler: click places the playhead, drag loops the span
  {
    const rul = await rect('#roll-ruler');
    const c0 = (await state()).project.tracks.find((t) => t.id === newTrack.id).clips[0];
    await click(rul.x + 54 + 180, rul.y + 10); await sleep(500);
    const tick = await evaluate('window.__daw.transport.tick');
    check('clicking the piano-roll ruler moves the playhead', tick === c0.start + 1920, `tick ${tick}, expected ${c0.start + 1920}`);
    await drag(rul.x + 54 + 90, rul.y + 10, rul.x + 54 + 270, rul.y + 10); await sleep(600);
    const loop = await evaluate('window.__daw.transport.loop');
    check('dragging on the ruler loops that span', !!loop && loop[0] === c0.start + 960 && loop[1] === c0.start + 2880, JSON.stringify(loop));
    const srv = (await state()).transport;
    check('the server transport has the loop', !!srv.loop_range && srv.loop_range[0] === c0.start + 960, JSON.stringify(srv.loop_range));
    await shot('2b-roll-loop');
    await click(rul.x + 54 + 180, rul.y + 10, 1); await click(rul.x + 54 + 180, rul.y + 10, 2); await sleep(500);
    check('double-click on the ruler clears the loop', !(await evaluate('window.__daw.transport.loop')));
  }
  await shot('2-piano-roll');

  // drag the clip later on the timeline, grabbing it wherever the current zoom puts it
  const view = await evaluate(`({ ppb: window.__daw.view.ppb, scrollX: window.__daw.view.scrollX })`);
  const start0 = p2.tracks.find((t) => t.id === newTrack.id).clips[0].start;
  const clipX = tl.x + start0 / 960 * view.ppb - view.scrollX + 5;
  await drag(clipX, rowY, clipX + 200, rowY); await sleep(500);
  p2 = (await state()).project;
  const start1 = p2.tracks.find((t) => t.id === newTrack.id).clips[0].start;
  check('dragging a clip moves it', start1 > start0, `${start0} → ${start1} ticks`);

  // devices tab: sliders render and a change is committed
  await evaluate(`document.querySelector('[data-tab="devices"]').click()`); await sleep(300);
  const sliders = await evaluate(`document.querySelectorAll('#tab-devices .dev .params input[type=range]').length`);
  check('device panel shows generated parameter sliders', sliders > 10, `${sliders} sliders`);
  await evaluate(`(() => { const add = [...document.querySelectorAll('#tab-devices [data-kind]')].find((b) => b.dataset.kind === 'reverb'); add.click(); })()`); await sleep(500);
  p2 = (await state()).project;
  check('“+ reverb” adds an effect', p2.tracks.find((t) => t.id === newTrack.id).effects.some((d) => d.kind === 'reverb'));
  await shot('3-devices');

  // undo from the keyboard brings the effect back off
  await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 }); await sleep(500);
  p2 = (await state()).project;
  check('Ctrl+Z undoes the last change', !p2.tracks.find((t) => t.id === newTrack.id).effects.some((d) => d.kind === 'reverb'));

  // history and agents tabs
  await evaluate(`document.querySelector('[data-tab="history"]').click()`); await sleep(400);
  check('history lists changes with actors', (await evaluate(`document.querySelectorAll('#tab-history .badge').length`)) > 3);
  await shot('4-history');
  await evaluate(`document.querySelector('[data-tab="agents"]').click()`); await sleep(200);
  check('agents tab shows connection commands', (await evaluate(`document.querySelector('#tab-agents').textContent`)).includes('claude mcp add'));

  // audio: start playback and confirm PCM reaches the worklet and the playhead advances
  await evaluate(`document.querySelector('[data-tab="roll"]').click()`);
  await evaluate(`document.querySelector('#play').click()`); await sleep(2500);
  const playing = await evaluate(`document.querySelector('#play').textContent`);
  const pos = await evaluate(`document.querySelector('#pos').textContent`);
  const audioState = await evaluate(`document.querySelector('#audio').textContent`);
  check('play starts the transport and audio stream', playing.includes('❚') && audioState.includes('on') && pos !== '1.1', `position ${pos}, ${audioState}`);
  const meters = await evaluate(`[...document.querySelectorAll('canvas.meter')].some((c) => { const d = c.getContext('2d').getImageData(0, 0, 12, 46).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })`);
  check('meters move during playback', meters);
  await shot('5-playing');
  await evaluate(`document.querySelector('#stop').click()`); await sleep(400);

  // automation tab: click twice to draw a volume ramp on the test track, then drag a point
  await evaluate(`document.querySelector('[data-tab="auto"]').click()`); await sleep(300);
  const au = await rect('#auto');
  await click(au.x + 200, au.y + au.h / 2); await sleep(450);
  await click(au.x + 520, au.y + 30); await sleep(450);
  const lane = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id).automation.find((l) => l.target === 'volume');
  let ln = await lane();
  check('clicking the automation lane adds points', !!ln && ln.points.length === 2, ln ? JSON.stringify(ln.points.map((q) => [q.time, q.value])) : 'no lane');
  if (ln) {
    const v0 = ln.points[0].value;
    // points snap to the beat, so find where the first one was actually drawn
    const proj = (await state()).project;
    const end = Math.max(proj.length, ...proj.tracks.flatMap((t) => t.clips.map((c) => c.start + c.length)));
    const px = au.x + 44 + ln.points[0].time / end * (au.w - 56);
    await drag(px, au.y + au.h / 2, px, au.y + au.h - 30); await sleep(450);
    ln = await lane();
    check('dragging an automation point changes its value', ln.points[0].value < v0 - 5, `${v0} → ${ln.points[0].value} dB`);
  }
  await shot('6-automation');

  // recording: Chromium's fake microphone (a beeping tone) onto a new audio track
  await evaluate(`document.querySelector('[data-add="audio"]').click()`); await sleep(500);
  p2 = (await state()).project;
  const audioTrack = p2.tracks[p2.tracks.length - 2];
  check('“+ Audio” adds an audio track', audioTrack.kind === 'audio');
  if (audioTrack.kind === 'audio') created.push(audioTrack.id);
  await evaluate(`document.querySelector('#rec').click()`); await sleep(3000);
  check('record button arms and the transport runs', await evaluate(`document.querySelector('#rec').classList.contains('on') && window.__daw.transport.playing`));
  await evaluate(`document.querySelector('#rec').click()`); await sleep(1800);
  p2 = (await state()).project;
  const take = p2.tracks.find((t) => t.id === audioTrack.id).clips[0];
  check('stopping the recording places the take on the track', !!take && /take-.*\.wav$/.test(take.audio.path), take ? `${take.audio.path}, ${take.length} ticks` : 'no clip');
  if (take) {
    await sleep(500);
    const pk = await evaluate(`(() => { const p = window.__daw.peaks[${JSON.stringify(take.audio.path)}]; return p && p.peaks ? { seconds: p.seconds, max: Math.max(...p.peaks) } : null; })()`);
    check('the take has signal and a waveform overview', !!pk && pk.seconds > 1 && pk.max > 0.01, JSON.stringify(pk));
    check('the audio clip inspector is shown', await evaluate(`document.querySelector('#clip-panel').offsetParent !== null && document.querySelectorAll('#clip-panel input[type=range]').length === 6`));
    await post('/api/transport', { action: 'seek', position: (take.start + 480) / 960 }); await sleep(500);
    await evaluate(`document.querySelector('#clip-panel [data-a="split"]').click()`); await sleep(500);
    p2 = (await state()).project;
    const parts = p2.tracks.find((t) => t.id === audioTrack.id).clips;
    check('“Split at playhead” cuts the take in two', parts.length === 2 && parts[1].audio.offset > 0, parts.map((c) => `${c.start}+${c.length}`).join(', '));
    await evaluate(`document.querySelector('#clip-panel [data-a="mute"]').click()`); await sleep(400);
    p2 = (await state()).project;
    check('“Mute” mutes the selected clip', p2.tracks.find((t) => t.id === audioTrack.id).clips.some((c) => c.muted));
    await evaluate(`(() => { const a = document.querySelector('#arrange'); a.scrollTop = a.scrollHeight; })()`); await sleep(200);
    await shot('7-audio-clip');
  }

  await cleanup(); await sleep(300);
  check('no JavaScript errors', problems.length === 0, problems.slice(0, 5).join(' | '));
  ws.close();
} catch (e) {
  console.log('FAIL test run aborted — ' + e.message); failed = true;
  try { await cleanup(); } catch {}
  if (problems.length) console.log(problems.slice(0, 8).join('\n'));
} finally {
  chrome.kill();
}
process.exit(failed ? 1 : 0);
