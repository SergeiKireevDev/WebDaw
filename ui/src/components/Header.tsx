import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionIcon, Avatar, Badge, Box, Button, Divider, Drawer, Group, Indicator, Kbd, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { useLocation } from 'wouter';
import { spotlight } from '@mantine/spotlight';
import {
  IconArrowBackUp, IconArrowForwardUp, IconBooks, IconChevronLeft, IconDownload, IconLayoutGrid, IconUsers, IconHeadphones, IconHeadphonesOff, IconHelp, IconMenu2, IconMessages,
  IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlayerSkipBackFilled, IconPlayerStopFilled, IconRepeat, IconSearch,
} from '@tabler/icons-react';
import { get, onFrame, set, useDaw } from '../state/store';
import { audioOff, audioOn, cmd, doRender, nowTick, redo, seek, setCommentsOpen, stop, toggleLoop, togglePlay, toggleRecord, undo } from '../state/actions';
import { PPQ, meter } from '../lib/util';
import { openHelp } from './Help';
import { MonitorVolume } from './MonitorVolume';
import { Logo } from './Logo';
import { UserMenu, initials } from './account/UserMenu';
import { renameProject } from '../state/session';
import { errMsg, toast } from '../lib/ui';
import './header.css';

/** bar.beat.sixteenth and minutes:seconds of a tick. */
function readout(tick: number) {
  const p = get().project!; const m = meter(p);
  const bar = Math.floor(tick / m.bar), beat = Math.floor((tick - bar * m.bar) / m.beat), six = Math.floor((tick - bar * m.bar - beat * m.beat) / (PPQ / 4));
  const sec = tick / PPQ * 60 / p.tempo, mm = Math.floor(sec / 60), ss = sec - mm * 60;
  return { pos: `${bar + 1}.${beat + 1}.${six + 1}`, time: `${String(mm).padStart(2, '0')}:${ss.toFixed(1).padStart(4, '0')}` };
}

/** Position and time of the playhead, updated every frame without re-rendering. */
function Position({ compact }: { compact?: boolean }) {
  const pos = useRef<HTMLDivElement>(null), time = useRef<HTMLDivElement>(null);
  useEffect(() => onFrame(() => {
    if (!get().project) return;
    const r = readout(nowTick());
    if (pos.current && pos.current.textContent !== r.pos) pos.current.textContent = r.pos;
    if (time.current && time.current.textContent !== r.time) time.current.textContent = r.time;
  }), []);
  return (
    <div className="lcd-cell lcd-pos" title="Position (bar.beat.sixteenth) and time">
      <div ref={pos} className="lcd-big num">1.1.1</div>
      {!compact && <div ref={time} className="lcd-small num">00:00.0</div>}
    </div>
  );
}

/** A number in the display that turns into a field when clicked (or dragged up and down). */
function LcdNumber({ label, value, min, max, onCommit, title }: { label: string; value: number; min: number; max: number; onCommit: (v: number) => void; title: string }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(String(value));
  const drag = useRef<{ y: number; v: number; moved: boolean } | null>(null);
  const [live, setLive] = useState<number | null>(null);
  useEffect(() => { if (!edit) setV(String(value)); }, [value, edit]);
  const commit = () => { setEdit(false); const n = parseFloat(v); if (Number.isFinite(n) && n !== value) onCommit(Math.max(min, Math.min(max, Math.round(n * 100) / 100))); };
  if (edit) return (
    <div className="lcd-cell">
      <input className="lcd-input num" autoFocus value={v} onChange={(e) => setV(e.currentTarget.value)} onBlur={commit} inputMode="decimal"
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setV(String(value)); setEdit(false); } e.stopPropagation(); }} />
      <div className="lcd-small">{label}</div>
    </div>
  );
  return (
    <UnstyledButton className="lcd-cell lcd-btn" title={title}
      onPointerDown={(e) => { drag.current = { y: e.clientY, v: value, moved: false }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { const d = drag.current; if (!d) return; const dy = d.y - e.clientY; if (!d.moved && Math.abs(dy) < 4) return; d.moved = true; setLive(Math.max(min, Math.min(max, Math.round(d.v + dy / 4)))); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (!d) return; if (!d.moved) { setEdit(true); return; } if (live !== null && live !== value) onCommit(live); setLive(null); }}>
      <div className="lcd-mid num">{live ?? value}</div>
      <div className="lcd-small">{label}</div>
    </UnstyledButton>
  );
}

function Display({ compact }: { compact?: boolean }) {
  const tempo = useDaw((s) => s.project!.tempo), sig = useDaw((s) => s.project!.time_sig);
  const bars = useDaw((s) => Math.round(s.project!.length / meter(s.project!).bar));
  return (
    <div className="lcd">
      <Position compact={compact} />
      {!compact && <>
        <div className="lcd-sep" />
        <LcdNumber label="BPM" value={tempo} min={20} max={400} title="Tempo · click to type, drag up or down" onCommit={(v) => cmd({ cmd: 'set_project', tempo: v })} />
        <div className="lcd-cell"><div className="lcd-mid num">{sig[0]}/{sig[1]}</div><div className="lcd-small">Meter</div></div>
        <LcdNumber label="Bars" value={bars} min={1} max={999} title="Song length · click to type, drag up or down" onCommit={(v) => cmd({ cmd: 'set_project', length: `${Math.max(1, Math.round(v))}b` })} />
      </>}
    </div>
  );
}

function Transport({ big }: { big?: boolean }) {
  const playing = useDaw((s) => s.playing), loop = useDaw((s) => !!s.loop), recording = useDaw((s) => s.recording);
  const sz = big ? 40 : 30, ic = big ? 18 : 15;
  return (
    <div className="transport">
      {!big && <Tooltip label="Back to the start (Home)"><ActionIcon size={sz} onClick={() => { seek(0); set((s) => ({ view: { ...s.view, scrollX: 0, free: false } })); }} aria-label="Back to the start"><IconPlayerSkipBackFilled size={ic - 2} /></ActionIcon></Tooltip>}
      <Tooltip label="Stop"><ActionIcon size={sz} onClick={() => stop()} aria-label="Stop"><IconPlayerStopFilled size={ic - 1} /></ActionIcon></Tooltip>
      <Tooltip label={playing ? 'Pause (Space)' : 'Play (Space)'}>
        <ActionIcon size={sz} radius="xl" variant="filled" className={'play' + (playing ? ' on' : '')} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <IconPlayerPauseFilled size={ic} /> : <IconPlayerPlayFilled size={ic} style={{ marginLeft: 1 }} />}
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Record onto the selected audio track (R)"><ActionIcon size={sz} className={'rec' + (recording ? ' on' : '')} onClick={toggleRecord} aria-label="Record" aria-pressed={recording}><span className="rec-dot" /></ActionIcon></Tooltip>
      <Tooltip label="Loop the selected clip, or the whole song"><ActionIcon size={sz} className={'tgl' + (loop ? ' on' : '')} onClick={toggleLoop} aria-label="Loop" aria-pressed={loop}><IconRepeat size={ic} /></ActionIcon></Tooltip>
    </div>
  );
}

/** Back to the projects, the project's name (the owner renames it in place), connection and revision. */
function Brand({ back = true }: { back?: boolean }) {
  const rev = useDaw((s) => s.project!.revision), ok = useDaw((s) => s.connected);
  const info = useDaw((s) => s.info);
  const name = info?.name ?? useDaw.getState().project!.name;
  const owner = info?.role === 'owner';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [, go] = useLocation();
  const save = async () => {
    setEditing(false);
    const n = draft.trim();
    if (!n || n === name || !info) { setDraft(name); return; }
    try { await renameProject(info.id, n); } catch (e) { toast(errMsg(e), 'err'); setDraft(name); }
  };
  return (
    <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
      {back && <Tooltip label="Back to your projects"><ActionIcon size={30} onClick={() => go('/')} aria-label="Back to projects"><IconChevronLeft size={18} /></ActionIcon></Tooltip>}
      <Logo />
      <Box style={{ minWidth: 0 }}>
        <Group gap={6} wrap="nowrap">
          {editing
            ? <TextInput size="xs" value={draft} autoFocus onChange={(e) => setDraft(e.currentTarget.value)} onBlur={save} aria-label="Project name" w={180}
                onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setDraft(name); setEditing(false); } e.stopPropagation(); }} />
            : <Text size="sm" fw={600} truncate title={owner ? `${name} — click to rename` : name} style={owner ? { cursor: 'text' } : undefined}
                onClick={() => { if (owner) { setDraft(name); setEditing(true); } }}>{name}</Text>}
          <Tooltip label={ok ? 'Connected to the server' : 'Disconnected; reconnecting…'}><span className={'conn' + (ok ? ' ok' : '')} /></Tooltip>
        </Group>
        <Text size="10px" c="dimmed" className="num" lh={1.2}>revision {rev}</Text>
      </Box>
    </Group>
  );
}

/** Who works on the project, and the button to manage them. */
function Share() {
  const all = useDaw((s) => s.members);
  const members = useMemo(() => all.filter((m) => !m.pending), [all]);
  const pid = useDaw((s) => s.pid);
  return (
    <Group gap={6} wrap="nowrap" className="share">
      {members.length > 1 && (
        <Avatar.Group spacing={8}>
          {members.slice(0, 3).map((m) => <Tooltip key={m.id} label={`${m.name || m.email} · ${m.role}`}><Avatar size={26} radius="xl" src={m.picture || undefined} color="accent">{initials(m.name, m.email)}</Avatar></Tooltip>)}
          {members.length > 3 && <Avatar size={26} radius="xl">+{members.length - 3}</Avatar>}
        </Avatar.Group>
      )}
      <Button size="xs" variant="default" leftSection={<IconUsers size={14} />} onClick={() => set({ sharing: pid })}>Share</Button>
    </Group>
  );
}

export function Header({ mobile }: { mobile: boolean }) {
  const canUndo = useDaw((s) => s.canUndo), canRedo = useDaw((s) => s.canRedo), audio = useDaw((s) => s.audioOn);
  const pid = useDaw((s) => s.pid);
  const [, go] = useLocation();
  const openComments = useDaw((s) => s.comments.filter((c) => c.reaction?.reaction !== 'cleared').length);
  const [menu, setMenu] = useState(false);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);

  const undoBtn = <Tooltip label="Undo (Ctrl+Z)"><ActionIcon size={mobile ? 40 : 30} disabled={!canUndo} onClick={() => undo(false)} aria-label="Undo"><IconArrowBackUp size={mobile ? 20 : 17} /></ActionIcon></Tooltip>;
  const audioBtn = (
    <Tooltip label={audio ? 'Live audio is on · click to mute this browser' : 'Hear the song in this browser'}>
      <ActionIcon size={30} className={'tgl' + (audio ? ' on' : '')} onClick={() => (audio ? audioOff() : audioOn())} aria-label="Live audio" aria-pressed={audio}>
        {audio ? <IconHeadphones size={17} /> : <IconHeadphonesOff size={17} />}
      </ActionIcon>
    </Tooltip>
  );

  if (mobile) {
    return (
      <header className="hdr hdr-m">
        <Transport big />
        <Display compact />
        <Box style={{ flex: 1 }} />
        {undoBtn}
        <Indicator disabled={!openComments} label={openComments} size={16} color="accent" offset={5}>
          <ActionIcon size={40} onClick={() => setMenu(true)} aria-label="Menu"><IconMenu2 size={21} /></ActionIcon>
        </Indicator>
        <Drawer opened={menu} onClose={() => setMenu(false)} position="right" size="86%" title={<Brand back={false} />} styles={{ content: { background: 'var(--bg2)' }, header: { background: 'var(--bg2)' } }}>
          <Stack gap="lg">
            <Display />
            <Group gap="xs" grow>
              <Button leftSection={<IconArrowForwardUp size={16} />} disabled={!canRedo} onClick={redo}>Redo</Button>
              <Button leftSection={audio ? <IconHeadphones size={16} /> : <IconHeadphonesOff size={16} />} onClick={() => (audio ? audioOff() : audioOn())} color={audio ? 'accent' : undefined} variant={audio ? 'light' : 'default'}>{audio ? 'Audio on' : 'Audio off'}</Button>
            </Group>
            <Stack gap={4}><Text className="label">Listening volume</Text><MonitorVolume wide /></Stack>
            <Divider />
            <Stack gap={4}>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconLayoutGrid size={17} />} onClick={() => { setMenu(false); go('/'); }}>Projects</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconUsers size={17} />} onClick={() => { setMenu(false); set({ sharing: pid }); }}>Contributors</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconBooks size={17} />} onClick={() => { setMenu(false); set({ libraryOpen: true }); }}>Sample library</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconMessages size={17} />} rightSection={openComments ? <Badge size="sm" circle color="accent">{openComments}</Badge> : null} onClick={() => { setMenu(false); setCommentsOpen(true); }}>Comments</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconSearch size={17} />} onClick={() => { setMenu(false); spotlight.open(); }}>All actions</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconDownload size={17} />} onClick={() => { setMenu(false); doRender(); }}>Export to WAV</Button>
              <Button variant="subtle" color="gray" justify="flex-start" leftSection={<IconHelp size={17} />} onClick={() => { setMenu(false); openHelp(); }}>Gestures &amp; shortcuts</Button>
            </Stack>
            <Divider />
            <Group justify="space-between"><Text size="sm" c="dimmed">Account</Text><UserMenu size={34} /></Group>
          </Stack>
        </Drawer>
      </header>
    );
  }

  return (
    <header className="hdr">
      <div className="hdr-side"><Brand /></div>
      <div className="hdr-center"><Transport /><Display /></div>
      <div className="hdr-side hdr-right">
        {undoBtn}
        <Tooltip label="Redo (Ctrl+Shift+Z)"><ActionIcon size={30} disabled={!canRedo} onClick={redo} aria-label="Redo"><IconArrowForwardUp size={17} /></ActionIcon></Tooltip>
        <UnstyledButton className="search" onClick={() => spotlight.open()} aria-label="Search actions">
          <IconSearch size={14} /><span>Actions</span><Kbd>{mac ? '⌘' : 'Ctrl'} K</Kbd>
        </UnstyledButton>
        <Tooltip label="Gestures & shortcuts (?)"><ActionIcon size={30} onClick={openHelp} aria-label="Help"><IconHelp size={17} /></ActionIcon></Tooltip>
        {audioBtn}
        <MonitorVolume />
        <Button size="xs" variant="light" color="accent" leftSection={<IconDownload size={14} />} onClick={doRender} title="Render the song to a WAV file" aria-label="Export" styles={{ section: { margin: 0 } }}><span className="export-label" style={{ marginLeft: 6 }}>Export</span></Button>
        <Tooltip label="Sample library"><ActionIcon size={30} onClick={() => set({ libraryOpen: true })} aria-label="Sample library"><IconBooks size={17} /></ActionIcon></Tooltip>
        <Share />
        <UserMenu />
      </div>
    </header>
  );
}
