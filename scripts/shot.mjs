// Read-only: open the UI in headless Chromium and save a screenshot. Makes no edits.
// Usage: node scripts/shot.mjs <url-with-token> <out.png> [js to run before the shot]
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';

const [url, out = 'target/ui/shot.png', pre = ''] = process.argv.slice(2);
if (!url) { console.error('usage: node scripts/shot.mjs <url> [out.png] [js]'); process.exit(2); }
const chromePath = [process.env.CHROME, `${homedir()}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`, '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find((p) => existsSync(p));
if (!chromePath) { console.error('no Chromium found; set CHROME=/path/to/chrome'); process.exit(2); }
const port = 9800 + Math.floor(Math.random() * 150);
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, '--no-sandbox', '--window-size=1500,950', '--mute-audio', `--user-data-dir=/tmp/daw-shot-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let code = 0;
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {} }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map(); const problems = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((res) => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(2500);
  if (pre) { await send('Runtime.evaluate', { expression: pre, awaitPromise: true }); await sleep(700); }
  const info = await send('Runtime.evaluate', { expression: `JSON.stringify({ tracks: document.querySelectorAll('.th').length, connected: document.querySelector('#conn').classList.contains('ok'), title: document.title })`, returnByValue: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(r.data, 'base64'));
  console.log(info.result.value, problems.length ? 'PROBLEMS: ' + problems.join(' | ') : 'no page errors');
  if (problems.length) code = 1;
} catch (e) { console.error(e.message); code = 1; } finally { chrome.kill(); }
process.exit(code);
