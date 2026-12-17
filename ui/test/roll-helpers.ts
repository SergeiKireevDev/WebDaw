// Shared by the piano-roll and automation tests: where things are on their canvases.
import { beforeEach } from 'vitest';
import { PPQ } from '../src/lib/util';
import { get, live } from '../src/state/store';
import { rollRows, rowH } from '../src/components/roll/rollState';
import { findClip, tx } from '../src/state/actions';
import { rect, tick } from './render';
import { server } from './server';

// Synthetic touch pointers are not "active" to Chromium, so capturing them throws; real ones are.
const realCapture = Element.prototype.setPointerCapture;
beforeEach(() => {
  Element.prototype.setPointerCapture = function (id: number) { try { realCapture.call(this, id); } catch { /* synthetic pointer */ } };
});

export const rollCanvas = () => document.querySelector('.roll-wrap canvas') as HTMLCanvasElement;
export const rollWrap = () => document.querySelector('.roll-wrap') as HTMLDivElement;
export const rollRuler = () => document.querySelector('canvas.roll-ruler') as HTMLCanvasElement;

/** Viewport point of a pitch row and a tick inside the selected clip. */
export function notePt(pitch: number, t: number) {
  const [tr] = findClip(get().sel.clip);
  const rows = rollRows(tr!), i = rows.findIndex((r) => r.pitch === pitch), rh = rowH(tr!);
  const r = rect(rollCanvas());
  return { x: r.left + 54 + t / PPQ * live.roll.ppb, y: r.top + i * rh + rh / 2 };
}

export const lastNotes = () => {
  const c = [...server.commands].reverse().find((x) => x.cmd === 'set_notes');
  return c ? (c.notes as { pitch: number; start: number; length: number; velocity: number }[]) : null;
};
export async function nextCommand(n = server.commands.length) {
  for (let i = 0; i < 300 && server.commands.length <= n; i++) await tick(10);
  return server.commands[server.commands.length - 1];
}

export const autoCanvas = () => document.querySelector('.auto-wrap canvas') as HTMLCanvasElement;
/** Viewport x of a tick on the automation time axis (the gutter is headerW wide). */
export const autoX = (t: number) => rect(autoCanvas()).left + get().headerW + tx(t);

let ids = 100;
/** A fresh pointer id: a long press marks its id for a few seconds. */
export const pid = () => ++ids;
