// What the piano roll is editing: the selected clip, its rows and the local copy of its notes.
import type { Clip, Note, Track } from '../../lib/types';
import { DRUM_ROWS, PPQ, pitchName } from '../../lib/util';
import { cmd, findClip } from '../../state/actions';
import { get, live, nkey } from '../../state/store';

export const KEYS_W = 54;
export interface Row { pitch: number; name: string }
export interface RollState { t: Track; clip: Clip; rows: Row[]; content: number; notes: Note[] }

export function rollRows(t: Track): Row[] {
  if (t.instrument?.kind === 'drums') return DRUM_ROWS.map(([pitch, name]) => ({ pitch, name }));
  const rows: Row[] = []; for (let p = 108; p >= 12; p--) rows.push({ pitch: p, name: pitchName(p) }); return rows;
}
export const isDrums = (t: Track) => t.instrument?.kind === 'drums';
/** Row height: drum rows are taller, and everything is taller on a touch screen. */
export const rowH = (t: Track) => (get().mobile ? (isDrums(t) ? 32 : 22) : isDrums(t) ? 20 : live.roll.rowH);

export function rollState(): RollState | null {
  const [t, clip] = findClip(get().sel.clip);
  if (!t || !clip || clip.audio) return null;
  const R = live.roll;
  if (R.selClip !== clip.id) { R.sel = new Set(); R.selClip = clip.id; }
  if (!R.notes) R.notes = clip.notes.map((n) => ({ ...n }));
  return { t, clip, rows: rollRows(t), content: clip.loop_length || clip.length, notes: R.notes };
}

export const chosen = (st: RollState) => st.notes.filter((n) => live.roll.sel.has(nkey(n)));

/** Send the local notes to the server as one undo step. */
export function commitNotes() {
  const st = rollState(); if (!st) return;
  const notes = st.notes.map((n) => ({ pitch: n.pitch, start: n.start / PPQ, length: n.length / PPQ, velocity: n.velocity }));
  cmd({ cmd: 'set_notes', clip: st.clip.id, notes });
}

/** Remove notes locally and commit. */
export function deleteNotes(st: RollState, gone: Note[]) {
  live.roll.notes = st.notes.filter((n) => !gone.includes(n));
  live.roll.sel.clear(); live.roll.hover = null;
  commitNotes();
}
