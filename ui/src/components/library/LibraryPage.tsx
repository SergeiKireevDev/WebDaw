import { useEffect, useRef, useState } from 'react';
import { Button, Group, Loader, Progress, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch, IconUpload } from '@tabler/icons-react';
import type { Sample } from '../../api/client';
import { listSamples, uploadSample } from '../../state/session';
import { errMsg, toast } from '../../lib/ui';
import { TopBar } from '../account/TopBar';
import { PageHero } from '../PageHero';
import { SampleList } from './SampleList';
import '../shell.css';

const isWav = (f: File) => /\.wav$/i.test(f.name) || f.type === 'audio/wav' || f.type === 'audio/x-wav' || f.type === 'audio/wave';

/** Upload WAV files one after another; `progress` reports how many are done. */
export async function uploadFiles(files: File[], progress: (done: number, total: number) => void) {
  const wavs = files.filter(isWav), skipped = files.length - wavs.length;
  if (skipped) toast(`${skipped} file${skipped > 1 ? 's are' : ' is'} not WAV and ${skipped > 1 ? 'were' : 'was'} skipped.`);
  let done = 0, failed = 0;
  progress(0, wavs.length);
  for (const f of wavs) {
    try { await uploadSample(f.name.replace(/\.wav$/i, ''), f); } catch (e) { failed++; toast(`${f.name}: ${errMsg(e)}`, 'err', 8000); }
    progress(++done, wavs.length);
  }
  return { uploaded: wavs.length - failed, failed };
}

/** Drop WAV files here, or pick them. */
export function DropZone({ onFiles, busy }: { onFiles: (f: File[]) => void; busy?: { done: number; total: number } | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div className="drop" data-over={over || undefined} role="button" tabIndex={0} aria-label="Add WAV files"
      onClick={() => input.current?.click()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') input.current?.click(); }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}>
      <input ref={input} type="file" accept=".wav,audio/wav" multiple hidden onChange={(e) => { onFiles([...(e.currentTarget.files || [])]); e.currentTarget.value = ''; }} />
      {busy && busy.total > 0 && busy.done < busy.total
        ? <Stack gap={6} align="center"><Text size="sm">Uploading {busy.done + 1} of {busy.total}…</Text><Progress value={busy.done / busy.total * 100} w={220} color="accent" animated /></Stack>
        : <Stack gap={4} align="center"><IconUpload size={22} color="var(--accent)" /><Text size="sm" fw={500}>Drop WAV files here, or click to choose</Text><Text size="xs" c="dimmed">They go to your library, available in every project.</Text></Stack>}
    </div>
  );
}

/** The signed-in user's sample library. */
export function LibraryPage() {
  const [samples, setSamples] = useState<Sample[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const load = () => listSamples().then((s) => { setSamples(s); setErr(''); }).catch((e) => setErr(errMsg(e)));
  useEffect(() => { document.title = 'Library — Web DAW'; load(); }, []);
  const add = async (files: File[]) => {
    const r = await uploadFiles(files, (done, total) => setBusy({ done, total }));
    setBusy(null);
    if (r.uploaded) { toast(`Added ${r.uploaded} sample${r.uploaded > 1 ? 's' : ''} to your library.`); load(); }
  };
  return (
    <div className="page">
      <TopBar />
      <main className="page-body">
        <PageHero
          eyebrow="Library"
          title="Your sounds"
          subtitle={samples && samples.length ? `${samples.length} sample${samples.length === 1 ? '' : 's'} · using one in a project copies it there, so every contributor hears it` : 'Using a sample in a project copies it there, so every contributor hears it.'}
          actions={(samples?.length || 0) > 0 ? <TextInput leftSection={<IconSearch size={15} />} placeholder="Search samples" value={q} onChange={(e) => setQ(e.currentTarget.value)} aria-label="Search samples" className="hero-search" radius="xl" /> : undefined}
        />
        <Stack gap="lg">
          <DropZone onFiles={add} busy={busy} />
          {err && <Text c="red">{err}</Text>}
          {samples === null && !err && <Group justify="center" py={40}><Loader color="accent" type="bars" size="sm" /></Group>}
          {samples && samples.length === 0 && <Text c="dimmed" ta="center">No samples yet. Add WAV files above.</Text>}
          {samples && samples.length > 0 && <div className="panel"><SampleList samples={samples} query={q} onChanged={load} /></div>}
          {samples && samples.length > 0 && <Button variant="subtle" color="gray" size="xs" onClick={load} style={{ alignSelf: 'center' }}>Refresh</Button>}
        </Stack>
      </main>
    </div>
  );
}
