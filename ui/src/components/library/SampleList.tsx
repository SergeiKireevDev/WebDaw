import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionIcon, Group, Menu, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { IconDots, IconPencil, IconPlayerPlayFilled, IconPlayerStopFilled, IconTrash } from '@tabler/icons-react';
import type { Sample } from '../../api/client';
import { deleteSample, renameSample, sampleAudioUrl, samplePeaks } from '../../state/session';
import { confirm, errMsg, toast } from '../../lib/ui';
import '../shell.css';

export const duration = (s: number) => (s < 60 ? `${s.toFixed(s < 10 ? 2 : 1)} s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
export const format = (x: Sample) => `${x.channels === 1 ? 'mono' : x.channels === 2 ? 'stereo' : `${x.channels} ch`} · ${(x.sample_rate / 1000).toFixed(1).replace(/\.0$/, '')} kHz`;

// ---------------------------------------------------------------- preview
// One sample plays at a time, everywhere in the app.
let player: HTMLAudioElement | null = null;
let playingId: string | null = null;
const listeners = new Set<(id: string | null) => void>();
function setPlaying(id: string | null) { playingId = id; for (const l of listeners) l(id); }
export function togglePreview(sid: string) {
  if (playingId === sid) { stopPreview(); return; }
  stopPreview();
  player = new Audio(sampleAudioUrl(sid));
  player.onended = () => setPlaying(null);
  player.play().then(() => setPlaying(sid)).catch((e) => { toast('Could not play the sample: ' + errMsg(e), 'err'); setPlaying(null); });
  setPlaying(sid);
}
export function stopPreview() { if (player) { player.pause(); player.onended = null; player = null; } setPlaying(null); }
function usePlaying() {
  const [id, setId] = useState(playingId);
  useEffect(() => { listeners.add(setId); return () => { listeners.delete(setId); }; }, []);
  return id;
}

/** A sample's waveform, drawn once its peaks are loaded. */
function Wave({ sid }: { sid: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    samplePeaks(sid).then((pk) => {
      const c = ref.current; if (!live || !c) return;
      const w = c.clientWidth || 160, h = c.clientHeight || 34, dpr = window.devicePixelRatio || 1;
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = getComputedStyle(c).color || '#8c7bff';
      const n = pk.peaks.length, mid = h / 2;
      for (let x = 0; x < w; x++) {
        let v = 0; for (let i = Math.floor(x / w * n); i < Math.floor((x + 1) / w * n); i++) v = Math.max(v, pk.peaks[i] || 0);
        const hh = Math.max(0.5, Math.min(1, v) * (mid - 1)); g.fillRect(x, mid - hh, 1, hh * 2);
      }
    }).catch(() => {});
    return () => { live = false; };
  }, [sid]);
  return <canvas ref={ref} style={{ color: 'var(--accent)' }} aria-hidden />;
}

function Row({ s, onChanged, actions }: { s: Sample; onChanged: () => void; actions?: (s: Sample) => ReactNode }) {
  const playing = usePlaying() === s.id;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(s.name);
  const save = async () => {
    setEditing(false);
    const n = name.trim();
    if (!n || n === s.name) { setName(s.name); return; }
    try { await renameSample(s.id, n); onChanged(); } catch (e) { toast(errMsg(e), 'err'); setName(s.name); }
  };
  const remove = async () => {
    if (!(await confirm('Delete sample', `Delete “${s.name}” from your library? Projects that use it keep their own copy.`, 'Delete', true))) return;
    try { if (playing) stopPreview(); await deleteSample(s.id); onChanged(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  return (
    <div className="srow" data-sample={s.id}>
      <Tooltip label={playing ? 'Stop' : 'Listen'}>
        <ActionIcon variant={playing ? 'filled' : 'light'} color="accent" radius="xl" size={30} onClick={() => togglePreview(s.id)} aria-label={playing ? `Stop ${s.name}` : `Play ${s.name}`}>
          {playing ? <IconPlayerStopFilled size={14} /> : <IconPlayerPlayFilled size={14} />}
        </ActionIcon>
      </Tooltip>
      <div style={{ minWidth: 0 }}>
        {editing
          ? <TextInput size="xs" value={name} autoFocus onChange={(e) => setName(e.currentTarget.value)} onBlur={save} aria-label="Sample name"
              onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setName(s.name); setEditing(false); } e.stopPropagation(); }} />
          : <Text size="sm" fw={500} truncate onDoubleClick={() => setEditing(true)} title={`${s.name} — double-click to rename`}>{s.name}</Text>}
        <Text size="xs" c="dimmed" className="num">{duration(s.seconds)} · {format(s)}</Text>
      </div>
      <Wave sid={s.id} />
      <Group gap={4} wrap="nowrap" justify="flex-end">
        {actions?.(s)}
        <Menu position="bottom-end" withinPortal>
          <Menu.Target><ActionIcon size={28} aria-label={`More for ${s.name}`}><IconDots size={15} /></ActionIcon></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconPencil size={15} />} onClick={() => setEditing(true)}>Rename</Menu.Item>
            <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={remove}>Delete…</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    </div>
  );
}

/** The user's samples, filtered by `query`, with preview, rename and delete; `actions` adds buttons per sample. */
export function SampleList({ samples, query = '', onChanged, actions, compact }: { samples: Sample[]; query?: string; onChanged: () => void; actions?: (s: Sample) => ReactNode; compact?: boolean }) {
  useEffect(() => () => stopPreview(), []);
  const q = query.trim().toLowerCase();
  const shown = samples.filter((s) => !q || s.name.toLowerCase().includes(q));
  if (samples.length && !shown.length) return <Text size="sm" c="dimmed">No sample matches “{query}”.</Text>;
  return <Stack gap={2} data-compact={compact || undefined}>{shown.map((s) => <Row key={s.id} s={s} onChanged={onChanged} actions={actions} />)}</Stack>;
}
