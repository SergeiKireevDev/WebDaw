import { useEffect, useState } from 'react';
import { Button, Drawer, Group, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import type { Sample } from '../../api/client';
import { set, useDaw } from '../../state/store';
import { cmd, nowTick, track } from '../../state/actions';
import { listSamples, copySampleIntoProject } from '../../state/session';
import { meter, PPQ } from '../../lib/util';
import { errMsg, toast } from '../../lib/ui';
import { DropZone, uploadFiles } from './LibraryPage';
import { SampleList } from './SampleList';

/** What the selected track can do with a sample: why not, when it cannot. */
export function sampleTargets() {
  const s = useDaw.getState(); const t = track(s.sel.track);
  return {
    audio: t?.kind === 'audio' ? null : 'Select an audio track to add the sample to it.',
    sampler: t?.instrument?.kind === 'sampler' ? null : 'Select a track with a sampler to load the sample into it.',
    track: t,
  };
}

/** Put a library sample in the open project: as a clip on the selected audio track, or into its sampler. */
export async function placeSample(sample: Sample, how: 'clip' | 'sampler') {
  const s = useDaw.getState(); const t = track(s.sel.track); if (!t || !s.pid || !s.project) return;
  try {
    const { path } = await copySampleIntoProject(s.pid, sample);
    if (how === 'clip') {
      const m = meter(s.project); const start = Math.round(nowTick() / m.bar) * m.bar;
      const r = await cmd({ cmd: 'add_audio_clip', track: t.id, path, start: start / PPQ });
      if (r) toast(`Added “${sample.name}” to ${t.name}.`);
    } else {
      const r = await cmd({ cmd: 'set_device', device: t.instrument!.id, sample: path });
      if (r) toast(`${t.name}'s sampler now plays “${sample.name}”.`);
    }
  } catch (e) { toast(errMsg(e), 'err'); }
}

/** The user's library beside the editor. */
export function LibraryDrawer() {
  const open = useDaw((s) => s.libraryOpen);
  const sel = useDaw((s) => s.sel.track);
  useDaw((s) => s.project?.revision);
  const [samples, setSamples] = useState<Sample[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const load = () => listSamples().then(setSamples).catch((e) => toast(errMsg(e), 'err'));
  useEffect(() => { if (open) load(); }, [open]);
  const can = sampleTargets();
  const add = async (files: File[]) => {
    const r = await uploadFiles(files, (done, total) => setBusy({ done, total }));
    setBusy(null); if (r.uploaded) load();
  };
  return (
    <Drawer opened={open} onClose={() => set({ libraryOpen: false })} position="right" size={440} title="Sample library" key={sel || ''}>
      <Stack gap="sm">
        <Text size="xs" c="dimmed">{can.track ? <>Selected track: <b>{can.track.name}</b></> : 'Select a track in the arrangement to use a sample.'}</Text>
        <TextInput leftSection={<IconSearch size={15} />} placeholder="Search samples" size="xs" value={q} onChange={(e) => setQ(e.currentTarget.value)} aria-label="Search samples" />
        {samples && samples.length === 0 && <Text size="sm" c="dimmed">Your library is empty. Add WAV files below.</Text>}
        {samples && (
          <SampleList compact samples={samples} query={q} onChanged={load} actions={(s) => (
            <Group gap={4} wrap="nowrap">
              <Tooltip label={can.audio || 'Add at the playhead'}><span><Button size="compact-xs" variant="light" color="accent" disabled={!!can.audio} onClick={() => placeSample(s, 'clip')} aria-label={`Add ${s.name} to the selected audio track`}>Add</Button></span></Tooltip>
              <Tooltip label={can.sampler || 'Load into the sampler'}><span><Button size="compact-xs" variant="light" disabled={!!can.sampler} onClick={() => placeSample(s, 'sampler')} aria-label={`Load ${s.name} into the selected sampler`}>Load</Button></span></Tooltip>
            </Group>
          )} />
        )}
        <DropZone onFiles={add} busy={busy} />
      </Stack>
    </Drawer>
  );
}
