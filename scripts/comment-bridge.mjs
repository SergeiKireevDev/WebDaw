#!/usr/bin/env node
// Comment bridge: receives the web DAW's comment webhooks and hands each comment to a Claude Code
// session in Oyster, as a prompt. One session per project, created on its first comment and
// reused after that, so the comments on a song form one conversation.
//
//   web DAW  --POST /hook/<secret>-->  this bridge  --Oyster HTTP API-->  Claude Code session
//       ^                                  |  ^                               |
//       +--- reaction: eyes (forwarded) ---+  +------ POST /done/<token> -----+
//       +--- reaction: cleared (done) -----+          (the agent has finished)
//
// The bridge reacts for the agent, with the address and key the DAW puts in each payload:
// "eyes" once the session has the comment, "cleared" when the agent reports it is done.
//
// Usage: node scripts/comment-bridge.mjs            (prints the webhook address to give the DAW)
// Settings, all optional, from the environment:
//   BRIDGE_PORT        port to listen on, on 127.0.0.1 only (7810)
//   BRIDGE_MODEL       model the sessions run on (claude-opus-5-5)
//   BRIDGE_DIR         workspace of the sessions (this repository)
//   BRIDGE_STATE       where the secret and the project → session map are kept
//   OYSTER_URL         Oyster's address (http://127.0.0.1:8080)
//   OYSTER_TOKEN       Oyster's token, or OYSTER_TOKEN_FILE to read it from (~/oyster/.ui-token)
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const PORT = Number(env.BRIDGE_PORT || 7810);
const MODEL = env.BRIDGE_MODEL || 'claude-opus-5-5';
const DIR = resolve(env.BRIDGE_DIR || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const STATE_FILE = env.BRIDGE_STATE || resolve(env.XDG_STATE_HOME || resolve(homedir(), '.local/state'), 'web-daw-comment-bridge.json');
const OYSTER = (env.OYSTER_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const oysterToken = () => (env.OYSTER_TOKEN || readFileSync(env.OYSTER_TOKEN_FILE || resolve(homedir(), 'oyster/.ui-token'), 'utf8')).trim();

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ------------------------------------------------------------------- state
// The secret is part of the webhook address: a comment becomes a prompt for an agent that can
// edit files, so only someone who was given the address may post one.
// `pending` holds the comments an agent is working on: done token → how to mark them cleared.
let state = { secret: '', sessions: {}, pending: {} };
try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
const save = () => { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); chmodSync(STATE_FILE, 0o600); };
if (!state.secret) { state.secret = randomBytes(18).toString('hex'); save(); }

// ------------------------------------------------------------------ oyster
async function oyster(path, body) {
  const res = await fetch(OYSTER + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + oysterToken(), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Oyster answered HTTP ${res.status} to ${path.split('?')[0]}${data.error ? ': ' + data.error : ''}`);
  return data;
}
const rpc = (runner, command) => oyster('/rpc?runner=' + encodeURIComponent(runner), command);

/** The session of a project: the one used last time if Oyster still knows it, else a new one. */
async function sessionFor(key) {
  const known = state.sessions[key];
  if (known && (await oyster('/runners')).runners.some((r) => r.id === known)) return { runner: known, fresh: false };
  const { runner } = await oyster('/open-session', { dir: DIR, harness: 'claude-code' });
  state.sessions[key] = runner.id; save();
  log(`new session ${runner.id} for project "${key}"`);
  return { runner: runner.id, fresh: true };
}

// ----------------------------------------------------------------- project
// A comment names its project only by title and folder name. The session needs the folder
// itself, so the bridge finds it on this machine: the comment's reaction address gives the
// port of the DAW server that sent it, and that server's process gives its --project folder.
function isProject(dir, c) {
  try { const saved = JSON.parse(readFileSync(resolve(dir, 'project.json'), 'utf8')); return !c.project?.name || saved.name === c.project.name; } catch { return false; }
}
function serverOn(port) {
  let pids = []; try { pids = readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch {}  // no /proc: not Linux
  for (const pid of pids) {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'), i = args.indexOf('serve');
      if (i < 1 || basename(args[i - 1]) !== 'daw') continue;
      const flag = (name, fallback) => { const j = args.indexOf('--' + name, i), eq = args.find((a) => a.startsWith(`--${name}=`)); return j > 0 ? args[j + 1] : eq ? eq.slice(name.length + 3) : fallback; };
      if (Number(flag('port', 7890)) === port) return resolve(readlinkSync(`/proc/${pid}/cwd`), flag('project', 'projects/default'));
    } catch {}  // a process that went away, or someone else's
  }
  return null;
}
/** { dir, url } of the project a comment is about: its folder here and its server; nulls when not found. */
function locate(c) {
  let url = null, dir = null;
  for (const given of [c.reaction?.url, c.source]) {
    try { const u = new URL(given); if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) continue; url = u.origin; dir = serverOn(Number(u.port || 80)); if (dir) break; } catch {}
  }
  // not found through its server: the usual place, if the song there is the one commented on
  if (!dir && c.project?.folder) dir = resolve(DIR, 'projects', basename(c.project.folder));
  if (!dir || !isProject(dir, c)) return { dir: null, url: url || c.source || null };
  try { dir = realpathSync(dir); } catch {}
  return { dir, url: url || c.source || null };
}

// ------------------------------------------------------------------ prompt
function promptFor(c, fresh, doneToken, where) {
  const p = c.project || {}, label = c.target?.label || 'the project';
  const { reaction, ...shown } = c;  // the reaction key stays with the bridge
  const daw = where.url || 'the DAW server of this project (`pgrep -af "daw serve"` lists them with their ports)';
  const files = where.dir
    ? `The project is the folder \`${where.dir}\` on this machine: \`project.json\` is the saved song (the server rewrites it on every edit, so change the song through the API, not the file), \`audio/\` and \`samples/\` hold its sound files, \`renders/\` what you render. Every request needs \`Authorization: Bearer <token>\`, with the token in \`${where.dir}/.token\`.`
    : `The project's folder could not be found on this machine (folder name: \`${p.folder || '?'}\`; the \`--project\` argument of the running \`daw serve\` gives it). Every request needs \`Authorization: Bearer <token>\`, with the token in that folder's \`.token\` file.`;
  return [
    // the first line of the first prompt names the session in Oyster
    fresh ? `Web DAW comments · ${p.name || p.folder || 'project'}` : `New comment on ${label}`,
    '',
    `Someone working on the song “${p.name}” in the web DAW (this repository) right-clicked ${label} and wrote a comment. It is addressed to you: treat it as their request.`,
    '',
    `Comment from ${c.author || 'human'}:`,
    '"""',
    c.text,
    '"""',
    '',
    'Webhook payload (ids, positions in quarter-note beats, and what was selected at the time):',
    '```json',
    JSON.stringify(shown, null, 2),
    '```',
    '',
    'How to handle it:',
    `1. Do what the comment asks, on the live project, through the DAW API at ${daw}: \`GET /llms.txt\` documents it, \`GET /api/read?id=<track or clip id>\` shows the target, and edits go through \`POST /api/tool/apply\` with \`"actor":"claude"\` so they appear in the DAW at once and can be undone there. Listen before and after with the render and analyze tools when the request is about the sound. If the comment is a question, or too unclear to act on safely, answer here instead of guessing.`,
    `2. When it is dealt with, and only then, report it so the comment is marked as cleared in the DAW: \`curl -s -X POST http://127.0.0.1:${PORT}/done/${doneToken}\`. The comment already shows 👀 there. If you could not do what it asks, do not report it: say why here, and the 👀 stays.`,
    '',
    files + ' Finish with a two or three line summary of what you changed.',
  ].join('\n');
}

// ------------------------------------------------------------------ server
// Comments on one project are forwarded one at a time, in the order they arrived.
const queues = new Map();
function inOrder(key, job) {
  const next = (queues.get(key) || Promise.resolve()).then(job, job);
  queues.set(key, next.catch(() => {}));
  return next;
}
async function forward(c) {
  const where = locate(c);
  // one session per project folder; a project that could not be found goes by its name
  const key = where.dir || c.project?.folder || c.project?.name || 'default';
  return inOrder(key, async () => {
    const { runner, fresh } = await sessionFor(key);
    // each time: a session whose process was restarted comes back on its default model
    await rpc(runner, { type: 'set_model', id: `bridge-model-${c.id}`, provider: 'anthropic', modelId: MODEL });
    const doneToken = randomBytes(16).toString('hex');
    await rpc(runner, { type: 'prompt', id: `bridge-${c.id}`, message: promptFor(c, fresh, doneToken, where) });
    log(`comment ${c.id} on "${key}" → session ${runner}`);
    if (c.reaction?.url && c.reaction.key) {
      state.pending[doneToken] = { id: c.id, url: c.reaction.url, key: c.reaction.key };
      for (const old of Object.keys(state.pending).slice(0, -500)) delete state.pending[old];
      save();
      // the session has it: eyes. Not worth failing the forward over.
      react(state.pending[doneToken], 'eyes').catch((e) => log(`comment ${c.id}: eyes not set: ${e.message}`));
    }
    return runner;
  });
}

async function react(p, reaction) {
  const res = await fetch(p.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reaction, key: p.key, actor: 'claude' }), signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`the DAW answered HTTP ${res.status}`);
}
/** The agent says it has finished with a comment. */
async function done(token, res) {
  const p = Object.hasOwn(state.pending, token) ? state.pending[token] : null;
  if (!p) return send(res, 404, { error: 'unknown or already reported comment' });
  try { await react(p, 'cleared'); } catch (e) { log(`comment ${p.id}: not cleared: ${e.message}`); return send(res, 502, { error: 'the comment could not be marked as cleared: ' + e.message }); }
  delete state.pending[token]; save();
  log(`comment ${p.id} cleared`);
  send(res, 200, { cleared: true, comment: p.id });
}

const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const secretOk = (given) => { const a = Buffer.from(given), b = Buffer.from(state.secret); return a.length === b.length && timingSafeEqual(a, b); };

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, model: MODEL, sessions: Object.keys(state.sessions).length });
  const d = /^\/done\/([0-9a-f]+)$/.exec(path);
  if (req.method === 'POST' && d) { req.resume(); return void done(d[1], res); }
  const m = /^\/hook\/([^/]+)$/.exec(path);
  if (req.method !== 'POST' || !m) return send(res, 404, { error: 'not found' });
  if (!secretOk(m[1])) return send(res, 403, { error: 'wrong webhook secret' });
  let raw = '';
  req.on('data', (d) => { raw += d; if (raw.length > 256 * 1024) req.destroy(); });
  req.on('end', async () => {
    let c;
    try { c = JSON.parse(raw); } catch { return send(res, 400, { error: 'the body is not JSON' }); }
    if (c?.event !== 'comment' || typeof c.text !== 'string' || typeof c.id !== 'string') return send(res, 400, { error: 'not a web DAW comment (needs event "comment", id and text)' });
    // the DAW waits for this answer and shows a failure to the person who commented
    try { send(res, 200, { forwarded: true, runner: await forward(c) }); }
    catch (e) { log(`comment ${c.id} not forwarded: ${e.message}`); send(res, 502, { error: 'the comment bridge could not reach the Claude session: ' + e.message }); }
  });
});
server.on('error', (e) => { console.error(`comment bridge: cannot listen on 127.0.0.1:${PORT}: ${e.message}`); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  log(`comment bridge listening; sessions run ${MODEL} in ${DIR} through ${OYSTER}`);
  log(`webhook address for the DAW: http://127.0.0.1:${PORT}/hook/${state.secret}`);
});
