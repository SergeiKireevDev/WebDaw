// Settings of an audio clip: gain, transpose, stretch, fades and file offset, with mute, split and fit.
import { useEffect, useRef, useState } from 'react';
import { Box, Button, Group, Slider, Text, Title } from '@mantine/core';
import type { Clip } from '../../lib/types';
import { PPQ, fmt } from '../../lib/util';
import { askValue } from '../../lib/ui';
import { useCtx } from '../../lib/menu';
import { noAuto } from '../../lib/menuItems';
import { cmd, peaksFor, splitClip, toggleClipMute } from '../../state/actions';
import { live, useDaw } from '../../state/store';

type Spec = [name: keyof NonNullable<Clip['audio']>, label: string, min: number, max: number, step: number, unit: string, def: number];

function ParamRow({ clip, spec }: { clip: Clip; spec: Spec }) {
  const [name, label, min, max, step, unit, def] = spec;
  const v = (clip.audio![name] as number | undefined) ?? def;
  const [drag, setDrag] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const setBusy = (b: boolean) => { if (b !== busy.current) { busy.current = b; live.sliderBusy = Math.max(0, live.sliderBusy + (b ? 1 : -1)); } };
  useEffect(() => () => setBusy(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (n: number) => { if (n !== v) cmd({ cmd: 'set_clip', clip: clip.id, [name]: n }); };
  useCtx(ref, () => ({ title: `${clip.name} · ${label.toLowerCase()}`, value: fmt(v) + ' ' + unit, items: [
    noAuto('Clip settings belong to the clip and are not automated; automate the track volume or a device instead'), null,
    { label: 'Enter value…', run: async () => { const n = await askValue(label, v, min, max, unit); if (n !== null) commit(n); } },
    { label: 'Reset to default', hint: fmt(def) + ' ' + unit, disabled: v === def, run: () => commit(def) },
  ] }));
  const shown = drag ?? v;
  return (
    <>
      <Text className="lab" size="sm">{label}</Text>
      <Box ref={ref} className="sl" onDoubleClick={() => commit(def)} title="Double-click to reset · right-click for more">
        <Slider min={min} max={Math.max(max, v)} step={step} value={shown} label={null} size="md"
          onChange={(n) => { setBusy(true); setDrag(n); }}
          onChangeEnd={(n) => { setBusy(false); setDrag(null); commit(n); }} />
      </Box>
      <span className="val">{fmt(shown)} {unit}</span>
    </>
  );
}

export function AudioClipPanel({ clip }: { clip: Clip }) {
  const tempo = useDaw((s) => s.project?.tempo ?? 120);
  useDaw((s) => s.redraw); // peaks arrive with a redraw
  const a = clip.audio!;
  const pk = peaksFor(a.path);
  const rows: Spec[] = [
    ['gain_db', 'Gain', -36, 12, 0.5, 'dB', 0], ['transpose', 'Transpose', -24, 24, 1, 'st', 0], ['stretch', 'Stretch', 0.5, 2, 0.01, '×', 1],
    ['fade_in', 'Fade in', 0, 4, 0.01, 's', 0], ['fade_out', 'Fade out', 0, 4, 0.01, 's', 0], ['offset', 'File offset', 0, Math.max(1, Math.ceil(pk?.seconds || 60)), 0.01, 's', 0],
  ];
  const fit = () => {
    if (!pk?.seconds) return;
    const secs = Math.max(0.05, pk.seconds - (a.offset || 0)) * (a.stretch || 1) / Math.pow(2, (a.transpose || 0) / 12);
    cmd({ cmd: 'set_clip', clip: clip.id, length: secs * tempo / 60 });
  };
  return (
    <Box className="clip-panel">
      <Title order={5}>{clip.name} <Text span size="xs" c="dimmed" ff="monospace">{a.path}{pk?.seconds ? ` · ${fmt(pk.seconds)} s` : ''} · {fmt(clip.length / PPQ)} beats</Text></Title>
      <Box className="clip-params">{rows.map((r) => <ParamRow key={r[0]} clip={clip} spec={r} />)}</Box>
      <Group gap="xs">
        <Button size="xs" variant={clip.muted ? 'filled' : 'default'} color="yellow" onClick={toggleClipMute} title="A muted clip stays in place but is silent (0)">{clip.muted ? 'Muted' : 'Mute'}</Button>
        <Button size="xs" variant="default" onClick={splitClip} title="Cut the clip in two at the playhead (S)">Split at playhead</Button>
        <Button size="xs" variant="default" onClick={fit} disabled={!pk?.seconds} title="Set the clip length to the audio that remains after offset, stretch and transpose">Fit length to audio</Button>
      </Group>
      <Text size="xs" c="dimmed" mt="md" maw={640}>Transpose resamples (pitch and speed change together). Stretch changes length and keeps pitch; it works best on vocals and sustained sounds, and can double sharp transients at large ratios.</Text>
    </Box>
  );
}
