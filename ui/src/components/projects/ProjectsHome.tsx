import { useEffect, useState } from 'react';
import { ActionIcon, Avatar, Badge, Button, Group, Loader, Menu, Modal, SegmentedControl, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { IconDots, IconDoorExit, IconFolderOpen, IconPencil, IconPlus, IconSearch, IconTrash, IconUsers } from '@tabler/icons-react';
import { useLocation } from 'wouter';
import type { ProjectInfo } from '../../api/client';
import { useDaw, set } from '../../state/store';
import { ago, createProject, deleteProject, listMembers, listProjects, removeMember, renameProject } from '../../state/session';
import { askText, confirm, errMsg, toast } from '../../lib/ui';
import { TopBar } from '../account/TopBar';
import { PageHero } from '../PageHero';
import { ProjectCover } from '../ProjectCover';
import { initials } from '../account/UserMenu';
import { ContributorsModal } from './ContributorsModal';
import '../shell.css';

function Card({ p, onChanged, onOpen, onDelete }: { p: ProjectInfo; onChanged: () => void; onOpen: () => void; onDelete: () => void }) {
  const owner = p.role === 'owner';
  const rename = async () => {
    const name = await askText('Rename project', 'Name', p.name);
    if (!name || name.trim() === p.name) return;
    try { await renameProject(p.id, name.trim()); onChanged(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  const leave = async () => {
    if (!(await confirm('Leave project', `Leave “${p.name}”? You will need ${p.owner.name} to add you again.`, 'Leave', true))) return;
    try { await removeMember(p.id, useDaw.getState().me!.id); onChanged(); toast(`You left “${p.name}”.`); } catch (e) { toast(errMsg(e), 'err'); }
  };
  const meta = [p.tempo != null && `${Math.round(p.tempo)} BPM`, p.bars != null && `${p.bars} bars`, p.tracks != null && `${p.tracks} track${p.tracks === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  return (
    <div className="pcard" role="link" tabIndex={0} aria-label={`Open ${p.name}`} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <div className="pcard-cover">
        <ProjectCover id={p.id} className="pcard-art" />
        {!owner && <Badge className="pcard-badge" size="sm" radius="sm" variant="filled" color="dark">Shared with you</Badge>}
      </div>
      <div className="pcard-body">
        <Text fw={600} truncate className="pcard-name">{p.name}</Text>
        <Text size="xs" c="dimmed" className="num" truncate>{meta || 'Empty song'}</Text>
        <Group gap={8} justify="space-between" wrap="nowrap" mt={10}>
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Tooltip label={`Owner: ${p.owner.name}`}><Avatar size={22} radius="xl" src={p.owner.picture || undefined} color="accent">{initials(p.owner.name, p.owner.email)}</Avatar></Tooltip>
            <Text size="xs" c="dimmed" truncate>{p.members > 1 ? `${p.members} contributors` : 'Only you'}</Text>
          </Group>
          <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>Edited {ago(p.updated)}</Text>
        </Group>
      </div>
      <div className="pcard-menu" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target><ActionIcon size={28} radius="xl" variant="filled" color="dark" aria-label={`More for ${p.name}`}><IconDots size={16} /></ActionIcon></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconFolderOpen size={15} />} onClick={onOpen}>Open</Menu.Item>
            {owner && <Menu.Item leftSection={<IconPencil size={15} />} onClick={rename}>Rename…</Menu.Item>}
            <Menu.Item leftSection={<IconUsers size={15} />} onClick={() => { listMembers(p.id).catch(() => {}); set({ sharing: p.id }); }}>Contributors…</Menu.Item>
            <Menu.Divider />
            {owner
              ? <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={onDelete}>Delete…</Menu.Item>
              : <Menu.Item color="red" leftSection={<IconDoorExit size={15} />} onClick={leave}>Leave project</Menu.Item>}
          </Menu.Dropdown>
        </Menu>
      </div>
    </div>
  );
}

/** The first tile of the grid: start a new song. */
function NewTile({ onClick }: { onClick: () => void }) {
  return (
    <UnstyledButton className="pcard pcard-new" onClick={onClick} aria-label="New project">
      <span className="pcard-new-icon"><IconPlus size={22} /></span>
      <Text fw={600}>New project</Text>
      <Text size="xs" c="dimmed">An empty song, ready for ideas</Text>
    </UnstyledButton>
  );
}

const greeting = (h = new Date().getHours()) => (h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');

/** Deleting is confirmed by typing the project's name. */
function DeleteModal({ p, onClose, onDeleted }: { p: ProjectInfo; onClose: () => void; onDeleted: () => void }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await deleteProject(p.id); onClose(); onDeleted(); toast(`Deleted “${p.name}”.`); } catch (e) { setBusy(false); toast(errMsg(e), 'err'); }
  };
  return (
    <Modal opened onClose={onClose} title={`Delete “${p.name}”`}>
      <form onSubmit={(e) => { e.preventDefault(); if (v === p.name) go(); }}>
        <Stack>
          <Text size="sm">This deletes the song, its files and its history for everyone. Type <b>{p.name}</b> to confirm.</Text>
          <TextInput data-autofocus value={v} onChange={(e) => setV(e.currentTarget.value)} aria-label="Project name" />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button type="submit" color="red" disabled={v !== p.name} loading={busy}>Delete project</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** The signed-in user's projects: open, create, rename, share, leave, delete. */
export function ProjectsHome() {
  const [, go] = useLocation();
  const [list, setList] = useState<ProjectInfo[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<ProjectInfo | null>(null);
  const sharing = useDaw((s) => s.sharing);
  const load = () => listProjects().then((l) => { setList(l); setErr(''); }).catch((e) => setErr(errMsg(e)));
  useEffect(() => { document.title = 'Projects — Web DAW'; load(); }, []);
  const shown = (list || []).filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()) || p.owner.name.toLowerCase().includes(q.trim().toLowerCase()));
  const create = async () => {
    const n = name.trim(); if (!n) return;
    setBusy(true);
    try { const p = await createProject(n); setCreating(false); setName(''); go(`/p/${p.id}`); } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); }
  };
  const me = useDaw((s) => s.me);
  const [filter, setFilter] = useState<'all' | 'mine' | 'shared'>('all');
  const mine = (list || []).filter((p) => p.role === 'owner').length, shared = (list || []).length - mine;
  const visible = shown.filter((p) => filter === 'all' || (filter === 'mine' ? p.role === 'owner' : p.role !== 'owner'));
  const summary = list === null ? '' : list.length === 0 ? 'Your songs will live here.'
    : [`${mine} project${mine === 1 ? '' : 's'} of yours`, shared ? `${shared} shared with you` : ''].filter(Boolean).join(' · ');
  return (
    <div className="page">
      <TopBar />
      <main className="page-body">
        <PageHero
          eyebrow={greeting()}
          title={me ? me.name.split(' ')[0] : 'Projects'}
          subtitle={summary}
          actions={<>
            {(list?.length || 0) > 6 && <TextInput leftSection={<IconSearch size={15} />} placeholder="Search projects" value={q} onChange={(e) => setQ(e.currentTarget.value)} aria-label="Search projects" className="hero-search" radius="xl" />}
            <Button leftSection={<IconPlus size={16} />} variant="filled" color="accent" radius="xl" onClick={() => setCreating(true)} className="hero-cta">New project</Button>
          </>}
        />
        {err && <Text c="red" mb="md">{err}</Text>}
        {list === null && !err && <Group justify="center" py={60}><Loader color="accent" type="bars" size="sm" /></Group>}
        {list && list.length > 0 && (
          <Group justify="space-between" mb="md" gap="sm">
            <Text fw={600} size="sm" className="section-title">{filter === 'shared' ? 'Shared with you' : filter === 'mine' ? 'Your projects' : 'Recent'}</Text>
            {mine > 0 && shared > 0 && (
              <SegmentedControl size="xs" radius="xl" value={filter} onChange={(v) => setFilter(v as typeof filter)} aria-label="Show"
                data={[{ value: 'all', label: 'All' }, { value: 'mine', label: 'Yours' }, { value: 'shared', label: 'Shared' }]} />
            )}
          </Group>
        )}
        {list && list.length > 0 && shown.length === 0 && <Text c="dimmed" mb="md">No project matches “{q}”.</Text>}
        {list && (
          <div className="pgrid">
            {!q.trim() && filter !== 'shared' && <NewTile onClick={() => setCreating(true)} />}
            {visible.map((p) => <Card key={p.id} p={p} onChanged={load} onOpen={() => go(`/p/${p.id}`)} onDelete={() => setDeleting(p)} />)}
          </div>
        )}
        {list && list.length === 0 && (
          <Text c="dimmed" size="sm" mt="lg" maw={520}>A project is a song you can work on alone or with contributors — people you invite by email, and agents with the project's token.</Text>
        )}
      </main>
      <Modal opened={creating} onClose={() => setCreating(false)} title="New project">
        <form onSubmit={(e) => { e.preventDefault(); create(); }}>
          <Stack>
            <TextInput data-autofocus label="Name" placeholder="Untitled song" value={name} onChange={(e) => setName(e.currentTarget.value)} />
            <Group justify="flex-end"><Button variant="default" onClick={() => setCreating(false)}>Cancel</Button><Button type="submit" color="accent" loading={busy} disabled={!name.trim()}>Create and open</Button></Group>
          </Stack>
        </form>
      </Modal>
      {deleting && <DeleteModal p={deleting} onClose={() => setDeleting(null)} onDeleted={load} />}
      {sharing && <ContributorsModal pid={sharing} onChanged={load} />}
    </div>
  );
}
