// Notifications and small dialogs that replace the browser's alert/prompt/confirm.
import { useState, type ReactNode } from 'react';
import { Button, Group, NumberInput, Stack, Text, TextInput } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';

export type ToastKind = '' | 'err' | 'agent';
let seq = 0;
/** Show a notification. ms = 0 keeps it until closed (or until the returned function is called). */
export function toast(message: ReactNode, kind: ToastKind = '', ms = 4500): () => void {
  const id = 'toast-' + ++seq;
  notifications.show({
    id, message, autoClose: ms || false, withCloseButton: true,
    color: kind === 'err' ? 'red' : kind === 'agent' ? 'grape' : 'cyan',
  });
  return () => notifications.hide(id);
}
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Ask for a line of text. Resolves to null when cancelled. */
export function askText(title: string, label: string, initial = '', placeholder = ''): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => { if (!done) { done = true; resolve(v); modals.close(id); } };
    function Body() {
      const [v, setV] = useState(initial);
      return (
        <form onSubmit={(e) => { e.preventDefault(); finish(v); }}>
          <Stack>
            <TextInput data-autofocus label={label} value={v} placeholder={placeholder} onChange={(e) => setV(e.currentTarget.value)} />
            <Group justify="flex-end"><Button variant="default" onClick={() => finish(null)}>Cancel</Button><Button type="submit">OK</Button></Group>
          </Stack>
        </form>
      );
    }
    const id = modals.open({ title, children: <Body />, onClose: () => finish(null) });
  });
}

/** Ask for a number within a range. Resolves to null when cancelled. */
export function askValue(label: string, cur: number, min: number, max: number, unit = ''): Promise<number | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: number | null) => { if (!done) { done = true; resolve(v); modals.close(id); } };
    function Body() {
      const [v, setV] = useState<number | string>(cur);
      const ok = () => { const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.')); finish(Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null); };
      return (
        <form onSubmit={(e) => { e.preventDefault(); ok(); }}>
          <Stack>
            <NumberInput data-autofocus label={`${label} (${min} to ${max}${unit ? ' ' + unit : ''})`} value={v} onChange={setV} min={min} max={max} decimalScale={4} />
            <Group justify="flex-end"><Button variant="default" onClick={() => finish(null)}>Cancel</Button><Button type="submit">Set</Button></Group>
          </Stack>
        </form>
      );
    }
    const id = modals.open({ title: label, children: <Body />, onClose: () => finish(null) });
  });
}

export function confirm(title: string, message: ReactNode, confirmLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    modals.openConfirmModal({
      title, children: <Text size="sm">{message}</Text>,
      labels: { confirm: confirmLabel, cancel: 'Cancel' },
      confirmProps: danger ? { color: 'red' } : undefined,
      onConfirm: () => finish(true), onCancel: () => finish(false), onClose: () => finish(false),
    });
  });
}

/** A dialog, drawer, menu, dropdown or the palette is open and has the keyboard. Mantine keeps
 *  the roots of closed modals in the page, so this looks for what is actually shown. */
export const overlayOpen = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"], .ctx-menu')]
  .some((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed');
