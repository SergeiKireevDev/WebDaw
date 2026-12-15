// An in-memory stand-in for `daw serve`: answers the UI's fetches and plays the server's side of
// the WebSocket. Tests read what the UI sent (`server.commands`, `server.calls`, `server.ws.sent`)
// and push events to it (`server.emit`).
import type { Comment, HistoryEntry, Project } from '../src/lib/types';
import { project, registry } from './fixtures';

export interface Call { method: string; path: string; body: any }

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  sent: any[] = [];
  onopen: ((e: Event) => void) | null = null;
  onclose: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open')); }, 0);
  }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.(new Event('close')); }
  /** The server sends something. */
  receive(data: unknown) { this.onmessage?.(new MessageEvent('message', { data: data instanceof ArrayBuffer ? data : JSON.stringify(data) })); }
}

export class FakeServer {
  project: Project = project();
  canUndo = true; canRedo = false;
  transport = { playing: false, tick: 0, loop_range: null as [number, number] | null };
  commands: Record<string, any>[] = [];
  calls: Call[] = [];
  comments: Comment[] = [];
  history: HistoryEntry[] = [{ revision: 6, actor: 'human', label: 'Add track', time: 1_800_000_000 }, { revision: 7, actor: 'claude', label: 'Set tempo', time: 1_800_000_100 }];
  webhook: string | null = 'https://hooks.example.com/secret/abc';
  /** Next responses to fail, by path prefix: status and error message. */
  failures: Record<string, [number, string]> = {};
  /** Results returned for the next /api/commands calls (default: a clip id for clip commands). */
  results: any[][] = [];

  get ws() { return FakeSocket.instances[FakeSocket.instances.length - 1]; }
  emit(ev: unknown) { this.ws?.receive(ev); }
  sentOfType(type: string) { return this.ws ? this.ws.sent.filter((m) => m.type === type) : []; }
  lastCommand() { return this.commands[this.commands.length - 1]; }

  async handle(url: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(url, location.origin);
    const method = (init.method || 'GET').toUpperCase();
    let body: any = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* raw */ } }
    const path = u.pathname;
    this.calls.push({ method, path: path + u.search, body });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
    for (const [prefix, [status, error]] of Object.entries(this.failures)) {
      if (path.startsWith(prefix)) { delete this.failures[prefix]; return json({ error }, status); }
    }
    switch (path) {
      case '/api/project': return json({ project: this.project, can_undo: this.canUndo, can_redo: this.canRedo, transport: this.transport });
      case '/api/devices': return json(registry());
      case '/api/history': return json({ history: this.history, can_undo: this.canUndo, can_redo: this.canRedo });
      case '/api/comments': return json({ comments: this.comments });
      case '/api/webhook':
        if (method === 'POST') this.webhook = body.url || null;
        return json({ url: this.webhook });
      case '/api/comment': {
        const c: Comment = { id: 'c' + (this.comments.length + 1), text: body.text, author: 'human', time: 1_800_000_200, target: body.target, context: body.context, reaction: null };
        this.comments.push(c); return json({ ok: true, id: c.id });
      }
      case '/api/peaks': return json({ seconds: 4, peaks: Array.from({ length: 400 }, (_, i) => Math.abs(Math.sin(i / 7)) * 0.8) });
      case '/api/upload': return json({ path: 'audio/' + (u.searchParams.get('name') || 'upload.wav') });
      case '/api/render': return json({ ok: true });
      case '/api/undo': case '/api/redo': this.project = { ...this.project, revision: this.project.revision + 1 }; return json({ ok: true });
      case '/api/transport': {
        if (body.action === 'play') this.transport.playing = true;
        if (body.action === 'stop') this.transport.playing = false;
        if (body.action === 'loop') this.transport.loop_range = body.from != null ? [body.from * 960, body.to * 960] : null;
        return json({ ok: true });
      }
      case '/api/commands': {
        this.commands.push(...body.commands);
        this.project = { ...this.project, revision: this.project.revision + 1 };
        const results = this.results.shift() || body.commands.map((c: any) => ({ clip: c.clip || 'bass/new', track: c.track || 'new-track' }));
        return json({ results });
      }
    }
    return json({ error: `no such route ${path}` }, 404);
  }
}

export let server: FakeServer;
export function installServer() {
  server = new FakeServer();
  FakeSocket.instances = [];
  const s = server;
  (globalThis as any).fetch = (input: RequestInfo | URL, init?: RequestInit) => s.handle(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init);
  (globalThis as any).WebSocket = FakeSocket;
  return server;
}
