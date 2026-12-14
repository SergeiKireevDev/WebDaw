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
  check('the mixer is the first tab and marks the selected track', await evaluate(`document.querySelector('#tabs button').dataset.tab === 'mixer' && document.querySelector('#tab-mixer').classList.contains('active') && document.querySelector('#tab-mixer .strip.sel')?.dataset.track === window.__daw.sel.track`));
  {
    // a track picked in the arrangement is selected, and scrolled into view, in the mixer
    const last = p.tracks[p.tracks.length - 1].id;
    await evaluate(`[...document.querySelectorAll('.th')].pop().click()`); await sleep(200);
    const ok = await evaluate(`(() => { const s = document.querySelector('#tab-mixer .strip.sel'); if (!s || s.dataset.track !== ${JSON.stringify(last)}) return false; const r = s.getBoundingClientRect(), b = document.querySelector('#tab-mixer').getBoundingClientRect(); return r.left >= b.left && r.right <= b.right; })()`);
    check('selecting a track header selects its mixer strip', ok);
    await evaluate(`document.querySelector('.th').click()`); await sleep(200);
  }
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
  // Shift+drag a rectangle selects notes; the selection then moves and deletes as one
  {
    const clipNotes = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id).clips[0].notes;
    for (const n of await clipNotes()) { await mouse('mousePressed', roll.x + 54 + n.start / 960 * 90 + 2, roll.y + 60, { button: 'right', buttons: 2 }); await mouse('mouseReleased', roll.x + 54 + n.start / 960 * 90 + 2, roll.y + 60, { button: 'right', buttons: 2 }); await sleep(300); }
    await click(roll.x + 54 + 100, roll.y + 60); await sleep(350);
    await click(roll.x + 54 + 190, roll.y + 90); await sleep(350);
    await click(roll.x + 54 + 400, roll.y + 60); await sleep(450);
    const before = await clipNotes();
    await mouse('mousePressed', roll.x + 54 + 80, roll.y + 40, { modifiers: 8 });
    for (let i = 1; i <= 6; i++) await mouse('mouseMoved', roll.x + 54 + 80 + 30 * i, roll.y + 40 + 10 * i, { modifiers: 8 });
    await shot('2c-marquee');
    await mouse('mouseReleased', roll.x + 54 + 260, roll.y + 100, { modifiers: 8 }); await sleep(200);
    check('Shift+drag selects the notes under the rectangle', before.length === 3 && (await evaluate('window.__daw.roll.sel.size')) === 2, `${await evaluate('window.__daw.roll.sel.size')} of ${before.length} selected`);
    const first = before.reduce((a, n) => (n.start < a.start ? n : a));
    await drag(roll.x + 54 + first.start / 960 * 90 + 3, roll.y + 60, roll.x + 54 + first.start / 960 * 90 + 3 + 90, roll.y + 60); await sleep(450);
    const moved = await clipNotes(); const starts = (l) => l.map((n) => n.start).sort((a, b) => a - b);
    const sb = starts(before), sm = starts(moved);
    check('dragging one selected note moves the selection', sm[0] === sb[0] + 960 && sm[1] === sb[1] + 960 && sm[2] === sb[2], `${sb} → ${sm}`);
    check('the selection survives the move', (await evaluate('window.__daw.roll.sel.size')) === 2);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }); await sleep(450);
    const left = await clipNotes();
    check('Delete removes the selected notes only', left.length === 1 && left[0].start === sb[2], `${left.length} left`);
    // a view that drops the modifier flag from mouse events still selects: Shift is also read from the keyboard
    if (left.length) {
      const nx = roll.x + 54 + left[0].start / 960 * 90;
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
      await drag(nx - 30, roll.y + 40, nx + 40, roll.y + 80);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }); await sleep(300);
      check('Shift held on the keyboard is enough for the rectangle', (await evaluate('window.__daw.roll.sel.size')) === 1 && (await clipNotes()).length === 1, `${await evaluate('window.__daw.roll.sel.size')} selected, ${(await clipNotes()).length} notes`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(150);
      check('Esc deselects', (await evaluate('window.__daw.roll.sel.size')) === 0);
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

  // drag the left edge of the clip: the start moves, the end and the notes stay where they are
  {
    const clip0 = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id).clips[0];
    const a = await clip0(); const v = await evaluate(`({ ppb: window.__daw.view.ppb, scrollX: window.__daw.view.scrollX })`);
    const lx = tl.x + a.start / 960 * v.ppb - v.scrollX + 2, bar = 4 * v.ppb;
    await drag(lx, rowY, lx + bar, rowY); await sleep(500);
    const b = await clip0();
    check('dragging the left edge of a clip trims its start', b.start > a.start && b.start + b.length === a.start + a.length && b.notes.every((n) => a.notes.some((q) => q.pitch === n.pitch && q.start + a.start === n.start + b.start)), `${a.start}+${a.length} → ${b.start}+${b.length}, ${a.notes.length} → ${b.notes.length} notes`);
    const lx2 = tl.x + b.start / 960 * v.ppb - v.scrollX + 2;
    await drag(lx2, rowY, lx2 - bar, rowY); await sleep(500);
    const c = await clip0();
    check('…and dragging it back out restores the start', c.start === a.start && c.length === a.length, `${c.start}+${c.length}`);
  }

  // copy, cut and paste the selected clip from the keyboard
  {
    const key = async (k, code, vk) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: k, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: k, code, windowsVirtualKeyCode: vk }); await sleep(600); };
    const clips = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id).clips;
    const orig = (await clips())[0];
    const head = await evaluate('window.__daw.transport.tick');
    await key('c', 'KeyC', 67); await key('v', 'KeyV', 86);
    let cs = await clips(); const pasted = cs.find((c) => c.id !== orig.id);
    check('Ctrl+C then Ctrl+V pastes a copy at the playhead', cs.length === 2 && !!pasted && pasted.start === Math.round(head) && pasted.length === orig.length && JSON.stringify(pasted.notes) === JSON.stringify(orig.notes), `${cs.length} clips, pasted at ${pasted?.start}, playhead was ${head}`);
    check('the pasted clip is selected and the playhead moves to its end', (await evaluate('window.__daw.sel.clip')) === pasted?.id && (await evaluate('window.__daw.transport.tick')) === Math.round(head) + orig.length);
    await key('x', 'KeyX', 88);
    cs = await clips();
    check('Ctrl+X removes the selected clip', cs.length === 1 && cs[0].id === orig.id, `${cs.length} clips`);
    await key('v', 'KeyV', 86);
    cs = await clips(); const again = cs.find((c) => c.id !== orig.id);
    check('a cut clip can be pasted back', cs.length === 2 && !!again && again.start === Math.round(head) + orig.length && JSON.stringify(again.notes) === JSON.stringify(orig.notes), `${cs.length} clips`);
    await shot('2b-clip-paste');
    if (again) await post('/api/commands', { actor: 'uitest', label: 'remove pasted clip', commands: [{ cmd: 'remove_clip', clip: again.id }] });
    await evaluate(`(() => { window.__daw.sel.clip = ${JSON.stringify(orig.id)}; window.__daw.roll.notes = null; })()`);
    await post('/api/transport', { action: 'seek', position: head / 960 }); await sleep(300);
  }

  // devices tab: sliders render and a change is committed
  await evaluate(`document.querySelector('[data-tab="devices"]').click()`); await sleep(300);
  const knobs = await evaluate(`document.querySelectorAll('#tab-devices .dev .knob').length`);
  check('synth panel shows its knobs and displays', knobs > 30 && (await evaluate(`document.querySelectorAll('#tab-devices .k-synth canvas.disp').length`)) >= 5, `${knobs} knobs`);
  await evaluate(`(() => { const add = [...document.querySelectorAll('#tab-devices [data-kind]')].find((b) => b.dataset.kind === 'reverb'); add.click(); })()`); await sleep(500);
  p2 = (await state()).project;
  check('“+ reverb” adds an effect', p2.tracks.find((t) => t.id === newTrack.id).effects.some((d) => d.kind === 'reverb'));
  await shot('3-devices');

  // undo from the keyboard brings the effect back off
  await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 }); await sleep(500);
  p2 = (await state()).project;
  check('Ctrl+Z undoes the last change', !p2.tracks.find((t) => t.id === newTrack.id).effects.some((d) => d.kind === 'reverb'));

  // EQ: drag the first peak's point up and to the right; one gesture is one undo step
  const dev = (kind) => p2.tracks.find((t) => t.id === newTrack.id).effects.find((d) => d.kind === kind);
  await evaluate(`[...document.querySelectorAll('#tab-devices [data-kind]')].find((b) => b.dataset.kind === 'eq').click()`); await sleep(600);
  await evaluate(`document.querySelector('#tab-devices .k-eq').scrollIntoView({ inline: 'center' })`); await sleep(200);
  let rev0 = (await state()).project.revision;
  const eq = await rect('#tab-devices .k-eq canvas.disp');
  const nodeX = eq.x + Math.log(400 / 20) / Math.log(22000 / 20) * eq.w, nodeY = eq.y + 100;
  await drag(nodeX, nodeY, nodeX + 70, nodeY - 40); await sleep(600);
  p2 = (await state()).project;
  const eqd = dev('eq');
  check('dragging an EQ point sets frequency and gain', eqd && eqd.params.mid1_gain > 6 && eqd.params.mid1_freq > 600, eqd && `${Math.round(eqd.params.mid1_freq)} Hz, +${eqd.params.mid1_gain} dB`);
  check('one drag is one undo step', p2.revision === rev0 + 1, `revision ${rev0} → ${p2.revision}`);
  check('the EQ band readout follows', (await evaluate(`document.querySelector('#tab-devices .k-eq [data-param="mid1_gain"] .kv').textContent`)).startsWith('+'));
  // a knob: drag up to raise the value
  const kn = await rect('#tab-devices .k-synth [data-param="cutoff"]');
  const cut0 = p2.tracks.find((t) => t.id === newTrack.id).instrument.params.cutoff ?? 8000;
  await evaluate(`document.querySelector('#tab-devices .k-synth [data-param="cutoff"]').scrollIntoView({ inline: 'center' })`); await sleep(200);
  const kn2 = await rect('#tab-devices .k-synth [data-param="cutoff"]');
  await drag(kn2.x + kn2.w / 2, kn2.y + 20, kn2.x + kn2.w / 2, kn2.y + 80); await sleep(600);
  p2 = (await state()).project;
  const cut1 = p2.tracks.find((t) => t.id === newTrack.id).instrument.params.cutoff;
  check('dragging a knob down lowers the value', cut1 < cut0 && kn.w > 0, `cutoff ${cut0} → ${Math.round(cut1)} Hz`);
  // a segmented switch
  await evaluate(`document.querySelector('#tab-devices .k-synth [data-param="osc1_wave"] button[data-i="1"]').click()`); await sleep(500);
  p2 = (await state()).project;
  check('waveform buttons switch the oscillator', p2.tracks.find((t) => t.id === newTrack.id).instrument.params.osc1_wave === 1);
  await shot('3b-device-panels');

  // right-click menus: a knob, a point on a display, then the track fader
  const rclick = async (x, y) => { await mouse('mousePressed', x, y, { button: 'right' }); await mouse('mouseReleased', x, y, { button: 'right' }); await sleep(250); };
  const menuItems = () => evaluate(`[...document.querySelectorAll('#ctx button')].map((b) => b.firstChild.textContent + (b.disabled ? ' (off)' : ''))`);
  const pick = (label) => evaluate(`[...document.querySelectorAll('#ctx button')].find((b) => b.firstChild.textContent === ${JSON.stringify(label)}).click()`);
  const autoView = () => evaluate(`({ tab: window.__daw.tab, target: document.querySelector('#auto-target').value, track: window.__daw.sel.track })`);
  await evaluate(`document.querySelector('#tab-devices .k-synth [data-param="cutoff"]').scrollIntoView({ inline: 'center' })`); await sleep(200);
  const kn3 = await rect('#tab-devices .k-synth [data-param="cutoff"]');
  await rclick(kn3.x + kn3.w / 2, kn3.y + 20);
  let items = await menuItems();
  check('right-click on a knob opens one menu', (await evaluate(`document.querySelectorAll('#ctx').length`)) === 1 && items[0] === 'Open automation' && items.includes('Reset to default'), items.join(' | '));
  await shot('3c-knob-menu');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(150);
  check('Esc closes the menu', (await evaluate(`document.querySelectorAll('#ctx').length`)) === 0);
  await rclick(kn3.x + kn3.w / 2, kn3.y + 20); await pick('Reset to default'); await sleep(600);
  p2 = (await state()).project;
  const cutDef = await evaluate(`window.__daw.registry.devices.find((d) => d.kind === 'synth').params.find((q) => q.name === 'cutoff').default`);
  check('“Reset to default” restores the knob', p2.tracks.find((t) => t.id === newTrack.id).instrument.params.cutoff === cutDef, `cutoff ${cutDef}`);
  await rclick(kn3.x + kn3.w / 2, kn3.y + 20); await pick('Open automation'); await sleep(400);
  let av = await autoView();
  check('“Open automation” shows the lane of that knob', av.tab === 'auto' && av.target === `${newTrack.id}/synth:cutoff` && av.track === newTrack.id, JSON.stringify(av));
  await evaluate(`document.querySelector('[data-tab="devices"]').click()`); await sleep(300);
  await evaluate(`document.querySelector('#tab-devices .k-eq').scrollIntoView({ inline: 'center' })`); await sleep(200);
  const eq2 = await rect('#tab-devices .k-eq canvas.disp');
  const eqNow = (await state()).project.tracks.find((t) => t.id === newTrack.id).effects.find((d) => d.kind === 'eq');
  // the band dragged earlier sits 40 px above where it started, at its new frequency
  await rclick(eq2.x + Math.log(eqNow.params.mid1_freq / 20) / Math.log(22000 / 20) * eq2.w, eq2.y + 100 - 40);
  items = await menuItems();
  check('right-click on an EQ point offers each of its parameters', items.includes('Open automation: mid1 freq') && items.includes('Open automation: mid1 gain'), items.join(' | '));
  if (items.includes('Open automation: mid1 gain')) { await pick('Open automation: mid1 gain'); await sleep(400); av = await autoView(); check('…and opens the chosen one', av.tab === 'auto' && av.target.endsWith('eq:mid1_gain'), JSON.stringify(av)); }
  else await evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  const fader = await rect('.th.sel input[type=range]');
  await rclick(fader.x + fader.w / 2, fader.y + fader.h / 2); await pick('Open automation'); await sleep(400);
  av = await autoView();
  check('the track fader opens the volume lane', av.tab === 'auto' && av.target === 'volume', JSON.stringify(av));

  // comments: every menu ends with "Comment…", which posts to the webhook (a server started here)
  const { createServer } = await import('node:http');
  const hooks = []; let hookStatus = 200;
  const hookServer = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { hooks.push(JSON.parse(b)); res.statusCode = hookStatus; res.end('nope'); }); });
  await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
  const hookUrl = `http://127.0.0.1:${hookServer.address().port}/hook`;
  const hookBefore = await evaluate(`fetch('/api/webhook', { headers: { Authorization: 'Bearer ' + localStorage.getItem('daw-token') } }).then((r) => r.json()).then((d) => d.url || '')`);
  await post('/api/webhook', { url: '' });
  // (asked from here rather than from the page, where a refused request is logged as an error)
  const u0 = new URL(url), direct = (path, body) => fetch(u0.origin + path, { method: 'POST', headers: { Authorization: 'Bearer ' + u0.searchParams.get('token'), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
  check('a webhook address must be http(s)', (await direct('/api/webhook', { url: 'ftp://example.com/x' })) === 400);
  check('a comment without a webhook is refused', (await direct('/api/comment', { text: 'hello' })) === 400);
  await rclick(fader.x + fader.w / 2, fader.y + fader.h / 2);
  items = await menuItems();
  check('menus end with “Comment…”', items[items.length - 1] === 'Comment…', items.join(' | '));
  await pick('Comment…'); await sleep(400);
  const typeInto = (sel, text) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('the dialog names its target and asks for the address', (await evaluate(`document.querySelector('#comment-on')?.textContent || ''`)).includes('volume') && (await evaluate(`!!document.querySelector('#comment-url')`)));
  await typeInto('#comment-text', 'too loud in the chorus'); await typeInto('#comment-url', hookUrl);
  await shot('3d-comment');
  await evaluate(`document.querySelector('#comment-send').click()`); await sleep(700);
  const c1 = hooks[0];
  check('the comment reaches the webhook with its target', !!c1 && c1.event === 'comment' && c1.text === 'too loud in the chorus' && c1.author === 'human' && c1.target.kind === 'param' && c1.target.track === newTrack.id && 'volume' in c1.target.params, JSON.stringify(c1?.target));
  check('…with the project and the selection', !!c1 && c1.project.name === p.name && c1.project.revision > 0 && c1.context.selection.track === newTrack.id && 'clip' in c1.context.selection && 'loop' in c1.context.selection, JSON.stringify(c1 && [c1.project, c1.context]));
  check('the dialog closes once sent', !(await evaluate(`!!document.querySelector('#comment')`)));
  // the receiver reacts with the id it was given
  const react = (id, reaction) => direct(`/api/comment/${id}/reaction`, { reaction, actor: 'uitest' });
  check('a reaction must be eyes or cleared, on a known comment', (await react(c1?.id, 'party')) === 400 && (await react('nope', 'eyes')) === 404);
  const keyed = (key) => fetch(c1.reaction.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reaction: 'eyes', key, actor: 'uitest' }) }).then((r) => r.status);
  check('the receiver can react with the key from the payload, and only with it', !!c1?.reaction && (await keyed('wrong')) === 403 && (await keyed(c1.reaction.key)) === 200);
  check('“eyes” is accepted and shown', (await react(c1?.id, 'eyes')) === 200 && (await sleep(300), await evaluate(`[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('👀') && t.textContent.includes('uitest') && t.textContent.includes('too loud'))`)));
  check('“cleared” replaces it', (await react(c1?.id, 'cleared')) === 200 && (await sleep(300), await evaluate(`[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('cleared the comment'))`))
    && (await evaluate(`fetch('/api/comments', { headers: { Authorization: 'Bearer ' + localStorage.getItem('daw-token') } }).then((r) => r.json()).then((d) => d.comments.find((c) => c.id === ${JSON.stringify(c1?.id)})?.reaction.reaction)`)) === 'cleared');
  hookStatus = 500;
  await evaluate(`document.querySelector('.th.sel').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: ${fader.x + 4}, clientY: ${fader.y - 14} }))`); await sleep(250);
  await pick('Comment…'); await sleep(400);
  check('the address is remembered, shown by host only', (await evaluate(`document.querySelector('#comment-hook').textContent`)).includes(`127.0.0.1:${hookServer.address().port}`) && !(await evaluate(`document.querySelector('#comment-hook').textContent`)).includes('/hook'));
  await typeInto('#comment-text', 'second'); await evaluate(`document.querySelector('#comment-send').click()`); await sleep(700);
  check('a refused comment stays in the dialog with the reason', (await evaluate(`document.querySelector('#comment-err')?.textContent || ''`)).includes('HTTP 500') && (await evaluate(`document.querySelector('#comment-text')?.value`)) === 'second' && hooks[1]?.target.kind === 'track', await evaluate(`document.querySelector('#comment-err')?.textContent || ''`));
  await evaluate(`document.querySelector('#comment-cancel').click()`);
  for (let i = problems.length - 1; i >= 0; i--) if (problems[i].includes('502') && problems[i].includes('/api/comment')) problems.splice(i, 1);  // the refusal above
  // the Comments section lists them, and a comment's link goes back to what it was about
  hookStatus = 200;
  await post('/api/commands', { actor: 'uitest', label: 'clip to comment on', commands: [{ cmd: 'add_clip', track: newTrack.id, start: '33.1.0', length: '4b', notes: 'E4 1.1.0 1/4' }] });
  const clipOf = (await state()).project.tracks.filter((t) => t.id === newTrack.id).flatMap((t) => t.clips.filter((c) => c.start === 32 * 4 * 960 && c.notes.length === 1).map((c) => ({ t, c })))[0];
  check('a clip to comment on was added', !!clipOf);
  if (clipOf) {
    const n0 = clipOf.c.notes[0], noteTarget = { kind: 'notes', label: 'one note', clip: clipOf.c.id, track: clipOf.t.id, notes: [{ pitch: n0.pitch, start: n0.start / 960, length: n0.length / 960 }] };
    await post('/api/comment', { text: 'this note drags', target: noteTarget, context: { playhead: 0, tab: 'mixer', selection: { track: clipOf.t.id, clip: null, loop: null } } });
  }
  await sleep(300);
  const sideW = () => evaluate(`document.querySelector('#side').offsetWidth`);
  const sideOpen = await evaluate(`!document.querySelector('#side').classList.contains('collapsed')`);
  if (sideOpen) { await evaluate(`document.querySelector('#side-toggle').click()`); await sleep(200); }
  const folded = await sideW(), tlFolded = (await rect('#timeline-wrap')).w;
  check('the comments section is a strip at the right when folded, counting the open comments', folded <= 40 && /^Comments \(\d+\)$/.test(await evaluate(`document.querySelector('#side-title').textContent`)), `${folded} px`);
  await evaluate(`document.querySelector('#side-toggle').click()`); await sleep(500);
  check('…and opens beside the arrangement, which makes room', (await sideW()) > 200 && (await rect('#timeline-wrap')).w < tlFolded, `${await sideW()} px, timeline ${tlFolded} → ${(await rect('#timeline-wrap')).w}`);
  const listed = await evaluate(`[...document.querySelectorAll('#side-list .cmt')].map((r) => r.textContent.replace(/\\s+/g, ' '))`);
  const first = listed.find((t) => t.includes('too loud in the chorus')) || '';
  check('it lists what was sent, newest first, with reactions', listed[0]?.includes('this note drags') && first.includes('✓ uitest') && !listed.some((t) => t.includes('second')), listed.join(' | '));
  await shot('3e-comments');
  if (clipOf) {
    await evaluate(`document.querySelector('#side-list [data-show]').click()`); await sleep(600);
    const back = await evaluate(`({ tab: window.__daw.tab, clip: window.__daw.sel.clip, track: window.__daw.sel.track, picked: window.__daw.roll.sel.size })`);
    check('a comment’s link reopens its clip with the notes selected', back.tab === 'roll' && back.clip === clipOf.c.id && back.track === clipOf.t.id && back.picked === 1, JSON.stringify(back));
    await evaluate(`window.__daw.roll.sel.clear()`);
  }
  await evaluate(`document.querySelector('#side-list [data-show="${c1?.id}"]').click()`); await sleep(600);
  check('…and a knob comment goes back to its track', (await evaluate(`window.__daw.sel.track`)) === newTrack.id, await evaluate(`window.__daw.tab`));
  if (clipOf) await post('/api/commands', { actor: 'uitest', label: 'remove commented clip', commands: [{ cmd: 'remove_clip', clip: clipOf.c.id }] });
  if (!sideOpen) { await evaluate(`document.querySelector('#side-toggle').click()`); await sleep(300); }
  await post('/api/webhook', { url: hookBefore }); hookServer.close();
  await evaluate(`document.querySelector('[data-tab="devices"]').click()`); await sleep(300);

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
  check('the Automation tab opens on the overview of every lane', await evaluate(`!document.querySelector('#auto-all').classList.contains('hidden') && document.querySelector('#auto-edit').classList.contains('hidden')`));
  await evaluate(`document.querySelector('#lanes-new').click()`); await sleep(300);
  check('“New lane” opens the editor on the selected track', await evaluate(`window.__daw.sel.track === ${JSON.stringify(newTrack.id)} && !document.querySelector('#auto-edit').classList.contains('hidden') && document.querySelector('#auto-track').textContent.length > 0`));
  await evaluate(`document.querySelector('#auto-target').value = 'volume'; document.querySelector('#auto-target').dispatchEvent(new Event('change'))`); await sleep(200);
  const au = await rect('#auto');
  await click(au.x + 250 + 200, au.y + au.h / 2); await sleep(450);
  await click(au.x + 250 + 520, au.y + 30); await sleep(450);
  const lane = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id).automation.find((l) => l.target === 'volume');
  let ln = await lane();
  check('clicking the automation lane adds points', !!ln && ln.points.length === 2, ln ? JSON.stringify(ln.points.map((q) => [q.time, q.value])) : 'no lane');
  if (ln) {
    const v0 = ln.points[0].value;
    // points snap to the beat, so find where the first one was actually drawn
    // the editor is on the arrangement's time axis
    const v = await evaluate(`({ ppb: window.__daw.view.ppb, scrollX: window.__daw.view.scrollX })`);
    const px = au.x + 250 + ln.points[0].time / 960 * v.ppb - v.scrollX;
    await drag(px, au.y + au.h / 2, px, au.y + au.h - 30); await sleep(450);
    ln = await lane();
    check('dragging an automation point changes its value', ln.points[0].value < v0 - 5, `${v0} → ${ln.points[0].value} dB`);
  }
  {
    // the wheel scrolls the editor through the song, and with Ctrl it zooms
    const v0 = await evaluate(`({ ppb: window.__daw.view.ppb, scrollX: window.__daw.view.scrollX })`);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: au.x + 600, y: au.y + au.h / 2, deltaX: 0, deltaY: 240 }); await sleep(250);
    const s1 = await evaluate('window.__daw.view.scrollX');
    check('the wheel scrolls the automation editor through the song', s1 > v0.scrollX, `${v0.scrollX} → ${s1}`);
    await shot('6a-automation-scrolled');
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: au.x + 600, y: au.y + au.h / 2, deltaX: 0, deltaY: -120, modifiers: 2 }); await sleep(250);
    check('Ctrl+wheel zooms the automation editor', (await evaluate('window.__daw.view.ppb')) > v0.ppb);
    await evaluate(`(() => { window.__daw.view.ppb = ${v0.ppb}; window.__daw.view.scrollX = ${v0.scrollX}; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: au.x + 600, y: au.y + au.h / 2, deltaX: 0, deltaY: 0 }); await sleep(200);
  }
  await shot('6-automation');

  // automation overview: one row per lane of the whole song, on the arrangement's time axis
  {
    await evaluate(`document.querySelector('#auto-back').click()`); await sleep(300);
    const proj = (await state()).project;
    const all = proj.tracks.flatMap((t) => t.automation.map((l) => [t.id, l.target]));
    const lr = await rect('#lanes');
    const info = await evaluate(`({ count: document.querySelector('#lanes-count').textContent, h: document.querySelector('#lanes').clientHeight, tl: document.querySelector('#timeline').getBoundingClientRect().x, top: document.querySelector('#lanes-wrap').scrollTop })`);
    check('the overview lists every automation lane of the song', info.count.startsWith(`${all.length} lane`) && info.h >= 24 + all.length * 48, `${info.count}, ${all.length} in the project`);
    check('…on the same time axis as the arrangement', Math.abs(lr.x + 250 - info.tl) < 0.5, `${lr.x + 250} vs ${info.tl}`);
    const idx = all.findIndex(([t, target]) => t === newTrack.id && target === 'volume');
    if (idx >= 0) {
      await evaluate(`document.querySelector('#lanes-wrap').scrollTop = ${Math.max(0, idx * 48 - 40)}`); await sleep(200);
      const y = lr.y + 24 + idx * 48 + 24 - (await evaluate(`document.querySelector('#lanes-wrap').scrollTop`)) + info.top;
      await shot('6b-all-automation');
      await click(lr.x + 400, y, 1); await click(lr.x + 400, y, 2); await sleep(400);
      const av2 = await autoView();
      check('double-click on a lane opens it in the editor', av2.tab === 'auto' && av2.target === 'volume' && av2.track === newTrack.id, JSON.stringify(av2));
    } else check('the test lane is in the overview', false);
  }

  // mixer tab: a strip per track, a send slot per bus, routing and faders
  {
    await evaluate(`document.querySelector('[data-add="bus"]').click()`); await sleep(500);
    p2 = (await state()).project;
    const bus = p2.tracks[p2.tracks.length - 2];
    check('“+ Bus” adds a bus track', bus.kind === 'bus');
    if (bus.kind === 'bus') created.push(bus.id);
    await evaluate(`document.querySelector('[data-tab="mixer"]').click()`); await sleep(300);
    check('the mixer shows a strip for every track', (await evaluate(`document.querySelectorAll('#tab-mixer .strip[data-track]').length`)) === p2.tracks.length);
    const q = (sel) => `#tab-mixer .strip[data-track="${newTrack.id}"] ${sel}`;
    const me = async () => (await state()).project.tracks.find((t) => t.id === newTrack.id);
    const slotSel = q(`.snd[data-bus="${bus.id}"]`);
    // with many buses the send rows scroll inside the strip; the faders stay in view
    await evaluate(`document.querySelector(${JSON.stringify(slotSel)}).scrollIntoView({ inline: 'center', block: 'nearest' })`); await sleep(200);
    check('the faders stay in view however many buses there are', await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(q('.fd'))}).getBoundingClientRect(); return r.height >= 80 && r.bottom <= innerHeight; })()`));
    check('send rows scroll together across strips', await evaluate(`new Set([...document.querySelectorAll('#tab-mixer .strip:not(.k-master) .s-sends')].map((e) => e.scrollTop)).size === 1`));
    let slot = await rect(slotSel);
    const rev0 = (await state()).project.revision;
    await drag(slot.x + 4, slot.y + 10, slot.x + 4 + slot.w * 0.6, slot.y + 10); await sleep(500);
    let snd = (await me()).sends.find((s) => s.target === bus.id);
    check('dragging a send slot creates the send', !!snd && snd.gain_db > -40 && snd.gain_db < 0, snd ? `${snd.gain_db} dB` : 'no send');
    check('one send drag is one undo step', (await state()).project.revision === rev0 + 1);
    const own = await evaluate(`document.querySelector('#tab-mixer .strip[data-track="${bus.id}"] .snd.self').textContent`);
    check('the bus strip shows what it receives', own.includes('1 send'), own);
    // routing the track into the bus is shown on the bus too
    await evaluate(`(() => { const s = document.querySelector(${JSON.stringify(q('select.s-out'))}); s.value = ${JSON.stringify(bus.id)}; s.dispatchEvent(new Event('change')); })()`); await sleep(500);
    check('the output menu routes the track into the bus', (await me()).output === bus.id && (await evaluate(`document.querySelector('#tab-mixer .strip[data-track="${bus.id}"] .snd.self').textContent`)).includes('1 track'));
    check('a bus cannot send back into what feeds it', true === (await evaluate(`!document.querySelector('#tab-mixer .strip[data-track="${bus.id}"] select.s-out option[value="${newTrack.id}"]')`)));
    // the fader
    const fd = await rect(q('.fd'));
    const vol0 = (await me()).volume_db;
    await drag(fd.x + fd.w / 2, fd.y + fd.h / 2, fd.x + fd.w / 2, fd.y + fd.h / 2 + 30); await sleep(500);
    const vol1 = (await me()).volume_db;
    check('dragging a mixer fader down lowers the volume', vol1 < vol0 - 3, `${vol0} → ${vol1} dB`);
    check('the fader readout follows', (await evaluate(`document.querySelector(${JSON.stringify(q('.s-db'))}).textContent`)).startsWith(String(vol1)));
    // pan
    const pan = await rect(q('.snd.pan'));
    await drag(pan.x + pan.w / 2, pan.y + 10, pan.x + pan.w / 2 + 30, pan.y + 10); await sleep(500);
    check('dragging the pan slot pans the track', (await me()).pan > 0.2, `pan ${(await me()).pan}`);
    await evaluate(`document.querySelector('#tab-mixer .strip[data-track="${bus.id}"]').dispatchEvent(new MouseEvent('mouseenter'))`);
    check('pointing at a bus lights up the sends feeding it', await evaluate(`document.querySelector(${JSON.stringify(slotSel)}).classList.contains('hl')`));
    await shot('8-mixer');
    // double-click turns the send off again
    slot = await rect(slotSel);
    await click(slot.x + 20, slot.y + 10, 1); await click(slot.x + 20, slot.y + 10, 2); await sleep(500);
    check('double-click on a send slot removes the send', !(await me()).sends.some((s) => s.target === bus.id));
    check('clicking a strip selects the track', (await evaluate('window.__daw.sel.track')) === newTrack.id);
    await post('/api/commands', { actor: 'uitest', label: 'reset test track mix', commands: [{ cmd: 'set_track', track: newTrack.id, output: null, pan: 0, volume_db: vol0 }] }); await sleep(300);
  }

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
